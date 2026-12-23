import Foundation
import CryptoKit

/// The worker opens its private day index only during a refresh. Cursors and
/// contributions commit together so a cancelled refresh can resume safely.
struct TokenUsageIndex: Sendable {
    let home: URL
    let directory: URL
    typealias Counts = [TokenTool: Int]
    /// The label of Grok's finished requests in the events table; never counted on its own.
    static let grokRequestsLabel = "Grok requests"

    /// One connection at a time to each cache file. Two refreshes can overlap (the menu switched
    /// off and on while a read runs), and SQLite answers "database is locked" without waiting where
    /// waiting could deadlock: switching a new file to WAL, or a connection that read and now wants
    /// to write. busy_timeout alone does not cover those.
    private static let dayLock = NSLock(), historyLock = NSLock()

    func read(now: Date = Date(), tools: Set<TokenTool>, changes: [TokenTool: Set<URL>] = [:]) throws -> Counts {
        let path = directory.appendingPathComponent("today.sqlite").path
        return try Self.dayLock.withLock { try readLocked(path: path, now: now, tools: tools, changes: changes) }
    }

    private func readLocked(path: String, now: Date, tools: Set<TokenTool>, changes: [TokenTool: Set<URL>]) throws -> Counts {
        guard let day = Calendar.current.dateInterval(of: .day, for: now) else { return [:] }
        let fm = FileManager.default
        try fm.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let db = try SQLiteDatabase(path: path)
        try prepareIndex(db)
        let start = Int(day.start.timeIntervalSince1970)
        let stored = try db.prepare("SELECT start FROM day")
        if try !stored.step() || stored.int(0) != start {
            try db.transaction {
                try db.execute("DELETE FROM cursors; DELETE FROM events; DELETE FROM day; INSERT INTO day VALUES(\(start))")
            }
        }
        var counts: Counts = [:]
        for tool in tools {
            try Task.checkCancellation()
            do {
                counts[tool] = try count(tool, db: db, day: day, changes: changes[tool])
            } catch is CancellationError { throw CancellationError() }
            catch { counts[tool] = nil }
        }
        return counts
    }

    func latestCodexPlan() throws -> [TokenPlanMeter] {
        let db = try SQLiteDatabase(readOnlyPath: directory.appendingPathComponent("today.sqlite").path)
        let query = try db.prepare("""
            SELECT json_extract(state,'$.plan') FROM cursors WHERE tool=? AND json_type(state,'$.plan')='object'
            ORDER BY json_extract(state,'$.plan.date') DESC LIMIT 1
            """)
        query.bind(1, TokenTool.codex.rawValue)
        guard try query.step(), let state = query.text(0) else { return [] }
        return try JSONDecoder().decode(TokenPlanReading.self, from: Data(state.utf8)).meters
    }

    /// Today's tokens for each working folder and tool, from the cache the last `read` left.
    /// Usage whose record names no folder is left out.
    func projects() throws -> [String: TokenUsageIndex.Counts] {
        let db = try SQLiteDatabase(readOnlyPath: directory.appendingPathComponent("today.sqlite").path)
        var result: [String: Counts] = [:]
        let rows = try db.prepare("SELECT tool,project,SUM(n) FROM events WHERE project IS NOT NULL GROUP BY tool,project")
        while try rows.step() {
            guard let tool = rows.text(0).flatMap(TokenTool.init(rawValue:)), let folder = rows.text(1) else { continue }
            result[folder, default: [:]][tool, default: 0] += rows.int(2)
        }
        for case let (folder?, count) in try grokRunning(db) where count > 0 { result[folder, default: [:]][.grok, default: 0] += count }
        return result
    }

    /// Today's tokens for each local hour, all tools together, from the cache the last `read` left.
    func hours() throws -> [Int] {
        let db = try SQLiteDatabase(readOnlyPath: directory.appendingPathComponent("today.sqlite").path)
        var result = Array(repeating: 0, count: 24)
        let rows = try db.prepare("SELECT hour,SUM(n) FROM events WHERE tool<>? GROUP BY hour")
        rows.bind(1, Self.grokRequestsLabel)
        while try rows.step() {
            if (0..<24).contains(rows.int(0)) { result[rows.int(0)] += rows.int(1) }
        }
        return result
    }

    /// Runs a blocking read at utility priority and hands its result to the main actor. The task
    /// carries no value, because a task that awaits another raises it to its own priority, and at
    /// launch that put half a minute of reading level with the user's shells.
    static func inBackground<Value: Sendable>(_ read: @escaping @Sendable () -> Value,
                                              then: @escaping @MainActor (Value) -> Void) -> Task<Void, Never> {
        Task.detached(priority: .utility) { await then(read()) }
    }

    /// Days of history before today. With today, the analytics view covers 90 days.
    static let historyDays = 89

    /// Tokens for each local day before today, oldest first. An unreadable source has no entry.
    /// A finished day never changes, so its total is kept and its source is not read again. A day
    /// is finished 10 minutes after its midnight, once its last reply had time to reach its file.
    func history(now: Date = Date()) throws -> [TokenTool: [Int]] {
        let path = directory.appendingPathComponent("history.sqlite").path
        return try Self.historyLock.withLock { try historyLocked(path: path, now: now) }
    }

    private func historyLocked(path: String, now: Date) throws -> [TokenTool: [Int]] {
        let calendar = Calendar.current, today = calendar.startOfDay(for: now)
        let days = (1...Self.historyDays).reversed().compactMap { calendar.date(byAdding: .day, value: -$0, to: today) }.map(TokenRecord.localDay)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let db = try SQLiteDatabase(path: path)
        try prepareHistory(db)
        let unfinished = TokenRecord.localDay(now.addingTimeInterval(-600))
        var result: [TokenTool: [Int]] = [:]
        for tool in TokenTool.allCases {
            try Task.checkCancellation()
            let saved = try db.prepare("SELECT day,n FROM totals WHERE tool=? AND day>=?")
            saved.bind(1, tool.rawValue); saved.bind(2, days[0])
            var known: [Int: Int] = [:]
            while try saved.step() { known[saved.int(0)] = saved.int(1) }
            if let gap = days.first(where: { known[$0] == nil }) {
                let fresh: [Int: [Int: Int]]
                do {
                    fresh = try totals(tool, in: DateInterval(start: Date(timeIntervalSince1970: Double(gap)), end: today))
                } catch is CancellationError { throw CancellationError() }
                catch { continue }
                try db.transaction {
                    let save = try db.prepare("INSERT INTO totals VALUES(?,?,?)")
                    let saveHour = try db.prepare("INSERT OR REPLACE INTO hours VALUES(?,?,?,?)")
                    for day in days where known[day] == nil {
                        let hours = fresh[day] ?? [:]
                        known[day] = hours.values.reduce(0, +)
                        guard day < unfinished else { continue }
                        save.reset(); save.bind(1, tool.rawValue); save.bind(2, day); save.bind(3, known[day] ?? 0)
                        _ = try save.step()
                        for (hour, count) in hours where count > 0 {
                            saveHour.reset(); saveHour.bind(1, tool.rawValue); saveHour.bind(2, day)
                            saveHour.bind(3, hour); saveHour.bind(4, count)
                            _ = try saveHour.step()
                        }
                    }
                }
            }
            result[tool] = days.map { known[$0] ?? 0 }
        }
        try db.execute("DELETE FROM totals WHERE day<\(days[0]); DELETE FROM hours WHERE day<\(days[0])")
        return result
    }

    /// Version 3 counts a Codex subagent and Grok's reasoning once; a file saved under other rules is read again once.
    private func prepareHistory(_ db: SQLiteDatabase) throws {
        let version = try db.prepare("PRAGMA user_version")
        guard try version.step(), version.int(0) != 3 else { return }
        version.reset()
        try db.transaction {
            try db.execute("""
                DROP TABLE IF EXISTS totals; DROP TABLE IF EXISTS hours;
                CREATE TABLE totals(tool TEXT,day INTEGER,n INTEGER,PRIMARY KEY(tool,day)) WITHOUT ROWID;
                CREATE TABLE hours(tool TEXT,day INTEGER,hour INTEGER,n INTEGER,PRIMARY KEY(tool,day,hour)) WITHOUT ROWID;
                PRAGMA user_version=3;
                """)
        }
    }

    /// Tokens by weekday and hour over the analytics window, all tools together: 168 bins,
    /// Sunday's midnight hour first, in `Calendar.current` weekdays. Run after `history`.
    func rhythm(now: Date = Date()) throws -> [Int] {
        let calendar = Calendar.current, today = calendar.startOfDay(for: now)
        guard let first = calendar.date(byAdding: .day, value: -Self.historyDays, to: today) else { return [] }
        var bins = Array(repeating: 0, count: 168)
        func add(day: Int, hour: Int, count: Int) {
            let start = Date(timeIntervalSince1970: Double(day))
            // Days read in another time zone stay saved for the return, but start at that zone's midnight.
            guard TokenRecord.localDay(start) == day, (0..<24).contains(hour) else { return }
            let weekday = calendar.component(.weekday, from: start)
            bins[(weekday - 1) * 24 + hour] += count
        }
        let path = directory.appendingPathComponent("history.sqlite").path
        if FileManager.default.fileExists(atPath: path) {
            let db = try SQLiteDatabase(readOnlyPath: path)
            let rows = try db.prepare("SELECT day,hour,SUM(n) FROM hours WHERE day>=? AND day<? GROUP BY day,hour")
            rows.bind(1, TokenRecord.localDay(first)); rows.bind(2, TokenRecord.localDay(today))
            while try rows.step() { add(day: rows.int(0), hour: rows.int(1), count: rows.int(2)) }
        }
        for (hour, count) in ((try? hours()) ?? []).enumerated() { add(day: TokenRecord.localDay(today), hour: hour, count: count) }
        return bins
    }

    /// Reads the interval into a scratch index, so the day index and its cursors stay untouched.
    /// Returns tokens by local day and hour.
    private func totals(_ tool: TokenTool, in interval: DateInterval) throws -> [Int: [Int: Int]] {
        let fm = FileManager.default
        // The temporary folder is reclaimed by the system, so a quit in the middle of a read leaves nothing behind for good.
        let scratch = fm.temporaryDirectory.appendingPathComponent("yen-token-history-" + UUID().uuidString + ".sqlite").path
        defer { for suffix in ["", "-wal", "-shm"] { try? fm.removeItem(atPath: scratch + suffix) } }
        let db = try SQLiteDatabase(path: scratch)
        try prepareIndex(db)
        _ = try count(tool, db: db, day: interval, changes: nil, live: false)
        let rows = try db.prepare("SELECT day,hour,SUM(n) FROM events WHERE tool=? AND day>=? GROUP BY day,hour")
        rows.bind(1, tool.rawValue); rows.bind(2, TokenRecord.localDay(interval.start))
        var result: [Int: [Int: Int]] = [:]
        while try rows.step() { result[rows.int(0), default: [:]][rows.int(1)] = rows.int(2) }
        return result
    }

    private func prepareIndex(_ db: SQLiteDatabase) throws {
        let version = try db.prepare("PRAGMA user_version")
        guard try version.step(), version.int(0) != 6 else { return }
        version.reset()
        // The cache is disposable: one with other tables or counting rules is dropped and read again.
        try db.transaction {
            try db.execute("""
                DROP TABLE IF EXISTS day; DROP TABLE IF EXISTS cursors; DROP TABLE IF EXISTS events;
                CREATE TABLE day(start INTEGER);
                CREATE TABLE cursors(path TEXT PRIMARY KEY,inode INTEGER,size INTEGER,stamp REAL,offset INTEGER,state TEXT,tail TEXT,tool TEXT);
                CREATE TABLE events(tool TEXT,id TEXT,n INTEGER,output INTEGER,day INTEGER,hour INTEGER,
                    project TEXT,session TEXT,PRIMARY KEY(tool,id)) WITHOUT ROWID;
                PRAGMA user_version=6;
                """)
        }
    }

    private func count(_ tool: TokenTool, db: SQLiteDatabase, day: DateInterval, changes: Set<URL>?, live: Bool = true) throws -> Int {
        // A directory walk does not follow a provider directory that is itself a symbolic link.
        let root = tool.root(home: home).resolvingSymlinksInPath()
        let fm = FileManager.default
        let files: [URL]
        if tool == .openCode {
            try readOpenCode(root.appendingPathComponent("opencode.db"), day: day, db: db)
            files = []
        } else if let changes {
            guard fm.isReadableFile(atPath: root.path) else { throw CocoaError(.fileReadNoSuchFile) }
            files = changes.filter { tool.accepts($0) && fm.fileExists(atPath: $0.path) }
        } else {
            guard fm.isReadableFile(atPath: root.path) else { throw CocoaError(.fileReadNoSuchFile) }
            var readError: Error?
            let keys: [URLResourceKey] = [.isRegularFileKey, .contentModificationDateKey]
            guard let walker = fm.enumerator(at: root, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles],
                                             errorHandler: { _, error in readError = error; return false }) else {
                throw CocoaError(.fileReadUnknown)
            }
            var recent: [URL] = [], older: [URL] = [], idle: (url: URL, modified: Date)?
            // Codex compresses a rollout after days without use, so a saved day was read before that.
            func isArchive(_ url: URL) -> Bool { !live && tool == .codex && TokenCodex.isArchive(url) }
            for case let url as URL in walker where tool.accepts(url) || isArchive(url) {
                try Task.checkCancellation()
                let values = try url.resourceValues(forKeys: Set(keys))
                guard values.isRegularFile == true else { continue }
                let modified = values.contentModificationDate ?? .distantFuture
                if modified >= day.start {
                    recent.append(url)
                } else if !live, tool == .codex {
                    older.append(url)
                } else if tool == .codex, !isArchive(url), modified > idle?.modified ?? .distantPast {
                    idle = (url, modified)
                }
            }
            if let readError { throw readError }
            if !older.isEmpty && !recent.isEmpty {
                let rollouts = Set(recent.map(TokenCodex.rolloutID))
                for url in older {
                    try Task.checkCancellation()
                    if rollouts.contains(TokenCodex.rolloutID(url)) { recent.append(url) }
                }
            }
            // Codex records its account limits only while it runs, and a weekly window outlives the day.
            files = recent + (idle.map { [$0.url] } ?? [])
        }
        // The scratch index must resolve repeated requests before filtering out saved days.
        let window = !live && tool == .codex ? DateInterval(start: .distantPast, end: day.end) : day
        for file in files {
            let file = file.standardizedFileURL.resolvingSymlinksInPath()
            if TokenCodex.isArchive(file) {
                try ingestArchive(file, day: window, db: db)
            } else {
                try ingest(file, tool: tool, day: window, db: db)
            }
        }
        var running = 0
        if tool == .grok, live {
            // A failed read of the shell log leaves only the running turns out; completed turns still count.
            do {
                try ingestGrokRequests(day: day, db: db)
                running = try grokRunning(db).values.reduce(0, +)
            } catch is CancellationError { throw CancellationError() } catch {}
        }
        let query = try db.prepare("SELECT SUM(n) FROM events WHERE tool=?")
        query.bind(1, tool.rawValue)
        guard try query.step() else { throw CocoaError(.fileReadUnknown) }
        return query.int(0) + running
    }

    private func ingestGrokRequests(day: DateInterval, db: SQLiteDatabase) throws {
        let log = TokenTool.grok.grokLog(home: home).standardizedFileURL.resolvingSymlinksInPath()
        guard FileManager.default.isReadableFile(atPath: log.path) else { return }
        try ingest(log, tool: .grok, day: day, db: db, requests: true)
    }

    /// Tokens of Grok turns still running, by folder: a session's finished requests minus its
    /// completed turns. Requests of a finished turn add up to that turn, so they add nothing.
    private func grokRunning(_ db: SQLiteDatabase) throws -> [String?: Int] {
        let rows = try db.prepare("""
            SELECT r.project,MAX(0,r.n-COALESCE(t.n,0)) FROM
                (SELECT session,MAX(project) AS project,SUM(n) AS n FROM events WHERE tool=? GROUP BY session) r
            LEFT JOIN (SELECT session,SUM(n) AS n FROM events WHERE tool=? GROUP BY session) t
            ON r.session=t.session
            """)
        rows.bind(1, Self.grokRequestsLabel); rows.bind(2, TokenTool.grok.rawValue)
        var result: [String?: Int] = [:]
        while try rows.step() { result[rows.text(0), default: 0] += rows.int(1) }
        return result
    }

    /// The working folder of a Grok session, from the folder its records are kept in.
    private func grokFolder(session: String) -> String? {
        let root = TokenTool.grok.root(home: home).resolvingSymlinksInPath()
        let fm = FileManager.default
        guard let folders = try? fm.contentsOfDirectory(atPath: root.path) else { return nil }
        for folder in folders where fm.fileExists(atPath: root.appendingPathComponent(folder).appendingPathComponent(session).path) {
            return TokenRecord.Source.of(root.appendingPathComponent(folder).appendingPathComponent(session)
                .appendingPathComponent("updates.jsonl"), tool: .grok).project
        }
        return nil
    }

    /// The store holds every message of the interval, so its rows replace the ones read before.
    private func readOpenCode(_ store: URL, day: DateInterval, db: SQLiteDatabase) throws {
        let records = try TokenOpenCode(db: SQLiteDatabase(readOnlyPath: store.path)).records(in: day)
        try db.transaction {
            try db.execute("DELETE FROM events WHERE tool='\(TokenTool.openCode.rawValue)'")
            let save = try saver(TokenTool.openCode.rawValue, db: db)
            for record in records { try save(record) }
        }
    }

    /// Adds records under a label. A record can be in several files, and grow while a reply
    /// streams. Codex repeats a completed request, so its first occurrence counts instead.
    private func saver(_ label: String, db: SQLiteDatabase) throws -> (TokenRecord) throws -> Void {
        let replace = label == TokenTool.codex.rawValue
            ? "(excluded.day,excluded.hour)<(day,hour)"
            : "(excluded.output,excluded.n)>(output,n)"
        let insert = try db.prepare("""
            INSERT INTO events VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(tool,id) DO UPDATE SET n=excluded.n,output=excluded.output,
                day=excluded.day,hour=excluded.hour,project=excluded.project,session=excluded.session
                WHERE \(replace)
            """)
        return { record in
            insert.reset()
            insert.bind(1, label); insert.bind(2, record.key); insert.bind(3, record.count)
            insert.bind(4, record.output); insert.bind(5, record.day); insert.bind(6, record.hour)
            insert.bind(7, record.project); insert.bind(8, record.session)
            _ = try insert.step()
        }
    }

    /// Reads a record file from its cursor. With `requests`, the file is Grok's shell log, whose
    /// finished requests are kept under their own label and only fill in turns still running.
    private func ingest(_ url: URL, tool: TokenTool, day: DateInterval, db: SQLiteDatabase, requests: Bool = false) throws {
        let label = requests ? Self.grokRequestsLabel : tool.rawValue
        var stat = Darwin.stat()
        guard lstat(url.path, &stat) == 0, stat.st_mode & S_IFMT == S_IFREG else { throw CocoaError(.fileReadUnknown) }
        let size = Int(stat.st_size), inode = Int(truncatingIfNeeded: stat.st_ino)
        let stamp = Double(stat.st_ctimespec.tv_sec) + Double(stat.st_ctimespec.tv_nsec) / 1e9
        let cursor = try db.prepare("SELECT inode,size,stamp,offset,state,tail FROM cursors WHERE path=?")
        cursor.bind(1, url.path)
        let exists = try cursor.step()
        if exists && cursor.int(0) == inode && cursor.int(1) == size && cursor.double(2) == stamp { return }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var offset = exists ? cursor.int(3) : 0
        let samePrefix = try exists && size > cursor.int(1) && cursor.int(0) == inode &&
            checkpoint(handle, offset: offset) == cursor.text(5)
        var codex = TokenCodex()
        if tool == .codex, !requests, samePrefix, let state = cursor.text(4) {
            codex = try JSONDecoder().decode(TokenCodex.self, from: Data(state.utf8))
        }
        if !samePrefix { offset = 0 }
        try db.transaction {
            let save = try saver(label, db: db)
            let rollout = tool == .codex ? TokenCodex.rolloutID(url) : ""
            let source = TokenRecord.Source.of(url, tool: tool)
            var folders: [String: String?] = [:]
            let markers = requests ? ["\"shell.turn.inference_done\""] : tool.markers
            let end = try stream(handle, from: offset, through: size, containing: markers,
                                 limit: requests ? 64 * 1024 : tool.recordLimit) { bytes in
                if requests {
                    guard var request = TokenRecord.grokRequest(bytes, day: day), let session = request.session else { return }
                    // A turn in progress has no completed record yet, so its folder comes from the session folder.
                    if folders[session] == nil { folders[session] = grokFolder(session: session) }
                    request.project = folders[session] ?? nil
                    try save(request)
                } else if tool == .codex {
                    if let request = codex.record(bytes, rollout: rollout, day: day) { try save(request) }
                } else {
                    for record in TokenRecord.decode(bytes, tool: tool, day: day, source: source) { try save(record) }
                }
            }
            let cursor = try db.prepare("INSERT OR REPLACE INTO cursors VALUES(?,?,?,?,?,?,?,?)")
            cursor.bind(1, url.path); cursor.bind(2, inode); cursor.bind(3, size); cursor.bind(4, stamp)
            cursor.bind(5, end)
            if tool == .codex && !requests { cursor.bind(6, String(decoding: try JSONEncoder().encode(codex), as: UTF8.self)) }
            cursor.bind(7, try checkpoint(handle, offset: end)); cursor.bind(8, label)
            _ = try cursor.step()
        }
    }

    /// Reads a compressed Codex rollout. A damaged one adds nothing and does not hold back the
    /// other files; a decoder that does not start fails the read, so no day is saved without it.
    private func ingestArchive(_ url: URL, day: DateInterval, db: SQLiteDatabase) throws {
        struct Damaged: Error {}
        guard let resources = Bundle.main.resourceURL else { throw CocoaError(.fileNoSuchFile) }
        let archive = try FileHandle(forReadingFrom: url), decoder = Process(), output = Pipe()
        decoder.executableURL = resources.appendingPathComponent("bin/yen-zstd")
        decoder.environment = [:]
        decoder.standardInput = archive
        decoder.standardOutput = output
        decoder.standardError = FileHandle.nullDevice
        try decoder.run()
        defer { decoder.terminate(); decoder.waitUntilExit() }
        do {
            try db.transaction {
                let save = try saver(TokenTool.codex.rawValue, db: db)
                var codex = TokenCodex()
                let rollout = TokenCodex.rolloutID(url)
                _ = try stream(output.fileHandleForReading, containing: TokenTool.codex.markers, limit: TokenTool.codex.recordLimit) { bytes in
                    if let request = codex.record(bytes, rollout: rollout, day: day) { try save(request) }
                }
                decoder.waitUntilExit()
                guard decoder.terminationStatus == 0 else { throw Damaged() }
            }
        } catch is Damaged {}
    }

    private func checkpoint(_ handle: FileHandle, offset: Int) throws -> String {
        let length = min(offset, 128)
        try handle.seek(toOffset: UInt64(offset - length))
        // Hash the tail; the checkpoint must never retain transcript bytes.
        let data = length > 0 ? try handle.read(upToCount: length) ?? Data() : Data()
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    /// Calls `consume` with each complete line that holds one of `markers` and is no longer than
    /// `limit`, and returns the offset after the last complete line. Without `size`, the handle is
    /// a pipe and is read to its end.
    /// One buffer serves the whole file. It grows only for a line that fits the limit; a longer
    /// line is passed over without being held.
    private func stream(_ handle: FileHandle, from start: Int = 0, through size: Int? = nil, containing markers: [String], limit: Int,
                        consume: (Data) throws -> Void) throws -> Int {
        let needles = markers.map { Array($0.utf8) }
        var buffer = [UInt8](repeating: 0, count: min(1 << 20, max((size ?? .max) - start, 1)))
        // `held` bytes at the front of the buffer are the start of an unfinished line.
        var position = start, committed = start, held = 0, skipping = false
        var ended = false
        while !ended, position < size ?? .max {
            try Task.checkCancellation()
            if held == buffer.count { buffer += [UInt8](repeating: 0, count: held) }
            try buffer.withUnsafeMutableBytes { raw in
                let base = raw.baseAddress!
                let room = raw.count - held
                let got = if let size {
                    pread(handle.fileDescriptor, base + held, min(room, size - position), off_t(position))
                } else {
                    Darwin.read(handle.fileDescriptor, base + held, room)
                }
                ended = got == 0 && size == nil
                guard got > 0 || ended else { throw CocoaError(.fileReadUnknown) }
                position += got
                let end = held + got
                var line = 0, search = held
                while let found = memchr(base + search, 10, end - search) {
                    let lf = UnsafeRawPointer(base).distance(to: UnsafeRawPointer(found))
                    let bytes = UnsafeRawBufferPointer(rebasing: raw[line..<lf])
                    if !skipping, bytes.count <= limit, needles.contains(where: { TokenRecord.contains(bytes, $0) }) {
                        try autoreleasepool { try consume(Data(bytes)) }
                    }
                    skipping = false
                    line = lf + 1
                    search = line
                    committed = position - (end - line)
                }
                held = end - line
                if skipping || held > limit {
                    skipping = true
                    held = 0
                } else if line > 0 {
                    memmove(base, base + line, held)
                }
            }
        }
        return committed
    }
}
