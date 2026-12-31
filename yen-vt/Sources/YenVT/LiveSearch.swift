import Foundation
import GhosttyVt
import Synchronization

/// What the find bar shows. Index 0 is the newest match. A scan that stopped at its limit has no total.
struct SearchProgress: Sendable, Equatable {
    var total: Int?
    var selected: Int?
}

/// The pane's find bar search. It scans on its own queue and reads the terminal only in short feeds.
/// Visible marks are independent of the background scan, which can stop before reaching the viewport.
final class LiveSearch: @unchecked Sendable {
    private enum Command: Equatable {
        case needle(String)
        case select(next: Bool)
        case catchUp
    }

    private struct Mailbox {
        var commands: [Command] = []
        var running = false
        var needle = ""
        var report: @Sendable (SearchProgress) -> Void = { _ in }
        var shown = SearchProgress()
        var catchesUp = false
        var pause = LiveSearch.pause
    }

    /// The first and the last cell of a match, by page.
    private struct Cells: Equatable {
        let start, end: PageRow
        let first, last: UInt16

        init(_ match: GhosttySelection) {
            (start, end) = (PageRow(match.start), PageRow(match.end))
            (first, last) = (match.start.x, match.end.x)
        }
    }

    private struct Chosen {
        let start, end: TrackedCell
        let size: [UInt16]
    }

    /// _docs/16-rebuild.md has the measured costs.
    struct Limits {
        /// Each feed of a finished scan looks for the page of every match in the page list while it holds
        /// the terminal (src/terminal/search/screen.zig pruneHistory): 10,000 matches in 489 pages.
        var checks = 4_890_000
        /// The library keeps about 420 bytes for each match.
        var matches = 50_000
        /// How many more a scan at rest may gain once it holds that many.
        var growth = 10_000
    }

    private static let pause = Duration.milliseconds(100)

    private let core: TerminalCore
    private let redraw: @Sendable () -> Void
    private let mailbox = Mutex(Mailbox())
    private let queue = DispatchQueue(label: "yen-vt.find", qos: .userInitiated)
    /// Set it before the first search.
    var limits = Limits()
    // Owned by the scan queue.
    private var handle: GhosttySearch?
    private var needle = ""
    /// The matches and the checks of the scan when it first came to rest.
    private var rest: (matches: Int, checks: Int)?
    private var stopped = false
    private var pages = 1
    private var restarted = false
    private var alternate = false
    /// The chosen match of the main and of the other screen. The scan queue changes them on the terminal queue,
    /// so both can read them. The library forgets its own one when output pushes it into the scrollback
    /// (src/terminal/search/screen.zig reloadActive, "No match").
    private var chosen: [Bool: Chosen] = [:]
    // Owned by the terminal queue.
    private let view: ViewSearch
    /// Only the marks survive a frame. A grid reference from the library can expire on the next write.
    private var lastFrame: (revision: UInt64, needle: String, marks: [Int: [SearchHighlight]])?
    private var seen: UInt64?
    private(set) var rowLookups = 0
    private(set) var feeds = 0
    var viewSearches: Int { view.created }

    init(core: TerminalCore, redraw: @escaping @Sendable () -> Void) {
        self.core = core
        self.redraw = redraw
        view = ViewSearch(core: core)
    }

    deinit {
        core.perform { [handle] _ in ghostty_search_free(handle) }
    }

    /// Search for a text, or end the search with an empty one. Answers false when there is nothing to end.
    func find(_ needle: String, report: @escaping @Sendable (SearchProgress) -> Void) -> Bool {
        post(.needle(needle)) { box in
            guard !needle.isEmpty || !box.needle.isEmpty else { return false }
            box.needle = needle
            box.report = report
            return true
        }
    }

    /// Move to the next older match, or to the next newer one. Answers false without a search.
    func select(next: Bool) -> Bool {
        post(.select(next: next)) { !$0.needle.isEmpty }
    }

    var isScanning: Bool { mailbox.withLock { $0.running } }
    /// The scan has nothing left to do and no output to read later.
    var isAtRest: Bool { mailbox.withLock { !$0.running && !$0.catchesUp } }
    var isActive: Bool { mailbox.withLock { !$0.needle.isEmpty } }
    /// The newest count, which can be ahead of the last report that the app has handled.
    var progress: SearchProgress { mailbox.withLock { $0.shown } }

    /// The matches to mark on each viewport row. Call it on the terminal queue with the rows it belongs to.
    /// The scan cannot serve here: each feed checks every match that it holds, and it misses rows that
    /// arrived in a page it knows.
    func highlights() -> [Int: [SearchHighlight]] {
        let needle = mailbox.withLock { $0.needle }
        guard !needle.isEmpty else { return [:] }
        if core.compressionActivity() != seen { changed() }
        let marks = try? core.onQueue("search_feed") { t in
            if let lastFrame, lastFrame.revision == core.viewportRevision,
               lastFrame.needle.utf8.elementsEqual(needle.utf8) { return lastFrame.marks }
            let visible = try marks(view.matches(of: needle), chosen: chosenCells(), t)
            lastFrame = (core.viewportRevision, needle, visible)
            return visible
        }
        return marks ?? [:]
    }

    /// Call it on the terminal queue after output. The scan reads the terminal again a little later, and it
    /// leaves the terminal free for at least 10 times as long as its last read held it.
    func changed() {
        let pause = mailbox.withLock { box -> Duration? in
            guard !box.needle.isEmpty, !box.catchesUp else { return nil }
            box.catchesUp = true
            return box.pause
        }
        guard let pause else { return }
        queue.asyncAfter(deadline: .now() + pause / .seconds(1)) { [weak self] in self?.post(.catchUp) { _ in true } }
    }

    // MARK: Scan queue

    /// Queue a command unless `accept` refuses it. Both happen in one step, so no command overtakes the needle.
    @discardableResult
    private func post(_ command: Command, _ accept: (inout Mailbox) -> Bool) -> Bool {
        let (accepted, starts) = mailbox.withLock { box in
            guard accept(&box) else { return (false, false) }
            box.commands.append(command)
            defer { box.running = true }
            return (true, !box.running)
        }
        if starts {
            queue.async { [weak self] in
                while self?.step() == true {}
            }
        }
        return accepted
    }

    /// One command or one bounded part of the scan. Answers false when nothing is left to do.
    private func step() -> Bool {
        let command = mailbox.withLock { $0.commands.isEmpty ? nil : $0.commands.removeFirst() }
        do {
            if let command { try run(command) }
            if try advance() { return true }
        } catch {
            mailbox.withLock { $0.needle = "" }
            report(SearchProgress())
        }
        return mailbox.withLock { box in
            box.running = !box.commands.isEmpty
            return box.running
        }
    }

    private func run(_ command: Command) throws {
        switch command {
        case .needle(let text):
            try start(text)
        case .select(let next):
            try move(older: next)
        case .catchUp:
            return try core.perform { _ in
                defer { mailbox.withLock { $0.catchesUp = false } }
                if isActive { try feed() }
            }
        }
        redraw()
    }

    /// Choose the next older or newer match, or the one at the other end of the scrollback after the last one.
    /// It looks at one part of the scrollback at a time, so the terminal is free in between.
    private func move(older: Bool) throws {
        var part: TrackedCell?
        var wraps = false, knowsPages = false
        var goesOn = true, waits = false
        while goesOn, needle == mailbox.withLock({ $0.needle }) {
            goesOn = try core.perform { _ in
                let rows = Int(try core.scrollbar().total)
                let end = ScreenPoint(row: older ? rows : -1, column: 0)
                let origin = try wraps ? end : chosenNow()?.start.point ?? end
                // Only a scan at rest knows whether it holds the oldest match.
                waits = !older && origin == end && rest == nil && !alternate
                guard !waits else { return true }
                if !older, origin == end, let oldest = try oldestOfAStoppedScan() {
                    try choose(oldest)
                    return false
                }
                // Output can have removed the part.
                let row = part.map { $0.point?.row ?? 0 } ?? min(max(origin.row, 0), rows - 1)
                switch try view.step(of: needle, from: origin, at: row, older: older) {
                case .found(let match):
                    try choose(match)
                    return false
                case .beyond(var row):
                    if !knowsPages, !stopped, let pages = try pagesWithMatches() {
                        knowsPages = true
                        guard let next = older ? pages.filter({ $0 <= row }).max() : pages.filter({ $0 >= row }).min() else { break }
                        row = next
                    }
                    part = try TrackedCell(core, x: 0, y: UInt32(row))
                    return true
                case .none: break
                }
                defer { (part, wraps, knowsPages) = (nil, true, false) }
                return !wraps && origin != end
            }
            if waits { while needle == mailbox.withLock({ $0.needle }), try advance() {} }
        }
    }

    /// The step from the newest match goes to the oldest one with a number, not through all of the scrollback.
    private func oldestOfAStoppedScan() throws -> GhosttySelection? {
        guard stopped, !alternate else { return nil }
        try feed()
        return try matches().last
    }

    /// src/terminal/search/terminal.zig select: rows in view stay, and any other match comes to the top.
    private func choose(_ match: GhosttySelection) throws {
        let start = try view.point(match.start), end = try view.point(match.end)
        lastFrame = nil
        chosen[try core.onAlternateScreen()] = try Chosen(
            start: TrackedCell(core, x: start.column, y: UInt32(start.row)),
            end: TrackedCell(core, x: end.column, y: UInt32(end.row)), size: [core.geometry.cols, core.geometry.rows])
        let bar = try core.scrollbar(), first = Int(bar.offset)
        if end.row < first || start.row >= first + Int(bar.len) { try view.show(row: start.row) }
    }

    /// Another size starts the search again, without a chosen match (src/terminal/search/screen.zig
    /// resetIfDimensionsChanged).
    private func chosenNow() throws -> Chosen? {
        let chosen = chosen[try core.onAlternateScreen()]
        return chosen?.size == [core.geometry.cols, core.geometry.rows] ? chosen : nil
    }

    private func chosenCells() throws -> Cells? {
        guard let chosen = try chosenNow(), let start = chosen.start.place, let end = chosen.end.place else { return nil }
        return Cells(GhosttySelection(start: start, end: end, rectangle: false))
    }

    /// A row of each page with matches, or nil while the scan does not know every match.
    private func pagesWithMatches() throws -> [Int]? {
        try feed()
        guard try status() == GHOSTTY_SEARCH_STATUS_COMPLETE else { return nil }
        var pages: Set<UInt> = []
        return try matches().filter { pages.insert(UInt(bitPattern: $0.start.node)).inserted }.map { try view.point($0.start).row }
    }

    private func start(_ needle: String) throws {
        (rest, stopped, restarted) = (nil, false, false)
        try core.perform { t in
            lastFrame = nil
            // The library compares the same way and then keeps its matches.
            if needle.asciiLowercase != self.needle.asciiLowercase { chosen = [:] }
            if needle.isEmpty { view.end() }
            self.needle = needle
            if handle == nil { try vt(ghostty_search_new(nil, &handle, t), "search_new") }
            guard let handle else { throw VTError.host("No search was created") }
            try ViewSearch.set(needle, on: handle)
            if needle.isEmpty { report(SearchProgress()) } else { try feed() }
        }
    }

    /// Forget every match and scan from the newest row again.
    private func startAgain() throws {
        core.perform { _ in
            ghostty_search_free(handle)
            handle = nil
        }
        // The text that the person typed since then has its own command, and the steps before it are not for it.
        try start(needle)
        restarted = true
    }

    private func advance() throws -> Bool {
        guard isActive else { return false }
        // Each feed has already searched all of the other screen, and the total leaves out the main one.
        guard !alternate else {
            try reportMatches(total: total())
            return false
        }
        var status = GHOSTTY_SEARCH_STATUS_RUNNING
        // Without a tick the feeds only read the newest page, and they check no match.
        if stopped {
            status = try self.status()
        } else {
            try vt(ghostty_search_tick(handle, &status), "search_tick")
        }
        let total = try total()
        if hasGrown(total) {
            try startAgain()
            return true
        }
        let isFull = total > limits.matches || total * pages > limits.checks
        stopped = stopped && isFull && status != GHOSTTY_SEARCH_STATUS_COMPLETE
        if status == GHOSTTY_SEARCH_STATUS_FEED_REQUIRED {
            try feed()
            // Only this feed tells whether older pages are left.
            status = try self.status()
            if status == GHOSTTY_SEARCH_STATUS_COMPLETE { return true }
            stopped = isFull
        }
        let done = stopped || status == GHOSTTY_SEARCH_STATUS_COMPLETE
        // A count that starts again would show a part of a total that the person already saw.
        try reportMatches(total: stopped || (restarted && !done) ? nil : total)
        if done, rest == nil { rest = (total, total * pages) }
        return !done
    }

    private func feed() throws {
        let time = try core.perform { _ in
            feeds += 1
            alternate = try core.onAlternateScreen()
            pages = try core.pages()
            defer { seen = core.compressionActivity() }
            return try ContinuousClock().measure { try vt(ghostty_search_feed(handle), "search_feed") }
        }
        mailbox.withLock { $0.pause = max(Self.pause, time * 10) }
    }

    /// Whether output has added too many matches or pages since the scan came to rest.
    private func hasGrown(_ total: Int) -> Bool {
        guard !alternate, let rest else { return false }
        return total > max(limits.matches, rest.matches + limits.growth) || total * pages > rest.checks + limits.checks
    }

    private func status() throws -> GhosttySearchStatus {
        var status = GHOSTTY_SEARCH_STATUS_RUNNING
        try vt(ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_STATUS, &status), "search_get(STATUS)")
        return status
    }

    private func matches() throws -> [GhosttySelection] {
        try selections(of: handle, GHOSTTY_SEARCH_DATA_MATCHES)
    }

    private func total() throws -> Int {
        var total = 0
        try vt(ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_TOTAL_MATCHES, &total), "search_get(TOTAL_MATCHES)")
        return total
    }

    private func reportMatches(total: Int?) throws {
        // The library lists the newest match first.
        let cells = try core.perform { _ in try chosenCells() }
        let index = try cells.flatMap { cells in try matches().firstIndex { Cells($0) == cells } }
        let progress = SearchProgress(total: total, selected: index)
        report(progress)
    }

    private func report(_ progress: SearchProgress) {
        let report = mailbox.withLock { box in
            defer { box.shown = progress }
            return box.shown == progress ? nil : box.report
        }
        guard let report else { return }
        report(progress)
        redraw()
    }

    // MARK: Matches

    private func marks(_ found: [GhosttySelection], chosen: Cells?, _ t: GhosttyTerminal) throws -> [Int: [SearchHighlight]] {
        var marks: [Int: [SearchHighlight]] = [:]
        var rows: [PageRow: Int?] = [:]
        // The chosen one comes first on its row.
        for match in found where Cells(match) == chosen { try mark(match, selected: true, t, rows: &rows, in: &marks) }
        for match in found { try mark(match, selected: false, t, rows: &rows, in: &marks) }
        return marks
    }

    private struct PageRow: Hashable {
        let page: UInt
        let y: UInt16

        init(_ ref: GhosttyGridRef) { (page, y) = (UInt(bitPattern: ref.node), ref.y) }
    }

    /// Mark the rows of a match that show in the viewport. The library also lists matches just outside it.
    private func mark(_ match: GhosttySelection, selected: Bool, _ t: GhosttyTerminal, rows: inout [PageRow: Int?],
                      in marks: inout [Int: [SearchHighlight]]) throws {
        func point(_ ref: GhosttyGridRef) throws -> (row: Int, column: Int)? {
            let key = PageRow(ref)
            if let known = rows[key] { return known.map { ($0, Int(ref.x)) } }
            var ref = ref
            var point = GhosttyPointCoordinate()
            rowLookups += 1
            let row = try vtValue(ghostty_terminal_point_from_grid_ref(t, &ref, GHOSTTY_POINT_TAG_VIEWPORT, &point),
                                  "terminal_point_from_grid_ref") ? Int(point.y) : nil
            rows.updateValue(row, forKey: key)
            return row.map { ($0, Int(ref.x)) }
        }
        // A cell above the viewport has no point, but one below it has a row past the last.
        guard let end = try point(match.end) else { return }
        let start = try point(match.start) ?? (0, 0)
        let bottom = Int(core.geometry.rows) - 1, right = Int(core.geometry.cols) - 1
        guard start.row <= bottom else { return }
        for row in start.row...min(end.row, bottom) {
            let columns = (row == start.row ? start.column : 0)...(row == end.row ? end.column : right)
            marks[row, default: []].append(SearchHighlight(columns: columns, selected: selected))
        }
    }
}

private extension String {
    var asciiLowercase: [UInt8] { utf8.map { (0x41...0x5a).contains($0) ? $0 | 0x20 : $0 } }
}
