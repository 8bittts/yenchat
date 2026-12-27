import Foundation
import Testing
@testable import YenVT

struct BashShellIntegrationTests {
    private func run(_ arguments: [String], mode: ShellIntegration, alias: String? = nil,
                     interactive: Bool = false) throws -> [String] {
        let base = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let root = URL(fileURLWithPath: base).resolvingSymlinksInPath()
        try #require(base.hasPrefix("/") && root.path != "/")
        let home = root.appendingPathComponent(UUID().uuidString)
        let files = FileManager.default
        try files.createDirectory(at: home, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        var child: Pane?
        defer {
            if let child, child.close(grace: 0) == nil {
                Issue.record("Bash did not exit, keeping its scratch home")
            } else {
                do { try files.removeItem(at: home) }
                catch { Issue.record("Cannot remove the Bash scratch home") }
            }
        }
        let bash = URL(fileURLWithPath: "/bin/bash")
        let executable = alias.map { home.appendingPathComponent($0) } ?? bash
        if alias != nil { try files.createSymbolicLink(at: executable, withDestinationURL: bash) }
        let loader = home.appendingPathComponent("shell-integration/bash")
        try files.createDirectory(at: loader, withIntermediateDirectories: true)
        try Data("builtin exit 91\n".utf8).write(to: loader.appendingPathComponent("yen.bash"),
                                               options: .withoutOverwriting)
        let script = #"""
        [[ -t 0 && -t 1 && -t 2 && "$HOME" -ef . ]] || builtin exit 31
        [[ $- \#(interactive ? "==" : "!=") *i* ]] || builtin exit 36
        if builtin shopt -q login_shell; then builtin exit 32; fi
        if [[ -o posix ]]; then
            [[ $ENV == "$HOME/shell-integration/bash/yen.bash" && $YEN_BASH_ENV == prior ]] || builtin exit 33
            [[ $HISTFILE == "$HOME/.bash_history" && $YEN_BASH_UNEXPORT_HISTFILE == 1 ]] || builtin exit 34
            builtin printf 'posix <%s> <%s>\n' "$YEN_BASH_INJECT" "$YEN_BASH_RCFILE"
        else
            [[ $ENV == prior && -z ${YEN_BASH_INJECT+x} && -z ${YEN_BASH_RCFILE+x} ]] || builtin exit 35
            builtin printf 'ordinary\n'
        fi
        builtin printf '<%s>\n' "$@"
        builtin exit 23
        """#
        try Data(script.utf8).write(to: home.appendingPathComponent("args.bash"), options: .withoutOverwriting)
        let env = ["HOME": home.path, "PATH": home.path, "LC_ALL": "C", "ENV": "prior",
                   "BASH_SILENCE_DEPRECATION_WARNING": "1", "INPUTRC": "/dev/null"]
        let input = LaunchSpec(executable: executable.path, arguments: arguments, environment: env,
                               workingDirectory: home.path)
        let resources = ShellResources(directory: home.path, verified: [.bash])
        let config = try PaneConfiguration(launch: input, identity: Fixture.identity)
            .preparingShellChild(resources: resources, integration: mode, terminalProgramVersion: "2.0.0",
                                 surfaceID: 1, home: home.path)
        try #require(config.launch.executable == input.executable)
        try #require(config.launch.environment["BASH_ENV"] == nil)
        let pane = try Pane(configuration: config, sink: EventRecorder().sink)
        child = pane
        try #require(pane.waitForExit(timeout: 5))
        try #require(pane.waitForOutputEnd(timeout: 5))
        try #require(pane.exitStatus?.code == 23)
        return try pane.screenText().split(separator: "\n").map(String.init)
    }

    @Test func bashForceBypassesAppleDetectionAndNoneSuppressesEligibleInjection() throws {
        let args = ["--noprofile", "--norc", "--", "./args.bash", "one"]
        let ordinary = ["ordinary", "<one>"]
        let prepared = ["posix <1 --noprofile --norc> <>", "<one>"]
        #expect(try run(args, mode: .detect) == ordinary)
        #expect(try run(args, mode: .bash) == prepared)
        #expect(try run(args, mode: .detect, alias: "bash") == prepared)
        #expect(try run(args, mode: .none, alias: "bash") == ordinary)
        #expect(try run(args, mode: .bash, alias: "shell") == prepared)
    }

    @Test func forcedInteractiveAppleBashKeepsPosixStateWithoutSourcingENV() throws {
        let args = ["--noprofile", "--norc", "--init-file", "rc name", "--noediting", "-i", "--", "./args.bash", "-c"]
        let result = try run(args, mode: .bash, interactive: true)
        #expect(result == ["posix <1 --noprofile --norc> <rc name>", "<-c>"])
    }

    @Test func bashIntegrationScansPastScriptOnlyUntilSeparator() throws {
        let options = ["--noprofile", "--rcfile", "-c", "--init-file", "two words"]
        let literal = ["--norc", "--noprofile", "--rcfile", "a b", "--init-file", "--posix", "-ic", "-c", "$HOME", ""]
        let output = literal.map { "<" + $0 + ">" }
        let before = options + ["./args.bash", "--norc", "--"] + literal
        let observed = try run(before, mode: .detect, alias: "bash")
        #expect(observed == ["posix <1 --noprofile --norc> <two words>", "<-->"] + output)
        for separator in ["--", "-"] {
            let after = options + [separator, "./args.bash"] + literal
            let result = try run(after, mode: .detect, alias: "bash")
            #expect(result == ["posix <1 --noprofile> <two words>"] + output)
        }
        let operand = ["./args.bash", "--norc", "--noprofile", "--rcfile", "--", "--init-file", "rc file", "literal"]
        let unseparated = try run(operand, mode: .bash)
        #expect(unseparated == ["posix <1 --norc --noprofile> <rc file>", "<literal>"])
    }

    @Test func bashCommandOrPosixScriptArgumentBeforeSeparatorCancelsAllRewriting() throws {
        for flag in ["-c", "-ic", "--posix"] {
            let args = ["--noprofile", "./args.bash", "--norc", flag, "--", "--init-file"]
            let expected = ["ordinary", "<--norc>", "<" + flag + ">", "<-->", "<--init-file>"]
            #expect(try run(args, mode: .bash) == expected)
            #expect(try run(args, mode: .detect, alias: "bash") == expected)
        }
    }

    @Test func bashExecutableUsesOnlyTheSelectedVerifiedShellLoader() throws {
        let root = Fixture.scratch.path
        let input = LaunchSpec(executable: "/bin/bash", arguments: ["-i"], environment: ["ZDOTDIR": root],
                               workingDirectory: root)
        let config = PaneConfiguration(launch: input, identity: Fixture.identity)
        func select(_ mode: ShellIntegration, _ verified: Set<ShellResources.Component>) throws -> LaunchSpec {
            let resources = ShellResources(directory: root, verified: verified)
            return try config.preparingShellChild(resources: resources, integration: mode,
                                                  terminalProgramVersion: "2.0.0", surfaceID: 1).launch
        }
        let all: Set<ShellResources.Component> = [.bash, .zsh, .fish]
        let zsh = try select(.zsh, all)
        #expect(zsh.environment["ZDOTDIR"] == root + "/shell-integration/zsh")
        #expect(zsh.environment["YEN_ZSH_ZDOTDIR"] == root)
        let fish = try select(.fish, all)
        #expect(fish.environment["YEN_SHELL_INTEGRATION_XDG_DIR"] == root + "/shell-integration")
        for mode in [ShellIntegration.bash, .fish, .zsh] {
            let missing = try select(mode, [])
            #expect(missing == (try select(.none, all)))
            #expect(missing.environment["YEN_SHELL_FEATURES"] == "path,title")
        }
        for result in [fish, zsh] {
            #expect(result.arguments == input.arguments)
            #expect(result.executable == input.executable)
            #expect(result.environment["YEN_BASH_INJECT"] == nil)
        }
    }
}
