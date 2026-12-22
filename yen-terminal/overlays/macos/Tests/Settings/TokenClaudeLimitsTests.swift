import Foundation
import os
import Testing
@testable import YEN

/// Claude Code passes its plan limits only to the statusline command, so the token
/// menu shows Claude's live limits through a block YEN adds to that script on request.
@Suite(.serialized)
struct TokenClaudeLimitsTests {
    private static let userScript = """
        #!/bin/bash
        input=$(cat)
        model=$(echo "$input" | jq -r '.model.display_name // empty')
        printf '%s' "$model"
        """

    private func home(command: String? = "bash ~/.claude/statusline.sh", script: String? = userScript) throws -> URL {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent("claude-limits-" + UUID().uuidString)
        let claude = home.appendingPathComponent(".claude")
        try FileManager.default.createDirectory(at: claude, withIntermediateDirectories: true)
        if let command {
            let settings = try JSONSerialization.data(withJSONObject: ["statusLine": ["type": "command", "command": command]])
            try settings.write(to: claude.appendingPathComponent("settings.json"))
        }
        if let script {
            let url = claude.appendingPathComponent("statusline.sh")
            try script.write(to: url, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: url.path)
        }
        return home
    }

    @Test func theScriptComesFromTheStatusLineCommand() throws {
        let home = try home()
        defer { try? FileManager.default.removeItem(at: home) }
        #expect(TokenClaudeLimits.script(home: home)?.path == home.appendingPathComponent(".claude/statusline.sh").path)
        for command in ["\"$HOME/.claude/statusline.sh\"", "~/.claude/statusline.sh", "/bin/bash $HOME/.claude/statusline.sh"] {
            let other = try self.home(command: command)
            defer { try? FileManager.default.removeItem(at: other) }
            #expect(TokenClaudeLimits.script(home: other)?.lastPathComponent == "statusline.sh", "\(command)")
        }
        let none = try self.home(command: nil)
        defer { try? FileManager.default.removeItem(at: none) }
        #expect(TokenClaudeLimits.script(home: none) == nil)
        #expect(TokenClaudeLimits.state(home: none) == .unavailable)
    }

    @Test func aScriptThatDoesNotKeepItsInputCannotBeHooked() throws {
        let home = try home(script: "#!/bin/bash\njq -r '.model.display_name'\n")
        defer { try? FileManager.default.removeItem(at: home) }
        #expect(TokenClaudeLimits.state(home: home) == .unavailable)
        #expect(throws: TokenClaudeLimits.Failure.self) { try TokenClaudeLimits.install(home: home) }
    }

    @Test func installAddsOneBlockAndRemoveRestoresTheScript() throws {
        let home = try home()
        defer { try? FileManager.default.removeItem(at: home) }
        let url = home.appendingPathComponent(".claude/statusline.sh")
        let original = try String(contentsOf: url, encoding: .utf8)
        #expect(TokenClaudeLimits.state(home: home) == .installable)

        try TokenClaudeLimits.install(home: home)
        try TokenClaudeLimits.install(home: home)
        let installed = try String(contentsOf: url, encoding: .utf8)
        #expect(installed.hasPrefix(original))
        #expect(installed.components(separatedBy: TokenClaudeLimits.begin).count == 2, "One block after two installs")
        #expect(installed.contains("\"$input\""), "The block reads the variable the script already filled")
        #expect(TokenClaudeLimits.state(home: home) == .active)
        let mode = try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? Int
        #expect(mode == 0o755, "The script stays executable")

        try TokenClaudeLimits.uninstall(home: home)
        #expect(try String(contentsOf: url, encoding: .utf8) == original)
        #expect(TokenClaudeLimits.state(home: home) == .installable)
    }

    @Test func installEditsTheFileALinkPointsTo() throws {
        let home = try home(command: "bash ~/.claude/link.sh")
        defer { try? FileManager.default.removeItem(at: home) }
        let link = home.appendingPathComponent(".claude/link.sh")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: home.appendingPathComponent(".claude/statusline.sh"))
        try TokenClaudeLimits.install(home: home)
        #expect(try FileManager.default.destinationOfSymbolicLink(atPath: link.path).hasSuffix("statusline.sh"))
        let target = try String(contentsOf: home.appendingPathComponent(".claude/statusline.sh"), encoding: .utf8)
        #expect(target.contains(TokenClaudeLimits.begin))
    }

    private func run(_ home: URL, payload: String) throws -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/bash")
        process.arguments = [home.appendingPathComponent(".claude/statusline.sh").path]
        process.environment = ["HOME": home.path, "PATH": "/usr/bin:/bin"]
        let input = Pipe(), output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        try process.run()
        input.fileHandleForWriting.write(Data(payload.utf8))
        try input.fileHandleForWriting.close()
        process.waitUntilExit()
        return String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    }

    @Test func theBlockSavesTheLimitsAndLeavesTheStatusLineAlone() throws {
        let home = try home()
        defer { try? FileManager.default.removeItem(at: home) }
        try TokenClaudeLimits.install(home: home)
        let reset = Int(Date().addingTimeInterval(86_400).timeIntervalSince1970)
        let printed = try run(home, payload: """
            {"model":{"display_name":"Opus"},"rate_limits":{"five_hour":{"used_percentage":12,"resets_at":\(reset)},\
            "seven_day":{"used_percentage":61,"resets_at":\(reset)},\
            "model_scoped":[{"display_name":"Fable","utilization":40,"resets_at":"2099-01-01T00:00:00Z"}],"spend":{"x":1}}}
            """)
        #expect(printed == "Opus", "The user's statusline prints what it printed before")
        let now = Date()
        let meters = TokenClaudeLimits.meters(home: home, now: now)
        #expect(meters.map(\.label) == ["5-hour", "Weekly", "Fable weekly"])
        #expect(meters.map(\.percent) == [12, 61, 40])

        // A later turn that omits the per-model row keeps the one already saved.
        _ = try run(home, payload: #"{"model":{"display_name":"Opus"},"rate_limits":{"seven_day":{"used_percentage":62,"resets_at":\#(reset)}}}"#)
        #expect(TokenClaudeLimits.meters(home: home, now: now).map(\.percent) == [62, 40])
        // A turn without limits writes nothing over the last reading.
        _ = try run(home, payload: #"{"model":{"display_name":"Opus"},"rate_limits":null}"#)
        #expect(TokenClaudeLimits.meters(home: home, now: now).map(\.percent) == [62, 40])
    }

    @Test func savedLimitsWinOverTheCacheAndExpireAtTheirReset() throws {
        let home = try home()
        defer { try? FileManager.default.removeItem(at: home) }
        let now = Date()
        let soon = Int(now.addingTimeInterval(3_600).timeIntervalSince1970)
        let past = Int(now.addingTimeInterval(-60).timeIntervalSince1970)
        let file = TokenClaudeLimits.capture(home: home)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(#"{"captured_at":1,"rate_limits":{"five_hour":{"used_percentage":5,"resets_at":\#(past)},"seven_day":{"used_percentage":61,"resets_at":\#(soon)}}}"#.utf8).write(to: file)
        let cache = [TokenPlanMeter("Weekly", percent: NSNumber(value: 76), reset: now.addingTimeInterval(60)),
                     TokenPlanMeter("Fable weekly", percent: NSNumber(value: 100), reset: now.addingTimeInterval(60))].compactMap { $0 }
        let merged = TokenClaudeLimits.merged(TokenClaudeLimits.meters(home: home, now: now), cache: cache)
        #expect(merged.map(\.label) == ["Weekly", "Fable weekly"])
        #expect(merged.map(\.percent) == [61, 100])
    }

    /// Two sessions can end a turn at the same moment, and the longer line then leaves its end
    /// behind the shorter one. The whole line is a reading, and the next turn saves over both.
    @Test func aFileThatTwoSessionsWroteAtOnceStillReadsAndIsReplaced() throws {
        let home = try home()
        defer { try? FileManager.default.removeItem(at: home) }
        try TokenClaudeLimits.install(home: home)
        let now = Date(), reset = Int(now.addingTimeInterval(86_400).timeIntervalSince1970)
        let file = TokenClaudeLimits.capture(home: home)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data((#"{"captured_at":\#(Int(now.timeIntervalSince1970)),"rate_limits":{"seven_day":{"used_percentage":61,"resets_at":\#(reset)}}}"#
            + "\n" + #"_day":{"used_percentage":60,"resets_at":\#(reset)}}}"# + "\n").utf8).write(to: file)
        #expect(TokenClaudeLimits.meters(home: home, now: now).map(\.percent) == [61])
        _ = try run(home, payload: #"{"rate_limits":{"seven_day":{"used_percentage":62,"resets_at":\#(reset)}}}"#)
        #expect(TokenClaudeLimits.meters(home: home, now: now).map(\.percent) == [62])
        #expect(try JSONSerialization.jsonObject(with: Data(contentsOf: file)) is [String: Any])
    }

    /// Claude Code runs without a statusline too, in print mode or behind another app, so the
    /// saved file can be older than the usage Claude Code fetched since.
    @Test func theNewerClaudeReadingWins() throws {
        let home = try home()
        defer { try? FileManager.default.removeItem(at: home) }
        let now = Date(), week = now.addingTimeInterval(5 * 86_400)
        func weekly() -> Double? {
            TokenClaudeLimits.merged(TokenClaudeLimits.meters(home: home, now: now), cache: TokenLocalPlans.claude(home: home, now: now))
                .first { $0.label == "Weekly" }?.percent
        }
        try writeSavedLimits(home, reset: week)  // 6%, saved long ago
        try writeUsageCache(home, fetched: now.addingTimeInterval(-60), reset: week)  // 7%
        #expect(weekly() == 7)
        try writeSavedLimits(home, reset: week, captured: now)
        #expect(weekly() == 6)
    }

    @Test func uninstallRemovesTheSavedReading() throws {
        let home = try home()
        defer { try? FileManager.default.removeItem(at: home) }
        try TokenClaudeLimits.install(home: home)
        let reset = Int(Date().addingTimeInterval(86_400).timeIntervalSince1970)
        _ = try run(home, payload: #"{"rate_limits":{"seven_day":{"used_percentage":61,"resets_at":\#(reset)}}}"#)
        #expect(FileManager.default.fileExists(atPath: TokenClaudeLimits.capture(home: home).path))
        try TokenClaudeLimits.uninstall(home: home)
        #expect(!FileManager.default.fileExists(atPath: TokenClaudeLimits.capture(home: home).path))
        #expect(TokenClaudeLimits.meters(home: home, now: Date()).isEmpty)
    }

    // MARK: Per-model limits through Claude Code's own usage fetch

    /// The file the statusline block saves on a plan account: the plan-wide week, no per-model row.
    private func writeSavedLimits(_ home: URL, reset: Date, captured: Date = Date(timeIntervalSince1970: 1)) throws {
        let file = TokenClaudeLimits.capture(home: home)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(#"{"captured_at":\#(Int(captured.timeIntervalSince1970)),"rate_limits":{"seven_day":{"used_percentage":6,"resets_at":\#(Int(reset.timeIntervalSince1970))}}}"#.utf8)
            .write(to: file)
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

    @Test func aUsageFetchIsDueOnlyWithPlanLimitsOnSavedLimitsAndAnOldCache() throws {
        let home = try home()
        defer { try? FileManager.default.removeItem(at: home) }
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let week = now.addingTimeInterval(5 * 86_400)
        func due(lastRun: Date? = nil, minimum: TimeInterval = TokenClaudeUsage.interval) -> Bool {
            TokenClaudeUsage.isDue(home: home, now: now, lastRun: lastRun, minimum: minimum)
        }
        try writeUsageCache(home, fetched: now.addingTimeInterval(-11 * 86_400), reset: week)
        try writeSavedLimits(home, reset: week)
        // Claude Plan Limits is the opt-in: without YEN's block, YEN starts nothing.
        #expect(!due())
        try TokenClaudeLimits.install(home: home)
        #expect(due())
        // An account without plan limits never saved any, so there is nothing to fetch.
        try FileManager.default.removeItem(at: TokenClaudeLimits.capture(home: home))
        #expect(!due())
        try writeSavedLimits(home, reset: week)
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
        #expect(TokenLocalPlans.claudeFetched(home: home) == nil)
        #expect(due())
    }

    @Test func theFetchFindsTheInstalledCLIAndReportsWhatHappened() async throws {
        let home = try home()
        defer { try? FileManager.default.removeItem(at: home) }
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let week = now.addingTimeInterval(5 * 86_400)
        let runs = OSAllocatedUnfairLock(initialState: [String]())
        func refresh(_ succeeds: Bool, environment: [String: String] = [:]) async -> TokenClaudeUsage.Outcome {
            await TokenClaudeUsage.refresh(home: home, now: now, lastRun: nil, environment: environment) { executable, _ in
                runs.withLock { $0.append(executable) }
                return succeeds
            }
        }
        // Plan Limits is off: nothing is looked up and nothing runs.
        #expect(await refresh(true) == .notDue)
        try TokenClaudeLimits.install(home: home)
        try writeSavedLimits(home, reset: week)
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
        try writeSavedLimits(home, reset: Date().addingTimeInterval(86_400))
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
        try TokenClaudeLimits.install(home: home)
        try writeSavedLimits(home, reset: week)
        try writeUsageCache(home, fetched: now.addingTimeInterval(-11 * 86_400), reset: now.addingTimeInterval(-8 * 86_400), fable: 100)
        _ = try installCLI(home)
        #expect(TokenClaudeLimits.merged(TokenClaudeLimits.meters(home: home, now: now), cache: TokenLocalPlans.claude(home: home, now: now))
            .map(\.label) == ["Weekly"], "The expired cache has no model row to show")

        let runs = OSAllocatedUnfairLock(initialState: 0)
        let cache: @Sendable () -> Void = { [self] in try? self.writeUsageCache(home, fetched: Date(), reset: week) }
        let menu = TokenUsageMenu(index: TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache")),
                                  fetchUsage: { _, _ in
            // What Claude Code does on a fetch: it rewrites its cache with the current windows.
            runs.withLock { $0 += 1 }
            cache()
            return true
        })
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
        let week = Date().addingTimeInterval(5 * 86_400)
        try TokenClaudeLimits.install(home: home)
        try writeSavedLimits(home, reset: week)
        let pidFile = home.appendingPathComponent("pid.txt")
        _ = try installCLI(home, script: "#!/bin/sh\necho $$ > '\(pidFile.path)'\nexec sleep 20\n")
        let menu = TokenUsageMenu(index: TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache")),
                                  fetchUsage: TokenClaudeUsage.run)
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
        try writeSavedLimits(home, reset: week)
        try writeUsageCache(home, fetched: Date().addingTimeInterval(-11 * 86_400), reset: week)
        _ = try installCLI(home)
        let runs = OSAllocatedUnfairLock(initialState: 0)
        let menu = TokenUsageMenu(index: TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache")),
                                  fetchUsage: { _, _ in runs.withLock { $0 += 1 }; return true })
        defer { menu.stop() }
        try await Task.sleep(for: .milliseconds(400))
        #expect(runs.withLock { $0 } == 0)
        // The test host itself has no runner, so a suite that builds a menu never starts the CLI.
        #expect(TokenUsageMenu.liveUsage == nil)
    }
}
