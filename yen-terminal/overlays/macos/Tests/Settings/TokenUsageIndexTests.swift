import Foundation
import Testing
@testable import YEN

/// A home folder with the records of each tool. It is removed with its test.
final class TokenRecordHome {
    /// Every record is made around this noon, so no test depends on the hour it runs.
    static let noon = Calendar.current.startOfDay(for: Date(timeIntervalSince1970: 1_790_000_000)).addingTimeInterval(12 * 3600)
    static let midnight = Calendar.current.startOfDay(for: noon)
    static func day(_ daysAgo: Int, hour: Int) -> Date {
        let calendar = Calendar.current
        return calendar.date(byAdding: .hour, value: hour, to: calendar.date(byAdding: .day, value: -daysAgo, to: midnight)!)!
    }

    let url = FileManager.default.temporaryDirectory.appendingPathComponent("yen-tokens-\(UUID().uuidString)")
    let index: TokenUsageIndex
    var cache: URL { index.directory }

    init() throws {
        index = TokenUsageIndex(home: url, directory: url.appendingPathComponent("cache"))
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    }

    deinit { try? FileManager.default.removeItem(at: url) }

    func read(_ tool: TokenTool, changes: [URL]? = nil) throws -> Int? {
        try index.read(now: Self.noon, tools: [tool], changes: changes.map { [tool: Set($0)] } ?? [:])[tool]
    }

    @discardableResult
    func write(_ lines: [String], to file: String, of tool: TokenTool) throws -> URL {
        let file = tool.root(home: url).appendingPathComponent(file)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data((lines.joined(separator: "\n") + "\n").utf8).write(to: file, options: .atomic)
        return file
    }

    func append(_ text: String, to file: URL) throws {
        let handle = try FileHandle(forWritingTo: file)
        try handle.seekToEnd()
        try handle.write(contentsOf: Data(text.utf8))
        try handle.close()
    }

    func openCodeStore() throws -> SQLiteDatabase {
        let root = TokenTool.openCode.root(home: url)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return try SQLiteDatabase(path: root.appendingPathComponent("opencode.db").path)
    }

    static func claude(_ id: String, input: Int, output: Int = 1, reply: String = "", cwd: String = "/Users/dev/app",
                       request: String = "r", at date: Date = noon) -> String {
        """
        {"type":"assistant","timestamp":"\(date.ISO8601Format())","cwd":"\(cwd)","sessionId":"s","requestId":"\(request)","message":{"id":"\(id)","model":"claude-sonnet","content":[{"type":"text","text":"\(reply)"}],"usage":{"input_tokens":\(input),"output_tokens":\(output)}}}
        """
    }

    /// All of the input is cached and all of the output is reasoning; each is part of its number, not more tokens.
    static func codex(total: Int, last: Int, output: Int = 0, padding: String = "", at date: Date = noon) -> String {
        func usage(_ input: Int) -> String {
            #"{"input_tokens":\#(input),"cached_input_tokens":\#(input),"output_tokens":\#(output),"reasoning_output_tokens":\#(output)}"#
        }
        return """
            {"timestamp":"\(date.ISO8601Format())","type":"event_msg","padding":"\(padding)","payload":{"type":"token_count","info":{"total_token_usage":\(usage(total)),"last_token_usage":\(usage(last))}}}
            """
    }

    static func grok(_ id: String, input: Int, output: Int = 1, model: String = "one", padding: String = "") -> String {
        """
        {"_meta":{"agentTimestampMs":\(Int(noon.timeIntervalSince1970 * 1000)),"eventId":"\(id)"},"padding":"\(padding)","params":{"update":{"sessionUpdate":"turn_completed","usage":{"modelUsage":{"\(model)":{"inputTokens":\(input),"cachedReadTokens":\(input),"outputTokens":\(output),"reasoningTokens":\(output)}}}}}}
        """
    }
}

struct TokenUsageIndexTests {
    private typealias Home = TokenRecordHome
    private let home: TokenRecordHome
    private let fm = FileManager.default

    init() throws { home = try TokenRecordHome() }

    // MARK: Which records count

    @Test func eachToolCountsARequestOnce() throws {
        try home.write([
            Home.claude("a", input: 12, output: 4), Home.claude("a", input: 12, output: 4),
            // A reply is logged while it streams; the copy with the most output counts.
            Home.claude("b", input: 100, output: 1), Home.claude("b", input: 5, output: 9),
            Home.claude("b", input: 40, output: 3),
            Home.claude("b", input: 500, request: ""),
        ], to: "a.jsonl", of: .claude)
        try home.write([
            Home.codex(total: 97, last: 97, output: 3),
            // The same total again is a refresh of the limits, not a request.
            Home.codex(total: 97, last: 97, output: 3),
            Home.codex(total: 117, last: 17, output: 3),
            Home.codex(total: 134, last: 17, output: 3),
            // A resumed session starts its total again.
            Home.codex(total: 50, last: 50, output: 2),
        ], to: "rollout-a.jsonl", of: .codex)
        let seconds = Home.noon.timeIntervalSince1970
        try home.write([
            Home.grok("x", input: 12, output: 8), Home.grok("x", input: 12, output: 8),
            // One turn that used 2 models, in the form that dates the record itself.
            #"{"timestamp":\#(seconds),"_meta":{"eventId":"y"},"params":{"sessionId":"s","update":{"sessionUpdate":"turn_completed","prompt_id":"p","usage":{"modelUsage":{"one":{"inputTokens":5,"outputTokens":1}}}}}}"#,
            #"{"timestamp":\#(seconds),"_meta":{"eventId":"y"},"params":{"sessionId":"s","update":{"sessionUpdate":"turn_completed","prompt_id":"p","usage":{"modelUsage":{"two":{"inputTokens":7,"outputTokens":3}}}}}}"#,
        ], to: "project/session/updates.jsonl", of: .grok)

        // OpenCode has no store here, so it has no count instead of a zero.
        #expect(try home.index.read(now: Home.noon, tools: Set(TokenTool.allCases))
            == [.claude: 16 + 14, .codex: 100 + 20 + 20 + 52, .grok: 20 + 6 + 10])
    }

    @Test func claudeRecordsCountTheSameWhateverSurroundsTheirUsage() throws {
        let stamp = Home.noon.ISO8601Format()
        let day = try #require(Calendar.current.dateInterval(of: .day, for: Home.noon))
        func count(_ line: String) -> Int? { TokenRecord.decode(Data(line.utf8), tool: .claude, day: day).first?.count }
        let usage = #""usage":{"input_tokens":4,"cache_read_input_tokens":2,"cache_creation":{"ephemeral_5m_input_tokens":1,"ephemeral_1h_input_tokens":1},"output_tokens":3}"#
        let plain = #"{"type":"assistant","timestamp":"\#(stamp)","requestId":"r","message":{"id":"m","model":"claude-sonnet",\#(usage)}}"#
        #expect(count(plain) == 11)
        // An older record gives the cache writes as one number.
        #expect(count(plain.replacingOccurrences(
            of: #""cache_creation":{"ephemeral_5m_input_tokens":1,"ephemeral_1h_input_tokens":1}"#, with: #""cache_creation_input_tokens":6"#
        )) == 15)
        // Members in another order, spaces between tokens, and a reply that quotes a usage object.
        let reordered = #"{ "message" : {\#(usage), "content":[{"type":"text","text":"\"usage\":{\"input_tokens\":900} }]"}], "model":"claude-sonnet", "id":"m"} , "requestId":"r", "timestamp":"\#(stamp)", "type":"assistant" }"#
        #expect(count(reordered) == 11)
        // A user record that quotes usage, an API error and a record without a request are not counted.
        #expect(count(#"{"type":"user","timestamp":"\#(stamp)","requestId":"r","message":{"id":"m","model":"x",\#(usage)}}"#) == nil)
        #expect(count(#"{"type":"assistant","isApiErrorMessage":true,"timestamp":"\#(stamp)","requestId":"r","message":{"id":"m","model":"x",\#(usage)}}"#) == nil)
        #expect(count(#"{"type":"assistant","timestamp":"\#(stamp)","message":{"id":"m","model":"x",\#(usage)}}"#) == nil)
        // A record cut short is not a record.
        #expect(count(String(plain.dropLast(2))) == nil)
    }

    /// Images and compactions reach many megabytes, and a usage record does not. Claude Code's
    /// record carries the reply, so its limit is higher.
    @Test func aLineOverTheLimitIsPassedOverAndTheRecordsAroundItCount() throws {
        let twoMegabytes = String(repeating: "x", count: 2 * 1024 * 1024), nineMegabytes = String(repeating: "x", count: 9 * 1024 * 1024)
        try home.write([Home.codex(total: 15, last: 15), Home.codex(total: 115, last: 100, padding: twoMegabytes),
                        Home.codex(total: 215, last: 100, padding: nineMegabytes), Home.codex(total: 228, last: 13)],
                       to: "rollout-a.jsonl", of: .codex)
        try home.write([Home.grok("a", input: 5), Home.grok("b", input: 100, padding: twoMegabytes),
                        Home.grok("c", input: 100, padding: nineMegabytes), Home.grok("d", input: 7)],
                       to: "project/session/updates.jsonl", of: .grok)
        try home.write([Home.claude("a", input: 1), Home.claude("b", input: 30, reply: twoMegabytes),
                        Home.claude("c", input: 100, reply: nineMegabytes), Home.claude("d", input: 2)],
                       to: "project/session.jsonl", of: .claude)
        #expect(try home.index.read(now: Home.noon, tools: [.codex, .grok, .claude]) == [.codex: 28, .grok: 14, .claude: 36])
    }

    @Test func recordsThatCrossReadBuffersAreEachCountedOnce() throws {
        // 40 replies of about 300 KB end at many offsets inside the reader's buffer, and a line
        // without usage sits between each pair.
        let reply = String(repeating: "word \\\" } ] ", count: 25_000)
        try home.write((1...40).flatMap { turn in
            [Home.claude("m\(turn)", input: turn, reply: reply),
             #"{"type":"user","message":{"content":"\#(String(repeating: "y", count: turn * 4_099))"}}"#]
        }, to: "project/session.jsonl", of: .claude)
        #expect(try home.read(.claude) == (1...40).reduce(0, +) + 40)
    }

    /// A subagent's rollout starts at its parent's running total. The parent's rollout already
    /// holds those tokens.
    @Test func aCodexSubagentCountsOnlyItsOwnRequests() throws {
        try home.write([Home.codex(total: 1_000, last: 1_000), Home.codex(total: 3_000, last: 2_000)], to: "rollout-parent.jsonl", of: .codex)
        try home.write([Home.codex(total: 3_040, last: 40), Home.codex(total: 3_100, last: 60)], to: "rollout-child.jsonl", of: .codex)
        #expect(try home.read(.codex) == 3_100)
    }

    @Test func codexCountsARequestOnItsOwnDayAndOnceAcrossCopiesOfARollout() throws {
        let id = UUID().uuidString
        let rows = [Home.codex(total: 100, last: 100, at: Home.midnight.addingTimeInterval(-1)), Home.codex(total: 110, last: 10)]
        let added = Home.codex(total: 125, last: 15)
        let original = try home.write(rows, to: "rollout-a-\(id).jsonl", of: .codex)
        #expect(try home.read(.codex) == 10)
        try home.append(added + "\n", to: original)
        #expect(try home.read(.codex) == 25)
        // A copy of the rollout under another name holds the same requests.
        try home.write(["{}"] + rows + [added], to: "rollout-b-\(id).jsonl", of: .codex)
        #expect(try home.read(.codex) == 25)
    }

    @Test func openCodeUsesSessionCountersOnlyWhenMessageHistoryHasNoUsage() throws {
        let db = try home.openCodeStore()
        let today = Int(Home.noon.timeIntervalSince1970 * 1000), yesterday = Int(Home.midnight.timeIntervalSince1970 * 1000) - 1
        try db.execute("""
            CREATE TABLE message(id TEXT,session_id TEXT,time_created INTEGER,data TEXT);
            CREATE TABLE session(time_created INTEGER,tokens_input INTEGER,tokens_output INTEGER,
                tokens_reasoning INTEGER,tokens_cache_read INTEGER,tokens_cache_write INTEGER);
            INSERT INTO session VALUES(\(today),100,25,3,10,4);
            """)
        #expect(try home.read(.openCode) == 142)
        try db.execute("""
            INSERT INTO message VALUES('old','s',\(yesterday),'{"role":"assistant","time":{"created":\(yesterday)},"tokens":{"input":8}}');
            """)
        #expect(try home.read(.openCode) == 0)
        try db.execute("""
            INSERT INTO message VALUES('new','s',\(today),'{"role":"assistant","time":{"created":\(today)},"tokens":{"output":5}}');
            """)
        #expect(try home.read(.openCode) == 5)
    }

    @Test func openCodeMigrationCountsARecordOnceAcrossGateways() throws {
        let db = try home.openCodeStore()
        let stamp = Int(Home.noon.timeIntervalSince1970 * 1000)
        try db.execute("""
            CREATE TABLE message(id TEXT,session_id TEXT,time_created INTEGER,data TEXT);
            CREATE TABLE session_message(id TEXT,session_id TEXT,type TEXT,time_created INTEGER,data TEXT);
            INSERT INTO message VALUES('x','s',\(stamp),'{"role":"assistant","time":{"created":\(stamp)},"tokens":{"input":100}}');
            INSERT INTO session_message VALUES('x','s','assistant',\(stamp),'{"time":{"created":\(stamp)},"tokens":{"input":10,"output":4,"cache":{"read":2}}}');
            INSERT INTO message VALUES('y','s',\(stamp),'{"role":"assistant","time":{"created":\(stamp)},"tokens":{"input":3}}');
            """)
        #expect(try home.read(.openCode) == 19)
        try db.execute("DROP TABLE message; DROP TABLE session_message")
        #expect(try home.read(.openCode) == nil)
    }

    // MARK: Today

    @Test func aHalfWrittenRecordCountsOnceItsLineEndsAndNoUsedTokenIsTakenBack() throws {
        let file = try home.write([Home.claude("a", input: 20)], to: "a.jsonl", of: .claude)
        try home.append(Home.claude("b", input: 30), to: file)
        #expect(try home.read(.claude) == 21)
        try home.append("\n", to: file)
        #expect(try home.read(.claude, changes: [file]) == 52)
        // The file is written again with fewer records.
        try home.write([Home.claude("a", input: 20)], to: "a.jsonl", of: .claude)
        #expect(try home.read(.claude) == 52)
        #expect(try home.index.read(now: Home.day(-1, hour: 1), tools: [.claude]) == [.claude: 0])
    }

    /// Codex moves a rollout out of its sessions folder when the user archives the session, and
    /// Claude Code deletes old transcripts. The tokens were still used today.
    @Test func todayKeepsTheTokensOfAnArchivedOrDeletedSession() throws {
        let rollout = try home.write([Home.codex(total: 30, last: 30)], to: "2026/12/22/rollout-a.jsonl", of: .codex)
        let transcript = try home.write([Home.claude("m", input: 4)], to: "project/session.jsonl", of: .claude)
        func read(_ changes: [TokenTool: Set<URL>] = [:]) throws -> TokenUsageIndex.Counts {
            try home.index.read(now: Home.noon, tools: [.codex, .claude], changes: changes)
        }
        #expect(try read() == [.codex: 30, .claude: 5])
        let archive = home.url.appendingPathComponent(".codex/archived_sessions")
        try fm.createDirectory(at: archive, withIntermediateDirectories: true)
        try fm.moveItem(at: rollout, to: archive.appendingPathComponent(rollout.lastPathComponent))
        try fm.removeItem(at: transcript)
        // The file event that names the lost file, then a full look at the folders.
        #expect(try read([.codex: [rollout], .claude: [transcript]]) == [.codex: 30, .claude: 5])
        #expect(try read() == [.codex: 30, .claude: 5])
        #expect(try home.index.projects()["/Users/dev/app"] == [.claude: 5])
    }

    @Test func codexLimitsSurviveADayWithoutCodexActivity() throws {
        let lastNight = Home.midnight.addingTimeInterval(-3600)
        // The weekly window outlives the day that reported it.
        let file = try home.write(["""
            {"type":"event_msg","timestamp":"\(lastNight.ISO8601Format())","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":100},"last_token_usage":{"input_tokens":100}},"rate_limits":{"limit_id":"codex","primary":{"window_minutes":10080,"used_percent":40,"resets_at":\(Int(Home.noon.timeIntervalSince1970) + 86400)}}}}
            """], to: "rollout-last-night.jsonl", of: .codex)
        try fm.setAttributes([.modificationDate: lastNight], ofItemAtPath: file.path)
        #expect(try home.read(.codex) == 0)
        let meters = try home.index.latestCodexPlan()
        #expect(meters.map(\.label) == ["Weekly"])
        #expect(meters.map(\.percent) == [40])
    }

    @MainActor @Test func observesAndCountsAppendsThroughAnAliasedProviderDirectory() async throws {
        let real = home.url.appendingPathComponent("logs")
        try fm.createDirectory(at: real, withIntermediateDirectories: true)
        let root = TokenTool.claude.root(home: home.url)
        try fm.createDirectory(at: root.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.createSymbolicLink(at: root, withDestinationURL: real)
        var observed = false
        let watcher = try #require(TokenSourceWatcher(home: home.url) { tool, paths in
            if tool == .claude && paths?.contains(where: { $0.lastPathComponent == "session.jsonl" }) == true {
                observed = true
            }
        })
        defer { watcher.stop() }
        try home.write([Home.claude("a", input: 4)], to: "session.jsonl", of: .claude)
        for _ in 0..<100 where !observed { try await Task.sleep(for: .milliseconds(100)) }
        #expect(observed)
        #expect(try home.read(.claude) == 5)
    }

    // MARK: Finished days

    @Test func historyCountsEachFinishedDayOnceAndKeepsItAfterTheSourceIsGone() throws {
        try home.write([Home.claude("old", input: 20, at: Home.day(3, hour: 1)), Home.claude("new", input: 10, output: 2, at: Home.day(1, hour: 1)),
                        Home.claude("today", input: 100)], to: "a.jsonl", of: .claude)
        // A resumed session logs the same request again; the fuller copy is the one counted.
        try home.write([Home.claude("old", input: 5, output: 0, at: Home.day(3, hour: 1))], to: "b.jsonl", of: .claude)
        try home.write([Home.codex(total: 100, last: 100, at: Home.day(2, hour: 1)), Home.codex(total: 150, last: 50, at: Home.day(1, hour: 1))],
                       to: "rollout-history.jsonl", of: .codex)
        let yesterday = Int(Home.day(1, hour: 1).timeIntervalSince1970 * 1000)
        try home.openCodeStore().execute("""
            CREATE TABLE message(id TEXT,session_id TEXT,time_created INTEGER,data TEXT);
            INSERT INTO message VALUES('m','s',\(yesterday),'{"role":"assistant","time":{"created":\(yesterday)},"tokens":{"input":7}}');
            """)
        func history() throws -> [TokenTool: [Int]] { try home.index.history(now: Home.noon) }

        let first = try history()
        #expect(first[.claude]?.count == TokenUsageIndex.historyDays)
        #expect(first[.claude]?.suffix(3) == [21, 0, 12])
        #expect(first[.codex]?.suffix(3) == [0, 100, 50])
        #expect(first[.openCode]?.suffix(2) == [0, 7])
        // Grok has no records here, so it has no entry instead of a row of zeros.
        #expect(first[.grok] == nil)
        try fm.removeItem(at: home.url.appendingPathComponent(".claude"))
        #expect(try history()[.claude]?.suffix(3) == [21, 0, 12])
        // A missing earlier day is read again without touching the days that are saved.
        try fm.createDirectory(at: TokenTool.claude.root(home: home.url), withIntermediateDirectories: true)
        try SQLiteDatabase(path: home.cache.appendingPathComponent("history.sqlite").path)
            .execute("DELETE FROM totals WHERE tool='Claude Code' AND day=\(TokenRecord.localDay(Home.day(2, hour: 1)))")
        #expect(try history()[.claude]?.suffix(3) == [21, 0, 12])
    }

    /// YEN 1.313 saved finished days with a subagent's parent and Grok's reasoning counted again.
    @Test func daysSavedUnderTheOldCountingRulesAreReadAgain() throws {
        try home.write([Home.codex(total: 1050, last: 50, at: Home.day(1, hour: 1))], to: "rollout-subagent.jsonl", of: .codex)
        try fm.createDirectory(at: home.cache, withIntermediateDirectories: true)
        let day = TokenRecord.localDay(Home.day(1, hour: 1))
        try SQLiteDatabase(path: home.cache.appendingPathComponent("history.sqlite").path).execute("""
            CREATE TABLE totals(tool TEXT,day INTEGER,n INTEGER,PRIMARY KEY(tool,day)) WITHOUT ROWID;
            CREATE TABLE hours(tool TEXT,day INTEGER,hour INTEGER,n INTEGER,PRIMARY KEY(tool,day,hour)) WITHOUT ROWID;
            INSERT INTO totals VALUES('\(TokenTool.codex.rawValue)',\(day),1050);
            INSERT INTO hours VALUES('\(TokenTool.codex.rawValue)',\(day),1,1050);
            PRAGMA user_version=2;
            """)
        #expect(try home.index.history(now: Home.noon)[.codex]?.last == 50)
        #expect(try home.index.rhythm(now: Home.noon).reduce(0, +) == 50)
    }

    /// The menu reads the finished day the moment it ends, while a tool can still be writing the
    /// last reply of that day.
    @Test func aDayIsFinalOnlyOnceItsLastRecordsHadTimeToArrive() throws {
        let replies = ["m1", "m2"].map { Home.claude($0, input: 4, at: Home.midnight.addingTimeInterval(-2)) }
        func yesterday(minutes: Double) throws -> Int? {
            try home.index.history(now: Home.midnight.addingTimeInterval(minutes * 60))[.claude]?.last
        }
        try home.write([replies[0]], to: "project/session.jsonl", of: .claude)
        #expect(try yesterday(minutes: 0) == 5)
        let file = try home.write(replies, to: "project/session.jsonl", of: .claude)
        #expect(try yesterday(minutes: 15) == 10)
        try fm.removeItem(at: file)
        #expect(try yesterday(minutes: 20) == 10)
    }

    // MARK: Concurrent reads

    /// The first read after an update takes half a minute, while the user's first shells start.
    @MainActor @Test func aReadKeepsItsLowPriorityWhileTheMenuWaitsForIt() async {
        let (results, finished) = AsyncStream<(priority: TaskPriority, onMain: Bool)>.makeStream()
        _ = TokenUsageIndex.inBackground { () -> (priority: TaskPriority, onMain: Bool) in
            Thread.sleep(forTimeInterval: 0.2)
            return (Task.currentPriority, Thread.isMainThread)
        } then: { finished.yield($0); finished.finish() }
        var reads = 0
        for await read in results {
            reads += 1
            #expect(read.priority == .utility)
            #expect(!read.onMain)
        }
        #expect(reads == 1)
    }

    /// Two reads of one index overlap when the user switches the menu off and on while a read runs,
    /// and the first reads of a new index create its tables. A canceled read still reads the Codex
    /// plan through its own connection. No read may fail with "database is locked".
    @Test(arguments: [false, true])
    func overlappingReadsOfOneIndexAllSucceed(whileThePlanIsRead: Bool) async throws {
        var failures: [String] = []
        for _ in 0..<40 {
            let home = try TokenRecordHome()
            try home.write([Home.claude("m", input: 4)], to: "project/session.jsonl", of: .claude)
            let index = home.index
            if whileThePlanIsRead { _ = try home.read(.claude) }
            let planReaders = (0..<(whileThePlanIsRead ? 3 : 0)).map { _ in
                Task.detached { for _ in 0..<20 { _ = try? index.latestCodexPlan() } }
            }
            let reads = (0..<4).map { _ in
                Task.detached { () -> String? in
                    do {
                        let counts = try index.read(now: Home.noon, tools: [.claude])
                        return counts == [.claude: 5] ? nil : "counted \(counts)"
                    } catch {
                        return "\(error)"
                    }
                }
            }
            for read in reads {
                if let failure = await read.value { failures.append(failure) }
            }
            for reader in planReaders { await reader.value }
        }
        #expect(failures.isEmpty, "\(failures.count) of 160 reads failed: \(Set(failures))")
    }
}
