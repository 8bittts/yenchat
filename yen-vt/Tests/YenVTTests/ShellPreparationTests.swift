import Testing
@testable import YenVT

struct ShellPreparationTests {
    private let root = "/Test App/Contents/Resources/yen"
    private let bin = "/Test App/Contents/Resources/bin"
    private let bash = "/opt/tools/bash"
    private var resources: ShellResources {
        ShellResources(directory: root, verified: [.zsh, .bash, .fish, .bin])
    }
    private func spec(_ exe: String, _ args: [String] = [], _ env: [String: String] = [:]) -> LaunchSpec {
        LaunchSpec(executable: exe, arguments: args, environment: env, workingDirectory: "/work")
    }

    @Test func bashShortOptionDetectionUsesBytes() throws {
        // A combining mark joins the preceding c into one Swift Character.
        let args = ["--norc", "-lc\u{301}", "literal"]
        let input = spec(bash, args, ["ENV": "prior"])
        let got = try input.preparingShell(resources: resources)
        #expect(got.arguments == args)
        #expect(got.environment["ENV"] == "prior")
        #expect(got.environment["YEN_BASH_INJECT"] == nil)
    }

    @Test func pathDeduplicationUsesExactBytes() throws {
        let bundle = ShellResources(directory: "/Caf\u{e9}/yen", verified: [.bin])
        let path = "/Cafe\u{301}/bin"
        let got = try spec("/bin/zsh", [], ["PATH": path]).preparingShell(resources: bundle)
        #expect(got.environment["PATH"] == path + ":/Caf\u{e9}/bin")
    }

    @Test func manualPathsAndEmptyInheritedValues() throws {
        let manual = ShellResources(directory: root, verified: [.bin])
        let inherited = ["PATH": "", "MANPATH": "", "ZDOTDIR": "", "ENV": "", "XDG_DATA_DIRS": ""]
        for exe in ["/bin/zsh", "/opt/bin/fish", bash] {
            let got = try spec(exe, ["-i"], inherited).preparingShell(resources: manual)
            #expect(got.arguments == ["-i"])
            #expect(got.environment == ["PATH": bin, "YEN_BIN_DIR": bin, "YEN_RESOURCES_DIR": root,
                "YEN_SHELL_FEATURES": "path,title", "XDG_DATA_DIRS": root + "/..",
                "MANPATH": ":" + root + "/../man", "ZDOTDIR": "", "ENV": ""])
        }
    }

    @Test func inheritedValuesAreSavedBeforeExplicitOverrides() throws {
        let zsh = try spec("/bin/zsh", [], ["ZDOTDIR": ""]).preparingShell(
            resources: resources, overrides: ["ZDOTDIR": "/final"])
        #expect(zsh.environment["YEN_ZSH_ZDOTDIR"] == "")
        #expect(zsh.environment["ZDOTDIR"] == "/final")
        let fish = try spec("/opt/bin/fish").preparingShell(resources: resources, overrides: ["XDG_DATA_DIRS": ""])
        #expect(fish.environment["XDG_DATA_DIRS"] == "")
        #expect(fish.environment["YEN_SHELL_INTEGRATION_XDG_DIR"] == root + "/shell-integration")
        let input = spec(bash, ["--rcfile", "-c", "--init-file", "last", "--noprofile", "--norc", "-i"],
                         ["ENV": "", "HISTFILE": ""])
        let got = try input.preparingShell(resources: resources, home: "/fixture", overrides: ["ENV": "explicit"])
        #expect(got.arguments == ["--posix", "-i"])
        #expect(got.environment["YEN_BASH_RCFILE"] == "last")
        #expect(got.environment["YEN_BASH_INJECT"] == "1 --noprofile --norc")
        #expect(got.environment["YEN_BASH_ENV"] == "")
        #expect(got.environment["ENV"] == "explicit")
        #expect(got.environment["HISTFILE"] == "")
        #expect(got.environment["YEN_BASH_UNEXPORT_HISTFILE"] == nil)
    }

    @Test func zshPreservesLiteralDirectoryAndArguments() throws {
        for old in [nil, "", "$HOME/.config/zsh"] as [String?] {
            var input = spec("/bin/zsh", ["-f", "-i"], ["PATH": "/x:/y"])
            input.environment["ZDOTDIR"] = old
            let got = try input.preparingShell(resources: resources)
            var expected = ["PATH": "/x:/y:" + bin, "YEN_BIN_DIR": bin, "YEN_RESOURCES_DIR": root,
                            "XDG_DATA_DIRS": "/usr/local/share:/usr/share:" + root + "/..",
                            "MANPATH": ":" + root + "/../man", "YEN_SHELL_FEATURES": "path,title",
                            "ZDOTDIR": root + "/shell-integration/zsh"]
            expected["YEN_ZSH_ZDOTDIR"] = old
            #expect(got.executable == "/bin/zsh")
            #expect(got.arguments == ["-f", "-i"])
            #expect(got.workingDirectory == "/work")
            #expect(got.environment == expected)
            #expect(throws: VTError.self) { try got.preparingShell(resources: resources) }
        }
    }

    @Test func fishUsesIntegrationRootAndMacDataPaths() throws {
        let prefix = root + "/shell-integration"
        for (initial, tail) in [(nil, "/usr/local/share:/usr/share:"), ("", ""), ("/data", "/data:")] as [(String?, String)] {
            var input = spec("/opt/bin/fish", ["-l"], ["MANPATH": "/man", "PATH": bin + ":/opt/bin"])
            input.environment["XDG_DATA_DIRS"] = initial
            let got = try input.preparingShell(resources: resources)
            #expect(got.environment["YEN_SHELL_INTEGRATION_XDG_DIR"] == prefix)
            #expect(got.environment["XDG_DATA_DIRS"] == prefix + ":" + tail + root + "/..")
            #expect(got.environment["MANPATH"] == "/man:" + root + "/../man")
            #expect(got.environment["PATH"] == bin + ":/opt/bin")
            #expect(got.arguments == ["-l"])
        }
    }

    @Test func bashTransfersOptionsAndUsesSuppliedHome() throws {
        for flag in ["--rcfile", "--init-file"] {
            let args = ["--norc", "--noprofile", flag, "/rc file", "-il", "--", "-c", "a b", "$literal"]
            let input = spec(bash, args, ["ENV": "old", "BASH_ENV": "untouched", "HOME": "/other"])
            let got = try input.preparingShell(resources: resources, home: "/fixture")
            #expect(got.arguments == ["--posix", "-il", "--", "-c", "a b", "$literal"])
            #expect(got.environment["YEN_BASH_INJECT"] == "1 --norc --noprofile")
            #expect(got.environment["YEN_BASH_RCFILE"] == "/rc file")
            #expect(got.environment["YEN_BASH_ENV"] == "old")
            #expect(got.environment["ENV"] == root + "/shell-integration/bash/yen.bash")
            #expect(got.environment["BASH_ENV"] == "untouched")
            #expect(got.environment["HISTFILE"] == "/fixture/.bash_history")
            #expect(got.environment["YEN_BASH_UNEXPORT_HISTFILE"] == "1")
            #expect(got.environment["PATH"] == bin)
        }
    }

    @Test func bashKeepsExplicitHistoryAndStopsAtSeparator() throws {
        for history in ["", "custom"] {
            let input = spec(bash, ["-", "--posix"], ["HISTFILE": history])
            let got = try input.preparingShell(resources: resources, home: "/fixture")
            #expect(got.arguments == ["--posix", "-", "--posix"])
            #expect(got.environment["YEN_BASH_INJECT"] == "1")
            #expect(got.environment["HISTFILE"] == history)
            #expect(got.environment["YEN_BASH_UNEXPORT_HISTFILE"] == nil)
        }
        let noHome = try spec(bash).preparingShell(resources: resources)
        #expect(noHome.environment["HISTFILE"] == nil)
    }

    @Test func noAutomaticInjectionForUnsupportedCommands() throws {
        for input in [spec("/bin/bash"), spec("/bin/sh", ["-c", "zsh"]), spec("fish"),
                      spec("/usr/bin/env", ["fish"]), spec("/bin/notzsh"), spec("/opt/../bin/bash"),
                      spec(bash, ["--posix"]), spec(bash, ["--norc", "-lc", "test"]), spec(bash, ["-c", "test"])] {
            let got = try input.preparingShell(resources: resources)
            #expect(got.arguments == input.arguments)
            #expect(got.environment["YEN_SHELL_FEATURES"] == "path,title")
            #expect(got.environment["ENV"] == nil && got.environment["ZDOTDIR"] == nil)
            #expect(got.environment["YEN_SHELL_INTEGRATION_XDG_DIR"] == nil)
            #expect(got.environment["YEN_BASH_INJECT"] == nil)
        }
    }

    @Test func resourcesMustBeKnownAndOverridesWin() throws {
        let empty = ShellResources(directory: root, verified: [])
        for exe in ["/bin/zsh", "/opt/bin/fish", bash] {
            let input = spec(exe, [], ["YEN_RESOURCES_DIR": "/ambient", "ENV": "old", "ZDOTDIR": "/dot"])
            let absent = try input.preparingShell(resources: nil)
            #expect(absent.environment == input.environment.merging(["YEN_SHELL_FEATURES": "path,title"]) { _, new in new })
            let got = try input.preparingShell(resources: empty)
            #expect(got.environment["ENV"] == "old" && got.environment["ZDOTDIR"] == "/dot")
            #expect(got.environment["YEN_SHELL_INTEGRATION_XDG_DIR"] == nil)
            #expect(got.environment["YEN_BIN_DIR"] == nil && got.environment["PATH"] == nil)
            #expect(got.arguments == [])
        }
        let overrides = ["ZDOTDIR": "/override", "PATH": "", "MANPATH": "/man", "YEN_SHELL_FEATURES": "title"]
        let got = try spec("/bin/zsh").preparingShell(resources: resources, overrides: overrides)
        for (key, value) in overrides { #expect(got.environment[key] == value) }
    }

    @Test func invalidInputsFailBeforeRewriting() {
        for root in ["relative", "/bundle:extra/yen", "/x/../yen", "/bad\0/yen"] {
            let invalid = ShellResources(directory: root, verified: [.zsh])
            #expect(throws: VTError.self) { try spec("/bin/zsh").preparingShell(resources: invalid) }
        }
        #expect(throws: VTError.self) { try spec(bash, ["--rcfile", "x\0"]).preparingShell(resources: resources) }
        #expect(throws: VTError.self) { try spec(bash).preparingShell(resources: resources, overrides: ["a=b": "bad"]) }
    }
}
