import Darwin
import Foundation
import Testing
@testable import YenVT

struct StockBashPreparationTests {
    @Test func appleBashKeepsScriptArgumentsAndSkipsInjection() throws {
        let root = Fixture.scratch.resolvingSymlinksInPath()
        let base = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let approved = URL(fileURLWithPath: base).resolvingSymlinksInPath()
        try #require(base.hasPrefix("/") && approved.path != "/")
        try #require(root.deletingLastPathComponent().path == approved.path)
        let home = root.appendingPathComponent(UUID().uuidString)
        guard mkdir(home.path, 0o700) == 0 else { throw VTError.host("Cannot create test home") }
        var owned: Pane?
        defer {
            if let owned, owned.close(grace: 0) == nil {
                Issue.record("Unconfirmed child reap, keeping fixture")
            } else {
                do { try FileManager.default.removeItem(at: home) }
                catch { Issue.record("Cannot remove test home") }
            }
        }

        let tools = home.appendingPathComponent("empty")
        let bundle = home.appendingPathComponent("Test Bundle/yen")
        let loader = bundle.appendingPathComponent("shell-integration/bash")
        try FileManager.default.createDirectory(at: tools, withIntermediateDirectories: false)
        try FileManager.default.createDirectory(at: loader, withIntermediateDirectories: true)
        try Data("builtin exit 90\n".utf8).write(to: loader.appendingPathComponent("yen.bash"),
                                                options: .withoutOverwriting)
        let script = #"""
        [[ -t 0 && -t 1 && -t 2 && $- != *i* ]] || builtin exit 31
        [[ ${BASH_VERSINFO[0]} == 3 && ${BASH_VERSINFO[1]} == 2 ]] || builtin exit 32
        if builtin shopt -q login_shell || [[ -o posix ]]; then builtin exit 33; fi
        [[ $# == 4 && $1 == 'two words' && $2 == '$HOME' && $3 == '*' && $4 == '' ]] || builtin exit 34
        [[ $HOME == "$PWD" && "$HOME" -ef . && $PATH == "$HOME/empty" ]] || builtin exit 35
        [[ $TERM == fixture && $TERM_PROGRAM == yen && $COLORTERM == truecolor ]] || builtin exit 36
        [[ $TERM_PROGRAM_VERSION == 2.0.7 && $YEN_SURFACE_ID == 0x00000000000000ab ]] || builtin exit 37
        [[ $YEN_RESOURCES_DIR == "$HOME/Test Bundle/yen" && $YEN_SHELL_FEATURES == path,title ]] || builtin exit 38
        [[ -z ${ENV+x} && -z ${BASH_ENV+x} && -z ${YEN_BASH_INJECT+x} && -z ${YEN_VERSION+x} ]] || builtin exit 39
        [[ -z ${YEN_VT_SCRATCH+x} && -z ${YEN_VT_EVIDENCE+x} ]] || builtin exit 40
        builtin printf 'STOCK-OK %d\n' "$$"
        builtin exit 23
        """#
        try Data(script.utf8).write(to: home.appendingPathComponent("probe.bash"), options: .withoutOverwriting)

        // A -c command would also bypass injection on eligible Bash builds.
        let args = ["--noprofile", "--norc", "--", "./probe.bash", "two words", "$HOME", "*", ""]
        let env = ["HOME": home.path, "PATH": tools.path, "LC_ALL": "C", "TERM_PROGRAM": "stale"]
        let input = LaunchSpec(executable: "/bin/bash", arguments: args, environment: env, workingDirectory: home.path)
        let resources = ShellResources(directory: bundle.path, verified: [.bash])
        var eligible = input
        eligible.executable = "/fixture/bin/bash"
        let control = try eligible.preparingShell(resources: resources)
        try #require(control.arguments == ["--posix"] + Array(args.dropFirst(2)))
        try #require(control.environment["ENV"] == loader.appendingPathComponent("yen.bash").path)
        try #require(control.environment["YEN_BASH_INJECT"] == "1 --noprofile --norc")

        let config = try PaneConfiguration(launch: input, identity: .yen(version: "2.0.7"))
            .preparingShellChild(resources: resources,
                                 terminalProgramVersion: "2.0.7", surfaceID: 0xab, home: home.path,
                                 overrides: ["TERM": "fixture"])
        let spec = config.launch
        let allowed = Set(["HOME", "PATH", "LC_ALL", "TERM", "TERM_PROGRAM", "COLORTERM", "TERMINFO",
                           "TERM_PROGRAM_VERSION", "YEN_SURFACE_ID", "YEN_RESOURCES_DIR", "YEN_SHELL_FEATURES",
                           "XDG_DATA_DIRS", "MANPATH", "PWD"])
        let entries = spec.resolvedEnvironment(term: config.identity.terminfoName)
        guard spec.executable == "/bin/bash", spec.arguments == args, spec.workingDirectory == home.path,
              entries.allSatisfy({ allowed.contains(String($0.prefix { $0 != "=" })) }),
              entries.contains("HOME=" + home.path), entries.contains("PWD=" + home.path),
              entries.contains("PATH=" + tools.path), entries.contains("LC_ALL=C") else {
            throw VTError.host("Unexpected Bash startup inputs")
        }
        let pane = try Pane(configuration: config, sink: EventRecorder().sink)
        owned = pane
        try #require(pane.waitForExit(timeout: 5))
        try #require(pane.waitForOutputEnd(timeout: 5))
        try #require(pane.exitStatus?.code == 23)
        let text = try pane.screenText().trimmingCharacters(in: .whitespacesAndNewlines)
        #expect(text == "STOCK-OK \(pane.childPID)")
    }
}
