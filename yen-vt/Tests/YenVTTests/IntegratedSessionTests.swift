import Darwin
import Foundation
import Testing
@testable import YenVT

extension LaunchSpec {
    func preparingLocalSession(resources: ShellResources?, loginName: String?,
                               hushLogin: Bool) throws -> (launch: LaunchSpec, ttyFile: String?) {
        if executable == "/bin/sh" {
            return try preparingShellSession(resources: resources, loginName: loginName, hushLogin: hushLogin)
        }
        let direct = try preparingDirectSession(resources: resources)
        return (try direct.launch.wrappingLocalLogin(loginName: loginName, hushLogin: hushLogin), direct.ttyFile)
    }
}

extension SessionPreparationTests {
    private func integratedCommand(_ paths: Paths, mode: ShellIntegration, program: String,
                                   args: [String], attached: Bool, account: Bool,
                                   overrides: [String: String] = [:]) throws -> LaunchSpec {
        let env = ["HOME": paths.root, "PATH": paths.root, "LC_ALL": "C", "ZMX_DIR": paths.socket,
                   "ZMX_DIR_MODE": "0700", "ZMX_NO_DETACH_KEY": "1", "BASH_SILENCE_DEPRECATION_WARNING": "1"]
        let input = LaunchSpec(executable: program, arguments: args, environment: env, workingDirectory: paths.root)
        var explicit = overrides
        explicit["TERM"] = "vt100"
        if attached { explicit[nameKey] = name }
        let resources = ShellResources(directory: paths.resources.directory, verified: [.bash, .nushell])
        let config = try PaneConfiguration(launch: input, identity: Fixture.identity)
            .preparingShellChild(resources: resources, integration: mode, terminalProgramVersion: "2.0.7",
                                 surfaceID: 1, home: paths.root, overrides: explicit)
        let login = account ? "fixture" : nil
        let session = try config.launch.preparingLocalSession(resources: resources, loginName: login, hushLogin: true)
        var payload = session.launch
        #expect(session.ttyFile == (attached ? paths.socket + "/" + name + ".tty" : nil))
        if account {
            try #require(payload.executable == "/usr/bin/login")
            try #require(payload.arguments.starts(with: ["-q", "-flp", "fixture"]))
            try #require(payload.arguments.count >= 4)
            payload.executable = payload.arguments[3]
            payload.arguments.removeFirst(4)
        }
        try #require(payload.workingDirectory == paths.root)
        try #require(payload.environment["HOME"] == paths.root)
        try #require(payload.environment["BASH_ENV"] == nil)
        try #require(["/bin/bash", "/bin/sh", paths.bundled, paths.child].contains(payload.executable))
        return payload
    }

    private func forwardAttachment(_ paths: Paths) throws {
        let script = #"""
        #!/bin/sh
        set -eu
        [ "$1" = attach ] && [ "$2" = "\#(name)" ] || exit 41
        shift 2
        [ "$#" -eq 5 ] && [ "$1" = /bin/bash ] && [ "$2" = --noprofile ] || exit 42
        [ "$3" = --norc ] && [ "$4" = -c ] || exit 43
        case "$5" in "exec -l "*) ;; *) exit 44 ;; esac
        export FORWARDED=1
        exec "$@"
        """#
        try Data((script + "\n").utf8).write(to: URL(filePath: paths.bundled))
        try #require(chmod(paths.bundled, 0o700) == 0)
    }

    @Test func injectedBashEntersLoginAfterEitherWrapperAndPreservesArguments() throws {
        try withObservers { paths in
            try forwardAttachment(paths)
            let script = #"""
            [[ -t 0 && -t 1 && -t 2 && "$HOME" -ef . ]] || builtin exit 31
            state=ordinary
            if builtin shopt -q login_shell; then state=login; fi
            builtin printf '%s\000' "$state" "${FORWARDED-0}" "$TERM" "${YEN_BASH_INJECT-}" "$@"
            """#
            let file = URL(filePath: paths.root + "/inspect.bash")
            try Data(script.utf8).write(to: file, options: .withoutOverwriting)
            let args = ["--noprofile", "--norc", "--", "./inspect.bash"] + words
            for attached in [false, true] {
                for account in [false, true] {
                    let spec = try integratedCommand(paths, mode: .bash, program: "/bin/bash",
                                                     args: args, attached: attached, account: account)
                    let state = (account || attached) ? "login" : "ordinary"
                    let head = [state, attached ? "1" : "0", "vt100", "1 --noprofile --norc"]
                    let wanted = (head + words).joined(separator: "\0") + "\0"
                    let seen = try capture(spec)
                    #expect(seen == Array(wanted.utf8))
                }
            }
        }
    }

    @Test func shellTextWithForcedZshKeepsItsLoginShellAndGainsTheLoader() throws {
        try withObservers { paths in
            let resources = ShellResources(directory: paths.resources.directory, verified: [.zsh])
            let text = try LaunchSpec.local(command: .shell("/bin/zsh"), loginName: nil, hushLogin: false,
                                            environment: ["HOME": paths.root], workingDirectory: paths.root)
            let prepared = try text.preparingShell(resources: resources, integration: .zsh, home: paths.root)
            let result = try prepared.preparingLocalSession(resources: resources, loginName: "fixture", hushLogin: false)
            #expect(result.launch.environment["ZDOTDIR"] == paths.resources.directory + "/shell-integration/zsh")
            #expect(result.launch.arguments == ["-flp", "fixture", "/bin/bash", "--noprofile", "--norc",
                                                "-c", "exec -l /bin/zsh"])
        }
    }

    @Test func bypassedBashAndNuKeepDirectArgumentsDespiteSimilarEnvironmentValues() throws {
        try withObservers { paths in
            let overrides = ["YEN_BASH_INJECT": "1", "YEN_SHELL_INTEGRATION_XDG_DIR": paths.root]
            let cases: [(ShellIntegration, String, [String])] = [
                (.none, "/bin/sh", ["-c", "printf %s"]),
                (.detect, "/bin/bash", ["--noprofile", "--norc", "--"]),
                (.bash, "/bin/bash", ["--posix", "-i"]),
                (.bash, "/bin/bash", ["-ic", "true"]),
                (.nushell, paths.child, ["--command", "true"]),
                (.nushell, paths.child, ["--lsp"]),
                (.nushell, paths.child, ["-ic\u{301}"]),
            ]
            for (mode, command, args) in cases {
                let input = try integratedCommand(paths, mode: mode, program: command,
                                                  args: args + words, attached: true, account: true, overrides: overrides)
                #expect(input.executable == paths.bundled)
                #expect(input.arguments == ["attach", name, command] + args + words)
            }
        }
    }

    @Test func injectedNushellKeepsTheImportTogetherInsideTheLoginShell() throws {
        try withObservers { paths in
            try forwardAttachment(paths)
            let script = #"""
            #!/bin/sh
            set -eu
            [ -t 0 ] && [ -t 1 ] && [ -t 2 ] && [ "$HOME" -ef . ] || exit 31
            printf '%s\000' "${FORWARDED-0}" "$@"
            """#
            try Data((script + "\n").utf8).write(to: URL(filePath: paths.child))
            try #require(chmod(paths.child, 0o700) == 0)
            let flags = ["-i\u{107}", "--command=echo", "--commands", "--", "-ic"]
            let args = flags + ["print.nu", "e\u{301}", "'\u{301}"] + words
            for attached in [false, true] {
                for account in [false, true] {
                    let spec = try integratedCommand(paths, mode: .nushell, program: paths.child,
                                                     args: args, attached: attached, account: account)
                    if account {
                        #expect(spec.executable == "/bin/bash")
                        #expect(spec.arguments.starts(with: ["--noprofile", "--norc", "-c"]))
                        #expect(spec.arguments.last?.hasPrefix("exec -l ") == true)
                    } else {
                        #expect(spec.executable == "/bin/sh")
                        #expect(spec.arguments.first == "-c")
                    }
                    let expected = [attached ? "1" : "0", "--execute", "use yen *"] + args
                    let seen = try capture(spec)
                    #expect(seen == Array((expected.joined(separator: "\0") + "\0").utf8))
                }
            }
        }
    }
}
