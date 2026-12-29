import Foundation
import GhosttyVt
import Synchronization

/// What the find bar shows. Index 0 is the newest match.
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
    }

    /// The first and the last cell of a match, by page.
    private struct Cells: Equatable {
        let start, end: PageRow
        let columns: [UInt16]

        init(_ match: GhosttySelection) {
            start = PageRow(match.start)
            end = PageRow(match.end)
            columns = [match.start.x, match.end.x]
        }
    }

    private let core: TerminalCore
    private let redraw: @Sendable () -> Void
    private let mailbox = Mutex(Mailbox())
    private let queue = DispatchQueue(label: "yen-vt.find", qos: .userInitiated)
    // Guards the handle. Take the terminal queue before this lock, never the other way.
    private let lock = NSLock()
    private var handle: GhosttySearch?
    // Owned by the terminal queue.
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
        let ran = mailbox.withLock { box in
            guard !needle.isEmpty || !box.needle.isEmpty else { return false }
            box.needle = needle
            box.report = report
            return true
        }
        if ran { post(.needle(needle)) }
        return ran
    }

    /// Move to the next older match, or to the next newer one. Answers false without a search.
    func select(next: Bool) -> Bool {
        guard isActive else { return false }
        post(.select(next: next))
        return true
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
        defer { post(.catchUp) }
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

    // MARK: Scan queue

    private func post(_ command: Command) {
        let start = mailbox.withLock { box in
            if command != .catchUp || !box.commands.contains(.catchUp) { box.commands.append(command) }
            defer { box.running = true }
            return !box.running
        }
        guard start else { return }
        queue.async { [weak self] in
            while self?.step() == true {}
        }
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
            try core.perform { t in
                if handle == nil { try vt(ghostty_search_new(nil, &handle, t), "search_new") }
                try locked { try Self.set(text, on: $0) }
            }
            if text.isEmpty { report(SearchProgress()) }
        case .select(let next):
            _ = try core.perform { _ in
                try locked { handle in
                    try vtValue(next ? ghostty_search_select_next(handle) : ghostty_search_select_prev(handle),
                                "search_select")
                }
            }
        case .catchUp: return try feed()
        }
        redraw()
    }

    private func advance() throws -> Bool {
        guard isActive else { return false }
        var status = GHOSTTY_SEARCH_STATUS_RUNNING
        try locked { try vt(ghostty_search_tick($0, &status), "search_tick") }
        if status == GHOSTTY_SEARCH_STATUS_FEED_REQUIRED {
            try feed()
        }
        let (progress, chosen) = try locked { handle in
            var total = 0, selected = 0
            var match = GhosttySelection()
            try vt(ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_TOTAL_MATCHES, &total), "search_get(TOTAL_MATCHES)")
            let some = try vtValue(ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_SELECTED_INDEX, &selected),
                                   "search_get(SELECTED_INDEX)")
            let chosen = try vtValue(ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_SELECTED_MATCH, &match),
                                     "search_get(SELECTED_MATCH)") ? Cells(match) : nil
            return (SearchProgress(total: total, selected: some ? selected : nil), chosen)
        }
        report(progress, chosen: chosen)
        return status != GHOSTTY_SEARCH_STATUS_COMPLETE
    }

    private func feed() throws {
        try core.perform { _ in
            feeds += 1
            try locked { try vt(ghostty_search_feed($0), "search_feed") }
        }
    }

    private func report(_ progress: SearchProgress, chosen: Cells? = nil) {
        let (report, moved) = mailbox.withLock { box in
            defer { (box.shown, box.chosen) = (progress, chosen) }
            return (box.shown == progress ? nil : box.report, box.chosen != chosen)
        }
        report?(progress)
        if report != nil || moved { redraw() }
    }

    private func locked<T>(_ body: (GhosttySearch) throws -> T) throws -> T {
        lock.lock()
        defer { lock.unlock() }
        guard let handle else { throw VTError.host("No search was created") }
        return try body(handle)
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
