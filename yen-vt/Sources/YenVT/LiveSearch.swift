import Foundation
import GhosttyVt
import Synchronization

/// What the find bar shows. Index 0 is the newest match. A scan that stopped at its limit has no total.
struct SearchProgress: Sendable, Equatable {
    var total: Int?
    var selected: Int?
}

/// The pane's find bar search. It scans on its own queue and reads the terminal only in short feeds.
/// Each captured frame looks for the matches in view itself, so the highlights always belong to its rows.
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
        var chosen: Cells?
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

    /// Each feed of a finished scan, and each selection, checks every match against the page list while it holds
    /// the terminal (src/terminal/search/screen.zig pruneHistory). _docs/16-rebuild.md has the measured cost.
    private static let limit = 10_000
    private static let pause = Duration.milliseconds(100)

    private let core: TerminalCore
    private let redraw: @Sendable () -> Void
    private let mailbox = Mutex(Mailbox())
    private let queue = DispatchQueue(label: "yen-vt.find", qos: .userInitiated)
    // Owned by the scan queue.
    private var handle: GhosttySearch?
    /// How many matches the scan had when it first came to rest.
    private var rest: Int?
    private var stopped = false
    private var alternate = false
    // Owned by the terminal queue.
    private var seen: UInt64?
    private(set) var rowLookups = 0
    private(set) var feeds = 0

    init(core: TerminalCore, redraw: @escaping @Sendable () -> Void) {
        self.core = core
        self.redraw = redraw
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

    var isActive: Bool { mailbox.withLock { !$0.needle.isEmpty } }
    /// The newest count, which can be ahead of the last report that the app has handled.
    var progress: SearchProgress { mailbox.withLock { $0.shown } }

    /// The matches to mark on each viewport row. Call it on the terminal queue with the rows it belongs to.
    /// The scan cannot serve here: each feed checks every match that it holds, and it misses rows that
    /// arrived in a page it knows.
    func highlights() -> [Int: [SearchHighlight]] {
        let (needle, chosen) = mailbox.withLock { ($0.needle, $0.chosen) }
        guard !needle.isEmpty else { return [:] }
        if core.compressionActivity() != seen { changed() }
        let found = try? core.onQueue("search_feed") { t in
            var view: GhosttySearch?
            defer { ghostty_search_free(view) }
            try vt(ghostty_search_new(nil, &view, t), "search_new")
            guard let view else { throw VTError.host("No search was created") }
            try Self.set(needle, on: view)
            try vt(ghostty_search_feed(view), "search_feed")
            return try marks(view, chosen: chosen, t)
        }
        return found ?? [:]
    }

    private static func set(_ needle: String, on handle: GhosttySearch) throws {
        try Array(needle.utf8).withUnsafeBufferPointer { bytes in
            var needle = GhosttyString(ptr: bytes.baseAddress, len: bytes.count)
            try vt(ghostty_search_set(handle, GHOSTTY_SEARCH_OPT_NEEDLE, &needle), "search_set(NEEDLE)")
        }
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
            try choose(next: next)
            if try hasGrown(total()) {
                try startAgain()
                while try advance() {}
                try choose(next: next)
            }
        case .catchUp:
            return try core.perform { _ in
                defer { mailbox.withLock { $0.catchesUp = false } }
                if isActive { try feed() }
            }
        }
        redraw()
    }

    private func choose(next: Bool) throws {
        _ = try core.perform { _ in
            alternate = try core.onAlternateScreen()
            return try vtValue(next ? ghostty_search_select_next(handle) : ghostty_search_select_prev(handle), "search_select")
        }
    }

    private func start(_ needle: String) throws {
        (rest, stopped) = (nil, false)
        try core.perform { t in
            if handle == nil { try vt(ghostty_search_new(nil, &handle, t), "search_new") }
            guard let handle else { throw VTError.host("No search was created") }
            try Self.set(needle, on: handle)
            if needle.isEmpty { report(SearchProgress()) } else { try feed() }
        }
    }

    /// Forget every match, also the chosen one, and scan from the newest row again.
    private func startAgain() throws {
        core.perform { _ in
            ghostty_search_free(handle)
            handle = nil
        }
        try start(mailbox.withLock { $0.needle })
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
            try vt(ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_STATUS, &status), "search_get(STATUS)")
        } else {
            try vt(ghostty_search_tick(handle, &status), "search_tick")
        }
        let total = try total()
        if hasGrown(total) {
            try startAgain()
            return true
        }
        stopped = status != GHOSTTY_SEARCH_STATUS_COMPLETE && total > Self.limit
        if status == GHOSTTY_SEARCH_STATUS_FEED_REQUIRED, !stopped { try feed() }
        try reportMatches(total: stopped ? nil : total)
        let done = stopped || status == GHOSTTY_SEARCH_STATUS_COMPLETE
        if done, rest == nil { rest = total }
        return !done
    }

    private func feed() throws {
        let time = try core.perform { _ in
            feeds += 1
            alternate = try core.onAlternateScreen()
            defer { seen = core.compressionActivity() }
            return try ContinuousClock().measure { try vt(ghostty_search_feed(handle), "search_feed") }
        }
        mailbox.withLock { $0.pause = max(Self.pause, time * 10) }
    }

    /// Whether output has added too many matches since the scan came to rest.
    private func hasGrown(_ total: Int) -> Bool { !alternate && rest.map { total > $0 + Self.limit } == true }

    private func total() throws -> Int {
        var total = 0
        try vt(ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_TOTAL_MATCHES, &total), "search_get(TOTAL_MATCHES)")
        return total
    }

    private func reportMatches(total: Int?) throws {
        var selected = 0
        var match = GhosttySelection()
        let some = try vtValue(ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_SELECTED_INDEX, &selected),
                               "search_get(SELECTED_INDEX)")
        let chosen = try vtValue(ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_SELECTED_MATCH, &match),
                                 "search_get(SELECTED_MATCH)") ? Cells(match) : nil
        report(SearchProgress(total: total, selected: some ? selected : nil), chosen: chosen)
    }

    private func report(_ progress: SearchProgress, chosen: Cells? = nil) {
        let (report, moved) = mailbox.withLock { box in
            defer { (box.shown, box.chosen) = (progress, chosen) }
            return (box.shown == progress ? nil : box.report, box.chosen != chosen)
        }
        report?(progress)
        if report != nil || moved { redraw() }
    }

    // MARK: Matches

    private func marks(_ handle: GhosttySearch, chosen: Cells?, _ t: GhosttyTerminal) throws -> [Int: [SearchHighlight]] {
        var marks: [Int: [SearchHighlight]] = [:]
        var rows: [PageRow: Int?] = [:]
        var list = GhosttySelectionBuffer(ptr: nil, cap: 0, len: 0)
        let status = ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_VIEWPORT_MATCHES, &list)
        guard status == GHOSTTY_OUT_OF_SPACE else {
            try vt(status, "search_get(VIEWPORT_MATCHES size)")
            return marks
        }
        var found = [GhosttySelection](repeating: GhosttySelection(), count: list.len)
        try found.withUnsafeMutableBufferPointer { buffer in
            list = GhosttySelectionBuffer(ptr: buffer.baseAddress, cap: buffer.count, len: 0)
            try vt(ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_VIEWPORT_MATCHES, &list),
                   "search_get(VIEWPORT_MATCHES)")
        }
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
