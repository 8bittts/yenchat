// The terminal inspector's panels "Cell" and "Pages" (src/inspector/widgets/page.zig and pagelist.zig).
import Foundation
import GhosttyVt

/// The coordinate spaces of terminal/point.zig Tag. Each counts from zero at its own top left.
public enum InspectorRegion: String, Sendable, CaseIterable {
    case active, viewport, screen, history
}

public struct InspectorCell: Sendable, Equatable {
    public var content = "", width = "", semantic = ""
    /// Nil for a cell without text.
    public var codepoint: UInt32?
    public var combining: [UInt32] = []
    public var rowFlags: [String] = []
    public var style = InspectorSnapshot.Style()
    /// The color of a cell that has only a background.
    public var background = InspectorSnapshot.StyleColor.none
    public var link: String?
    public var protected = false
}

/// The page list of the active screen.
public struct InspectorPages: Sendable, Equatable {
    public struct Scrollbar: Sendable, Equatable {
        public var total = 0, offset = 0, length = 0
    }

    /// Bytes. `raw` is the size of all pages without compression, spare pages included.
    public struct Memory: Sendable, Equatable {
        public var supportsCompression = false
        public var compressedPages = 0
        public var raw: UInt64 = 0, resident: UInt64 = 0, encoded: UInt64 = 0, images: UInt64 = 0
    }

    public var columns = 0, rows = 0, pages = 0, totalRows = 0
    /// Nil without a limit.
    public var limitBytes: Int?, limitLines: Int?
    public var viewport = ""
    public var scrollbar = Scrollbar()
    /// Rows of each region; a region without rows is absent.
    public var regions: [InspectorRegion: Int] = [:]
    public var memory = Memory()
}

extension TerminalCore {
    /// Nil outside the region.
    func inspectCell(_ region: InspectorRegion, x: Int, y: Int) throws -> InspectorCell? {
        try perform { t in
            guard x >= 0, x < Int(geometry.cols), y >= 0, y < rows(of: region, total: Int(try scrollbar().total)) else { return nil }
            var ref = try gridRef(x: UInt16(x), y: UInt32(y), tag: region.tag)
            var cell = GhosttyCell(), row = GhosttyRow(), style = GhosttyStyle()
            try vt(ghostty_grid_ref_cell(&ref, &cell), "grid_ref_cell")
            try vt(ghostty_grid_ref_row(&ref, &row), "grid_ref_row")
            try vt(ghostty_grid_ref_style(&ref, &style), "grid_ref_style")
            func get<T: BitwiseCopyable>(_ data: GhosttyCellData, _ initial: T) throws -> T {
                var value = initial
                try vt(ghostty_cell_get(cell, data, &value), "cell_get(\(data.rawValue))")
                return value
            }
            var shown = InspectorCell()
            shown.style = .init(style)
            shown.protected = try get(GHOSTTY_CELL_DATA_PROTECTED, false)
            switch try get(GHOSTTY_CELL_DATA_CONTENT_TAG, GHOSTTY_CELL_CONTENT_CODEPOINT) {
            case GHOSTTY_CELL_CONTENT_CODEPOINT_GRAPHEME: shown.content = "codepoint_grapheme"
            case GHOSTTY_CELL_CONTENT_BG_COLOR_PALETTE:
                shown.content = "bg_color_palette"
                shown.background = .palette(try get(GHOSTTY_CELL_DATA_COLOR_PALETTE, GhosttyColorPaletteIndex()))
            case GHOSTTY_CELL_CONTENT_BG_COLOR_RGB:
                shown.content = "bg_color_rgb"
                shown.background = .rgb(RGB(try get(GHOSTTY_CELL_DATA_COLOR_RGB, GhosttyColorRgb())))
            default: shown.content = "codepoint"
            }
            if try get(GHOSTTY_CELL_DATA_HAS_TEXT, false) {
                let characters = try sized(0) { ghostty_grid_ref_graphemes(&ref, $0, $1, $2) }
                shown.codepoint = characters.first
                shown.combining = Array(characters.dropFirst())
            }
            let widths = ["narrow", "wide", "spacer_tail", "spacer_head"], semantics = ["output", "input", "prompt"]
            shown.width = widths[Int(try get(GHOSTTY_CELL_DATA_WIDE, GHOSTTY_CELL_WIDE_NARROW).rawValue)]
            shown.semantic = semantics[Int(try get(GHOSTTY_CELL_DATA_SEMANTIC_CONTENT, GHOSTTY_CELL_SEMANTIC_OUTPUT).rawValue)]
            if try get(GHOSTTY_CELL_DATA_HAS_HYPERLINK, false) {
                shown.link = String(decoding: try sized(UInt8(0)) { ghostty_grid_ref_hyperlink_uri(&ref, $0, $1, $2) }, as: UTF8.self)
            }
            shown.rowFlags = try flags(of: row)
            return shown
        }
    }

    func inspectPages() throws -> InspectorPages {
        try perform { t in
            var usage = GhosttyTerminalMemoryUsage()
            usage.size = MemoryLayout<GhosttyTerminalMemoryUsage>.size
            try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_MEMORY_USAGE, &usage), "terminal_get(MEMORY_USAGE)")
            let alternate = try onAlternateScreen(), bar = try scrollbar()
            var shown = InspectorPages()
            shown.columns = Int(geometry.cols)
            shown.rows = Int(geometry.rows)
            shown.pages = Int(alternate ? usage.alternate_pages : usage.primary_pages)
            shown.totalRows = Int(bar.total)
            shown.limitBytes = try scrollbackMaxBytes()
            shown.limitLines = try value(GHOSTTY_TERMINAL_DATA_SCROLLBACK_MAX_LINES, 0)
            shown.scrollbar = .init(total: Int(bar.total), offset: Int(bar.offset), length: Int(bar.len))
            shown.viewport = try flag(GHOSTTY_TERMINAL_DATA_VIEWPORT_ACTIVE) == true ? "active" : bar.offset == 0 ? "top" : "pin"
            for region in InspectorRegion.allCases {
                let count = rows(of: region, total: Int(bar.total))
                if count > 0 { shown.regions[region] = count }
            }
            shown.memory = alternate
                ? .init(supportsCompression: usage.compression_supported, compressedPages: Int(usage.alternate_compressed_pages),
                        raw: usage.alternate_virtual_bytes, resident: usage.alternate_resident_bytes,
                        encoded: usage.alternate_compressed_bytes, images: usage.alternate_image_bytes)
                : .init(supportsCompression: usage.compression_supported, compressedPages: Int(usage.primary_compressed_pages),
                        raw: usage.primary_virtual_bytes, resident: usage.primary_resident_bytes,
                        encoded: usage.primary_compressed_bytes, images: usage.primary_image_bytes)
            return shown
        }
    }

    private func rows(of region: InspectorRegion, total: Int) -> Int {
        switch region {
        case .active, .viewport: Int(geometry.rows)
        case .screen: total
        case .history: total - Int(geometry.rows)
        }
    }

    private func flags(of row: GhosttyRow) throws -> [String] {
        let names = [("wrap", GHOSTTY_ROW_DATA_WRAP), ("cont", GHOSTTY_ROW_DATA_WRAP_CONTINUATION),
                     ("grapheme", GHOSTTY_ROW_DATA_GRAPHEME), ("styled", GHOSTTY_ROW_DATA_STYLED), ("link", GHOSTTY_ROW_DATA_HYPERLINK)]
        var found = try names.filter { _, data in
            var value = false
            try vt(ghostty_row_get(row, data, &value), "row_get(\(data.rawValue))")
            return value
        }.map(\.0)
        var kind = GHOSTTY_ROW_SEMANTIC_NONE
        try vt(ghostty_row_get(row, GHOSTTY_ROW_DATA_SEMANTIC_PROMPT, &kind), "row_get(SEMANTIC_PROMPT)")
        if kind != GHOSTTY_ROW_SEMANTIC_NONE { found.append(kind == GHOSTTY_ROW_SEMANTIC_PROMPT ? "prompt" : "prompt continuation") }
        return found
    }

    /// Asks for the size first, then for the values.
    private func sized<T>(_ empty: T, _ read: (UnsafeMutablePointer<T>?, Int, UnsafeMutablePointer<Int>) -> GhosttyResult) throws -> [T] {
        var count = 0
        let status = read(nil, 0, &count)
        guard status == GHOSTTY_OUT_OF_SPACE else {
            try vt(status, "grid_ref size")
            return []
        }
        var values = [T](repeating: empty, count: count)
        try vt(read(&values, count, &count), "grid_ref values")
        return Array(values.prefix(count))
    }
}

private extension InspectorRegion {
    var tag: GhosttyPointTag {
        switch self {
        case .active: GHOSTTY_POINT_TAG_ACTIVE
        case .viewport: GHOSTTY_POINT_TAG_VIEWPORT
        case .screen: GHOSTTY_POINT_TAG_SCREEN
        case .history: GHOSTTY_POINT_TAG_HISTORY
        }
    }
}
