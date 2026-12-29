import GhosttyVt

/// A cell that the library follows through output, a resize and the loss of its page.
final class TrackedCell {
    private let core: TerminalCore
    private let ref: GhosttyTrackedGridRef

    init(_ core: TerminalCore, x: UInt16, y: UInt32, tag: GhosttyPointTag = GHOSTTY_POINT_TAG_SCREEN) throws {
        self.core = core
        ref = try core.perform { t in
            var point = GhosttyPoint(), ref: GhosttyTrackedGridRef?
            point.tag = tag
            point.value.coordinate = GhosttyPointCoordinate(x: x, y: y)
            try vt(ghostty_terminal_grid_ref_track(t, point, &ref), "terminal_grid_ref_track")
            guard let ref else { throw VTError.host("No tracked cell was created") }
            return ref
        }
    }

    deinit {
        core.perform { [ref] _ in ghostty_tracked_grid_ref_free(ref) }
    }

    /// Where the cell is until the next change of the terminal, or nil once it is gone.
    var place: GhosttyGridRef? {
        core.perform { _ in
            var place = GhosttyGridRef()
            return ghostty_tracked_grid_ref_snapshot(ref, &place) == GHOSTTY_SUCCESS ? place : nil
        }
    }

    /// Its row, counted from the oldest one, and its column.
    var point: ScreenPoint? {
        core.perform { _ in
            var point = GhosttyPointCoordinate()
            return ghostty_tracked_grid_ref_point(ref, GHOSTTY_POINT_TAG_SCREEN, &point) == GHOSTTY_SUCCESS
                ? ScreenPoint(row: Int(point.y), column: point.x) : nil
        }
    }
}

struct ScreenPoint: Comparable {
    let row: Int
    let column: UInt16

    static func < (a: Self, b: Self) -> Bool { (a.row, a.column) < (b.row, b.column) }
}

/// The library's search of the pages in view. It belongs to the terminal queue.
///
/// It never scans the scrollback, so a feed checks no match and costs the newest page and the pages in view.
final class ViewSearch {
    private let core: TerminalCore
    private var handle: GhosttySearch?
    private var needle = ""
    /// The first row of the screen when the search was created.
    private var start: TrackedCell?
    /// How many searches it needed, because a new one reads the newest page twice.
    private(set) var created = 0

    init(core: TerminalCore) { self.core = core }

    deinit { end() }

    func end() {
        core.perform { _ in ghostty_search_free(handle) }
        (handle, start) = (nil, nil)
    }

    /// The matches on the pages in view, oldest first.
    func matches(of needle: String) throws -> [GhosttySelection] {
        try core.onQueue("search_feed") { t in
            // Once the screen has left the page of its first row, the library does not see the rows that this page
            // got since the last feed (src/terminal/search/viewport.zig update), and it collects matches.
            let page = try core.gridRef(x: 0, y: 0, tag: GHOSTTY_POINT_TAG_ACTIVE).node
            if handle == nil || needle != self.needle || start?.place?.node != page { try create(needle, t) }
            try vt(ghostty_search_feed(handle), "search_feed")
            return try selections(of: handle, GHOSTTY_SEARCH_DATA_VIEWPORT_MATCHES)
        }
    }

    private func create(_ needle: String, _ t: GhosttyTerminal) throws {
        end()
        created += 1
        try vt(ghostty_search_new(nil, &handle, t), "search_new")
        guard let handle else { throw VTError.host("No search was created") }
        try Self.set(needle, on: handle)
        self.needle = needle
        start = try TrackedCell(core, x: 0, y: 0, tag: GHOSTTY_POINT_TAG_ACTIVE)
    }

    static func set(_ needle: String, on handle: GhosttySearch) throws {
        try Array(needle.utf8).withUnsafeBufferPointer { bytes in
            var needle = GhosttyString(ptr: bytes.baseAddress, len: bytes.count)
            try vt(ghostty_search_set(handle, GHOSTTY_SEARCH_OPT_NEEDLE, &needle), "search_set(NEEDLE)")
        }
    }

    // MARK: Steps

    enum Step {
        case found(GhosttySelection)
        /// No match on the pages of this part. The next part goes on from this row.
        case beyond(row: Int)
        case none
    }

    /// Look for the match nearest to `origin` on the pages around `row`. The rows in view come back before it returns.
    func step(of needle: String, from origin: ScreenPoint, at row: Int, older: Bool) throws -> Step {
        let bar = try core.scrollbar()
        defer { try? show(row: Int(bar.offset)) }
        try show(row: row)
        let top = Int(try core.scrollbar().offset), total = Int(bar.total)
        let found = try matches(of: needle)
        // The first match at or after the origin.
        var low = 0, high = found.count
        while low < high {
            let middle = (low + high) / 2, start = try point(found[middle].start)
            if older ? start < origin : start <= origin { low = middle + 1 } else { high = middle }
        }
        if older, low > 0 { return .found(found[low - 1]) }
        if !older, low < found.count { return .found(found[low]) }
        let edge = older ? top - Int(try cell(top).y) - 1 : try rowAfterPage(of: top + Int(bar.len) - 1, total: total)
        return (0..<total).contains(edge) ? .beyond(row: edge) : .none
    }

    func point(_ ref: GhosttyGridRef) throws -> ScreenPoint {
        try core.onQueue("terminal_point_from_grid_ref") { t in
            var ref = ref, point = GhosttyPointCoordinate()
            try vt(ghostty_terminal_point_from_grid_ref(t, &ref, GHOSTTY_POINT_TAG_SCREEN, &point), "terminal_point_from_grid_ref")
            return ScreenPoint(row: Int(point.y), column: point.x)
        }
    }

    private func cell(_ row: Int) throws -> GhosttyGridRef {
        try core.gridRef(x: 0, y: UInt32(row), tag: GHOSTTY_POINT_TAG_SCREEN)
    }

    func show(row: Int) throws {
        try core.scrollViewport(GhosttyTerminalScrollViewport(tag: GHOSTTY_TERMINAL_SCROLL_VIEWPORT_ROW, value: .init(row: row)))
    }

    private func rowAfterPage(of row: Int, total: Int) throws -> Int {
        let page = try cell(row).node
        var inside = row, stride = 1
        while inside + stride < total, try cell(inside + stride).node == page {
            inside += stride
            stride *= 2
        }
        var outside = min(inside + stride, total)
        while outside - inside > 1 {
            let middle = (inside + outside) / 2
            if try cell(middle).node == page { inside = middle } else { outside = middle }
        }
        return outside
    }
}

func selections(of handle: GhosttySearch?, _ data: GhosttySearchData) throws -> [GhosttySelection] {
    var list = GhosttySelectionBuffer(ptr: nil, cap: 0, len: 0)
    let status = ghostty_search_get(handle, data, &list)
    guard status == GHOSTTY_OUT_OF_SPACE else {
        try vt(status, "search_get(\(data.rawValue) size)")
        return []
    }
    var found = [GhosttySelection](repeating: GhosttySelection(), count: list.len)
    try found.withUnsafeMutableBufferPointer { buffer in
        list = GhosttySelectionBuffer(ptr: buffer.baseAddress, cap: buffer.count, len: 0)
        try vt(ghostty_search_get(handle, data, &list), "search_get(\(data.rawValue))")
    }
    return found
}
