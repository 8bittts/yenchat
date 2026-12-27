import Darwin
import Dispatch
import Foundation
import Synchronization
import Testing
@testable import YenVT

struct SessionPreparationTests {
    private typealias Prepared = (launch: LaunchSpec, ttyFile: String?)
    let nameKey = "YEN_PERSISTENT_SESSION"
    private let binaryKey = "YEN_PERSISTENT_SESSION_ZMX"
    let name = "01234567-89AB-4CDE-8FAB-0123456789AB"
    let words = ["-i", "--", "", "two words", "$HOME", "*", "a'b", "é", ""]

    struct Paths {
        let root: String
        var child: String { root + "/inner command" }
        var recorded: String { root + "/state/old build" }
        var bundled: String { root + "/Resources/bin/zmx" }
        var socket: String { root + "/state" }
        var resources: ShellResources { ShellResources(directory: root + "/Resources/yen", verified: []) }
    }

    func withObservers(_ body: (Paths) throws -> Void) throws {
        let scratch = try #require(getenv("YEN_VT_SCRATCH"))
        let path = try #require(String(validatingCString: scratch))
        let base = URL(filePath: path, directoryHint: .isDirectory).resolvingSymlinksInPath()
        try #require(path.hasPrefix("/") && base.path != "/")
        let home = base.appending(path: "session '\(UUID().uuidString)'", directoryHint: .isDirectory)
        let files = FileManager.default
        try files.createDirectory(at: home, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer {
            do { try files.removeItem(at: home) }
            catch { Issue.record("Cannot remove the session fixture") }
        }
        let paths = Paths(root: home.path)
        try files.createDirectory(atPath: paths.resources.directory, withIntermediateDirectories: true)
        for (file, role) in [(paths.child, "inner"), (paths.recorded, "recorded"), (paths.bundled, "bundled")] {
            let url = URL(filePath: file, directoryHint: .notDirectory)
            try files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            let script = #"""
            #!/bin/sh
            set -eu
            lost=0
            [ -t 0 ] || lost=1
            [ -t 1 ] || lost=$((lost + 2))
            [ -t 2 ] || lost=$((lost + 4))
            [ "$lost" = 0 ] || exit $((40 + lost))
            [ "$HOME" -ef . ] || exit 32
            printf '%s\000' '\#(role)' "$@"
            printf '%s\000' "${ZMX_SESSION+x}" "${YEN_PERSISTENT_SESSION+x}" "${YEN_PERSISTENT_SESSION_ZMX+x}"
            printf '%s\000' "$ZMX_DIR" "$ZMX_DIR_MODE" "$ZMX_NO_DETACH_KEY" "$PWD"
            printf '%s\000' "${YEN_MAC_LAUNCH_SOURCE+set:}${YEN_MAC_LAUNCH_SOURCE-}"
            printf '%s\000' "$TERM" "$TERM_PROGRAM" "$COLORTERM"
            """#
            try Data((script + "\n").utf8).write(to: url, options: .withoutOverwriting)
            try #require(chmod(file, 0o700) == 0)
        }
        try body(paths)
    }

    private func session(_ input: LaunchSpec, resources: ShellResources?) throws -> Prepared {
        try input.preparingLocalSession(resources: resources, loginName: nil, hushLogin: false)
    }

    private func prepare(_ paths: Paths, _ overrides: [String: String], resources: ShellResources?,
                         socket: Bool = true) throws -> Prepared {
        var env = ["HOME": paths.root, "PATH": paths.root, "LC_ALL": "C", "ZMX_SESSION": "parent",
                   "YEN_MAC_LAUNCH_SOURCE": "cli", "ZMX_DIR_MODE": "0700", "ZMX_NO_DETACH_KEY": "1",
                   "TERM": "old", "TERM_PROGRAM": "old", "COLORTERM": "old"]
        if socket { env["ZMX_DIR"] = paths.socket }
        let launch = LaunchSpec(executable: paths.child, arguments: words, environment: env,
                                workingDirectory: paths.root)
        let pane = PaneConfiguration(launch: launch, identity: .yen(version: "2.0.7"))
        let input = try pane.preparingShellChild(resources: resources, integration: .none,
                                                terminalProgramVersion: "2.0.7", surfaceID: 1,
                                                overrides: overrides).launch
        #expect(input.environment[nameKey] == overrides[nameKey])
        #expect(input.environment[binaryKey] == overrides[binaryKey])
        let result = try session(input, resources: resources)
        let retained = input.environment.filter { ![nameKey, binaryKey, "ZMX_SESSION"].contains($0.key) }
        #expect(result.launch.environment == retained)
        #expect(result.launch.workingDirectory == paths.root)
        return result
    }

    private func expectPlain(_ result: Prepared, _ paths: Paths) {
        #expect(result.launch.executable == paths.child)
        #expect(result.launch.arguments == words)
        #expect(result.ttyFile == nil)
    }

    @Test func directPTYSessionConsumesOrphanedBinaryAndEmptyName() throws {
        try withObservers { paths in
            let cases: [[String: String]] = [[:], [binaryKey: paths.recorded], [nameKey: "", binaryKey: paths.recorded]]
            for settings in cases {
                expectPlain(try prepare(paths, settings, resources: paths.resources), paths)
            }
        }
    }

    @Test func directPTYSessionValidatesTheWholeASCIINameBeforeAttach() throws {
        try withObservers { paths in
            let limit = String(repeating: "a", count: 61) + "-Z9"
            for invalid in ["two words", "a/b", "a_b", "a;b", "a\n", "é", limit + "0"] {
                let settings = [nameKey: invalid, binaryKey: paths.recorded]
                expectPlain(try prepare(paths, settings, resources: paths.resources), paths)
            }
            for valid in ["0", limit] {
                let result = try prepare(paths, [nameKey: valid, binaryKey: paths.recorded], resources: nil)
                #expect(result.launch.executable == paths.recorded)
                #expect(result.launch.arguments == ["attach", valid, paths.child] + words)
                #expect(result.ttyFile == paths.socket + "/" + valid + ".tty")
            }
        }
    }

    @Test func directPTYSessionRecordedBuildWinsWithOrWithoutSocketDirectory() throws {
        try withObservers { paths in
            for socket in [true, false] {
                var settings = [nameKey: name, binaryKey: paths.recorded]
                if socket { settings["ZMX_DIR"] = paths.root }
                let result = try prepare(paths, settings, resources: paths.resources, socket: socket)
                #expect(result.launch.executable == paths.recorded)
                #expect(result.launch.arguments == ["attach", name, paths.child] + words)
                let tty = paths.root + "/" + name + ".tty"
                let expected: String? = socket ? tty : nil
                #expect(result.ttyFile == expected)
                #expect(!FileManager.default.fileExists(atPath: tty))
            }
        }
    }

    @Test func directPTYSessionFallbackUsesTheSelectedBundleOnly() throws {
        try withObservers { paths in
            let missing = paths.root + "/missing"
            let alternate = ShellResources(directory: paths.root + "/other/yen", verified: [])
            try FileManager.default.createDirectory(atPath: alternate.directory, withIntermediateDirectories: true)
            for recorded in [nil, "", "state/old build", missing] as [String?] {
                var settings = [nameKey: name, "YEN_RESOURCES_DIR": alternate.directory]
                settings[binaryKey] = recorded
                let result = try prepare(paths, settings, resources: paths.resources)
                #expect(result.launch.executable == paths.bundled)
                #expect(result.launch.arguments == ["attach", name, paths.child] + words)
                #expect(result.ttyFile == paths.socket + "/" + name + ".tty")
            }
            let settings = [nameKey: name, binaryKey: missing, "YEN_RESOURCES_DIR": paths.resources.directory]
            expectPlain(try prepare(paths, settings, resources: alternate), paths)
            expectPlain(try prepare(paths, settings, resources: nil), paths)
        }
    }

    @Test func directPTYSessionHonorsExecutableLinksAndTrailingSocketSeparators() throws {
        try withObservers { paths in
            let alias = paths.root + "/saved zmx"
            try FileManager.default.createSymbolicLink(atPath: alias, withDestinationPath: paths.recorded)
            let folder = paths.socket + "/"
            let settings = [nameKey: name, binaryKey: alias, "ZMX_DIR": folder]
            let result = try prepare(paths, settings, resources: paths.resources)
            #expect(result.launch.executable == alias)
            #expect(result.launch.arguments == ["attach", name, paths.child] + words)
            #expect(result.ttyFile == folder + "/" + name + ".tty")
            let doubled = paths.root + "//state/old build"
            let uncollapsed = try prepare(paths, [nameKey: name, binaryKey: doubled], resources: paths.resources)
            #expect(uncollapsed.launch.executable == doubled)
            try FileManager.default.removeItem(atPath: paths.recorded)
            let replacement = try prepare(paths, settings, resources: paths.resources)
            #expect(replacement.launch.executable == paths.bundled)
            #expect(replacement.launch.arguments == ["attach", name, paths.child] + words)
        }
    }

    @Test func directPTYSessionFallsBackToTheChildWhenTheBundleCannotAttach() throws {
        try withObservers { paths in
            try #require(chmod(paths.bundled, 0o600) == 0)
            let settings = [nameKey: name, "ZMX_SESSION": "outer"]
            expectPlain(try prepare(paths, settings, resources: paths.resources), paths)
        }
    }

    @Test func directPTYSessionSkipsUnusableProgramsAndRelativeTtyPaths() throws {
        try withObservers { paths in
            try #require(chmod(paths.recorded, 0o600) == 0)
            for invalid in [paths.recorded, paths.root] {
                let settings = [nameKey: name, binaryKey: invalid]
                let result = try prepare(paths, settings, resources: paths.resources)
                #expect(result.launch.executable == paths.bundled)
                expectPlain(try prepare(paths, settings, resources: nil), paths)
            }
            for directory in ["", "relative"] {
                let settings = [nameKey: name, "ZMX_DIR": directory]
                let result = try prepare(paths, settings, resources: paths.resources)
                #expect(result.launch.executable == paths.bundled)
                #expect(result.ttyFile == nil)
            }
        }
    }

    @Test func directPTYSessionLocalLoginSurroundsTheCompleteAttachVector() throws {
        try withObservers { paths in
            let settings = [nameKey: name, binaryKey: paths.recorded, "TERM": "vt100", "PWD": paths.socket]
            let result = try prepare(paths, settings, resources: nil)
            let command = [paths.recorded, "attach", name, paths.child] + words
            for quiet in [false, true] {
                let login = try result.launch.wrappingLocalLogin(loginName: "fixture", hushLogin: quiet)
                let prefix = (quiet ? ["-q"] : []) + ["-flp", "fixture"]
                #expect(login.executable == "/usr/bin/login")
                #expect(login.arguments == prefix + command)
                #expect(login.environment == result.launch.environment)
                #expect(login.environment["PWD"] == paths.root)
                #expect(login.workingDirectory == paths.root)
                #expect(login.resolvedEnvironment(term: "xterm-256color").contains("TERM=vt100"))
            }
        }
    }

    private func observe(_ launch: LaunchSpec, in paths: Paths) throws -> [UInt8] {
        try #require([paths.child, paths.recorded, paths.bundled].contains(launch.executable))
        try #require(launch.workingDirectory == paths.root)
        return try capture(launch)
    }

    func capture(_ launch: LaunchSpec) throws -> [UInt8] {
        let bytes = Mutex([UInt8]())
        let ended = DispatchSemaphore(value: 0)
        let exited = DispatchSemaphore(value: 0)
        let geometry = Geometry(cols: 80, rows: 24, cellWidth: 8, cellHeight: 16)
        let process = try PTYProcess(
            spec: launch, geometry: geometry, label: "session",
            onOutput: { chunk in bytes.withLock { $0.append(contentsOf: chunk) } },
            onEnd: { ended.signal() }, onExit: { _ in exited.signal() })
        defer { process.terminate(grace: 0) }
        process.startReading()
        try #require(ended.wait(timeout: .now() + 10) == .success)
        try #require(exited.wait(timeout: .now() + 10) == .success)
        try #require(process.exit?.code == 0)
        return bytes.withLock { $0 }
    }

    @Test func directPTYSessionFirstExecPreservesIndependentOverridesAndLiteralArguments() throws {
        try withObservers { paths in
            func check(_ overrides: [String: String], _ argv: [String], _ identity: [String]) throws {
                let result = try prepare(paths, overrides, resources: paths.resources)
                let launch = try result.launch.wrappingLocalLogin(loginName: nil, hushLogin: false)
                let state = ["", "", "", paths.socket, "0700", "1", paths.root]
                let expected = (argv + words + state + identity).joined(separator: "\0") + "\0"
                let actual = try observe(launch, in: paths)
                #expect(actual == Array(expected.utf8))
            }
            try check([nameKey: "", binaryKey: paths.recorded, "TERM_PROGRAM": "child"],
                      ["inner"], ["", "xterm-yen", "child", "truecolor"])
            try check([nameKey: "bad/name", binaryKey: paths.recorded, "ZMX_SESSION": "explicit"],
                      ["inner"], ["", "xterm-yen", "yen", "truecolor"])
            try check([nameKey: name, binaryKey: paths.recorded, "ZMX_SESSION": "",
                       "YEN_MAC_LAUNCH_SOURCE": "zig_run", "TERM": "vt100"],
                      ["recorded", "attach", name, paths.child], ["set:zig_run", "vt100", "yen", "truecolor"])
            try check([nameKey: name, binaryKey: "state/old build", "ZMX_SESSION": "explicit",
                       "YEN_MAC_LAUNCH_SOURCE": "", "COLORTERM": ""],
                      ["bundled", "attach", name, paths.child], ["set:", "xterm-yen", "yen", ""])
        }
    }

    private func shellInput(_ paths: Paths, text: String?, name: String?, recorded: String?) throws -> LaunchSpec {
        let env = ["HOME": paths.root, "PATH": paths.root, "LC_ALL": "C", "ZMX_SESSION": "outer",
                   "SHELL": "/bin/false", "ZMX_DIR": paths.socket, "ZMX_DIR_MODE": "0700",
                   "ZMX_NO_DETACH_KEY": "1"]
        let source = try LaunchSpec.local(command: .shell(text), loginName: nil, hushLogin: false,
                                          environment: env, workingDirectory: paths.root)
        var overrides = ["TERM": "vt100", "TERM_PROGRAM": "child", "COLORTERM": ""]
        overrides[nameKey] = name
        overrides[binaryKey] = recorded
        let pane = PaneConfiguration(launch: source, identity: .yen(version: "2.0.7"))
        return try pane.preparingShellChild(resources: paths.resources, integration: .none,
                                            terminalProgramVersion: "2.0.7", surfaceID: 1, overrides: overrides).launch
    }

    private func launchShell(_ input: LaunchSpec, _ paths: Paths, login: String?,
                             hush: Bool = false) throws -> Prepared {
        try input.preparingLocalSession(resources: paths.resources, loginName: login, hushLogin: hush)
    }

    private func checkShell(_ paths: Paths, text: String?, recorded: Bool, login: String?, hush: Bool) throws {
        let original = try shellInput(paths, text: text, name: name, recorded: recorded ? paths.recorded : nil)
        let result = try launchShell(original, paths, login: login, hush: hush)
        #expect(original.environment[nameKey] == name)
        #expect(original.environment["ZMX_SESSION"] == "outer")
        #expect(original.executable == "/bin/sh")
        #expect(original.arguments == ["-c", text ?? "sh"])
        #expect(result.ttyFile == paths.socket + "/" + name + ".tty")
        var launch = result.launch
        if let login {
            let prefix = (hush ? ["-q"] : []) + ["-flp", login]
            try #require(launch.executable == "/usr/bin/login")
            try #require(launch.arguments.starts(with: prefix))
            launch.arguments.removeFirst(prefix.count)
            try #require(!launch.arguments.isEmpty)
            launch.executable = launch.arguments.removeFirst()
        }
        #expect(launch.executable == (login == nil ? "/bin/sh" : "/bin/bash"))
        if login == nil {
            #expect(launch.arguments.count == 2 && launch.arguments.first == "-c")
        } else {
            #expect(launch.arguments.count == 4)
            #expect(launch.arguments.starts(with: ["--noprofile", "--norc", "-c"]))
            #expect(launch.arguments.last?.hasPrefix("exec -l ") == true)
        }
        let role = recorded ? "recorded" : "bundled"
        let argv = [role, "attach", name, "/bin/bash", "--noprofile", "--norc", "-c", "exec -l " + (text ?? "sh")]
        let state = ["", "", "", paths.socket, "0700", "1", paths.root, "", "vt100", "child", ""]
        let expected = (argv + state).joined(separator: "\0") + "\0"
        try #require(["/bin/sh", "/bin/bash", paths.recorded, paths.bundled].contains(launch.executable))
        try #require(launch.workingDirectory == paths.root)
        let actual = try capture(launch)
        #expect(actual == Array(expected.utf8))
    }

    @Test func shellSessionKeepsTheLoginCommandInOneArgument() throws {
        try withObservers { paths in
            try checkShell(paths, text: "printf '%s' 'my rc'", recorded: true, login: "testuser", hush: true)
            try checkShell(paths, text: "/bin/zsh -f", recorded: false, login: "testuser", hush: false)
            try checkShell(paths, text: nil, recorded: false, login: "testuser", hush: false)
        }
    }

    @Test func shellSessionPreservesLiteralBytesWithoutAnAccount() throws {
        try withObservers { paths in
            try checkShell(paths, text: "printf '%s' '* $HOME' ''", recorded: false, login: nil, hush: false)
            try checkShell(paths, text: "printf '%s' '\u{301}abc' 'x'", recorded: true, login: nil, hush: true)
        }
    }

    @Test func shellSessionWithoutAUsableNameKeepsTheOriginalShellForm() throws {
        try withObservers { paths in
            let text = "printf '%s' 'my rc'"
            for missing in [nil, "", "bad/name"] as [String?] {
                let input = try shellInput(paths, text: text, name: missing, recorded: paths.recorded)
                let direct = try launchShell(input, paths, login: nil)
                #expect(direct.ttyFile == nil)
                #expect(direct.launch.executable == "/bin/sh")
                #expect(direct.launch.arguments == ["-c", text])
                for key in [nameKey, binaryKey, "ZMX_SESSION"] { #expect(direct.launch.environment[key] == nil) }
                let account = try launchShell(input, paths, login: "testuser", hush: true)
                #expect(account.ttyFile == nil)
                #expect(account.launch.executable == "/usr/bin/login")
                #expect(account.launch.arguments == ["-q", "-flp", "testuser", "/bin/bash",
                                                     "--noprofile", "--norc", "-c", "exec -l " + text])
            }
        }
    }

    @Test func shellSessionRejectsAnInvalidShellInvocation() throws {
        try withObservers { paths in
            let input = try shellInput(paths, text: "true", name: name, recorded: nil)
            for arguments in [[], ["-c"], ["-l", "true"], ["-c", ""], ["-c", " \t "],
                              ["-c", "true\0false"], ["-c", "true", "extra"]] {
                var invalid = input
                invalid.arguments = arguments
                #expect(throws: VTError.self) { try launchShell(invalid, paths, login: nil) }
            }
            var executable = input
            executable.executable = "/bin/bash"
            #expect(throws: VTError.self) { try launchShell(executable, paths, login: nil) }
            #expect(throws: VTError.self) { try launchShell(input, paths, login: "-bad") }
        }
    }

    @Test func shellSessionFallsBackWhenTheSessionProgramsAreMissing() throws {
        try withObservers { paths in
            let text = "/bin/zsh -f"
            let input = try shellInput(paths, text: text, name: name, recorded: paths.recorded)
            for file in [paths.bundled, paths.recorded] { try FileManager.default.removeItem(atPath: file) }
            let result = try launchShell(input, paths, login: nil)
            #expect(result.ttyFile == nil)
            #expect(result.launch.executable == "/bin/sh")
            #expect(result.launch.arguments == ["-c", text])
            for key in [nameKey, binaryKey, "ZMX_SESSION"] { #expect(result.launch.environment[key] == nil) }
            let login = try launchShell(input, paths, login: "testuser")
            #expect(login.ttyFile == nil)
            #expect(login.launch.arguments == ["-flp", "testuser", "/bin/bash",
                                               "--noprofile", "--norc", "-c", "exec -l " + text])
        }
    }

    @Test func shellSessionExpandsTheCommandOnlyInsideTheSession() throws {
        try withObservers { paths in
            let forward = #"""
            #!/bin/sh
            set -eu
            [ "$1" = attach ] && [ "$3" = /bin/bash ] || exit 41
            shift 2
            export WORD="expanded inside"
            exec "$@"
            """#
            try Data((forward + "\n").utf8).write(to: URL(filePath: paths.bundled))
            try #require(chmod(paths.bundled, 0o700) == 0)
            let text = #""$HOME/inner command" "$WORD" 'two words' "" '$WORD' '*'"#
            let original = try shellInput(paths, text: text, name: name, recorded: paths.root + "/missing")
            let result = try launchShell(original, paths, login: nil)
            try #require(result.launch.workingDirectory == paths.root)
            try #require(result.launch.environment["HOME"] == paths.root)
            try #require(["/bin/sh", paths.bundled].contains(result.launch.executable))
            let argv = ["inner", "expanded inside", "two words", "", "$WORD", "*"]
            let state = ["", "", "", paths.socket, "0700", "1", paths.root, "", "vt100", "child", ""]
            let expected = (argv + state).joined(separator: "\0") + "\0"
            let actual = try capture(result.launch)
            #expect(actual == Array(expected.utf8))
        }
    }
}
