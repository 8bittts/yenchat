import Foundation
import os
import Testing
@testable import YEN

/// Claude's limits come from Claude Code's own usage cache, and the token menu asks Claude Code to
/// refresh that cache while Claude Plan Limits is on.
@Suite(.serialized)
struct TokenClaudeLimitsTests {
    private func home() throws -> URL {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent("claude-limits-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        return home
    }

    /// Claude Code's usage cache as it writes it: a plan-wide row and a Fable row.
    private func writeUsageCache(_ home: URL, fetched: Date, reset: Date, fable: Double = 4, cacheAccount: String = "account") throws {
        func row(_ kind: String, _ percent: Double, _ scope: Any) -> [String: Any] {
            ["kind": kind, "group": "weekly", "percent": percent, "resets_at": reset.ISO8601Format(), "scope": scope]
        }
        let root: [String: Any] = [
            "oauthAccount": ["accountUuid": "account"],
            "cachedUsageUtilization": [
                "fetchedAtMs": fetched.timeIntervalSince1970 * 1000, "accountUuid": cacheAccount,
                "utilization": ["limits": [row("weekly_all", 7, NSNull()),
                                           row("weekly_scoped", fable, ["model": ["display_name": "Fable"]])]]
            ]
        ]
        try JSONSerialization.data(withJSONObject: root).write(to: home.appendingPathComponent(".claude.json"))
    }

    /// A stand-in for the Claude Code CLI at the native installer's path.
    private func installCLI(_ home: URL, script: String = "#!/bin/sh\nexit 0\n") throws -> String {
        let url = home.appendingPathComponent(".local/bin/claude")
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try script.write(to: url, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: url.path)
        return url.path
    }

    @Test func theCacheGivesThePlanWeekAndTheModelWeekUntilTheyReset() throws {
        let home = try home()
        defer { try? FileManager.default.removeItem(at: home) }
        let now = Date(timeIntervalSince1970: 1_800_000_000), reset = now.addingTimeInterval(60)
        try writeUsageCache(home, fetched: now.addingTimeInterval(-3_600), reset: reset, fable: 100)
        let meters = try #require(TokenLocalPlans.claude(home: home)).meters
        let shown = TokenTool.claude.menuMeters(meters, at: now)
        #expect(shown.map(\.label) == ["Weekly", "Fable weekly"])
        #expect(shown.map(\.percent) == [7, 100])
        #expect(TokenTool.claude.menuMeters(meters, at: reset).isEmpty)
    }

    @Test func aUsageFetchIsDueOnceTheLastRunAndTheCacheAreOld() throws {
        let home = try home()
        defer { try? FileManager.default.removeItem(at: home) }
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let week = now.addingTimeInterval(5 * 86_400)
        func due(lastRun: Date? = nil, minimum: TimeInterval = TokenClaudeUsage.interval) -> Bool {
            TokenClaudeUsage.isDue(home: home, now: now, lastRun: lastRun, minimum: minimum)
        }
        // Claude Code has fetched no usage on this Mac yet, so there is no reading to wait for.
        #expect(due())
        try writeUsageCache(home, fetched: now.addingTimeInterval(-11 * 86_400), reset: week)
        #expect(due())
        // A run YEN started inside the interval is not repeated, whatever it achieved.
        #expect(!due(lastRun: now.addingTimeInterval(-899)))
        #expect(due(lastRun: now.addingTimeInterval(-900)))
        // Claude Code fetched by itself a minute ago; only Refresh asks again that soon.
        try writeUsageCache(home, fetched: now.addingTimeInterval(-60), reset: week)
        #expect(!due())
        #expect(due(minimum: TokenClaudeUsage.manualInterval))
        #expect(!due(lastRun: now.addingTimeInterval(-30), minimum: TokenClaudeUsage.manualInterval))
        // A cache stamped for another account says nothing about this one.
        try writeUsageCache(home, fetched: now.addingTimeInterval(-60), reset: week, cacheAccount: "other")
        #expect(TokenLocalPlans.claude(home: home) == nil)
        #expect(due())
    }

    @Test func theFetchFindsTheInstalledCLIAndReportsWhatHappened() async throws {
        let home = try home()
        defer { try? FileManager.default.removeItem(at: home) }
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let runs = OSAllocatedUnfairLock(initialState: [String]())
        func refresh(_ succeeds: Bool, lastRun: Date? = nil, environment: [String: String] = [:]) async -> TokenClaudeUsage.Outcome {
            await TokenClaudeUsage.refresh(home: home, now: now, lastRun: lastRun, environment: environment) { executable, _ in
                runs.withLock { $0.append(executable) }
                return succeeds
            }
        }
        // The last run is recent: nothing is looked up and nothing runs.
        #expect(await refresh(true, lastRun: now) == .notDue)
        #expect(await refresh(true) == .unavailable)
        #expect(runs.withLock { $0 }.isEmpty)
        let cli = try installCLI(home)
        #expect(TokenClaudeUsage.executable(home: home, environment: [:]) == cli)
        #expect(await refresh(true) == .fetched)
        #expect(await refresh(false) == .failed)
        #expect(runs.withLock { $0 } == [cli, cli])
        // The override names the only CLI to use; a missing one is not replaced by the installed one.
        let override = [TokenClaudeUsage.binaryEnvironmentKey: home.appendingPathComponent("missing").path]
        #expect(await refresh(true, environment: override) == .unavailable)
    }

    @Test func theRunSendsOneUsageRequestAndNoPromptFromYENsOwnFolder() async throws {
        let home = try home()
        defer { try? FileManager.default.removeItem(at: home) }
        // YEN's state folder does not exist yet, and the run must not fail for that.
        let log = home.appendingPathComponent("run.txt"), received = home.appendingPathComponent("stdin.txt")
        // A stand-in that records what it was given, then answers as Claude Code does.
        func cli(answer: String, status: Int = 0) throws -> String {
            try installCLI(home, script: """
                #!/bin/sh
                { pwd -P; for word in "$@"; do printf '%s\\n' "$word"; done; } > '\(log.path)'
                cat > '\(received.path)'
                printf '%s\\n' '\(answer)'
                exit \(status)
                """)
        }
        let success = #"{"type":"control_response","response":{"subtype":"success","request_id":"yen-usage","response":{"rate_limits":null}}}"#
        #expect(await TokenClaudeUsage.run(try cli(answer: success), home))
        let lines = try String(contentsOf: log, encoding: .utf8).split(separator: "\n").map(String.init)
        #expect(lines.first?.hasSuffix(home.lastPathComponent + "/.local/state/yen") == true,
                "The run starts in YEN's state folder, not in a project")
        #expect(Array(lines.dropFirst()) == TokenClaudeUsage.arguments)
        // The whole input is one control request. No argument and no input line is a prompt, so no
        // version of Claude Code can answer the run with a model request.
        #expect(try String(contentsOf: received, encoding: .utf8) == TokenClaudeUsage.request)
        let request = try #require(try JSONSerialization.jsonObject(with: Data(TokenClaudeUsage.request.utf8)) as? [String: Any])
        #expect(request["type"] as? String == "control_request")
        #expect((request["request"] as? [String: Any])?["subtype"] as? String == "get_usage")
        #expect((request["request"] as? [String: Any])?["skip_behaviors"] as? Bool == true)
        let flags = TokenClaudeUsage.arguments.filter { $0.hasPrefix("-") }
        #expect(flags == ["-p", "--input-format", "--output-format", "--verbose", "--no-session-persistence", "--settings",
                          "--strict-mcp-config", "--mcp-config"])
        #expect(TokenClaudeUsage.arguments.filter { !$0.hasPrefix("-") }
                == ["stream-json", "stream-json", #"{"disableAllHooks":true}"#, #"{"mcpServers":{}}"#])

        // A Claude Code that does not know the request answers with an error and still exits 0.
        let unsupported = #"{"type":"control_response","response":{"subtype":"error","request_id":"yen-usage","error":"Unsupported control request subtype: get_usage"}}"#
        #expect(await !TokenClaudeUsage.run(try cli(answer: unsupported), home))
        // So does one that prints nothing, an answer to another request, or a failing CLI.
        #expect(await !TokenClaudeUsage.run(try cli(answer: ""), home))
        let other = #"{"type":"control_response","response":{"subtype":"success","request_id":"another"}}"#
        #expect(await !TokenClaudeUsage.run(try cli(answer: other), home))
        #expect(await !TokenClaudeUsage.run(try cli(answer: success, status: 3), home))
        #expect(TokenClaudeUsage.answered(Data(("{\"type\":\"system\"}\n" + success + "\n").utf8)))
    }

    /// The report this guards: Claude Code's cache was eleven days old, its Fable row had reset,
    /// and the menu showed the plan-wide week alone until someone ran `/usage` by hand.
    @MainActor @Test func theMenuShowsTheModelBarAfterItAsksClaudeCodeForUsage() async throws {
        let home = try home()
        defer { try? FileManager.default.removeItem(at: home) }
        let now = Date()
        let week = now.addingTimeInterval(5 * 86_400)
        try writeUsageCache(home, fetched: now.addingTimeInterval(-11 * 86_400), reset: now.addingTimeInterval(-8 * 86_400), fable: 100)
        _ = try installCLI(home)

        let runs = OSAllocatedUnfairLock(initialState: 0)
        let cache: @Sendable () -> Void = { [self] in try? self.writeUsageCache(home, fetched: Date(), reset: week) }
        let menu = TokenUsageMenu(index: TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache")),
                                  fetchUsage: { _, _ in
            // What Claude Code does on a fetch: it rewrites its cache with the current windows.
            runs.withLock { $0 += 1 }
            cache()
            return true
        }, claudeLimitsOn: { true })
        defer { menu.stop() }
        func claudeRow() -> [String] { TokenTool.claude.menuMeters(menu.plans[.claude] ?? [], at: Date()).map(\.menuLabel) }
        for _ in 0..<500 where claudeRow().count < 2 { try await Task.sleep(for: .milliseconds(10)) }
        #expect(claudeRow() == ["Weekly", "Fable weekly"])
        // A read of the local records that began before the fetch must not take the bar away again.
        try await Task.sleep(for: .milliseconds(300))
        #expect(claudeRow() == ["Weekly", "Fable weekly"])
        #expect(menu.plans[.claude]?.first { $0.label == "Fable weekly" }?.percent == 4)
        #expect(runs.withLock { $0 } == 1)
    }

    /// Off means no process: a usage request that is still running ends with the menu.
    @MainActor @Test func turningTheMenuOffEndsARunningUsageRequest() async throws {
        let home = try home()
        defer { try? FileManager.default.removeItem(at: home) }
        let pidFile = home.appendingPathComponent("pid.txt")
        _ = try installCLI(home, script: "#!/bin/sh\necho $$ > '\(pidFile.path)'\nexec sleep 20\n")
        let menu = TokenUsageMenu(index: TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache")),
                                  fetchUsage: TokenClaudeUsage.run, claudeLimitsOn: { true })
        var stopped = false
        defer { if !stopped { menu.stop() } }
        func pid() -> pid_t? {
            (try? String(contentsOf: pidFile, encoding: .utf8)).flatMap { pid_t($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        }
        for _ in 0..<500 where pid() == nil { try await Task.sleep(for: .milliseconds(10)) }
        let running = try #require(pid())
        #expect(kill(running, 0) == 0)

        menu.stop()
        stopped = true
        for _ in 0..<300 where kill(running, 0) == 0 { try await Task.sleep(for: .milliseconds(10)) }
        #expect(kill(running, 0) != 0, "Claude Code still runs after the menu is off")
    }

    @MainActor @Test func theMenuStartsNoFetchWithPlanLimitsOff() async throws {
        let home = try home()
        defer { try? FileManager.default.removeItem(at: home) }
        let week = Date().addingTimeInterval(5 * 86_400)
        try writeUsageCache(home, fetched: Date().addingTimeInterval(-11 * 86_400), reset: week)
        _ = try installCLI(home)
        let runs = OSAllocatedUnfairLock(initialState: 0)
        let menu = TokenUsageMenu(index: TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache")),
                                  fetchUsage: { _, _ in runs.withLock { $0 += 1 }; return true }, claudeLimitsOn: { false })
        defer { menu.stop() }
        try await Task.sleep(for: .milliseconds(400))
        #expect(runs.withLock { $0 } == 0)
        // The test host itself has no runner, so a suite that builds a menu never starts the CLI.
        #expect(TokenUsageMenu.liveUsage == nil)
    }
}
