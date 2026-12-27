import Foundation
import Testing
@testable import YenVT

/// The command and environment a pane starts from the app's request (src/termio/Exec.zig Subprocess.init).
@MainActor
struct HostLaunchTests {
    private struct Bundle {
        let resources: String
        var integration: String { resources + "/yen/shell-integration" }
        var tools: String { resources + "/tools" }

        init() throws {
            resources = Fixture.scratch.appending(path: "launch-\(UUID().uuidString)/Resources").path
            func put(_ path: String, _ text: String = "#!/bin/sh\n") throws {
                let file = URL(filePath: resources + "/" + path)
                try FileManager.default.createDirectory(at: file.deletingLastPathComponent(),
                                                        withIntermediateDirectories: true)
                try Data(text.utf8).write(to: file)
                try #require(chmod(file.path, 0o755) == 0)
            }
            for name in ["terminfo/78/xterm-yen", "bin/yen", "bin/zmx", "lib/common.sh", "tools/nu"] { try put(name) }
            for name in ["zsh/yen-integration", "zsh/engine-integration", "bash/yen.bash", "bash/engine.bash",
                         "bash/bash-preexec.sh", "nushell/vendor/autoload/yen.nu"] {
                try put("yen/shell-integration/" + name)
            }
            try put("yen/shell-integration/zsh/.zshenv", "[[ -o login ]] && print LOADED $YEN_SHELL_FEATURES\nexit\n")
        }

        func remove() { try? FileManager.default.removeItem(atPath: (resources as NSString).deletingLastPathComponent) }

        @MainActor
        func launch(_ command: String?, _ overrides: [String: String] = [:], shell: String = "/bin/zsh") throws
            -> LaunchSpec {
            var launch = HostLaunch(inherited: Fixture.environment(["SHELL": shell, "TERM_PROGRAM": "other"]),
                                    overrides: overrides, resources: resources, version: "2.0.0", scale: 2)
            launch.inherited["PATH"] = "/usr/bin:" + tools
            launch.command = command
            return try launch.configuration(HostFixture.settings().dark, scheme: .dark).pane.launch
        }
    }

    @Test(arguments: [nil, "/bin/zsh", "/bin/zsh -i"])
    func zshIsALoginShellWithItsIntegration(_ command: String?) throws {
        let bundle = try Bundle()
        defer { bundle.remove() }
        let spec = try bundle.launch(command)
        #expect(spec.executable == "/usr/bin/login")
        #expect(spec.arguments.last == "exec -l " + (command ?? "/bin/zsh"))
        #expect(spec.environment["ZDOTDIR"] == bundle.integration + "/zsh")
        #expect(spec.environment["YEN_RESOURCES_DIR"] == bundle.resources + "/yen")
        #expect(spec.environment["TERMINFO"] == bundle.resources + "/terminfo")
        #expect(spec.environment["YEN_BIN_DIR"] == bundle.resources + "/bin")
        #expect(spec.environment["PATH"]?.hasSuffix(":" + bundle.resources + "/bin") == true)
        #expect(spec.environment["YEN_SHELL_FEATURES"] == "path,title")
    }

    @Test func anInjectedShellKeepsItsArguments() throws {
        let bundle = try Bundle()
        defer { bundle.remove() }
        let bash = try bundle.launch(#""/opt/two words/bash" --norc -i"#)
        #expect(bash.arguments.last == "exec -l '/opt/two words/bash' '--posix' '-i'")
        #expect(bash.environment["YEN_BASH_INJECT"] == "1 --norc")
        let quoted = try bundle.launch(#"/opt/bash --  a\"b "" "c d""#)
        #expect(quoted.arguments.last == #"exec -l '/opt/bash' '--posix' '--' 'a"b' '' 'c d'"#)
        let nu = try bundle.launch("nu -i")
        #expect(nu.arguments.last == "exec -l '\(bundle.tools)/nu' '--execute' 'use yen *' '-i'")
    }

    @Test(arguments: ["/opt/bash -c 'echo hi'", "/bin/bash --norc", "/bin/sh -c 'echo \"a b\"'", "nu -c ls"])
    func aCommandThatTakesNoInjectionStaysShellText(_ command: String) throws {
        let bundle = try Bundle()
        defer { bundle.remove() }
        #expect(try bundle.launch(command).arguments.last == "exec -l " + command)
    }

    @Test func theAppsVariablesReplaceWhatThePaneSets() throws {
        let bundle = try Bundle()
        defer { bundle.remove() }
        let spec = try bundle.launch(nil, ["ZDOTDIR": "/own", "TERM": "vt100", "YEN_SURFACE_ID": "pane"])
        #expect(spec.environment["ZDOTDIR"] == "/own")
        #expect(spec.environment["TERM"] == "vt100")
        #expect(spec.environment["YEN_SURFACE_ID"] == "pane")
    }

    @Test func aPersistentPaneAttachesItsLoginShell() throws {
        let bundle = try Bundle()
        defer { bundle.remove() }
        let spec = try bundle.launch(nil, ["YEN_PERSISTENT_SESSION": "A-1", "ZMX_DIR": "/tmp/s"])
        #expect(spec.arguments.last == "exec -l '\(bundle.resources)/bin/zmx' attach A-1 "
            + "/bin/bash --noprofile --norc -c 'exec -l /bin/zsh'")
        #expect(spec.environment["YEN_PERSISTENT_SESSION"] == nil)
        #expect(spec.environment["ZDOTDIR"] == bundle.integration + "/zsh")
    }

    /// The outer terminal of a session is always raw, so its shell's own one tells (src/termio/yen_session.zig).
    @Test func aPersistentPaneReportsThePasswordPromptOfItsShell() async throws {
        let bundle = try Bundle()
        defer { bundle.remove() }
        let folder = bundle.resources + "/s"
        try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        let zmx = #"""
        #!/bin/sh
        export TTY_FILE="$ZMX_DIR/$2.tty"
        exec /usr/bin/script -q /dev/null /bin/sh -c 'tty > "$TTY_FILE"; stty -echo; read -r line; stty echo; echo DONE; read -r line'
        """#
        try Data(zmx.utf8).write(to: URL(filePath: bundle.resources + "/bin/zmx"))
        let host = try HostFixture("") {
            $0.resources = bundle.resources
            $0.overrides = ["YEN_PERSISTENT_SESSION": "A-1", "ZMX_DIR": folder]
        }
        defer { host.pane.close() }
        host.pane.start()
        func states() -> [Bool] {
            host.recorder.events.compactMap { if case .secureInput(let on) = $0 { on } else { nil } }
        }
        #expect(await host.until { states() == [true] })
        host.pane.send(text: "secret\r")
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("DONE") })
        #expect(await host.until { states() == [true, false] })
    }

    @Test func theRunningShellLoadsItsIntegration() async throws {
        let bundle = try Bundle()
        defer { bundle.remove() }
        let host = try HostFixture("") {
            $0.command = nil
            $0.inherited["SHELL"] = "/bin/zsh"
            $0.inherited["TERM_PROGRAM"] = "other"
            $0.resources = bundle.resources
        }
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.closed == [true] })
        #expect(host.pane.text(visibleOnly: false).contains("LOADED path,title"))
    }
}
