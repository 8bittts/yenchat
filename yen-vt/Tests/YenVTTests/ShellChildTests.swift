import Testing
@testable import YenVT

struct ShellChildTests {
    private let root = "/Fixture.app/Contents/Resources/yen"
    private var resources: ShellResources {
        ShellResources(directory: root, verified: [.bin, .zsh, .fish, .bash])
    }

    private func input(_ executable: String = "/bin/zsh", _ arguments: [String] = [],
                       _ environment: [String: String] = [:]) -> PaneConfiguration {
        let spec = LaunchSpec(executable: executable, arguments: arguments,
                              environment: environment, workingDirectory: "/logical")
        return PaneConfiguration(launch: spec, identity: .yen(version: "2.0.7"))
    }

    private func child(_ config: PaneConfiguration) -> [String] {
        config.launch.resolvedEnvironment(term: config.identity.terminfoName)
    }

    @Test func inheritedIdentityIsReplacedOnlyExplicitValuesWin() throws {
        let inherited = ["TERM": "ambient", "TERM_PROGRAM": "ambient", "COLORTERM": "ambient",
                         "VTE_VERSION": "old", "YEN_LOG": "old", "YEN_SURFACE_ID": "old",
                         "TERMINFO": "old", "YEN_RESOURCES_DIR": "old", "ZDOTDIR": "/prior"]
        let base = input("/bin/zsh", [], inherited)
        let raw = child(base)
        #expect(raw.contains("TERM=xterm-yen"))
        #expect(raw.contains("TERM_PROGRAM=yen"))
        #expect(raw.contains("COLORTERM=truecolor"))
        #expect(raw.contains("YEN_LOG=old"))
        let plain = try base.preparingShellChild(resources: resources, terminalProgramVersion: "2.0.7",
                                                  surfaceID: 0xab)
        let env = child(plain)
        for item in ["TERM=xterm-yen", "TERM_PROGRAM=yen", "COLORTERM=truecolor",
                     "TERM_PROGRAM_VERSION=2.0.7", "YEN_SURFACE_ID=0x00000000000000ab",
                     "TERMINFO=/Fixture.app/Contents/Resources/terminfo", "YEN_RESOURCES_DIR=" + root,
                     "YEN_ZSH_ZDOTDIR=/prior", "ZDOTDIR=" + root + "/shell-integration/zsh", "PWD=/logical"] {
            #expect(env.contains(item))
        }
        #expect(!env.contains { $0.hasPrefix("YEN_LOG=") || $0.hasPrefix("VTE_VERSION=") })
        let explicit = ["TERM": "custom", "TERM_PROGRAM": "fixture", "COLORTERM": "",
                        "TERM_PROGRAM_VERSION": "custom", "TERMINFO": "/db", "YEN_RESOURCES_DIR": "/override",
                        "YEN_SURFACE_ID": "explicit", "ZDOTDIR": "/after", "VTE_VERSION": "new"]
        var overrides = explicit
        overrides["PWD"] = "/wrong"
        let configured = try base.preparingShellChild(resources: resources, terminalProgramVersion: "2.0.7",
                                                       surfaceID: 0xab, overrides: overrides)
        let actual = child(configured)
        for (name, value) in explicit {
            #expect(actual.filter { $0.hasPrefix(name + "=") } == [name + "=" + value])
        }
        #expect(actual.contains("PWD=/logical"))
        #expect(actual.contains("YEN_ZSH_ZDOTDIR=/prior"))
        #expect(configured.identity == base.identity)
        #expect(base.launch.environment == inherited)
    }

    @Test func fallbackAndPartialOverrides() throws {
        let base = input("/opt/bin/fish", [], ["TERM_PROGRAM": "stale", "COLORTERM": "stale"])
        let prepared = try base.preparingShellChild(resources: nil, terminalProgramVersion: "2.0.7",
                                                     surfaceID: 1, overrides: ["TERM": "custom"])
        #expect(prepared.identity.terminfoName == "xterm-256color")
        #expect(child(prepared).contains("TERM=custom"))
        #expect(child(prepared).contains("TERM_PROGRAM=yen"))
        #expect(child(prepared).contains("COLORTERM=truecolor"))
        let fish = try base.preparingShellChild(resources: resources, terminalProgramVersion: "2.0.7",
                                                surfaceID: 1, overrides: ["XDG_DATA_DIRS": "/explicit"])
        #expect(child(fish).contains("XDG_DATA_DIRS=/explicit"))
        #expect(child(fish).contains("YEN_SHELL_INTEGRATION_XDG_DIR=" + root + "/shell-integration"))
    }

    @Test func bashBeforeWrapping() throws {
        for (exe, args) in [("/bin/bash", ["-i"]), ("/opt/bin/bash", ["-lc", "literal"]),
                            ("/opt/bin/bash", ["--posix"])] {
            let config = try input(exe, args, ["ENV": "prior"]).preparingShellChild(
                resources: resources, terminalProgramVersion: "2.0.7", surfaceID: 1)
            #expect(config.launch.arguments == args)
            #expect(child(config).contains("ENV=prior"))
            #expect(!child(config).contains { $0.hasPrefix("YEN_BASH_") })
        }
        let bash = input("/opt/bin/bash", ["--norc", "--rcfile", "/with space", "-i", "--", "", "a b"],
                         ["ENV": "prior"])
        let config = try bash.preparingShellChild(resources: resources, terminalProgramVersion: "2.0.7",
                                                  surfaceID: 1, home: "/fixture", overrides: ["ENV": "explicit"])
        #expect(config.launch.arguments == ["--posix", "-i", "--", "", "a b"])
        for item in ["YEN_BASH_ENV=prior", "ENV=explicit", "YEN_BASH_INJECT=1 --norc",
                     "YEN_BASH_RCFILE=/with space", "HISTFILE=/fixture/.bash_history"] {
            #expect(child(config).contains(item))
        }
    }

    @Test func rejectInvalidOrRepeatedSetup() throws {
        let base = input()
        #expect(throws: VTError.self) {
            try base.preparingShellChild(resources: resources, terminalProgramVersion: "2.0.7", surfaceID: 0)
        }
        #expect(throws: VTError.self) {
            try base.preparingShellChild(resources: resources, terminalProgramVersion: "2.0.7",
                                         surfaceID: 1, overrides: ["TERM": "invalid\0"])
        }
        let once = try base.preparingShellChild(resources: resources, terminalProgramVersion: "2.0.7", surfaceID: 1)
        #expect(throws: VTError.self) {
            try once.preparingShellChild(resources: resources, terminalProgramVersion: "2.0.7", surfaceID: 1)
        }
    }
}
