import AppKit
import Foundation
import os
import Testing
@testable import YEN

struct TokenPlanUsageTests {
    /// Cursor's dashboard service as a fixture: the key exchange, the billing cycle and the Grok Bot week.
    private static func cursorClient(period: String, bot: String = #"{"hasNonZeroIncludedLimit":true,"usagePercent":81,"nextResetTimestampUtc":"2030-03-17T00:00:00Z"}"#) -> TokenPlanClient {
        TokenPlanClient { request in
            let body: String
            switch request.url?.lastPathComponent {
            case "exchange_user_api_key": body = #"{"accessToken":"fixture-session"}"#
            case "GetCurrentPeriodUsage": body = period
            case "GetSandUsageStatus": body = bot
            default: throw URLError(.unsupportedURL)
            }
            let response = try #require(HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil))
            return (Data(body.utf8), response)
        }
    }

    @Test func connectionKeepsThreeIndependentPools() async throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let client = TokenPlanClient { request in
            #expect(request.url?.host == "api2.cursor.sh")
            #expect(request.httpMethod == "POST")
            #expect(request.httpBody == Data("{}".utf8))
            let path = try #require(request.url?.lastPathComponent)
            let expectedHeader = path == "exchange_user_api_key" ? "Bearer fixture-key" : "Bearer fixture-session"
            #expect(request.value(forHTTPHeaderField: "Authorization") == expectedHeader)
            let body: String
            switch path {
            case "exchange_user_api_key": body = #"{"accessToken":"fixture-session"}"#
            case "GetCurrentPeriodUsage":
                body = #"{"billingCycleEnd":"1900000000000","planUsage":{"autoPercentUsed":0,"apiPercentUsed":42}}"#
            case "GetSandUsageStatus":
                body = #"{"hasNonZeroIncludedLimit":true,"usagePercent":81,"nextResetTimestampUtc":"2030-03-17T00:00:00Z"}"#
            default: throw URLError(.unsupportedURL)
            }
            let response = try #require(HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil))
            return (Data(body.utf8), response)
        }
        let pools = try await client.read(key: "fixture-key")
        #expect(!pools.partial)
        #expect(pools.meters.map(\.label) == ["Cursor models", "Cursor other models", "Grok Bot weekly"])
        #expect(pools.meters.map(\.percent) == [0, 42, 81])
        #expect(pools.meters.allSatisfy { $0.isCurrent(at: now) })
        #expect(pools.meters.allSatisfy { !$0.isCurrent(at: Date(timeIntervalSince1970: 2_000_000_000)) })
    }

    @Test func independentWeeklyResponseSurvivesMonthlyOutage() async throws {
        let client = TokenPlanClient { request in
            let exchange = request.url?.lastPathComponent == "exchange_user_api_key"
            let monthly = request.url?.lastPathComponent == "GetCurrentPeriodUsage"
            let body = exchange ? #"{"accessToken":"fixture"}"# : #"{"hasNonZeroIncludedLimit":true,"usagePercent":0}"#
            let response = try #require(HTTPURLResponse(url: request.url!, statusCode: monthly ? 503 : 200, httpVersion: nil, headerFields: nil))
            return (Data(body.utf8), response)
        }
        let pools = try await client.read(key: "fixture-key")
        #expect(pools.partial)
        #expect(pools.meters.map(\.label) == ["Grok Bot weekly"])
        #expect(pools.meters.map(\.percent) == [0])
    }

    @MainActor @Test func aDroppedRequestKeepsTheLastReadingAndARejectedKeyClearsIt() async throws {
        enum Reply { case reading, outage, rejected }
        let reply = OSAllocatedUnfairLock(initialState: Reply.reading)
        let client = TokenPlanClient { request in
            let state = reply.withLock { $0 }
            if state == .outage { throw URLError(.notConnectedToInternet) }
            let body: String
            switch request.url?.lastPathComponent {
            case "exchange_user_api_key": body = #"{"accessToken":"fixture-session"}"#
            case "GetSandUsageStatus": body = #"{"hasNonZeroIncludedLimit":true,"usagePercent":81}"#
            default: body = #"{"planUsage":{"totalPercentUsed":12}}"#
            }
            let response = try #require(HTTPURLResponse(url: request.url!, statusCode: state == .rejected ? 401 : 200,
                                                        httpVersion: nil, headerFields: nil))
            return (Data(body.utf8), response)
        }
        let connection = TokenPlanConnection(client: client, savedKey: { "fixture-key" }, connected: true)
        func refresh(_ next: Reply) async throws {
            reply.withLock { $0 = next }
            connection.refresh(force: true)
            while connection.loading { try await Task.sleep(for: .milliseconds(5)) }
        }
        try await refresh(.reading)
        #expect(connection.meters.map(\.label) == ["Cursor included", "Grok Bot weekly"])
        // A laptop waking without a network must not blank the bars until the next poll.
        try await refresh(.outage)
        #expect(connection.meters.map(\.label) == ["Cursor included", "Grok Bot weekly"])
        #expect(connection.message != nil)
        try await refresh(.rejected)
        #expect(connection.meters.isEmpty)
    }

    /// The menu reads the saved key while YEN starts, and the Keychain can stop to ask for a password.
    @MainActor @Test func theKeychainNeverHoldsTheMainThread() async throws {
        let onMain = OSAllocatedUnfairLock<Bool?>(initialState: nil)
        let connection = TokenPlanConnection(client: Self.cursorClient(period: #"{"planUsage":{"totalPercentUsed":12}}"#),
                                             savedKey: { onMain.withLock { $0 = Thread.isMainThread }; return "fixture-key" }, connected: true)
        connection.refresh()
        while connection.loading { try await Task.sleep(for: .milliseconds(5)) }
        #expect(onMain.withLock { $0 } == false)
        #expect(connection.meters.map(\.label).contains("Cursor included"))

        let locked = TokenPlanConnection(client: TokenPlanClient { _ in throw URLError(.badURL) }, savedKey: { nil }, connected: true)
        locked.refresh()
        while locked.loading { try await Task.sleep(for: .milliseconds(5)) }
        #expect(locked.message == "Unlock the Keychain or reconnect to Cursor.")
    }

    @Test func cursorPoolsFollowGroksOwnReadingInItsRow() throws {
        let now = Date()
        func meter(_ label: String, _ percent: Double) throws -> TokenPlanMeter {
            try #require(TokenPlanMeter(label, percent: percent as NSNumber, reset: now.addingTimeInterval(3600)))
        }
        let cursor = [try meter("Cursor models", 30), try meter("Cursor other models", 12), try meter("Grok Bot weekly", 81)]
        let plans = TokenPlanMeter.merging(cursor: cursor, into: [.grok: [try meter("Grok weekly", 8)], .claude: [try meter("Weekly", 6)]])
        // Only Grok's row gains the pools, after its own subscription reading.
        #expect(plans[.claude]?.map(\.label) == ["Weekly"])
        #expect(TokenTool.grok.menuMeters(plans[.grok] ?? [], at: now).map(\.menuLabel)
                == ["SuperGrok weekly", "Cursor models", "Cursor other models", "Grok Bot weekly"])
        // A key with usage shows Grok's row on a day without Grok Build tokens or a Grok reading.
        #expect(TokenPlanMeter.merging(cursor: cursor, into: [:])[.grok] == cursor)
        #expect(TokenTool.grok.hasMenuActivity(tokens: 0, meters: cursor, at: now))
        #expect(TokenPlanMeter.merging(cursor: [], into: [:]).isEmpty)
        // The rotating menu bar names each pool by its owner, not by the row it sits in.
        func pct(_ value: Double) -> String { (value / 100).formatted(.percent.precision(.fractionLength(0))) }
        let counts: TokenUsageIndex.Counts = [.claude: 0, .codex: 0, .grok: 5, .openCode: 0]
        let captions = (0..<4).map { TokenMenuDisplay.rotating.caption(counts: counts, plans: [.grok: plans[.grok] ?? []], step: $0, now: now) }
        #expect(captions.map { $0.components(separatedBy: " · ").last } ==
                ["Grok " + pct(8), "Cursor models " + pct(30), "Cursor other " + pct(12), "Grok Bot " + pct(81)])
        #expect(TokenMenuDisplay.limit(.grok, try meter("Cursor all models", 30)) == "Cursor " + pct(30))
        #expect(TokenMenuDisplay.limit(.grok, try meter("Cursor included", 30)) == "Cursor " + pct(30))
    }

    @MainActor @Test func aConnectedCursorKeyShowsItsPoolsInTheMenuAndDisconnectRemovesThem() async throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: home) }
        let connection = TokenPlanConnection(client: Self.cursorClient(period: #"{"planUsage":{"totalPercentUsed":12}}"#),
                                             savedKey: { "fixture-key" }, connected: true)
        let menu = TokenUsageMenu(index: TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache")),
                                  connection: connection)
        defer { menu.stop() }
        func grokRow() -> [String] { TokenTool.grok.menuMeters(menu.plans[.grok] ?? [], at: Date()).map(\.menuLabel) }
        // The menu asks Cursor when it starts; no panel has to open.
        for _ in 0..<300 where grokRow().isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        #expect(grokRow() == ["Cursor included", "Grok Bot weekly"])
        // The first read of the local records must not drop the pools Cursor already answered.
        try await Task.sleep(for: .milliseconds(300))
        #expect(grokRow() == ["Cursor included", "Grok Bot weekly"])
        connection.disconnect()
        #expect(!connection.connected)
        #expect(grokRow().isEmpty)
    }

    /// `yen usage` reads the report, so a write that is still on its way must not outlive the menu.
    @MainActor @Test func theReportIsGoneOnceTheMenuIsOff() async throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: home) }
        let report = home.appendingPathComponent("state/token-usage.json")
        for round in 0..<10 {
            let connection = TokenPlanConnection(client: Self.cursorClient(period: #"{"planUsage":{"totalPercentUsed":12}}"#),
                                                 savedKey: { "fixture-key" }, connected: true)
            let menu = TokenUsageMenu(index: TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache")),
                                      alert: nil, report: report, connection: connection, fetchUsage: nil)
            for _ in 0..<500 where connection.meters.isEmpty || !FileManager.default.fileExists(atPath: report.path) {
                try await Task.sleep(for: .milliseconds(10))
            }
            #expect(FileManager.default.fileExists(atPath: report.path))
            // The pools change, which writes a new report, and the menu goes off in the same turn.
            connection.disconnect()
            menu.stop()
            try await Task.sleep(for: .milliseconds(100))
            #expect(!FileManager.default.fileExists(atPath: report.path), "round \(round)")
        }
    }

    /// A terminal can outlive YEN, so `yen usage` still prints the last reading after a quit
    /// (`_docs/04-security.md`). Only the switch removes it.
    @MainActor @Test func theReportStaysWhenYENQuits() async throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: home) }
        let report = home.appendingPathComponent("state/token-usage.json")
        let menu = TokenUsageMenu(index: TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache")),
                                  alert: nil, report: report, fetchUsage: nil)
        for _ in 0..<500 where !FileManager.default.fileExists(atPath: report.path) { try await Task.sleep(for: .milliseconds(10)) }
        #expect(FileManager.default.fileExists(atPath: report.path))
        menu.stop(quitting: true)
        #expect(FileManager.default.fileExists(atPath: report.path))
    }

    @MainActor @Test func aMenuWithoutACursorKeyAsksNoOne() async throws {
        let asked = OSAllocatedUnfairLock(initialState: 0)
        let client = TokenPlanClient { _ in
            asked.withLock { $0 += 1 }
            throw URLError(.notConnectedToInternet)
        }
        let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: home) }
        // The default state in the test host and for every user who never connected a key.
        let connection = TokenPlanConnection(client: client, savedKey: { "fixture-key" }, connected: false)
        let menu = TokenUsageMenu(index: TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache")),
                                  connection: connection)
        defer { menu.stop() }
        connection.refresh(force: true)
        try await Task.sleep(for: .milliseconds(200))
        #expect(asked.withLock { $0 } == 0)
        #expect(!TokenPlanConnection.storedConnection)
    }

    @MainActor @Test func resetDisconnectsCursorAndLeavesTheOtherChoices() throws {
        let suite = "com.yenchat.yen.tests.token-plan-reset"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        defer { defaults.removePersistentDomain(forName: suite) }
        for key in [TokenPlanConnection.enabledKey, TokenMenuDisplay.key] { defaults.set(true, forKey: key) }
        // The test supplies the remover; the default one never reaches the Keychain in the test host.
        var removals = 0
        #expect(TokenPlanConnection.reset(defaults: defaults, removeKey: { removals += 1; return true }))
        #expect(removals == 1)
        #expect(defaults.object(forKey: TokenPlanConnection.enabledKey) == nil)
        #expect(defaults.object(forKey: TokenMenuDisplay.key) != nil)
        #expect(!TokenPlanConnection.reset(defaults: defaults, removeKey: { false }))
    }

    @Test func accountQuotaIgnoresAddOnAndRollingZero() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func limit(_ id: String, _ offset: Double) -> TokenRecord.Object {
            ["limit_id": id, "secondary": ["window_minutes": 10080, "used_percent": 0, "resets_at": now.timeIntervalSince1970 + offset]]
        }
        #expect(TokenPlanReading.codex(limit("addon", 600), at: now) == nil)
        let first = try #require(TokenPlanReading.codex(limit("codex", 600), at: now))
        let next = now.addingTimeInterval(10)
        #expect(try #require(TokenPlanReading.codex(limit("codex", 610), at: next)).isRollingPlaceholder(after: first))
        #expect(try !#require(TokenPlanReading.codex(limit("codex", 600), at: next)).isRollingPlaceholder(after: first))
    }

    @Test func grokBillingReadingSkipsANewerLineWithoutAPercentage() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let log = home.appendingPathComponent(".grok/logs/unified.jsonl")
        try fm.createDirectory(at: log.deletingLastPathComponent(), withIntermediateDirectories: true)
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let end = now.addingTimeInterval(86400).ISO8601Format()
        func line(_ age: TimeInterval, _ percent: String) -> String {
            """
            {"ts":"\(now.addingTimeInterval(-age).ISO8601Format())","msg":"billing: fetched credits config","ctx":{"config":{\(percent)"currentPeriod":{"type":"USAGE_PERIOD_TYPE_WEEKLY","end":"\(end)"}}}}
            """
        }
        // Grok omits the percentage on some fetches; the last line that carries one is still current.
        try Data((line(60, #""creditUsagePercent":14,"#) + "\n" + line(30, "") + "\n").utf8).write(to: log)
        let meters = TokenLocalPlans.grok(home: home, now: now)
        #expect(meters.map(\.label) == ["Grok weekly"])
        #expect(meters.map(\.percent) == [14])
    }

    @Test func grokKeepsAnOlderWeeklyReadingOnlyWithinItsReportedPeriod() throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: home) }
        let log = home.appendingPathComponent(".grok/logs/unified.jsonl")
        try FileManager.default.createDirectory(at: log.deletingLastPathComponent(), withIntermediateDirectories: true)
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let end = start.addingTimeInterval(7 * 86_400)
        let now = end.addingTimeInterval(-86_400)
        func write(started: Date, observed: Date) throws {
            let period = ["type": "USAGE_PERIOD_TYPE_WEEKLY", "start": started.ISO8601Format(), "end": end.ISO8601Format()]
            let config: [String: Any] = ["currentPeriod": period, "creditUsagePercent": 14]
            let row: [String: Any] = ["msg": "billing: fetched credits config", "ts": observed.ISO8601Format(), "ctx": ["config": config]]
            try JSONSerialization.data(withJSONObject: row).write(to: log)
        }
        try write(started: start, observed: start)
        #expect(TokenLocalPlans.grok(home: home, now: now).map(\.percent) == [14])
        #expect(TokenLocalPlans.grok(home: home, now: end).isEmpty)
        try write(started: start, observed: start.addingTimeInterval(-1))
        #expect(TokenLocalPlans.grok(home: home, now: now).isEmpty)
        try write(started: start, observed: now.addingTimeInterval(60))
        #expect(TokenLocalPlans.grok(home: home, now: now).isEmpty)
    }

    @Test func planPercentagesClampToTheBarRange() {
        // A pool past its included limit still shows a full bar.
        #expect(TokenPlanMeter("Weekly", percent: 104.2, reset: nil)?.percent == 100)
        #expect(TokenPlanMeter("Weekly", percent: -1, reset: nil)?.percent == 0)
        #expect(TokenPlanMeter("Weekly", percent: true, reset: nil) == nil)
        #expect(TokenPlanMeter("Weekly", percent: "40", reset: nil) == nil)
        #expect(TokenPlanMeter("Weekly", percent: Double.nan, reset: nil) == nil)
    }

    @Test func barTonesStayVisibleOnLightAndDarkPanels() {
        func luminance(_ rgb: [Double]) -> Double {
            let linear = rgb.map { $0 <= 0.04045 ? $0 / 12.92 : pow(($0 + 0.055) / 1.055, 2.4) }
            return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
        }
        // The panel draws on the window background: white in light themes, near black in dark ones.
        for (dark, background) in [(false, [1.0, 1.0, 1.0]), (true, [0.157, 0.157, 0.157])] {
            func contrast(_ tone: [Double]) -> Double {
                let pair = [luminance(tone), luminance(background)].sorted()
                return (pair[1] + 0.05) / (pair[0] + 0.05)
            }
            for tone in TokenBarTone.neutrals(dark: dark) {
                #expect(contrast(tone) >= 3, "tone \(tone) on a \(dark ? "dark" : "light") panel")
            }
        }
    }

    @MainActor @Test func repeatedTogglesReleaseTheMenuAndItsWork() async throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let file = TokenTool.claude.root(home: home).appendingPathComponent("project/session.jsonl")
        try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("""
            {"type":"assistant","timestamp":"\(Date().ISO8601Format())","requestId":"r","message":{"id":"m","model":"claude-sonnet","usage":{"input_tokens":4,"output_tokens":1}}}

            """.utf8).write(to: file)
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))

        // Each round is one switch on and off. Some rounds stop the menu while its first read runs.
        for round in 0..<12 {
            weak var released: TokenUsageMenu?
            do {
                let menu = TokenUsageMenu(index: index)
                released = menu
                if round.isMultiple(of: 2) { try await Task.sleep(for: .milliseconds(60)) }
                menu.stop()
            }
            // The read and the watcher hold the menu weakly, so nothing keeps it after the switch goes off.
            for _ in 0..<150 where released != nil { try await Task.sleep(for: .milliseconds(20)) }
            #expect(released == nil, "round \(round)")
        }
        // The cache is still usable after the cancelled reads.
        #expect(try index.read(tools: [.claude])[.claude] == 5)
    }

    /// Claude Code deletes transcripts after about 30 days and Codex compresses rollouts after
    /// about 7, so a finished day must be saved whether or not anyone opens the analytics view.
    @MainActor @Test func theMenuSavesFinishedDaysWithoutTheAnalyticsView() async throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let file = TokenTool.claude.root(home: home).appendingPathComponent("project/session.jsonl")
        try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        let yesterday = Calendar.current.startOfDay(for: Date()).addingTimeInterval(-3_600)
        try Data("""
            {"type":"assistant","timestamp":"\(yesterday.ISO8601Format())","requestId":"r","message":{"id":"m","model":"claude-sonnet","usage":{"input_tokens":4,"output_tokens":1}}}

            """.utf8).write(to: file)
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        let menu = TokenUsageMenu(index: index)
        defer { menu.stop() }
        func saved() -> Int {
            guard let db = try? SQLiteDatabase(readOnlyPath: home.appendingPathComponent("cache/history.sqlite").path),
                  let row = try? db.prepare("SELECT SUM(n) FROM totals"), (try? row.step()) == true else { return 0 }
            return row.int(0)
        }
        for _ in 0..<500 where saved() == 0 { try await Task.sleep(for: .milliseconds(10)) }
        #expect(saved() == 5)
        try fm.removeItem(at: file)
        #expect(try index.history()[.claude]?.last == 5)
    }

    @MainActor @Test func menuBarMarkComesBeforeTheTokenCount() throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: home) }
        let menu = TokenUsageMenu(index: TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache")))
        defer { menu.stop() }
        #expect(menu.statusButton?.imagePosition == .imageLeading)
        // The space separates the mark from the count, never the count from the next menu bar item.
        let title = try #require(menu.statusButton?.title)
        #expect(title.hasPrefix(" ") && !title.hasPrefix("  "), "Title \"\(title)\" needs one space after the mark")
        #expect(title.last?.isWhitespace == false, "Title \"\(title)\" ends with a space")
    }

    /// A second click on the menu bar item closes the panel. Only `toggle` may act on that
    /// click: an outside-click close on mouse-down let the mouse-up open the panel again.
    @MainActor @Test func clickOnTheMenuBarItemIsLeftToTheToggle() throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: home) }
        let menu = TokenUsageMenu(index: TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache")))
        defer { menu.stop() }
        let button = try #require(menu.statusButton)
        let window = try #require(button.window)
        let frame = window.convertToScreen(button.convert(button.bounds, to: nil))
        let screen = try #require(window.screen)
        #expect(!menu.clickClosesPanel(at: NSPoint(x: frame.midX, y: frame.midY)))
        // macOS also sends clicks at the screen edge to the item above its visible button.
        #expect(!menu.clickClosesPanel(at: NSPoint(x: frame.midX, y: screen.frame.maxY - 1)))
        #expect(!menu.clickClosesPanel(at: NSPoint(x: frame.midX, y: min(frame.minY, screen.visibleFrame.maxY) + 1)))
        #expect(menu.clickClosesPanel(at: NSPoint(x: frame.midX, y: frame.minY - 200)))
        #expect(menu.clickClosesPanel(at: NSPoint(x: frame.maxX + 50, y: frame.midY)))
    }

    @MainActor @Test func resetForgetsTheDisplayChoices() throws {
        let suite = "com.yenchat.yen.tests.token-display-reset"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        defer { defaults.removePersistentDomain(forName: suite) }
        let keys = [TokenMenuDisplay.key, TokenMenuDisplay.columnsKey]
        for key in keys { defaults.set(true, forKey: key) }
        defaults.set(true, forKey: DesktopExtras.usageKey)
        TokenMenuDisplay.reset(defaults: defaults)
        #expect(keys.allSatisfy { defaults.object(forKey: $0) == nil })
        // The switch itself belongs to the Settings reset, not to the display reset.
        #expect(defaults.bool(forKey: DesktopExtras.usageKey))
    }

    @Test func rotatingMenuBarShowsTheTotalAndEachCurrentLimitInTurn() throws {
        let now = Date()
        let later = now.addingTimeInterval(3600)
        func meter(_ label: String, _ percent: Double, _ reset: Date = later) throws -> TokenPlanMeter {
            try #require(TokenPlanMeter(label, percent: percent as NSNumber, reset: reset))
        }
        let counts: TokenUsageIndex.Counts = [.claude: 514_000_000, .codex: 0, .grok: 0, .openCode: 0]
        let plans: [TokenTool: [TokenPlanMeter]] = [
            .claude: [try meter("Weekly", 64), try meter("Fable weekly", 40), try meter("5-hour", 9, now.addingTimeInterval(-1))],
            .codex: [try meter("5-hour", 12), try meter("Weekly", 97)],
            .grok: [try meter("Grok weekly", 1)]
        ]
        let total = 514_000_000.formatted(.number.notation(.compactName))
        func pct(_ value: Double) -> String { (value / 100).formatted(.percent.precision(.fractionLength(0))) }
        // A weekly pool carries no label; the expired Claude 5-hour window is skipped.
        let expected = ["Claude " + pct(64), "Claude Fable " + pct(40), "Codex " + pct(97), "Grok " + pct(1)]
        for step in 0..<(expected.count + 1) {
            let caption = TokenMenuDisplay.rotating.caption(counts: counts, plans: plans, step: step, now: now)
            #expect(caption == total + " · " + expected[step % expected.count])
        }
        // A pool that would read 0% has no turn, also when its tool has tokens or another pool in use.
        let unused: [TokenTool: [TokenPlanMeter]] = [
            .claude: [try meter("Weekly", 64), try meter("Fable weekly", 0)],
            .codex: [try meter("Weekly", 0.4)]
        ]
        for step in 0..<3 {
            let caption = TokenMenuDisplay.rotating.caption(counts: counts, plans: unused, step: step, now: now)
            #expect(caption == total + " · Claude " + pct(64))
        }
        #expect(TokenMenuDisplay.rotating.caption(counts: counts, plans: [.claude: [try meter("Weekly", 0)]], step: 0, now: now) == total)
        // With no current reading the rotating view still shows the total.
        #expect(TokenMenuDisplay.rotating.caption(counts: counts, plans: [:], step: 3, now: now) == total)
        #expect(TokenMenuDisplay.mark.caption(counts: counts, plans: plans, step: 0, now: now).isEmpty)
    }

    @Test func overviewRequiresRecordedActivityAndOnlyShowsRequestedPools() throws {
        let now = Date()
        let later = now.addingTimeInterval(60)
        let weekly = try #require(TokenPlanMeter("Weekly", percent: 8, reset: later))
        let zero = try #require(TokenPlanMeter("Weekly", percent: 0, reset: later))
        let expired = try #require(TokenPlanMeter("Fable weekly", percent: 100, reset: now))
        let short = try #require(TokenPlanMeter("5-hour", percent: 50, reset: later))
        #expect(!TokenTool.openCode.hasMenuActivity(tokens: 0, meters: [], at: now))
        #expect(TokenTool.openCode.hasMenuActivity(tokens: 1, meters: [], at: now))
        #expect(!TokenTool.claude.hasMenuActivity(tokens: nil, meters: [zero, expired], at: now))
        #expect(TokenTool.codex.hasMenuActivity(tokens: 0, meters: [weekly], at: now))
        #expect(TokenTool.claude.menuMeters([expired, weekly, short], at: now) == [weekly])
        #expect(TokenTool.codex.menuMeters([short, weekly], at: now) == [weekly])
    }

    @Test func savedDisplayChoicesReadBackAndUnknownOnesFallBackToTotal() {
        #expect(TokenMenuDisplay(stored: "Rotating limits") == .rotating)
        #expect(TokenMenuDisplay(stored: "Top provider") == .provider)
        #expect(TokenMenuDisplay(stored: nil) == .total)
        #expect(TokenMenuDisplay(stored: "unknown") == .total)
    }

    @MainActor @Test func rightClickMenuOffersRefreshUpdatesAndQuit() throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: home) }
        let menu = TokenUsageMenu(index: TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache")))
        defer { menu.stop() }
        let items = menu.contextMenu().items.filter { !$0.isSeparatorItem }
        #expect(items.map(\.title).dropFirst() == ["Refresh", "Check for Updates…", "Quit YEN"])
        #expect(items.first?.title.hasPrefix("YEN") == true && items.first?.isEnabled == false)
        #expect(items[1].target === menu && items[1].keyEquivalent == "r")
        // No target: the responder chain carries it to the app delegate's Sparkle check.
        #expect(items[2].action == NSSelectorFromString("checkForUpdates:") && items[2].target == nil)
        #expect(items[3].action == #selector(NSApplication.terminate(_:)) && items[3].keyEquivalent == "q")
        #expect(menu.statusButton.map { NSEvent.EventTypeMask(rawValue: UInt64($0.sendAction(on: []))).contains(.rightMouseUp) } == true)
    }
}
