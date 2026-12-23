// Search (guide-search). The search handle reads the terminal only in
// ghostty_search_feed() and ghostty_search_run(), which run on the terminal
// queue; ghostty_search_tick() works off it, on the search's own queue, so a
// long scrollback search never holds the terminal.
import Dispatch
import GhosttyVt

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

final class PaneSearch: @unchecked Sendable {
    private let core: TerminalCore
    private let queue = DispatchQueue(label: "yen-vt.search")
    // Owned by `queue`; feed and run also take the terminal queue inside it.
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
        try core.perform { t in try vt(ghostty_search_new(nil, &s, t), "ghostty_search_new") }
        guard let s else { throw VTError.host("ghostty_search_new returned no handle") }
        handle = s
        var noScroll = GHOSTTY_SEARCH_SCROLL_NONE
        try vt(ghostty_search_set(handle, GHOSTTY_SEARCH_OPT_SELECT_SCROLL, &noScroll),
               "ghostty_search_set(SELECT_SCROLL)")
    }

    deinit {
        // A search may outlive its terminal (conventions: Handles).
        ghostty_search_free(handle)
    }

    /// Set the needle, then tick off the terminal queue and feed on it until
    /// the search completes, then select the first match.
    func find(_ needle: String) throws -> SearchResult {
        try queue.sync {
            try Array(needle.utf8).withUnsafeBufferPointer { buf in
                var s = GhosttyString(ptr: buf.baseAddress, len: buf.count)
                try vt(ghostty_search_set(handle, GHOSTTY_SEARCH_OPT_NEEDLE, &s), "ghostty_search_set(NEEDLE)")
            }
            var ticks = 0
            var feeds = 0
            loop: while true {
                let status = tickOnTerminalQueue ? try core.perform { _ in try tick() } : try tick()
                ticks += 1
                switch status {
                case GHOSTTY_SEARCH_STATUS_COMPLETE: break loop
                case GHOSTTY_SEARCH_STATUS_FEED_REQUIRED:
                    try core.perform { _ in
                        probe?.note("search_feed", onTerminalQueue: core.isOnQueue)
                        try vt(ghostty_search_feed(handle), "ghostty_search_feed")
                    }
                    feeds += 1
                default: continue
                }
            }
            var total = 0
            try vt(ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_TOTAL_MATCHES, &total),
                   "ghostty_search_get(TOTAL_MATCHES)")
            var selected = ""
            if total > 0 {
                try core.perform { _ in try vt(ghostty_search_select_next(handle), "ghostty_search_select_next") }
                var match = GhosttySelection()
                try vt(ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_SELECTED_MATCH, &match),
                       "ghostty_search_get(SELECTED_MATCH)")
                selected = try core.text(selection: match)
            }
            return SearchResult(needle: needle, total: total, selectedText: selected,
                                viewportMatches: try viewportMatches(), ticks: ticks, feeds: feeds)
        }
    }

    /// One step of the search, which reads only the search's own state.
    private func tick() throws -> GhosttySearchStatus {
        var status = GHOSTTY_SEARCH_STATUS_RUNNING
        probe?.note("search_tick", onTerminalQueue: core.isOnQueue)
        try vt(ghostty_search_tick(handle, &status), "ghostty_search_tick")
        return status
    }

    private func viewportMatches() throws -> [SearchMatch] {
        try core.perform { t in
            var size = GhosttySelectionBuffer(ptr: nil, cap: 0, len: 0)
            let status = ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_VIEWPORT_MATCHES, &size)
            if status != GHOSTTY_OUT_OF_SPACE {
                try vt(status, "ghostty_search_get(VIEWPORT_MATCHES size)")
            }
            guard size.len > 0 else { return [] }
            var storage = [GhosttySelection](repeating: GhosttySelection(), count: size.len)
            return try storage.withUnsafeMutableBufferPointer { buf -> [SearchMatch] in
                var list = GhosttySelectionBuffer(ptr: buf.baseAddress, cap: buf.count, len: 0)
                try vt(ghostty_search_get(handle, GHOSTTY_SEARCH_DATA_VIEWPORT_MATCHES, &list),
                       "ghostty_search_get(VIEWPORT_MATCHES)")
                var out: [SearchMatch] = []
                for i in 0..<min(list.len, buf.count) {
                    var start = GhosttyPointCoordinate()
                    var end = GhosttyPointCoordinate()
                    // GHOSTTY_NO_VALUE: the end lies outside the viewport.
                    guard try vtValue(ghostty_terminal_point_from_grid_ref(t, &buf[i].start, GHOSTTY_POINT_TAG_VIEWPORT,
                                                                           &start), "ghostty_terminal_point_from_grid_ref"),
                          try vtValue(ghostty_terminal_point_from_grid_ref(t, &buf[i].end, GHOSTTY_POINT_TAG_VIEWPORT,
                                                                           &end), "ghostty_terminal_point_from_grid_ref"),
                          start.y == end.y else { continue }
                    out.append(SearchMatch(row: Int(start.y), startColumn: Int(start.x), endColumn: Int(end.x)))
                }
                return out
            }
        }
    }
}
