// Selection, search, formatter read-out and build info, each through the
// documented API (guide-selection, guide-search, first-terminal).
import Foundation
import GhosttyVt

func gridRef(_ pane: Pane, x: UInt16, y: UInt32) throws -> GhosttyGridRef {
    var point = GhosttyPoint()
    point.tag = GHOSTTY_POINT_TAG_VIEWPORT
    point.value.coordinate = GhosttyPointCoordinate(x: x, y: y)
    var ref = GhosttyGridRef()
    try check(ghostty_terminal_grid_ref(pane.terminal, point, &ref), "ghostty_terminal_grid_ref")
    return ref
}

/// Plain text of a selection, or of the whole screen when nil, unwrapped and
/// trimmed: the same text Ghostty copies (formatter.h, OPT_SELECTION).
func formatText(_ pane: Pane, selection: GhosttySelection?) throws -> String {
    var formatter: GhosttyFormatter?
    try check(ghostty_formatter_terminal_new(nil, &formatter, pane.terminal), "ghostty_formatter_terminal_new")
    defer { ghostty_formatter_free(formatter) }
    var yes = true
    try check(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_UNWRAP, &yes), "formatter unwrap")
    try check(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_TRIM, &yes), "formatter trim")
    if var sel = selection {
        try check(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_SELECTION, &sel), "formatter selection")
    }
    var buf: UnsafeMutablePointer<UInt8>?
    var len = 0
    try check(ghostty_formatter_format_alloc(formatter, nil, &buf, &len), "ghostty_formatter_format_alloc")
    defer { ghostty_free(nil, buf, len) }
    guard let buf else { return "" }
    return String(decoding: UnsafeBufferPointer(start: buf, count: len), as: UTF8.self)
}

/// Double-click style: the word under a viewport cell.
func selectWord(_ pane: Pane, x: UInt16, y: UInt32) throws -> GhosttySelection {
    var options = GhosttyTerminalSelectWordOptions()
    options.size = MemoryLayout<GhosttyTerminalSelectWordOptions>.size
    options.ref = try gridRef(pane, x: x, y: y)
    var selection = GhosttySelection()
    try check(ghostty_terminal_select_word(pane.terminal, &options, &selection), "ghostty_terminal_select_word")
    return selection
}

/// Drag style: two cells, both included.
func selectRange(_ pane: Pane, from: (UInt16, UInt32), to: (UInt16, UInt32)) throws -> GhosttySelection {
    var selection = GhosttySelection()
    selection.start = try gridRef(pane, x: from.0, y: from.1)
    selection.end = try gridRef(pane, x: to.0, y: to.1)
    return selection
}

/// Make a selection the terminal's own and read it back (guide-selection).
func installSelection(_ pane: Pane, _ selection: GhosttySelection) throws -> GhosttySelection? {
    var sel = selection
    try check(ghostty_terminal_set(pane.terminal, GHOSTTY_TERMINAL_OPT_SELECTION, &sel), "set selection")
    var back = GhosttySelection()
    let r = ghostty_terminal_get(pane.terminal, GHOSTTY_TERMINAL_DATA_SELECTION, &back)
    return r == GHOSTTY_SUCCESS ? back : nil
}

struct SearchResult {
    let needle: String
    let total: Int
    let selectedText: String
    let viewport: [Span]
}

/// A one-shot search, then the first selected match and the viewport
/// highlights (guide-search). The search is freed before returning.
func runSearch(_ pane: Pane, needle: String) throws -> SearchResult {
    var search: GhosttySearch?
    try check(ghostty_search_new(nil, &search, pane.terminal), "ghostty_search_new")
    defer { ghostty_search_free(search) }
    let bytes = Array(needle.utf8)
    try bytes.withUnsafeBufferPointer { buf in
        var s = GhosttyString(ptr: buf.baseAddress, len: buf.count)
        try check(ghostty_search_set(search, GHOSTTY_SEARCH_OPT_NEEDLE, &s), "search needle")
    }
    var noScroll = GHOSTTY_SEARCH_SCROLL_NONE
    try check(ghostty_search_set(search, GHOSTTY_SEARCH_OPT_SELECT_SCROLL, &noScroll), "search scroll policy")
    try check(ghostty_search_run(search), "ghostty_search_run")
    var total = 0
    try check(ghostty_search_get(search, GHOSTTY_SEARCH_DATA_TOTAL_MATCHES, &total), "total matches")
    var selectedText = ""
    if total > 0 {
        try check(ghostty_search_select_next(search), "ghostty_search_select_next")
        var match = GhosttySelection()
        try check(ghostty_search_get(search, GHOSTTY_SEARCH_DATA_SELECTED_MATCH, &match), "selected match")
        selectedText = try formatText(pane, selection: match)
    }
    try check(ghostty_search_feed(search), "ghostty_search_feed")
    return SearchResult(needle: needle, total: total, selectedText: selectedText,
                        viewport: try viewportSpans(pane, search: search))
}

private func viewportSpans(_ pane: Pane, search: GhosttySearch?) throws -> [Span] {
    var storage = [GhosttySelection](repeating: GhosttySelection(), count: 64)
    var spans: [Span] = []
    try storage.withUnsafeMutableBufferPointer { buf in
        var list = GhosttySelectionBuffer(ptr: buf.baseAddress, cap: buf.count, len: 0)
        try check(ghostty_search_get(search, GHOSTTY_SEARCH_DATA_VIEWPORT_MATCHES, &list), "viewport matches")
        for i in 0..<min(list.len, buf.count) {
            var start = GhosttyPointCoordinate()
            var end = GhosttyPointCoordinate()
            guard ghostty_terminal_point_from_grid_ref(pane.terminal, &buf[i].start, GHOSTTY_POINT_TAG_VIEWPORT,
                                                       &start) == GHOSTTY_SUCCESS,
                  ghostty_terminal_point_from_grid_ref(pane.terminal, &buf[i].end, GHOSTTY_POINT_TAG_VIEWPORT,
                                                       &end) == GHOSTTY_SUCCESS,
                  start.y == end.y, end.y < UInt32(pane.rows) else { continue }
            spans.append(Span(row: Int(start.y), startX: Int(start.x), endX: Int(end.x)))
        }
    }
    return spans
}

/// ghostty_build_info() values read at run time.
func buildInfo() -> [String: Any] {
    func flag(_ key: GhosttyBuildInfo) -> Bool {
        var b = false
        _ = ghostty_build_info(key, &b)
        return b
    }
    func number(_ key: GhosttyBuildInfo) -> Int {
        var n = 0
        _ = ghostty_build_info(key, &n)
        return n
    }
    func text(_ key: GhosttyBuildInfo) -> String {
        var s = GhosttyString()
        _ = ghostty_build_info(key, &s)
        return copyString(s)
    }
    var optimize = GhosttyOptimizeMode(0)
    _ = ghostty_build_info(GHOSTTY_BUILD_INFO_OPTIMIZE, &optimize)
    return [
        "version_string": text(GHOSTTY_BUILD_INFO_VERSION_STRING),
        "version_major": number(GHOSTTY_BUILD_INFO_VERSION_MAJOR),
        "version_minor": number(GHOSTTY_BUILD_INFO_VERSION_MINOR),
        "version_patch": number(GHOSTTY_BUILD_INFO_VERSION_PATCH),
        "version_pre": text(GHOSTTY_BUILD_INFO_VERSION_PRE),
        "version_build": text(GHOSTTY_BUILD_INFO_VERSION_BUILD),
        "ghostty_version": String(cString: ghostty_version()),
        "optimize": Int(optimize.rawValue),
        "simd": flag(GHOSTTY_BUILD_INFO_SIMD),
        "kitty_graphics": flag(GHOSTTY_BUILD_INFO_KITTY_GRAPHICS),
        "tmux_control_mode": flag(GHOSTTY_BUILD_INFO_TMUX_CONTROL_MODE),
        "feature_render_state": flag(GHOSTTY_BUILD_INFO_FEATURE_RENDER_STATE),
        "feature_input_encode": flag(GHOSTTY_BUILD_INFO_FEATURE_INPUT_ENCODE),
        "feature_selection": flag(GHOSTTY_BUILD_INFO_FEATURE_SELECTION),
        "feature_search": flag(GHOSTTY_BUILD_INFO_FEATURE_SEARCH),
        "feature_formatter": flag(GHOSTTY_BUILD_INFO_FEATURE_FORMATTER),
        "header_version": "\(GHOSTTY_VT_VERSION_MAJOR).\(GHOSTTY_VT_VERSION_MINOR).\(GHOSTTY_VT_VERSION_PATCH)",
    ]
}
