import Foundation
import Testing
@testable import YEN

/// Per-folder counts, today's hours, Grok turns still running and the weekday-hour chart.
struct TokenProjectUsageTests {
    private typealias Home = TokenRecordHome
    private let home: TokenRecordHome
    private let fm = FileManager.default

    init() throws { home = try TokenRecordHome() }

    @Test func eachToolsUsageLandsOnItsWorkingFolder() throws {
        try home.write([Home.claude("1", input: 10), Home.claude("2", input: 20, cwd: "/Users/dev/site/")], to: "-Users-dev-app/one.jsonl", of: .claude)
        let stamp = Home.noon.ISO8601Format()
        try home.write([
            #"{"timestamp":"\#(stamp)","type":"session_meta","payload":{"cwd":"/Users/dev/app","base_instructions":"x"}}"#,
            Home.codex(total: 5, last: 5),
            #"{"timestamp":"\#(stamp)","type":"turn_context","payload":{"cwd":"/Users/dev/tool"}}"#,
            Home.codex(total: 12, last: 7),
        ], to: "2026/11/23/rollout-a.jsonl", of: .codex)
        try home.write([Home.grok("a", input: 6)], to: "%2FUsers%2Fdev%2Fapp/sess/updates.jsonl", of: .grok)

        #expect(try home.index.read(now: Home.noon, tools: [.claude, .codex, .grok]) == [.claude: 32, .codex: 12, .grok: 7])
        #expect(try home.index.projects() == [
            "/Users/dev/app": [.claude: 11, .codex: 5, .grok: 7], "/Users/dev/site": [.claude: 21], "/Users/dev/tool": [.codex: 7],
        ])
        #expect(try home.index.hours()[12] == 51)
    }

    @Test(arguments: [
        ("/Users/dev/app", "app"),
        ("/Users/dev/one/site", "one/site"),
        ("/Users/dev/two/site", "two/site"),
        ("/Users/dev/a/web/src", "a/web/src"),
        ("/Users/dev/b/web/src", "b/web/src"),
        ("/", "/"),
    ])
    func topFoldersWithOneNameShowWhereTheyDiffer(path: String, title: String) {
        let paths = [
            "/Users/dev/app", "/Users/dev/one/site", "/Users/dev/two/site",
            "/Users/dev/a/web/src", "/Users/dev/b/web/src", "/",
        ]
        #expect(TokenUsageOverview.folderTitle(path, among: paths) == title)
    }

    @Test func openCodeUsageLandsOnItsSessionFolder() throws {
        let stamp = Int(Home.noon.timeIntervalSince1970 * 1000)
        try home.openCodeStore().execute("""
            CREATE TABLE session(id TEXT PRIMARY KEY,directory TEXT);
            CREATE TABLE session_v2(id TEXT PRIMARY KEY,directory TEXT);
            CREATE TABLE session_message(id TEXT,session_id TEXT,type TEXT,time_created INTEGER,data TEXT);
            INSERT INTO session VALUES('a','/Users/dev/app');
            INSERT INTO session_v2 VALUES('b','/Users/dev/site');
            INSERT INTO session_message VALUES('1','a','assistant',\(stamp),'{"time":{"created":\(stamp)},"tokens":{"input":7}}');
            INSERT INTO session_message VALUES('2','b','assistant',\(stamp),'{"time":{"created":\(stamp)},"tokens":{"output":3}}');
            INSERT INTO session_message VALUES('3','gone','assistant',\(stamp),'{"time":{"created":\(stamp)},"tokens":{"input":1}}');
            """)
        #expect(try home.read(.openCode) == 11)
        #expect(try home.index.projects() == ["/Users/dev/app": [.openCode: 7], "/Users/dev/site": [.openCode: 3]])
        #expect(try home.index.hours()[12] == 11)
    }

    @Test func grokRequestsCountOnlyTheTurnStillRunning() throws {
        func request(_ session: String, loop: Int, prompt: Int) -> String {
            """
            {"ts":"\(Home.noon.ISO8601Format())","src":"shell","sid":"\(session)","msg":"shell.turn.inference_done","ctx":{"loop_index":\(loop),"prompt_tokens":\(prompt),"cached_prompt_tokens":0,"completion_tokens":1,"reasoning_tokens":0}}
            """
        }
        let session = "%2FUsers%2Fdev%2Fapp/s1/updates.jsonl"
        // The finished turn made two requests that add up to it; a second turn has made one so far.
        try home.write([Home.grok("t1", input: 30)], to: session, of: .grok)
        let requests = [request("s1", loop: 0, prompt: 10), request("s1", loop: 1, prompt: 19), request("s1", loop: 2, prompt: 40)]
        let log = try home.write(requests, to: "../logs/unified.jsonl", of: .grok)
        #expect(try home.read(.grok) == 31 + 41)
        #expect(try home.index.projects() == ["/Users/dev/app": [.grok: 72]])

        // The turn completes: its record now holds what the request log held, so nothing is counted twice.
        let record = try home.write([Home.grok("t1", input: 30), Home.grok("t2", input: 40)], to: session, of: .grok)
        #expect(try home.read(.grok, changes: [record]) == 72)

        // A session that has not completed a turn yet still finds its folder.
        try home.write(requests + [request("s2", loop: 0, prompt: 99)], to: "../logs/unified.jsonl", of: .grok)
        try fm.createDirectory(at: TokenTool.grok.root(home: home.url).appendingPathComponent("%2FUsers%2Fdev%2Fother/s2"),
                               withIntermediateDirectories: true)
        #expect(try home.read(.grok, changes: [log]) == 172)
        #expect(try home.index.projects()["/Users/dev/other"] == [.grok: 100])
    }

    @Test func finishedDaysKeepTheirHoursForTheWeekdayChart() throws {
        let earlier = Home.day(3, hour: 14)
        try home.write([Home.claude("old", input: 99, at: earlier), Home.claude("new", input: 9)], to: "p/one.jsonl", of: .claude)
        _ = try home.read(.claude)
        #expect(try home.index.history(now: Home.noon)[.claude]?.reduce(0, +) == 100)
        func bin(_ date: Date, hour: Int) -> Int { (Calendar.current.component(.weekday, from: date) - 1) * 24 + hour }
        var expected = Array(repeating: 0, count: 168)
        expected[bin(earlier, hour: 14)] = 100
        expected[bin(Home.noon, hour: 12)] = 10
        #expect(try home.index.rhythm(now: Home.noon) == expected)
    }

    @Test func daysSavedInAnotherTimeZoneAreNotCountedAgain() throws {
        try home.write([Home.claude("old", input: 99, at: Home.day(3, hour: 14))], to: "p/one.jsonl", of: .claude)
        _ = try home.index.history(now: Home.noon)
        // Before a flight west, the same tokens were saved under that zone's midnight.
        try SQLiteDatabase(path: home.cache.appendingPathComponent("history.sqlite").path).execute("""
            INSERT INTO totals SELECT tool,day-10800,n FROM totals WHERE n>0;
            INSERT INTO hours SELECT tool,day-10800,hour,n FROM hours;
            """)
        #expect(try home.index.history(now: Home.noon)[.claude]?.reduce(0, +) == 100)
        #expect(try home.index.rhythm(now: Home.noon).reduce(0, +) == 100)
    }

    @Test func aTabFindsItsFolderOrTheNearestOneAbove() {
        let projects: [String: TokenUsageIndex.Counts] = ["/Users/dev/app": [.claude: 100], "/Users/dev/app/web": [.codex: 5],
                                                          "/Users/dev/apple": [.grok: 1]]
        #expect(TokenProjectUsage.tokens(forDirectory: "/Users/dev/app", in: projects) == 105)
        #expect(TokenProjectUsage.tokens(forDirectory: "/Users/dev/app/", in: projects) == 105)
        #expect(TokenProjectUsage.tokens(forDirectory: "/Users/dev/app/src/lib", in: projects) == 100)
        #expect(TokenProjectUsage.tokens(forDirectory: "/Users/dev/app/web", in: projects) == 5)
        #expect(TokenProjectUsage.tokens(forDirectory: "/Users/dev/other", in: projects) == nil)
        #expect(TokenProjectUsage.tokens(forDirectory: "relative", in: projects) == nil)
    }

    @Test func theReportCarriesNumbersFoldersAndCurrentLimitsOnly() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let current = TokenPlanMeter("Weekly", percent: NSNumber(value: 64), reset: now.addingTimeInterval(3600))!
        let expired = TokenPlanMeter("5-hour", percent: NSNumber(value: 90), reset: now.addingTimeInterval(-60))!
        let report = TokenUsageReport.make(counts: [.claude: 100, .codex: 5], plans: [.claude: [current, expired]],
                                           projects: ["/b": [.claude: 1], "/a": [.claude: 99, .codex: 5]], now: now)
        #expect(report.total == 105 && report.sources == 2)
        #expect(report.folders.map(\.path) == ["/a", "/b"])
        #expect(report.tools.first?.limits.map(\.label) == ["Weekly"])
        let url = home.cache.appendingPathComponent("usage.json")
        try TokenUsageReport.write(report, to: url)
        let attributes = try fm.attributesOfItem(atPath: url.path)
        #expect((attributes[.posixPermissions] as? NSNumber)?.intValue == 0o600)
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        #expect(try decoder.decode(TokenUsageReport.Report.self, from: Data(contentsOf: url)).folders == report.folders)
        TokenUsageReport.remove(at: url)
        #expect(!fm.fileExists(atPath: url.path))
    }

    @Test func busiestHourAndWeekdayOrderFollowTheCalendar() {
        var bins = Array(repeating: 0, count: 168)
        bins[2 * 24 + 15] = 7
        let busiest = TokenRhythmChart.busiest(bins)
        #expect(busiest?.weekday == 3 && busiest?.hour == 15)
        #expect(TokenRhythmChart.busiest(Array(repeating: 0, count: 168)) == nil)
        var monday = Calendar(identifier: .gregorian)
        monday.firstWeekday = 2
        #expect(TokenRhythmChart.weekdays(monday) == [2, 3, 4, 5, 6, 7, 1])
    }
}
