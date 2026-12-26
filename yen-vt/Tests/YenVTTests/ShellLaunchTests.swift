import Foundation
import Testing
@testable import YenVT

struct ShellLaunchTests {
    private func launch(_ command: String?, name: String? = "testuser", hush: Bool = false,
                        environment: [String: String] = [:], cwd: String? = nil) throws -> LaunchSpec {
        try LaunchSpec.local(command: .shell(command), loginName: name, hushLogin: hush,
                             environment: environment, workingDirectory: cwd)
    }

    @Test func loginPreservesShellSyntaxAndLogicalDirectory() throws {
        let command = #""/Test Shell/bin/fish" --init-command 'echo "$HOME"'"#
        let spec = try launch(command, hush: true, environment: ["PWD": "/old", "ONLY": "test"],
                              cwd: "/test/logical link")
        #expect(spec.executable == "/usr/bin/login")
        #expect(spec.arguments == ["-q", "-flp", "testuser", "/bin/bash", "--noprofile", "--norc",
                                   "-c", "exec -l " + command])
        #expect(spec.workingDirectory == "/test/logical link")
        #expect(spec.environment == ["PWD": "/test/logical link", "ONLY": "test"])
    }

    @Test func absentResolvedShellFallsBackToShWithoutReadingChildEnvironment() throws {
        let env = ["SHELL": "/ignored", "PWD": "/explicit"]
        let spec = try launch(nil, environment: env)
        #expect(spec.executable == "/usr/bin/login")
        #expect(spec.arguments == ["-flp", "testuser", "/bin/bash", "--noprofile", "--norc", "-c", "exec -l sh"])
        #expect(spec.environment == env)
        #expect(spec.workingDirectory == nil)
    }

    @Test func missingAccountUsesPosixShellAndPreservesArgumentBoundaries() throws {
        let command = #"/usr/bin/printf '<%s>\n' 'two words' "$ONLY" '$ONLY'"#
        let spec = try launch(command, name: nil, hush: true, environment: ["ONLY": "local"], cwd: Fixture.home)
        try #require(spec.executable == "/bin/sh")
        try #require(spec.arguments == ["-c", command])
        #expect(spec.environment == ["ONLY": "local", "PWD": Fixture.home])
        let pane = try Fixture.pane(spec)
        defer { pane.close() }
        try #require(pane.waitForExit(timeout: 10))
        try #require(pane.waitForOutputEnd(timeout: 10))
        #expect(pane.exitStatus?.code == 0)
        #expect(try pane.screenText().split(separator: "\n") == ["<two words>", "<local>", "<$ONLY>"])
    }

    @Test func loginPayloadStartsInteractiveShellInRequestedDirectory() throws {
        try checkShell("/bin/zsh -f", login: "[[ -o login ]]")
        try checkShell("/bin/bash --noprofile --norc", login: "shopt -q login_shell")
    }

    private func checkShell(_ command: String, login: String) throws {
        let cwd = Fixture.scratch.appendingPathComponent("local shell")
        try FileManager.default.createDirectory(at: cwd, withIntermediateDirectories: true)
        let env = Fixture.environment(["PS1": "READY> ", "PROMPT": "READY> ",
                                       "PROMPT_COMMAND": "printf 'READY> '", "EXPECTED": cwd.path])
        var spec = try launch(command, environment: env, cwd: cwd.path)
        // login resets HOME from the account. Exercise only its payload in the scratch home.
        try #require(spec.executable == "/usr/bin/login")
        try #require(spec.arguments == ["-flp", "testuser", "/bin/bash", "--noprofile", "--norc",
                                       "-c", "exec -l " + command])
        spec.executable = "/bin/bash"
        spec.arguments.removeFirst(3)
        let pane = try Fixture.pane(spec, cols: 180)
        defer { pane.close() }
        try #require(try waitUntil { try pane.screenText().contains("READY>") })
        let checks = #"[[ $- == *i* && -t 0 && -t 1 ]] || exit 42; [[ . -ef "$EXPECTED" && "$PWD" == "$EXPECTED" ]] || exit 43"#
        try pane.type(login + " || exit 41; " + checks + "; exit 23")
        try #require(pane.waitForExit(timeout: 10))
        try #require(pane.waitForOutputEnd(timeout: 10))
        #expect(pane.exitStatus?.code == 23, "\(command)")
    }

    @Test func directCommandsNeverPassThroughShellSyntax() throws {
        let raw = ["<%s>\n", "a b", "$HOME", "$(printf replaced)", "'literal'", ""]
        let input = LaunchSpec.LocalCommand.direct(executable: "/usr/bin/printf", arguments: raw)
        let viaLogin = try LaunchSpec.local(command: input, loginName: "testuser", hushLogin: true,
                                            environment: [:], workingDirectory: Fixture.home)
        #expect(viaLogin.executable == "/usr/bin/login")
        #expect(viaLogin.arguments == ["-q", "-flp", "testuser", "/usr/bin/printf"] + raw)
        let fallback = try LaunchSpec.local(command: input, loginName: nil, hushLogin: true,
                                            environment: [:], workingDirectory: Fixture.home)
        try #require(fallback.executable == "/usr/bin/printf")
        try #require(fallback.arguments == raw)
        #expect(fallback.environment == ["PWD": Fixture.home])
        let pane = try Fixture.pane(fallback)
        defer { pane.close() }
        try #require(pane.waitForExit(timeout: 10))
        try #require(pane.waitForOutputEnd(timeout: 10))
        #expect(pane.exitStatus?.code == 0)
        #expect(try pane.screenText().split(separator: "\n") == [
            "<a b>", "<$HOME>", "<$(printf replaced)>", "<'literal'>", "<>"
        ])
    }

    @Test func invalidDirectCommandNeverReachesLogin() {
        for program in ["", "/bin/sh\0tail"] {
            #expect(throws: VTError.self) {
                try LaunchSpec.local(command: .direct(executable: program, arguments: []), loginName: "testuser",
                                     hushLogin: false, environment: [:], workingDirectory: nil)
            }
        }
        #expect(throws: VTError.self) {
            try LaunchSpec.local(command: .direct(executable: "/usr/bin/printf", arguments: ["x\0y"]),
                                 loginName: "testuser", hushLogin: false, environment: [:], workingDirectory: nil)
        }
    }

    @Test func rejectsInvalidLaunchInputsBeforeSpawning() {
        for command in ["", "   ", "/bin/zsh\0 -f"] {
            #expect(throws: VTError.self) { try launch(command) }
        }
        for name in ["", "-q", "user\0suffix"] {
            #expect(throws: VTError.self) { try launch("sh", name: name) }
        }
        #expect(throws: VTError.self) { try launch("sh", cwd: "/test\0other") }
    }

    @Test func rejectMalformedInputBeforePWDOverride() {
        #expect(throws: VTError.self) {
            _ = try LaunchSpec.local(command: .direct(executable: "/bin/true", arguments: []),
                loginName: nil, hushLogin: false, environment: ["PWD": "bad\0test"], workingDirectory: Fixture.home)
        }
    }

    @Test func rejectLoginOptionPrefixByByte() {
        #expect(throws: VTError.self) {
            _ = try LaunchSpec.local(command: .shell(nil), loginName: "-\u{301}test", hushLogin: false,
                                     environment: [:], workingDirectory: nil)
        }
    }

    private func result(_ spec: LaunchSpec) throws -> String {
        let pane = try Fixture.pane(spec)
        defer { pane.close() }
        try #require(pane.waitForExit(timeout: 10))
        try #require(pane.waitForOutputEnd(timeout: 10))
        try #require(pane.exitStatus?.code == 0)
        return try pane.screenText().trimmingCharacters(in: .whitespacesAndNewlines)
    }

    @Test func slashByteSeparatesLiteralProgramName() throws {
        let name = "\u{301}bash"
        let folder = Fixture.scratch.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let path = folder.appendingPathComponent(name).path
        try FileManager.default.createSymbolicLink(atPath: path, withDestinationPath: "/bin/bash")
        let cmd = LaunchSpec.LocalCommand.direct(executable: "./" + name,
            arguments: ["--noprofile", "--norc", "-c", #"printf '<%s>' "$0""#])
        let launch = try LaunchSpec.local(command: cmd, loginName: nil, hushLogin: false,
                                          environment: Fixture.environment(), workingDirectory: folder.path)
        let actual = try result(launch)
        #expect(actual == "<" + name + ">")
    }

    @Test func bashPayloadKeepsExplicitIdentity() throws {
        let command = #"/bin/bash --noprofile --norc -c 'shopt -q login_shell && printf "%s:%s" "$0" "$TERM_PROGRAM"'"#
        var spec = try LaunchSpec.local(command: .shell(command), loginName: "testuser", hushLogin: false,
                                        environment: Fixture.environment(["TERM_PROGRAM": "stale"]), workingDirectory: Fixture.home)
        try #require(spec.arguments.prefix(3) == ["-flp", "testuser", "/bin/bash"])
        spec.executable = "/bin/bash"
        spec.arguments.removeFirst(3)
        let actual = try result(spec)
        #expect(actual == "-/bin/bash:yen")
    }
}
