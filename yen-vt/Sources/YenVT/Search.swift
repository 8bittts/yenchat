// Search (guide-search). Every call that touches the terminal runs on its
// queue: set the needle, feed, select and free. ghostty_search_tick() works off
// it, so a long scrollback search never holds the terminal.
import GhosttyVt

/// The part of a match on one row of the viewport.
public struct SearchMatch: Sendable, Equatable {
    public let row: Int
    public let startColumn: Int
    public let endColumn: Int
}

public struct SearchResult: Sendable, Equatable {
    public let needle: String
    public let total: Int
    public let selectedText: String
    public let viewportMatches: [SearchMatch]
    public let ticks: Int
    public let feeds: Int
}

/// One search, used by one task.
final class PaneSearch {
    private let core: TerminalCore
    private let handle: GhosttySearch
    /// Notes the executor of each tick and feed; tests only.
    private let probe: ExecutorProbe?
    /// True only in the negative control that ticks on the terminal queue.
    private let tickOnTerminalQueue: Bool

    init(core: TerminalCore, probe: ExecutorProbe? = nil, tickOnTerminalQueue: Bool = false) throws {
        self.core = core
        self.probe = probe
        self.tickOnTerminalQueue = tickOnTerminalQueue
        var s: GhosttySearch?
        try core.perform { t in try vt(ghostty_search_new(nil, &s, t), "search_new") }
        guard let s else { throw VTError.host("Search creation returned no handle") }
        handle = s
        var noScroll = GHOSTTY_SEARCH_SCROLL_NONE
        try vt(ghostty_search_set(handle, GHOSTTY_SEARCH_OPT_SELECT_SCROLL, &noScroll),
               "search_set(SELECT_SCROLL)")
    }

    deinit {
        core.perform { [handle] _ in ghostty_search_free(handle) }
    }

    /// Set the needle, then tick off the terminal queue and feed on it until
    /// the search completes, then select the first match.
    func find(_ needle: String) throws -> SearchResult {
        try Array(needle.utf8).withUnsafeBufferPointer { buf in
            var s = GhosttyString(ptr: buf.baseAddress, len: buf.count)
            try core.perform { _ in
                try vt(ghostty_search_set(handle, GHOSTTY_SEARCH_OPT_NEEDLE, &s), "search_set(NEEDLE)")
            }
        }
        var ticks = 0
        var feeds = 0
        loop: while true {
            try Task.checkCancellation()
            let status = tickOnTerminalQueue ? try core.perform { _ in try tick() } : try tick()
            ticks += 1
            switch status {
            case GHOSTTY_SEARCH_STATUS_COMPLETE: break loop
            case GHOSTTY_SEARCH_STATUS_FEED_REQUIRED:
                try core.perform { _ in
                    probe?.note("search_feed", onTerminalQueue: core.isOnQueue)
                    try vt(ghostty_search_feed(handle), "search_feed")
                }
                feeds += 1
            default: continue
            }
        }
        // One stay on the queue, because output makes the references of a match stale.
        return try core.perform { _ in
            var total = 0
            try vt(ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_TOTAL_MATCHES, &total),
                   "search_get(TOTAL_MATCHES)")
            var selected = ""
            if total > 0 {
                try vt(ghostty_search_select_next(handle), "search_select_next")
                var match = GhosttySelection()
                try vt(ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_SELECTED_MATCH, &match),
                       "search_get(SELECTED_MATCH)")
                selected = try core.text(selection: match, unwrap: true)
            }
            return SearchResult(needle: needle, total: total, selectedText: selected,
                                viewportMatches: try viewportMatches(), ticks: ticks, feeds: feeds)
        }
    }

    /// One step of the search, which reads only the search's own state.
    private func tick() throws -> GhosttySearchStatus {
        var status = GHOSTTY_SEARCH_STATUS_RUNNING
        probe?.note("search_tick", onTerminalQueue: core.isOnQueue)
        try vt(ghostty_search_tick(handle, &status), "search_tick")
        return status
    }

    private func viewportMatches() throws -> [SearchMatch] {
        try core.perform { t in
            var size = GhosttySelectionBuffer(ptr: nil, cap: 0, len: 0)
            let status = ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_VIEWPORT_MATCHES, &size)
            if status != GHOSTTY_OUT_OF_SPACE {
                try vt(status, "search_get(VIEWPORT_MATCHES size)")
            }
            guard size.len > 0 else { return [] }
            var storage = [GhosttySelection](repeating: GhosttySelection(), count: size.len)
            return try storage.withUnsafeMutableBufferPointer { buf -> [SearchMatch] in
                var list = GhosttySelectionBuffer(ptr: buf.baseAddress, cap: buf.count, len: 0)
                try vt(ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_VIEWPORT_MATCHES, &list),
                       "search_get(VIEWPORT_MATCHES)")
                return try buf.prefix(list.len).flatMap { try rows(of: $0, t) }
            }
        }
    }

    /// The rows of a match that show in the viewport. The library also lists matches just outside it.
    private func rows(of match: GhosttySelection, _ t: GhosttyTerminal) throws -> [SearchMatch] {
        func point(_ ref: GhosttyGridRef) throws -> (row: Int, column: Int)? {
            var ref = ref
            var point = GhosttyPointCoordinate()
            return try vtValue(ghostty_terminal_point_from_grid_ref(t, &ref, GHOSTTY_POINT_TAG_VIEWPORT, &point),
                               "terminal_point_from_grid_ref") ? (Int(point.y), Int(point.x)) : nil
        }
        // A cell above the viewport has no point, but one below it has a row past the last.
        guard let end = try point(match.end) else { return [] }
        let start = try point(match.start) ?? (0, 0)
        let bottom = Int(core.geometry.rows) - 1, right = Int(core.geometry.cols) - 1
        guard start.row <= bottom else { return [] }
        return (start.row...min(end.row, bottom)).map { row in
            SearchMatch(row: row, startColumn: row == start.row ? start.column : 0,
                        endColumn: row == end.row ? end.column : right)
        }
    }
}
