import Testing
@testable import YenVT

struct ShellPreparationBoundaryTests {
    private let resources = ShellResources(directory: "/fixture/yen", verified: [.fish, .bash])

    private func input(_ name: String = "fish", _ args: [String] = [], cwd: String? = nil) -> LaunchSpec {
        LaunchSpec(executable: "/fixture/bin/" + name, arguments: args,
                   environment: ["PWD": "/old"], workingDirectory: cwd)
    }

    private func prepare(_ spec: LaunchSpec, _ overrides: [String: String] = [:]) throws -> LaunchSpec {
        let config = PaneConfiguration(launch: spec, identity: .yen(version: "2.0.7"))
        return try config.preparingShellChild(resources: resources, terminalProgramVersion: "2.0.7",
                                              surfaceID: 1, overrides: overrides).launch
    }

    @Test func setupCannotBeRepeatedThroughAnAlternateEntry() throws {
        let verified = ShellResources(directory: "/fixture/yen", verified: [.zsh])
        var initial = input("zsh", ["-i"])
        initial.environment["ZDOTDIR"] = "/settings"
        for overrides in [[:], ["TERM": "custom"]] as [[String: String]] {
            let simple = try initial.preparingShell(resources: verified, overrides: overrides)
            let pane = PaneConfiguration(launch: initial, identity: .yen(version: "2.0.7"))
            let complete = try pane.preparingShellChild(resources: verified, terminalProgramVersion: "2.0.7",
                                                         surfaceID: 10, overrides: overrides)
            for first in [simple, complete.launch] {
                #expect(first.environment["YEN_ZSH_ZDOTDIR"] == "/settings")
                #expect(throws: VTError.self) { try first.preparingShell(resources: verified) }
                #expect(throws: VTError.self) { try prepare(first) }
                let term = "TERM=" + (overrides["TERM"] ?? "xterm-yen")
                #expect(first.resolvedEnvironment(term: "xterm-yen").contains(term))
            }
        }
    }

    @Test func localLoginKeepsPreparedShellAndOverridePrecedence() throws {
        let words = ["-i", "two words", "", "$x", "*", "'"]
        let child = try prepare(input("fish", words, cwd: "/logical"), ["TERM": "child"])
        for login in [nil, "fixture"] as [String?] {
            for quiet in [true, false] {
                let wrapped = try child.wrappingLocalLogin(loginName: login, hushLogin: quiet)
                let prefix = login.map { (quiet ? ["-q"] : []) + ["-flp", $0, child.executable] } ?? []
                #expect(wrapped.executable == (login == nil ? "/fixture/bin/fish" : "/usr/bin/login"))
                #expect(wrapped.arguments == prefix + words)
                #expect(wrapped.workingDirectory == "/logical")
                #expect(wrapped.environment == child.environment)
                #expect(wrapped.resolvedEnvironment(term: "xterm-yen").contains("TERM=child"))
                #expect(throws: VTError.self) { try prepare(wrapped) }
            }
        }
    }

    @Test func reconstructedPaneRejectsPreparedChild() throws {
        for settings in [[:], ["TERM": "custom"]] as [[String: String]] {
            let once = try prepare(input(), settings)
            let paths = "/fixture/yen/shell-integration:/usr/local/share:/usr/share:/fixture/yen/.."
            try #require(once.environment["XDG_DATA_DIRS"] == paths)
            let term = "TERM=" + (settings["TERM"] ?? "xterm-yen")
            try #require(once.resolvedEnvironment(term: "xterm-yen").contains(term))
            do {
                let twice = try prepare(once)
                Issue.record("Reconstructed pane accepted a second shell setup")
                #expect(twice.environment["XDG_DATA_DIRS"] == paths)
                #expect(twice.resolvedEnvironment(term: "xterm-yen").contains(term))
            } catch is VTError {}
        }
    }

    @Test func pwdFollowsWorkingDirectoryOnlyWhenPresent() throws {
        #expect(try prepare(input()).environment["PWD"] == "/old")
        #expect(try prepare(input(), ["PWD": "/new"]).environment["PWD"] == "/new")
        #expect(try prepare(input(cwd: "/logical"), ["PWD": "/new"]).environment["PWD"] == "/logical")
    }

    @Test func malformedOverridesFailBeforeReplacement() {
        for invalid in [["PWD": "/bad\0"], ["": "value"], ["a=b": "value"], ["bad\0": "value"]] {
            #expect(throws: VTError.self) { try prepare(input(cwd: "/logical"), invalid) }
        }
    }

    @Test func bashInjectionCapacityAndMissingOperand() throws {
        let four = Array(repeating: "--norc", count: 4)
        let exact = ["--noprofile", "--noprofile", "--norc"]
        for flags in [four, exact] {
            let result = try prepare(input("bash", flags))
            #expect(result.environment["YEN_BASH_INJECT"] == "1 " + flags.joined(separator: " "))
            #expect(result.arguments == ["--posix"])
        }
        #expect(throws: VTError.self) { try prepare(input("bash", four + ["--norc"])) }
        let missing = try prepare(input("bash", ["--init-file"]))
        #expect(missing.arguments == ["--posix"])
        #expect(missing.environment["YEN_BASH_RCFILE"] == nil)
    }
}
