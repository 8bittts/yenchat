import Darwin
import Foundation
import Testing
@testable import YenVT

/// A bundle's `Resources` folder with stand-in loaders and helper.
@MainActor
struct HostBundle {
    let resources: String
    var yen: String { resources + "/yen" }
    var scripts: String { yen + "/shell-integration" }

    init(without missing: String? = nil) throws {
        let root = Fixture.scratch.appendingPathComponent("bundle-\(UUID().uuidString)/Resources")
        let files = ["terminfo/78/xterm-yen", "bin/yen", "bin/zmx", "lib/common.sh"] + [
            "zsh/.zshenv", "zsh/yen-integration", "zsh/engine-integration", "bash/yen.bash", "bash/engine.bash",
            "bash/bash-preexec.sh", "fish/vendor_conf.d/yen-shell-integration.fish",
            "elvish/lib/yen-integration.elv", "nushell/vendor/autoload/yen.nu"
        ].map { "yen/shell-integration/" + $0 }
        for file in files where file != missing {
            let url = root.appendingPathComponent(file)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try "#!/bin/sh\nexec /bin/sleep 60\n".write(to: url, atomically: true, encoding: .utf8)
            chmod(url.path, 0o755)
        }
        let real = try #require(realpath(root.path, nil))
        defer { free(real) }
        resources = String(cString: real)
    }

    /// The child as the kernel gets it: the line behind `login`, and its environment.
    func child(_ command: String, inherited: [String: String] = [:], overrides: [String: String] = [:],
               resources: String? = nil,
               settings: (inout HostSettings.Resolved) -> Void = { _ in }) throws -> Child {
        var launch = HostLaunch(inherited: inherited, overrides: overrides, resources: resources ?? self.resources,
                                version: "2.0.0", scale: 2)
        launch.command = command
        launch.workingDirectory = Fixture.home
        var resolved = HostSettings.Resolved(face: .init(data: Data(), points: 13))
        settings(&resolved)
        let pane = try launch.configuration(resolved, scheme: .dark)
        let spec = pane.launch.starting(in: launch.folder(resolved.values, home: nil))
        let args = spec.arguments
        #expect(spec.executable == "/usr/bin/login")
        #expect(Array(args.suffix(5).dropLast()) == ["/bin/bash", "--noprofile", "--norc", "-c"])
        let environment = spec.resolvedEnvironment(term: pane.identity.terminfoName)
            .map { $0.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).map(String.init) }
        return Child(line: try #require(args.last),
                     environment: Dictionary(uniqueKeysWithValues: environment.map { ($0[0], $0[1]) }))
    }

    struct Child {
        let line: String
        let environment: [String: String]
    }
}

/// Expected values come from the engine's src/termio/Exec.zig Subprocess.init and src/termio/shell_integration.zig.
@MainActor
struct HostShellTests {
    @Test func zshLoadsTheBundledIntegration() throws {
        let bundle = try HostBundle()
        let child = try bundle.child("/bin/zsh", inherited: ["PATH": "/usr/bin", "ZDOTDIR": "/mine", "YEN_LOG": "x"])
        #expect(child.line == "exec -l /bin/zsh")
        #expect(child.environment == [
            "PATH": "/usr/bin:\(bundle.resources)/bin", "YEN_BIN_DIR": "\(bundle.resources)/bin",
            "YEN_RESOURCES_DIR": bundle.yen, "TERMINFO": "\(bundle.resources)/terminfo", "TERM": "xterm-yen",
            "COLORTERM": "truecolor", "TERM_PROGRAM": "yen", "TERM_PROGRAM_VERSION": "2.0.0",
            "XDG_DATA_DIRS": "/usr/local/share:/usr/share:\(bundle.yen)/..", "MANPATH": ":\(bundle.yen)/../man",
            "YEN_SHELL_FEATURES": "path,title", "ZDOTDIR": bundle.scripts + "/zsh", "YEN_ZSH_ZDOTDIR": "/mine",
            "PWD": Fixture.home
        ])
    }

    @Test func bashKeepsScriptArgumentsOnBothSidesOfTheMarker() throws {
        let bundle = try HostBundle()
        let line = #"/opt/bin/bash --norc --rcfile "my rc" -i "$HOME/a b" -- --norc 'c d' """#
        let child = try bundle.child(line)
        #expect(child.line == #"exec -l /opt/bin/bash --posix -i "$HOME/a b" -- --norc 'c d' """#)
        #expect(child.environment["ENV"] == bundle.scripts + "/bash/yen.bash")
        #expect(child.environment["YEN_BASH_INJECT"] == "1 --norc")
        #expect(child.environment["YEN_BASH_RCFILE"] == "my rc")
        for command in ["/bin/bash --norc", "/opt/bin/bash -c 'echo  a'", "bash --posix"] {
            let plain = try bundle.child(command)
            #expect(plain.line == "exec -l " + command)
            #expect(plain.environment["ENV"] == nil)
        }
    }

    @Test func theDataPathLoadersComeFirst() throws {
        let bundle = try HostBundle()
        for (command, line) in [("fish", "fish"), ("/opt/bin/elvish -i", "/opt/bin/elvish -i"),
                                ("nu --login", "nu --execute 'use yen *' --login"),
                                ("nu -c 'ls  /'", "nu -c 'ls  /'")] {
            let child = try bundle.child(command, inherited: ["XDG_DATA_DIRS": "/one:/two"])
            #expect(child.line == "exec -l " + line)
            #expect(child.environment["XDG_DATA_DIRS"] == "\(bundle.scripts):/one:/two:\(bundle.yen)/..")
            #expect(child.environment["YEN_SHELL_INTEGRATION_XDG_DIR"] == bundle.scripts)
        }
    }

    @Test func aMissingLoaderLeavesTheOtherShellsAlone() throws {
        let bundle = try HostBundle(without: "yen/shell-integration/fish/vendor_conf.d/yen-shell-integration.fish")
        let fish = try bundle.child("fish").environment
        #expect(fish["YEN_SHELL_INTEGRATION_XDG_DIR"] == nil)
        #expect(fish["TERM"] == "xterm-yen")
        #expect(fish["YEN_BIN_DIR"] == bundle.resources + "/bin")
        #expect(try bundle.child("zsh").environment["ZDOTDIR"] == bundle.scripts + "/zsh")
        // Nushell lists its folder to find the loader, so a folder it can only search holds none.
        chmod(bundle.scripts + "/nushell/vendor/autoload", 0o111)
        defer { chmod(bundle.scripts + "/nushell/vendor/autoload", 0o755) }
        #expect(try bundle.child("nu").line == "exec -l nu")
        #expect(try bundle.child("elvish").environment["YEN_SHELL_INTEGRATION_XDG_DIR"] == bundle.scripts)
    }

    @Test func aBundleBehindALinkIsTheSameBundle() throws {
        let bundle = try HostBundle()
        let link = Fixture.scratch.appendingPathComponent("link-\(UUID().uuidString)").path
        try FileManager.default.createSymbolicLink(atPath: link, withDestinationPath: bundle.resources)
        #expect(try bundle.child("/bin/zsh", resources: link).environment["YEN_RESOURCES_DIR"] == bundle.yen)
    }

    @Test func theAppsVariablesReplaceTheOnesThePaneSets() throws {
        let overrides = ["TERM": "xterm-256color", "TERM_PROGRAM_VERSION": "9", "YEN_MAC_LAUNCH_SOURCE": "cli",
                         "YEN_SHELL_FEATURES": "title"]
        let child = try HostBundle().child("/bin/zsh", inherited: ["YEN_MAC_LAUNCH_SOURCE": "app"], overrides: overrides)
        #expect(child.environment.filter { overrides.keys.contains($0.key) } == overrides)
        let nested = try HostBundle().child("/bin/zsh", inherited: ["YEN_MAC_LAUNCH_SOURCE": "app"])
        #expect(nested.environment["YEN_MAC_LAUNCH_SOURCE"] == nil)
    }

    /// Lines and variables were read from the engine's own child in each `shell-integration` mode.
    @Test func theConfiguredModeReplacesTheDetection() throws {
        let bundle = try HostBundle(), files = try SettingsFixture()
        let bash = "bash --norc -i x -- --norc"
        let modes = [
            "none": ["custom -x": "custom -x", bash: bash, "nu -l": "nu -l"],
            "detect": ["custom -x": "custom -x", bash: "bash --posix -i x -- --norc", "nu -l": "nu --execute 'use yen *' -l"],
            "bash": ["custom -x": "custom --posix -x", "fish": "fish --posix", "nu -c x": "nu -c x"],
            "zsh": ["custom -x": "custom -x", bash: bash, "nu -l": "nu -l"],
            "fish": ["custom -x": "custom -x", bash: bash, "nu -l": "nu -l"],
            "elvish": ["custom -x": "custom -x", bash: bash, "nu -l": "nu -l"],
            "nushell": ["custom -x": "custom --execute 'use yen *' -x", "fish": "fish --execute 'use yen *'", "nu -c x": "nu -c x"]
        ]
        for (mode, lines) in modes {
            let settings = try files.load("shell-integration = \(mode)\n").resolved(.dark)
            for (command, line) in lines {
                let child = try bundle.child(command) { $0 = settings }
                #expect(child.line == "exec -l " + line, "\(mode)")
                #expect(child.environment["YEN_SHELL_FEATURES"] == "path,title")
                #expect((child.environment["ZDOTDIR"] != nil) == (mode == "zsh"), "\(mode)")
                #expect((child.environment["ENV"] != nil) == line.contains("--posix"), "\(mode)")
                #expect((child.environment["YEN_SHELL_INTEGRATION_XDG_DIR"] != nil)
                    == (["fish", "elvish", "nushell"].contains(mode) || line.contains("--execute")), "\(mode)")
            }
        }
    }

    @Test func disablingShellFeaturesClearsInheritedFeatures() throws {
        let bundle = try HostBundle(), files = try SettingsFixture()
        let settings = try files.load("shell-integration-features = false\n").resolved(.dark)
        let child = try bundle.child("zsh", inherited: ["YEN_SHELL_FEATURES": "path,title"]) { $0 = settings }
        #expect(child.environment["YEN_SHELL_FEATURES"] == nil)
    }

    /// The engine's own cases (src/termio/shell_integration.zig "setup features"), and YEN's default without `cursor`,
    /// with which `tests/457` sees no cursor shape in a prompt.
    @Test func theConfiguredFeaturesReachTheShell() throws {
        let bundle = try HostBundle(), files = try SettingsFixture()
        for (text, features) in [
            ("", "path,title"),
            ("shell-integration-features = true", "cursor:blink,path,ssh-env,ssh-terminfo,sudo,title"),
            ("shell-integration-features = false", nil),
            ("shell-integration-features = no-title,no-path,sudo,ssh-env", "ssh-env,sudo"),
            ("shell-integration-features = cursor,no-title,no-path\ncursor-style-blink = true", "cursor:blink"),
            ("shell-integration-features = cursor,no-title,no-path\ncursor-style-blink = false", "cursor:steady")
        ] {
            let settings = try files.load(text + "\n").resolved(.dark)
            #expect(try bundle.child("zsh") { $0 = settings }.environment["YEN_SHELL_FEATURES"] == features, "\(text)")
        }
    }

    /// src/termio/shell_integration.zig setup, yen_session.zig wrap and Exec.zig execCommand on a `direct` command.
    @Test func aDirectCommandKeepsItsWordsUntilShellSetupAddsToThem() throws {
        let bundle = try HostBundle(), files = try SettingsFixture()
        func arguments(_ command: String, session: String? = nil) throws -> [String] {
            var launch = HostLaunch(inherited: [:], resources: bundle.resources, version: "2.0.0", scale: 2)
            launch.workingDirectory = Fixture.home
            if let session { launch.overrides = ["YEN_PERSISTENT_SESSION": session] }
            let settings = try files.load("command = direct:\(command)\n").resolved(.dark)
            let all = try launch.configuration(settings, scheme: .dark).launch.arguments
            let user = try #require(all.firstIndex(of: String(cString: getpwuid(getuid()).pointee.pw_name)))
            return Array(all[(user + 1)...])
        }
        #expect(try arguments("/bin/echo <$OWNER> *") == ["/bin/echo", "<$OWNER>", "*"])
        #expect(try arguments("/bin/echo *", session: "one")
            == [bundle.resources + "/bin/zmx", "attach", "one", "/bin/echo", "*"])
        #expect(try arguments("/opt/bin/fish *") == ["/opt/bin/fish", "*"])
        #expect(try arguments("/opt/bin/nu *") == ["/bin/bash", "--noprofile", "--norc", "-c",
                                                   "exec -l '/opt/bin/nu' --execute 'use yen *' '*'"])
    }
}
