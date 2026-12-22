import Foundation
import Testing
@testable import YEN

struct RemoteSessionsTests {
    private let first = UUID(uuidString: "6F1D2C3B-0A4E-4F5A-9B8C-1D2E3F4A5B6C")!
    private let second = UUID(uuidString: "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE")!

    @Test func parsesVersionOnePorcelain() throws {
        let text = [
            "yen-sessions\t1",
            "\(first.uuidString)\tdetached\t1795380150\t/Users/dev/project",
            "\(second.uuidString.lowercased())\tattached\t-\t-\tfield-from-a-later-version",
            "",
        ].joined(separator: "\n")
        let parsed = try #require(RemoteSessions.parsePorcelain(text))
        #expect(parsed.dropped == 0)
        #expect(parsed.sessions == [
            RemoteSession(id: first, state: .detached, started: Date(timeIntervalSince1970: 1_795_380_150), directory: "/Users/dev/project"),
            RemoteSession(id: second, state: .attached, started: nil, directory: nil),
        ])
    }

    @Test func dropsRowsThatDoNotParse() throws {
        let rows = [
            "not-a-uuid\tdetached\t1\t/x",
            "\(first.uuidString)\trunning\t1\t/x",
            "\(first.uuidString)\tdetached\tsoon\t/x",
            "\(first.uuidString)\tdetached\t1",
            "\(first.uuidString)\tdetached\t1\t",
            "\(first.uuidString)x\tdetached\t1\t/x",
            "\(second.uuidString)\tunreachable\t-\t/Users/dev/\u{1B}]0;pwned\u{07}\u{2028}x",
        ]
        let parsed = try #require(RemoteSessions.parsePorcelain((["yen-sessions\t1"] + rows).joined(separator: "\n")))
        #expect(parsed.dropped == 6)
        #expect(parsed.sessions == [RemoteSession(id: second, state: .unreachable, started: nil, directory: "/Users/dev/?]0;pwned??x")])
    }

    @Test func refusesOutputWithoutTheVersionOneHeader() {
        #expect(RemoteSessions.parsePorcelain("") == nil)
        #expect(RemoteSessions.parsePorcelain("yen-sessions\t2\n") == nil)
        #expect(RemoteSessions.parsePorcelain("ID  STATE  STARTED  DIRECTORY\n") == nil)
        #expect(RemoteSessions.parsePorcelain("\(first.uuidString)\tdetached\t1\t/x\n") == nil)
    }

    @Test func mapsCLIExitCodesToStates() {
        let rows = Data("yen-sessions\t1\n\(first.uuidString)\tdetached\t-\t/x\n".utf8)
        let session = RemoteSession(id: first, state: .detached, started: nil, directory: "/x")
        func result(_ status: Int32?, _ stdout: Data = Data(), timedOut: Bool = false) -> RemoteSessionList {
            RemoteSessions.listResult(status: status, stdout: stdout, timedOut: timedOut)
        }
        #expect(result(0, rows) == .sessions([session], complete: true))
        #expect(result(1, rows) == .sessions([session], complete: false))
        #expect(result(0, Data("yen-sessions\t1\n".utf8)) == .sessions([], complete: true))
        #expect(result(10) == .unreachable)
        #expect(result(11) == .firstConnectionNeeded)
        #expect(result(16) == .keySignInNeeded)
        #expect(result(17) == .tailscaleCheckNeeded)
        #expect(result(12) == .yenNotInstalled)
        #expect(result(13) == .yenTooOld)
        #expect(result(15) == .hostKeyChanged)
        #expect(result(nil, timedOut: true) == .unreachable)
        // A CLI that cannot start is a failure of this Mac, not an unreachable peer.
        #expect(result(nil) == .failed)
        #expect(result(2) == .failed)
        #expect(result(0, Data("garbage".utf8)) == .failed)
    }

    @Test(arguments: [
        "mini", "mini.example-tailnet.ts.net", "dev@mini", "dev.name@mini-2", "100.64.0.1", "fd7a:115c:a1e0::1",
        "fd7a:115c:a1e0:0:0:0:0:1",
    ])
    func acceptsTargets(_ target: String) {
        #expect(RemoteSessions.isValidTarget(target))
        #expect(RemoteSessions.listArguments(host: target) == ["sessions", "list", "--host", target, "--porcelain"])
    }

    @Test(arguments: [
        "", "-oProxyCommand=sh", "mini -oProxyCommand=sh", "mini;id", "$(id)", "`id`", "mini\nother", "mini\r\n",
        "user@-oProxyCommand=sh", "-user@mini", "@mini", "mini.", "mini..ts.net", "mini_host",
        String(repeating: "a", count: 254), "fd7a:115c:a1e0::1;id",
        "ünicode", "mini\u{0301}", "\u{FF4D}\u{FF49}\u{FF4E}\u{FF49}", "mini\u{202E}txt", "d\u{E9}v@mini",
    ])
    func refusesTargets(_ target: String) {
        #expect(!RemoteSessions.isValidTarget(target))
        #expect(RemoteSessions.listArguments(host: target) == nil)
        #expect(RemoteSessions.attachArguments(host: target, id: first) == nil)
    }

    @Test func attachQuotingKeepsTheBundledCLIPathOneWord() {
        let path = "/Applications/YEN's copy.app/Contents/Resources/bin/yen"
        #expect(RemoteSessions.shellQuoted(path) == "'/Applications/YEN'\\''s copy.app/Contents/Resources/bin/yen'")
    }

    /// The listing runs the CLI it is given and reads its porcelain.
    @Test func listsThroughTheCLI() async throws {
        let result = try await RemoteContractFixtures.withScript("""
        [[ "$*" == "sessions list --host mini --porcelain" && -z "${ZMX_SESSION:-}" ]] || exit 99
        printf 'yen-sessions\\t1\\n\(first.uuidString)\\tdetached\\t-\\t/Users/dev\\n'
        """) {
            await RemoteSessions.list(
                host: "mini", cliPath: $0, environment: ["ZMX_SESSION": second.uuidString, "PATH": "/usr/bin:/bin"]
            )
        }
        #expect(result == .sessions([RemoteSession(id: first, state: .detached, started: nil, directory: "/Users/dev")], complete: true))
    }

    @Test func aListingPastItsDeadlineIsUnreachable() async throws {
        // It answers in the end, so a deadline that does not count shows its answer.
        let result = try await RemoteContractFixtures.withScript(#"sleep 4; printf 'yen-sessions\t1\n'"#) {
            await RemoteSessions.list(host: "mini", cliPath: $0, environment: ["PATH": "/usr/bin:/bin"], timeout: .milliseconds(300))
        }
        #expect(result == .unreachable)
    }

    @Test func noBundledCLIFails() async {
        #expect(await RemoteSessions.list(host: "mini", cliPath: nil) == .failed)
        #expect(RemoteSessions.cliPath(resourcePath: "/nonexistent") == nil)
    }
}
