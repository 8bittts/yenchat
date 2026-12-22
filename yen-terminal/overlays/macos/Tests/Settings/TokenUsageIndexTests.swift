import Foundation
import Testing
@testable import YEN

struct TokenUsageIndexTests {
    @Test func largeCompactionBetweenCodexCountsKeepsProviderAvailable() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let root = TokenTool.codex.root(home: home)
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        let now = Date()
        let stamp = now.ISO8601Format()
        func row(_ total: Int, _ last: Int) -> String {
            """
            {"timestamp":"\(stamp)","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":\(total)},"last_token_usage":{"input_tokens":\(last)}}}}
            """
        }
        let compacted = """
            {"timestamp":"\(stamp)","ordinal":42,"type":"compacted","payload":{"message":"\(String(repeating: "x", count: 9 * 1024 * 1024))"}}
            """
        let file = root.appendingPathComponent("rollout-large.jsonl")
        try Data(([row(15, 15), compacted, row(28, 13)].joined(separator: "\n") + "\n").utf8).write(to: file)
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        #expect(try index.read(now: now, tools: [.codex])[.codex] == 28)
    }

    @Test func oversizedImageRecordBetweenGrokTurnsKeepsProviderAvailable() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let file = TokenTool.grok.root(home: home).appendingPathComponent("project/session/updates.jsonl")
        try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        let now = Date()
        func turn(_ id: String, _ input: Int) -> String {
            """
            {"_meta":{"agentTimestampMs":\(Int(now.timeIntervalSince1970 * 1000)),"eventId":"\(id)"},"params":{"update":{"sessionUpdate":"turn_completed","usage":{"modelUsage":{"one":{"inputTokens":\(input),"outputTokens":1}}}}}}
            """
        }
        // Grok Build stores a pasted image as one record; real ones exceed 14 MB.
        let image = """
            {"params":{"update":{"sessionUpdate":"user_message_chunk","content":{"type":"image","data":"\(String(repeating: "x", count: 9 * 1024 * 1024))"}}}}
            """
        try Data(([turn("a", 5), image, turn("b", 7)].joined(separator: "\n") + "\n").utf8).write(to: file)
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        #expect(try index.read(now: now, tools: [.grok])[.grok] == 14)
    }

    @Test func recordsThatCrossReadBuffersAreEachCountedOnce() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let file = TokenTool.claude.root(home: home).appendingPathComponent("project/session.jsonl")
        try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        let now = Date()
        let stamp = now.ISO8601Format()
        // 40 replies of about 300 KB end at many offsets inside the reader's buffer, and a line
        // without usage sits between each pair.
        let reply = String(repeating: "word \\\" } ] ", count: 25_000)
        var rows: [String] = []
        for turn in 1...40 {
            rows.append("""
                {"type":"assistant","timestamp":"\(stamp)","requestId":"r\(turn)","message":{"id":"m\(turn)","model":"claude-sonnet","content":[{"type":"text","text":"\(reply)"}],"usage":{"input_tokens":\(turn),"output_tokens":1}}}
                """)
            rows.append(#"{"type":"user","message":{"content":"\#(String(repeating: "y", count: turn * 4_099))"}}"#)
        }
        try Data((rows.joined(separator: "\n") + "\n").utf8).write(to: file)
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        #expect(try index.read(now: now, tools: [.claude])[.claude] == (1...40).reduce(0, +) + 40)
    }

    @Test func recordLimitFollowsTheTool() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let now = Date()
        let stamp = now.ISO8601Format()
        let twoMegabytes = String(repeating: "x", count: 2 * 1024 * 1024)
        #expect(TokenTool.grok.recordLimit < twoMegabytes.utf8.count)
        #expect(TokenTool.claude.recordLimit > twoMegabytes.utf8.count)

        // Grok's usage records are under 1 KB, so a 2 MB line is never one and is not counted.
        let grok = TokenTool.grok.root(home: home).appendingPathComponent("project/session/updates.jsonl")
        try fm.createDirectory(at: grok.deletingLastPathComponent(), withIntermediateDirectories: true)
        func turn(_ id: String, _ input: Int, padding: String = "") -> String {
            """
            {"_meta":{"agentTimestampMs":\(Int(now.timeIntervalSince1970 * 1000)),"eventId":"\(id)"},"padding":"\(padding)","params":{"update":{"sessionUpdate":"turn_completed","usage":{"modelUsage":{"one":{"inputTokens":\(input),"outputTokens":1}}}}}}
            """
        }
        try Data(([turn("a", 5), turn("large", 100, padding: twoMegabytes), turn("b", 7)].joined(separator: "\n") + "\n").utf8)
            .write(to: grok)

        // A Claude Code record carries the reply, so the same size is still a usage record.
        let claude = TokenTool.claude.root(home: home).appendingPathComponent("project/session.jsonl")
        try fm.createDirectory(at: claude.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("""
            {"type":"assistant","timestamp":"\(stamp)","requestId":"r","message":{"id":"m","model":"claude-sonnet","content":[{"type":"text","text":"\(twoMegabytes)"}],"usage":{"input_tokens":30,"output_tokens":3}}}

            """.utf8).write(to: claude)

        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        let counts = try index.read(now: now, tools: [.grok, .claude])
        #expect(counts[.grok] == 14)
        #expect(counts[.claude] == 33)
    }

    @Test func claudeRecordsCountTheSameWhateverSurroundsTheirUsage() throws {
        let stamp = Date().ISO8601Format()
        let day = try #require(Calendar.current.dateInterval(of: .day, for: Date()))
        func count(_ line: String) -> Int? { TokenRecord.decode(Data(line.utf8), tool: .claude, day: day).first?.count }
        let usage = #""usage":{"input_tokens":4,"cache_read_input_tokens":2,"cache_creation":{"ephemeral_5m_input_tokens":1,"ephemeral_1h_input_tokens":1},"output_tokens":3}"#
        let plain = #"{"type":"assistant","timestamp":"\#(stamp)","requestId":"r","message":{"id":"m","model":"claude-sonnet",\#(usage)}}"#
        #expect(count(plain) == 11)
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

    @Test func markerSearchFindsTextAnywhereInARecord() {
        func contains(_ text: String, _ needle: String) -> Bool {
            Data(text.utf8).withUnsafeBytes { TokenRecord.contains($0, Array(needle.utf8)) }
        }
        #expect(contains(#""usage" at the start"#, #""usage""#))
        #expect(contains(#"at the end "usage""#, #""usage""#))
        #expect(contains(String(repeating: "\"usag", count: 500) + "\"usage\"" + "tail", #""usage""#))
        #expect(!contains(#""usag" "usage "usag\e""#, #""usage""#))
        #expect(!contains("", #""usage""#))
    }

    @Test func codexLimitsSurviveADayWithoutCodexActivity() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let root = TokenTool.codex.root(home: home)
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        let now = Date(), lastNight = Calendar.current.startOfDay(for: now).addingTimeInterval(-3600)
        let file = root.appendingPathComponent("rollout-last-night.jsonl")
        // The weekly window outlives the day that reported it.
        let row = """
            {"type":"event_msg","timestamp":"\(lastNight.ISO8601Format())","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":100},"last_token_usage":{"input_tokens":100}},"rate_limits":{"limit_id":"codex","primary":{"window_minutes":10080,"used_percent":40,"resets_at":\(Int(now.timeIntervalSince1970) + 86400)}}}}
            """
        try Data((row + "\n").utf8).write(to: file)
        try fm.setAttributes([.modificationDate: lastNight], ofItemAtPath: file.path)
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        #expect(try index.read(now: now, tools: [.codex])[.codex] == 0)
        let meters = try index.latestCodexPlan()
        #expect(meters.map(\.label) == ["Weekly"])
        #expect(meters.map(\.percent) == [40])
    }

    @Test func resumedSessionsMatchReferenceProviderTotals() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let instant = Date()
        let stamp = instant.ISO8601Format()
        func write(_ path: String, _ rows: String) throws {
            let file = home.appendingPathComponent(path)
            try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data((rows + "\n").utf8).write(to: file)
        }
        try write(".claude/projects/a.jsonl", """
        {"type":"assistant","timestamp":"\(stamp)","requestId":"r","message":{"id":"a","model":"claude-sonnet","usage":{"input_tokens":100,"output_tokens":1}}}
        {"type":"assistant","timestamp":"\(stamp)","requestId":"r","message":{"id":"a","model":"claude-sonnet","usage":{"input_tokens":5,"output_tokens":9}}}
        {"type":"assistant","timestamp":"\(stamp)","requestId":"","message":{"id":"a","model":"claude-sonnet","usage":{"input_tokens":500,"output_tokens":1}}}
        """)
        try write(".codex/sessions/rollout-example.jsonl", """
        {"type":"event_msg","timestamp":"\(stamp)","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":100,"cached_input_tokens":90,"output_tokens":2},"last_token_usage":{"input_tokens":100,"cached_input_tokens":90,"output_tokens":2}}}}
        {"type":"event_msg","timestamp":"\(stamp)","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":50,"cached_input_tokens":0,"output_tokens":2},"last_token_usage":{"input_tokens":50,"cached_input_tokens":0,"output_tokens":2}}}}
        """)
        try write(".grok/sessions/project/session/updates.jsonl", """
        {"timestamp":\(instant.timeIntervalSince1970),"_meta":{"eventId":"turn"},"params":{"sessionId":"session","update":{"sessionUpdate":"turn_completed","prompt_id":"prompt","usage":{"modelUsage":{"one":{"inputTokens":5,"outputTokens":1}}}}}}
        {"timestamp":\(instant.timeIntervalSince1970),"_meta":{"eventId":"turn"},"params":{"sessionId":"session","update":{"sessionUpdate":"turn_completed","prompt_id":"prompt","usage":{"modelUsage":{"two":{"inputTokens":7,"outputTokens":3}}}}}}
        """)
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        let counts = try index.read(now: instant, tools: Set(TokenTool.allCases))
        #expect(counts[.claude] == 14)
        #expect(counts[.codex] == 154)
        #expect(counts[.grok] == 16)
    }

    @Test func todayCountsSurvivePartialLinesReplayAndRotation() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        let tools = Set(TokenTool.allCases)
        let instant = Date()
        let timestamp = instant.ISO8601Format()
        let roots = tools.map { $0.root(home: home) }
        for root in roots { try fm.createDirectory(at: root, withIntermediateDirectories: true) }
        let claude = TokenTool.claude.root(home: home).appendingPathComponent("a.jsonl")
        let first = """
        {"type":"assistant","timestamp":"\(timestamp)","requestId":"r","message":{"id":"a","model":"claude-sonnet","usage":{"input_tokens":12,"output_tokens":4,"cache_read_input_tokens":5,"cache_creation_input_tokens":6}}}
        """
        try Data((first + "\n" + first + "\n" + first.replacingOccurrences(of: "\"a\"", with: "\"b\"")).utf8).write(to: claude)
        let codex = TokenTool.codex.root(home: home).appendingPathComponent("rollout-test.jsonl")
        // A count that repeats the session's total is a refresh of the limits, not a request.
        func request(total: Int, last: Int) -> String {
            """
            {"type":"event_msg","timestamp":"\(timestamp)","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":\(total),"cached_input_tokens":7,"output_tokens":3,"reasoning_output_tokens":2},"last_token_usage":{"input_tokens":\(last),"cached_input_tokens":7,"output_tokens":3,"reasoning_output_tokens":2}}}}
            """
        }
        let requests = [request(total: 97, last: 97), request(total: 97, last: 97), request(total: 117, last: 17)]
        try Data((requests.joined(separator: "\n") + "\n").utf8).write(to: codex)
        let grok = TokenTool.grok.root(home: home).appendingPathComponent("updates.jsonl")
        // Reasoning is part of the output, so the turn's own total is input plus output.
        let turn = """
        {"_meta":{"agentTimestampMs":\(Int(instant.timeIntervalSince1970 * 1000)),"eventId":"x"},"params":{"update":{"sessionUpdate":"turn_completed","usage":{"modelUsage":{"one":{"inputTokens":12,"cachedReadTokens":4,"outputTokens":8,"reasoningTokens":1,"totalTokens":20}}}}}}
        """
        try Data((turn + "\n" + turn + "\n").utf8).write(to: grok)
        let counts = try index.read(now: instant, tools: tools)
        #expect(counts == [.claude: 27, .codex: 120, .grok: 20])
        let append = try FileHandle(forWritingTo: claude)
        try append.seekToEnd()
        try append.write(contentsOf: Data([10]))
        try append.close()
        #expect(try index.read(now: instant, tools: [.claude], changes: [.claude: [claude]])[.claude] == 54)
        // A file written again with fewer records takes no used token back.
        try Data((first + "\n").utf8).write(to: claude, options: .atomic)
        #expect(try index.read(now: instant, tools: [.claude])[.claude] == 54)
        let tomorrow = try #require(Calendar.current.date(byAdding: .day, value: 1, to: instant))
        #expect(try index.read(now: tomorrow, tools: [.claude])[.claude] == 0)
    }

    @Test func codexCountsARequestOnItsOwnDayAndOnceAcrossCopiesOfARollout() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let root = TokenTool.codex.root(home: home)
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        let now = Date(), yesterday = Calendar.current.startOfDay(for: now).addingTimeInterval(-1)
        func row(_ total: Int, _ last: Int, _ date: Date) -> String {
            """
            {"type":"event_msg","timestamp":"\(date.ISO8601Format())","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":\(total)},"last_token_usage":{"input_tokens":\(last)}}}}
            """ + "\n"
        }
        let uuid = UUID().uuidString
        let original = root.appendingPathComponent("rollout-a-\(uuid).jsonl")
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        let first = row(100, 100, yesterday) + row(110, 10, now)
        try Data(first.utf8).write(to: original)
        #expect(try index.read(now: now, tools: [.codex])[.codex] == 10)
        let handle = try FileHandle(forWritingTo: original)
        try handle.seekToEnd()
        try handle.write(contentsOf: Data(row(125, 15, now).utf8))
        try handle.close()
        #expect(try index.read(now: now, tools: [.codex])[.codex] == 25)
        // A copy of the rollout under another name holds the same requests.
        try Data(("{}\n" + first + row(125, 15, now)).utf8).write(to: root.appendingPathComponent("rollout-b-\(uuid).jsonl"))
        #expect(try index.read(now: now, tools: [.codex])[.codex] == 25)
    }

    /// Codex moves a rollout out of its sessions folder when the user archives the session, and
    /// Claude Code deletes old transcripts. The tokens were still used today.
    @Test func todayKeepsTheTokensOfAnArchivedOrDeletedSession() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let stamp = Date().ISO8601Format()
        let rollout = TokenTool.codex.root(home: home).appendingPathComponent("2026/12/22/rollout-a.jsonl")
        let transcript = TokenTool.claude.root(home: home).appendingPathComponent("project/session.jsonl")
        for (file, row) in [
            (rollout, #"{"type":"event_msg","timestamp":"\#(stamp)","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":30},"last_token_usage":{"input_tokens":30}}}}"#),
            (transcript, #"{"type":"assistant","timestamp":"\#(stamp)","cwd":"/Users/dev/app","requestId":"r","message":{"id":"m","model":"claude-sonnet","usage":{"input_tokens":4,"output_tokens":1}}}"#),
        ] {
            try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data((row + "\n").utf8).write(to: file)
        }
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        #expect(try index.read(tools: [.codex, .claude]) == [.codex: 30, .claude: 5])
        let archive = home.appendingPathComponent(".codex/archived_sessions")
        try fm.createDirectory(at: archive, withIntermediateDirectories: true)
        try fm.moveItem(at: rollout, to: archive.appendingPathComponent(rollout.lastPathComponent))
        try fm.removeItem(at: transcript)
        // The file event that names the lost file, then a full look at the folders.
        #expect(try index.read(tools: [.codex, .claude], changes: [.codex: [rollout], .claude: [transcript]]) == [.codex: 30, .claude: 5])
        #expect(try index.read(tools: [.codex, .claude]) == [.codex: 30, .claude: 5])
        #expect(try index.projects()["/Users/dev/app"] == [.claude: 5])
    }

    /// A subagent's rollout starts at its parent's running total. The parent's rollout already
    /// holds those tokens.
    @Test func aCodexSubagentCountsOnlyItsOwnRequests() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let root = TokenTool.codex.root(home: home)
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        let stamp = Date().ISO8601Format()
        func write(_ requests: [(total: Int, last: Int)]) throws {
            let rows = requests.map { """
                {"type":"event_msg","timestamp":"\(stamp)","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":\($0.total)},"last_token_usage":{"input_tokens":\($0.last)}}}}
                """ }
            try Data((rows.joined(separator: "\n") + "\n").utf8)
                .write(to: root.appendingPathComponent("rollout-\(UUID().uuidString).jsonl"))
        }
        try write([(1_000, 1_000), (3_000, 2_000)])
        try write([(3_040, 40), (3_100, 60)])
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        #expect(try index.read(tools: [.codex])[.codex] == 3_100)
    }

    @Test func historyCountsEachFinishedDayOnceAndKeepsItAfterTheSourceIsGone() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let calendar = Calendar.current, now = Date(), today = calendar.startOfDay(for: now)
        func at(_ daysAgo: Int) -> Date { calendar.date(byAdding: .day, value: -daysAgo, to: today)!.addingTimeInterval(3600) }
        func write(_ path: String, _ rows: [String]) throws {
            let file = home.appendingPathComponent(path)
            try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data((rows.joined(separator: "\n") + "\n").utf8).write(to: file)
        }
        func claude(_ id: String, _ date: Date, input: Int, output: Int) -> String {
            """
            {"type":"assistant","timestamp":"\(date.ISO8601Format())","requestId":"r","message":{"id":"\(id)","model":"claude-sonnet","usage":{"input_tokens":\(input),"output_tokens":\(output)}}}
            """
        }
        func codex(_ total: Int, _ last: Int, _ date: Date) -> String {
            """
            {"type":"event_msg","timestamp":"\(date.ISO8601Format())","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":\(total)},"last_token_usage":{"input_tokens":\(last)}}}}
            """
        }
        try write(".claude/projects/a.jsonl", [claude("old", at(3), input: 20, output: 1), claude("new", at(1), input: 10, output: 2),
                                               claude("today", now, input: 100, output: 1)])
        // A resumed session logs the same request again; the fuller copy is the one counted.
        try write(".claude/projects/b.jsonl", [claude("old", at(3), input: 5, output: 0)])
        try write(".codex/sessions/rollout-history.jsonl", [codex(100, 100, at(2)), codex(150, 50, at(1))])
        let store = TokenTool.openCode.root(home: home)
        try fm.createDirectory(at: store, withIntermediateDirectories: true)
        try SQLiteDatabase(path: store.appendingPathComponent("opencode.db").path).execute("""
            CREATE TABLE message(id TEXT,session_id TEXT,time_created INTEGER,data TEXT);
            INSERT INTO message VALUES('m','s',\(Int(at(1).timeIntervalSince1970 * 1000)),'{"role":"assistant","time":{"created":\(Int(at(1).timeIntervalSince1970 * 1000))},"tokens":{"input":7}}');
            """)
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        let history = try index.history(now: now)
        #expect(history[.claude]?.count == TokenUsageIndex.historyDays)
        #expect(history[.claude]?.suffix(3) == [21, 0, 12])
        #expect(history[.codex]?.suffix(3) == [0, 100, 50])
        #expect(history[.openCode]?.suffix(2) == [0, 7])
        // Grok has no records here, so it has no entry instead of a row of zeros.
        #expect(history[.grok] == nil)
        try fm.removeItem(at: home.appendingPathComponent(".claude"))
        #expect(try index.history(now: now)[.claude]?.suffix(3) == [21, 0, 12])
        // A missing earlier day is read again without touching the days that are saved.
        try fm.createDirectory(at: TokenTool.claude.root(home: home), withIntermediateDirectories: true)
        try SQLiteDatabase(path: home.appendingPathComponent("cache/history.sqlite").path)
            .execute("DELETE FROM totals WHERE tool='Claude Code' AND day=\(TokenRecord.localDay(at(2)))")
        #expect(try index.history(now: now)[.claude]?.suffix(3) == [21, 0, 12])
    }

    /// YEN 1.313 saved finished days with a subagent's parent and Grok's reasoning counted again.
    @Test func daysSavedUnderTheOldCountingRulesAreReadAgain() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let today = Calendar.current.startOfDay(for: Date())
        let yesterday = Calendar.current.date(byAdding: .day, value: -1, to: today)!, day = TokenRecord.localDay(yesterday)
        let rollout = TokenTool.codex.root(home: home).appendingPathComponent("rollout-subagent.jsonl")
        try fm.createDirectory(at: rollout.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(("""
            {"type":"event_msg","timestamp":"\(yesterday.addingTimeInterval(3600).ISO8601Format())","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":1050},"last_token_usage":{"input_tokens":50}}}}
            """ + "\n").utf8).write(to: rollout)
        let cache = home.appendingPathComponent("cache")
        try fm.createDirectory(at: cache, withIntermediateDirectories: true)
        try SQLiteDatabase(path: cache.appendingPathComponent("history.sqlite").path).execute("""
            CREATE TABLE totals(tool TEXT,day INTEGER,n INTEGER,PRIMARY KEY(tool,day)) WITHOUT ROWID;
            CREATE TABLE hours(tool TEXT,day INTEGER,hour INTEGER,n INTEGER,PRIMARY KEY(tool,day,hour)) WITHOUT ROWID;
            INSERT INTO totals VALUES('\(TokenTool.codex.rawValue)',\(day),1050);
            INSERT INTO hours VALUES('\(TokenTool.codex.rawValue)',\(day),1,1050);
            PRAGMA user_version=2;
            """)
        let index = TokenUsageIndex(home: home, directory: cache)
        let now = today.addingTimeInterval(3600)
        #expect(try index.history(now: now)[.codex]?.last == 50)
        #expect(try index.rhythm(now: now).reduce(0, +) == 50)
    }

    /// The menu reads the finished day the moment it ends, while a tool can still be writing the
    /// last reply of that day.
    @Test func aDayIsFinalOnlyOnceItsLastRecordsHadTimeToArrive() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let file = TokenTool.claude.root(home: home).appendingPathComponent("project/session.jsonl")
        try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        let midnight = Calendar.current.startOfDay(for: Date())
        func write(_ replies: Int) throws {
            let rows = (1...replies).map { """
                {"type":"assistant","timestamp":"\(midnight.addingTimeInterval(-2).ISO8601Format())","requestId":"r","message":{"id":"m\($0)","model":"claude-sonnet","usage":{"input_tokens":4,"output_tokens":1}}}
                """ }
            try Data((rows.joined(separator: "\n") + "\n").utf8).write(to: file)
        }
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        func yesterday(minutes: Double) throws -> Int? { try index.history(now: midnight.addingTimeInterval(minutes * 60))[.claude]?.last }
        try write(1)
        #expect(try yesterday(minutes: 0) == 5)
        try write(2)
        #expect(try yesterday(minutes: 15) == 10)
        try fm.removeItem(at: file)
        #expect(try yesterday(minutes: 20) == 10)
    }

    @MainActor @Test func observesAndCountsAppendsThroughAnAliasedProviderDirectory() async throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let real = home.appendingPathComponent("logs")
        try fm.createDirectory(at: real, withIntermediateDirectories: true)
        let root = TokenTool.claude.root(home: home)
        try fm.createDirectory(at: root.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.createSymbolicLink(at: root, withDestinationURL: real)
        let file = root.appendingPathComponent("session.jsonl")
        var observed = false
        let watcher = try #require(TokenSourceWatcher(home: home) { tool, paths in
            if tool == .claude && paths?.contains(where: { $0.lastPathComponent == file.lastPathComponent }) == true {
                observed = true
            }
        })
        defer { watcher.stop() }
        let now = Date()
        let row = """
            {"type":"assistant","timestamp":"\(now.ISO8601Format())","requestId":"r","message":{"id":"a","model":"claude-sonnet","usage":{"input_tokens":3,"output_tokens":2}}}
            """
        try Data((row + "\n").utf8).write(to: file)
        for _ in 0..<100 where !observed { try await Task.sleep(for: .milliseconds(100)) }
        #expect(observed)
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        #expect(try index.read(now: now, tools: [.claude])[.claude] == 5)
    }

    @Test func openCodeUsesSessionCountersOnlyWhenMessageHistoryHasNoUsage() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let root = TokenTool.openCode.root(home: home)
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        let db = try SQLiteDatabase(path: root.appendingPathComponent("opencode.db").path)
        let now = Date()
        let today = Int(now.timeIntervalSince1970 * 1000)
        let yesterday = Int(Calendar.current.startOfDay(for: now).timeIntervalSince1970 * 1000) - 1
        try db.execute("""
            CREATE TABLE message(id TEXT,session_id TEXT,time_created INTEGER,data TEXT);
            CREATE TABLE session(time_created INTEGER,tokens_input INTEGER,tokens_output INTEGER,
                tokens_reasoning INTEGER,tokens_cache_read INTEGER,tokens_cache_write INTEGER);
            INSERT INTO session VALUES(\(today),100,25,3,10,4);
            """)
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        func count() throws -> Int? { try index.read(now: now, tools: [.openCode])[.openCode] }
        #expect(try count() == 142)
        try db.execute("""
            INSERT INTO message VALUES('old','s',\(yesterday),'{"role":"assistant","time":{"created":\(yesterday)},"tokens":{"input":8}}');
            """)
        #expect(try count() == 0)
        try db.execute("""
            INSERT INTO message VALUES('new','s',\(today),'{"role":"assistant","time":{"created":\(today)},"tokens":{"output":5}}');
            """)
        #expect(try count() == 5)
    }

    @Test func openCodeMigrationCountsARecordOnceAcrossGateways() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: home) }
        let root = TokenTool.openCode.root(home: home)
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        let url = root.appendingPathComponent("opencode.db")
        let db = try SQLiteDatabase(path: url.path)
        let stamp = Int(Date().timeIntervalSince1970 * 1000)
        try db.execute("""
            CREATE TABLE message(id TEXT,session_id TEXT,time_created INTEGER,data TEXT);
            CREATE TABLE session_message(id TEXT,session_id TEXT,type TEXT,time_created INTEGER,data TEXT);
            INSERT INTO message VALUES('x','s',\(stamp),'{"role":"assistant","time":{"created":\(stamp)},"tokens":{"input":100}}');
            INSERT INTO session_message VALUES('x','s','assistant',\(stamp),'{"time":{"created":\(stamp)},"tokens":{"input":10,"output":4,"cache":{"read":2}}}');
            INSERT INTO message VALUES('y','s',\(stamp),'{"role":"assistant","time":{"created":\(stamp)},"tokens":{"input":3}}');
            """)
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        #expect(try index.read(tools: [.openCode])[.openCode] == 19)
        try db.execute("DROP TABLE message; DROP TABLE session_message")
        #expect(try index.read(tools: [.openCode])[.openCode] == nil)
    }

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

    /// Two reads of one index can overlap in the shipped menu: switching the
    /// menu off and on while a read runs starts a new read before the
    /// cancelled one has stopped. Neither may fail with "database is locked",
    /// including the first reads of a new index, which create its tables.
    @Test func overlappingReadsOfOneIndexAllSucceed() async throws {
        let fm = FileManager.default
        let line = """
            {"type":"assistant","timestamp":"\(Date().ISO8601Format())","requestId":"r","message":{"id":"m","model":"claude-sonnet","usage":{"input_tokens":4,"output_tokens":1}}}

            """
        var failures: [String] = []
        for _ in 0..<40 {
            let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? fm.removeItem(at: home) }
            let file = TokenTool.claude.root(home: home).appendingPathComponent("project/session.jsonl")
            try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(line.utf8).write(to: file)
            let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
            let reads = (0..<4).map { _ in
                Task.detached { () -> String? in
                    do {
                        let counts = try index.read(tools: [.claude])
                        return counts[.claude] == 5 ? nil : "counted \(String(describing: counts[.claude]))"
                    } catch {
                        return "\(error)"
                    }
                }
            }
            for read in reads {
                if let failure = await read.value { failures.append(failure) }
            }
        }
        #expect(failures.isEmpty, "\(failures.count) of 160 reads failed: \(Set(failures))")
    }

    /// The menu's worker reads the Codex plan through a read-only connection
    /// after its read, and a cancelled worker still does it. The next read of
    /// the index must not fail while that connection is open.
    @Test func aReadBesideThePlanReaderSucceeds() async throws {
        let fm = FileManager.default
        let line = """
            {"type":"assistant","timestamp":"\(Date().ISO8601Format())","requestId":"r","message":{"id":"m","model":"claude-sonnet","usage":{"input_tokens":4,"output_tokens":1}}}

            """
        var failures: [String] = []
        for _ in 0..<40 {
            let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? fm.removeItem(at: home) }
            let file = TokenTool.claude.root(home: home).appendingPathComponent("project/session.jsonl")
            try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(line.utf8).write(to: file)
            let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
            _ = try index.read(tools: [.claude])
            let planReaders = (0..<3).map { _ in
                Task.detached { for _ in 0..<20 { _ = try? index.latestCodexPlan() } }
            }
            let reads = (0..<3).map { _ in
                Task.detached { () -> String? in
                    do {
                        let counts = try index.read(tools: [.claude])
                        return counts[.claude] == 5 ? nil : "counted \(String(describing: counts[.claude]))"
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
        #expect(failures.isEmpty, "\(failures.count) of 120 reads failed: \(Set(failures))")
    }
}
