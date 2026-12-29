import Dispatch
import Foundation
import GhosttyVt
import Synchronization

/// A row's revision, unique across every pane, so one drawer can serve many.
private let rowRevisions = Atomic<UInt64>(0)

final class RenderPipeline: @unchecked Sendable {
    private unowned let core: TerminalCore
    // Acquire on the terminal queue and release on the capturing thread.
    // Never wait for that queue while holding the render lock.
    private let renderLock = DispatchSemaphore(value: 1)
    // Owned by renderLock.
    private let state: GhosttyRenderState
    private let rowIterator: GhosttyRenderStateRowIterator
    private let rowCells: GhosttyRenderStateRowCells
    private let imageIterator: GhosttyRenderStateImageIterator
    private struct Snapshot {
        let geometry: Geometry
        let selection: SelectionColors
        let cursor: CursorColors
        let paint: PaintSettings

        init(_ core: TerminalCore) {
            geometry = core.geometry
            selection = core.selectionColors
            cursor = core.cursorColors
            paint = core.paint
        }
    }

    private var snapshot: Snapshot
    private let imageCapture: ImageCapture
    private var updateEnded = false
    var imagePixelCopies: Int { imageCapture.copyCount }
    /// Set once, before the first capture. The pane owns it.
    weak var search: LiveSearch?
    private var highlights: [Int: [SearchHighlight]] = [:]
    private var held = false
    private var nextPicture: DispatchTime?
    private var holdStarted = DispatchTime.now()
    private var rowCache: [RowModel] = []
    private var rowBold: PaintSettings.Bold?
    private var expiredHolds = 0
    /// Columns of the link under the pointer in each row.
    var linkColumns: (() throws -> [Int: [Int]])?
    /// Runs on the terminal queue before a frame reads the terminal.
    var newRows: (() throws -> Void)?
    private var link: [Int: [Int]] = [:]
    private var linkRows: [LinkRow: UInt64] = [:]
    private var reported: [PaneEvent] = [.scrollbar(total: 0, offset: 0, visible: 0), .pointerShape("text")]

    /// Nil follows the default. The app ignores palette changes, so the pane does not look for them.
    private var programColors: [RGBColor?] = [nil, nil, nil]
    private static let colors = [
        (HostColorRole.foreground, GHOSTTY_TERMINAL_DATA_COLOR_FOREGROUND, GHOSTTY_TERMINAL_DATA_COLOR_FOREGROUND_DEFAULT),
        (.background, GHOSTTY_TERMINAL_DATA_COLOR_BACKGROUND, GHOSTTY_TERMINAL_DATA_COLOR_BACKGROUND_DEFAULT),
        (.cursor, GHOSTTY_TERMINAL_DATA_COLOR_CURSOR, GHOSTTY_TERMINAL_DATA_COLOR_CURSOR_DEFAULT),
    ]

    /// How long a program may hold the screen before the pane ends the hold
    /// itself; the terminal has no clock (guide-rendering: Render holds).
    let holdTimeout: TimeInterval
    let sink: EventSink
    /// Notes the executor of each render-state call; tests only.
    let probe: ExecutorProbe?
    /// True only in the negative control that ends the update on the queue.
    let endUpdateOnTerminalQueue: Bool

    init(core: TerminalCore, holdTimeout: TimeInterval, sink: EventSink, probe: ExecutorProbe? = nil,
         endUpdateOnTerminalQueue: Bool = false) throws {
        self.core = core
        imageCapture = ImageCapture(core: core, probe: probe)
        snapshot = core.perform { _ in Snapshot(core) }
        self.holdTimeout = holdTimeout
        self.sink = sink
        self.probe = probe
        self.endUpdateOnTerminalQueue = endUpdateOnTerminalQueue
        var s: GhosttyRenderState?
        var rows: GhosttyRenderStateRowIterator?
        var cells: GhosttyRenderStateRowCells?
        var images: GhosttyRenderStateImageIterator?
        try vt(ghostty_render_state_new(nil, &s), "render_state_new")
        try vt(ghostty_render_state_row_iterator_new(nil, &rows), "render_state_row_iterator_new")
        try vt(ghostty_render_state_row_cells_new(nil, &cells), "render_state_row_cells_new")
        try vt(ghostty_render_state_image_iterator_new(nil, &images), "render_state_image_iterator_new")
        guard let s, let rows, let cells, let images else { throw VTError.host("render state handles missing") }
        state = s
        rowIterator = rows
        rowCells = cells
        imageIterator = images
    }

    deinit {
        ghostty_render_state_image_iterator_free(imageIterator)
        ghostty_render_state_row_cells_free(rowCells)
        ghostty_render_state_row_iterator_free(rowIterator)
        ghostty_render_state_free(state)
    }

    var holdTimeouts: Int {
        renderLock.wait()
        defer { renderLock.signal() }
        return expiredHolds
    }

    var isHeld: Bool {
        renderLock.wait()
        defer { renderLock.signal() }
        return held
    }

    /// Called by the render-hold effect on the terminal queue, inside
    /// ghostty_terminal_vt_write(). At the start of a hold the terminal holds
    /// exactly the frame the program wants left on screen, so capture it now.
    func holdChanged(_ nowHeld: Bool, terminal: GhosttyTerminal) {
        renderLock.wait()
        defer { renderLock.signal() }
        if nowHeld && !held {
            // A failed update leaves unfinished rows dirty (1.0.1 notes), so
            // the next capture rebuilds them; nothing else to do here.
            if ghostty_render_state_update(state, terminal) == GHOSTTY_SUCCESS {
                snapshot = Snapshot(core)
                holdStarted = .now()
                imageCapture.startHold(terminal) { try readImages() }
            }
        } else if !nowHeld {
            imageCapture.endHold()
        }
        held = nowHeld
    }

    var holdDeadline: DispatchTime? {
        renderLock.wait()
        defer { renderLock.signal() }
        return held ? holdStarted + holdTimeout : nil
    }

    /// End a hold that outlived the timeout, by resetting mode 2026 on the
    /// terminal queue before the render lock is taken.
    private func expireHold(_ t: GhosttyTerminal) throws {
        renderLock.wait()
        let expired = held && DispatchTime.now().uptimeNanoseconds - holdStarted.uptimeNanoseconds
            >= UInt64(holdTimeout * 1_000_000_000)
        renderLock.signal()
        guard expired else { return }
        var mode = GhosttyTerminalModeConfig()
        mode.mode = ghostty_mode_new(2026, false)
        mode.value = false
        try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_MODE, &mode), "terminal_set(MODE 2026)")
        renderLock.wait()
        held = false
        imageCapture.endHold()
        expiredHolds += 1
        renderLock.signal()
        sink.send(.renderHoldTimedOut)
    }

    func capture() throws -> FrameModel {
        var wasHeld = false
        var next: DispatchTime?
        let capturedImages = try core.perform { t in
            try expireHold(t)
            if !isHeld { try newRows?() }
            renderLock.wait()
            do {
                wasHeld = held
                if !held { try beginFrame(t) }
                // The program can replace or delete a picture after this turn, so its pixels leave the terminal now.
                // The library needs a finished update before anything reads the places.
                let pictures = try !held && imageCapture.hasPlacements(t)
                if endUpdateOnTerminalQueue || pictures { try endUpdate() }
                next = nextPicture
                return try imageCapture.beginCapture(pictures ? readImages() : [], t)
            } catch {
                renderLock.signal()
                throw error
            }
        }
        var frame = try finishFrame(held: wasHeld)
        frame.changes = next
        frame.imagePixels = try imageCapture.pixels(for: frame.images, from: capturedImages)
        return frame
    }

    private func beginFrame(_ t: GhosttyTerminal) throws {
        nextPicture = try imageCapture.tick(t)
        try vt(traced("begin_update") { return ghostty_render_state_begin_update(state, t) }, "render_state_begin_update")
        updateEnded = false
        snapshot = Snapshot(core)
        highlights = search?.highlights() ?? [:]
        try reportScreen()
        link = try linkColumns?() ?? [:]
    }

    /// Tell the host what it shows beside the cells, when it changed (renderer/generic.zig, scrollbar_dirty).
    private func reportScreen() throws {
        let bar = try core.scrollbar()
        let screen: [PaneEvent] = [.scrollbar(total: bar.total, offset: bar.offset, visible: bar.len),
                                   .pointerShape(try core.pointerShape())]
        for (new, old) in zip(screen, reported) where new != old { sink.send(new) }
        reported = screen
        for (index, (role, current, standard)) in Self.colors.enumerated() {
            let color = try core.color(current).map(RGBColor.init), fallback = try core.color(standard).map(RGBColor.init)
            let chosen = color == fallback ? nil : color
            guard chosen != programColors[index] else { continue }
            programColors[index] = chosen
            if let color { sink.send(.colorChanged(role, color)) }
        }
    }

    private func finishFrame(held wasHeld: Bool) throws -> FrameModel {
        defer { renderLock.signal() }
        if !updateEnded { try endUpdate() }
        var frame = try readFrame(held: wasHeld)
        for (row, marks) in highlights where frame.lines.indices.contains(row) { frame.lines[row].highlights = marks }
        try vt(traced("clean") { return ghostty_render_state_clean(state) }, "render_state_clean")
        return frame
    }

    private func endUpdate() throws {
        try vt(traced("end_update") { return ghostty_render_state_end_update(state) }, "render_state_end_update")
        updateEnded = true
    }

    /// Note where a render-state call runs, then make it.
    private func traced(_ call: String, _ body: () -> GhosttyResult) -> GhosttyResult {
        probe?.note(call, onTerminalQueue: core.isOnQueue)
        return body()
    }

    // MARK: Reading the render state (renderLock held)

    private func get(_ key: GhosttyRenderStateData, _ value: UnsafeMutableRawPointer, _ call: String) throws {
        try vt(ghostty_render_state_get(state, key, value), call)
    }

    private func readFrame(held: Bool) throws -> FrameModel {
        var cols: UInt16 = 0
        var rows: UInt16 = 0
        var dirty = GHOSTTY_RENDER_STATE_DIRTY_FALSE
        var colors = GhosttyRenderStateColors()
        colors.size = MemoryLayout<GhosttyRenderStateColors>.size
        try get(GHOSTTY_RENDER_STATE_DATA_COLS, &cols, "render_state_get(COLS)")
        try get(GHOSTTY_RENDER_STATE_DATA_ROWS, &rows, "render_state_get(ROWS)")
        try get(GHOSTTY_RENDER_STATE_DATA_DIRTY, &dirty, "render_state_get(DIRTY)")
        try get(GHOSTTY_RENDER_STATE_DATA_COLORS, &colors, "render_state_get(COLORS)")
        let palette = withUnsafeBytes(of: colors.palette) { Array($0.bindMemory(to: GhosttyColorRgb.self)).map(rgb) }
        let ink = InkColors(palette: palette, foreground: rgb(colors.foreground), bold: snapshot.paint.bold)
        let recolored = ink.bold != rowBold
        rowBold = ink.bold
        var (lines, rebuilt, reused) = try readRows(full: recolored || dirty == GHOSTTY_RENDER_STATE_DIRTY_FULL, ink: ink)
        underlineLink(in: &lines)
        let cursor = try readCursor()
        return FrameModel(
            cols: Int(cols), rows: Int(rows),
            cellWidth: Int(snapshot.geometry.cellWidth), cellHeight: Int(snapshot.geometry.cellHeight),
            background: rgb(colors.background), foreground: rgb(colors.foreground),
            cursorColor: colors.cursor_has_value ? rgb(colors.cursor) : nil,
            paint: snapshot.paint, selectionColors: snapshot.selection, cursorColors: snapshot.cursor,
            palette: palette, lines: lines, cursor: cursor.viewport, offscreenCursor: cursor.offscreen,
            images: try readImages(),
            dirty: dirty == GHOSTTY_RENDER_STATE_DIRTY_FULL ? "full"
                : dirty == GHOSTTY_RENDER_STATE_DIRTY_PARTIAL ? "partial" : "clean",
            rowsRebuilt: rebuilt, rowsReused: reused, held: held, geometryRevision: snapshot.geometry.revision)
    }

    private func readPrompt() throws -> Bool {
        var raw: GhosttyRow = 0
        try vt(ghostty_render_state_row_get(rowIterator, GHOSTTY_RENDER_STATE_ROW_DATA_RAW, &raw), "row_get(RAW)")
        var prompt = GHOSTTY_ROW_SEMANTIC_NONE
        try vt(ghostty_row_get(raw, GHOSTTY_ROW_DATA_SEMANTIC_PROMPT, &prompt), "row_get(SEMANTIC_PROMPT)")
        return prompt != GHOSTTY_ROW_SEMANTIC_NONE
    }

    private func readRows(full: Bool, ink: InkColors) throws -> ([RowModel], Int, Int) {
        var iterator: GhosttyRenderStateRowIterator? = rowIterator
        try get(GHOSTTY_RENDER_STATE_DATA_ROW_ITERATOR, &iterator, "render_state_get(ROW_ITERATOR)")
        var lines: [RowModel] = []
        lines.reserveCapacity(rowCache.count)
        var rebuilt = 0
        var reused = 0
        var cache = RowFinder(rowCache)
        while ghostty_render_state_row_iterator_next(rowIterator) {
            var rid = GhosttyRenderStateRowId()
            var rowDirty = false
            try vt(ghostty_render_state_row_get(rowIterator, GHOSTTY_RENDER_STATE_ROW_DATA_ID, &rid), "row_get(ID)")
            try vt(ghostty_render_state_row_get(rowIterator, GHOSTTY_RENDER_STATE_ROW_DATA_DIRTY, &rowDirty),
                   "row_get(DIRTY)")
            let id = UInt128(rid.bits.0) << 64 | UInt128(rid.bits.1)
            let selection = try readRowSelection()
            if !rowDirty && !full, let index = cache.index(of: id) {
                lines.append(rowCache[index])
                if selection != rowCache[index].selection { lines[lines.count - 1].selection = selection }
                reused += 1
                continue
            }
            let revision = rowRevisions.wrappingAdd(1, ordering: .relaxed).newValue
            var row = RowModel(id: id, revision: revision, cells: try readCells(ink), selection: selection)
            row.prompt = try readPrompt()
            lines.append(row)
            rebuilt += 1
        }
        // Ids that no longer appear are dropped (guide-rendering: Row identity).
        rowCache = lines
        return (lines, rebuilt, reused)
    }

    private struct LinkRow: Hashable {
        var id: UInt128, revision: UInt64, columns: [Int]
    }

    /// Underline the link, or underline it twice where its text already has a line (renderer/generic.zig).
    /// The row keeps one revision while it looks the same, so a still link draws nothing again.
    private func underlineLink(in lines: inout [RowModel]) {
        var next: [LinkRow: UInt64] = [:]
        for (y, columns) in link where lines.indices.contains(y) {
            let row = lines[y], key = LinkRow(id: row.id, revision: row.revision, columns: columns)
            let revision = linkRows[key] ?? rowRevisions.wrappingAdd(1, ordering: .relaxed).newValue
            next[key] = revision
            var cells = row.cells
            for x in columns where cells.indices.contains(x) {
                let kind: UInt16 = StyleBit.underline(cells[x].flags) == 1 ? 2 : 1
                cells[x].flags = cells[x].flags & ~(7 << 8) | kind << 8
            }
            lines[y] = RowModel(id: row.id, revision: revision, cells: cells, selection: row.selection)
        }
        linkRows = next
    }

    private func readRowSelection() throws -> ClosedRange<Int>? {
        var sel = GhosttyRenderStateRowSelection()
        sel.size = MemoryLayout<GhosttyRenderStateRowSelection>.size
        guard try vtValue(ghostty_render_state_row_get(rowIterator, GHOSTTY_RENDER_STATE_ROW_DATA_SELECTION, &sel),
                          "row_get(SELECTION)") else { return nil }
        return Int(sel.start_x)...Int(sel.end_x)
    }

    private func readCells(_ ink: InkColors) throws -> [CellModel] {
        var handle: GhosttyRenderStateRowCells? = rowCells
        try vt(ghostty_render_state_row_get(rowIterator, GHOSTTY_RENDER_STATE_ROW_DATA_CELLS, &handle),
               "row_get(CELLS)")
        var view = GhosttyCellsView()
        try vt(ghostty_render_state_row_get(rowIterator, GHOSTTY_RENDER_STATE_ROW_DATA_CELLS_RAW, &view),
               "row_get(CELLS_RAW)")
        let raws = UnsafeBufferPointer(start: view.ptr, count: view.len)
        var cells: [CellModel] = [], style: (id: GhosttyStyleId, value: CellStyle)?
        cells.reserveCapacity(raws.count)
        for (x, raw) in raws.enumerated() {
            // Equal cells of one row look the same, except that a cluster keeps its marks elsewhere.
            if x > 0, raw == raws[x - 1], !cells[x - 1].content.isCluster {
                cells.append(cells[x - 1])
                continue
            }
            var tag = GHOSTTY_CELL_CONTENT_CODEPOINT, wide = GHOSTTY_CELL_WIDE_NARROW
            var scalar: UInt32 = 0, id: GhosttyStyleId = 0
            try vt(ghostty_cell_get(raw, GHOSTTY_CELL_DATA_CONTENT_TAG, &tag), "cell_get(CONTENT_TAG)")
            try vt(ghostty_cell_get(raw, GHOSTTY_CELL_DATA_CODEPOINT, &scalar), "cell_get(CODEPOINT)")
            try vt(ghostty_cell_get(raw, GHOSTTY_CELL_DATA_WIDE, &wide), "cell_get(WIDE)")
            try vt(ghostty_cell_get(raw, GHOSTTY_CELL_DATA_STYLE_ID, &id), "cell_get(STYLE_ID)")
            if style?.id != id || tag != GHOSTTY_CELL_CONTENT_CODEPOINT {
                try vt(ghostty_render_state_row_cells_select(rowCells, UInt16(x)), "row_cells_select")
            }
            // One page holds the whole row, so a number names one style in it.
            if style?.id != id { style = (id, try readStyle(ink)) }
            cells.append(CellModel(style!.value, scalar: scalar, wide: UInt8(wide.rawValue)))
            if tag == GHOSTTY_CELL_CONTENT_CODEPOINT_GRAPHEME {
                cells[x].text = try readCluster()
            } else if tag != GHOSTTY_CELL_CONTENT_CODEPOINT {
                cells[x].background = try readBackground()
            }
        }
        return cells
    }

    private func readStyle(_ ink: InkColors) throws -> CellStyle {
        var style = GhosttyStyle()
        try vt(ghostty_render_state_row_cells_get(rowCells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_STYLE, &style),
               "row_cells_get(STYLE)")
        return CellStyle(foreground: ink.foreground(style), background: ink.color(style.bg_color),
                         underlineColor: ink.color(style.underline_color), flags: style.flags)
    }

    private func readCluster() throws -> String {
        var utf8 = [UInt8](repeating: 0, count: 128)
        while true {
            let (result, len) = utf8.withUnsafeMutableBufferPointer { buf in
                var b = GhosttyBuffer(ptr: buf.baseAddress, cap: buf.count, len: 0)
                let r = ghostty_render_state_row_cells_get(rowCells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_UTF8, &b)
                return (r, b.len)
            }
            if result == GHOSTTY_OUT_OF_SPACE {
                utf8 = [UInt8](repeating: 0, count: max(len, utf8.count * 2))
                continue
            }
            try vt(result, "row_cells_get(GRAPHEMES_UTF8)")
            return String(decoding: utf8[0..<len], as: UTF8.self)
        }
    }

    /// The color of a cell that holds nothing else, resolved through the palette.
    private func readBackground() throws -> RGB? {
        var c = GhosttyColorRgb()
        return try vtValue(ghostty_render_state_row_cells_get(rowCells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_BG_COLOR, &c),
                           "row_cells_get(BG_COLOR)") ? rgb(c) : nil
    }

    private func readCursor() throws -> (viewport: CursorModel?, offscreen: (visible: Bool, style: UInt32)?) {
        var cursor = GhosttyRenderStateCursor()
        cursor.size = MemoryLayout<GhosttyRenderStateCursor>.size
        try get(GHOSTTY_RENDER_STATE_DATA_CURSOR, &cursor, "render_state_get(CURSOR)")
        let style = UInt32(cursor.visual_style.rawValue)
        guard cursor.viewport_has_value else { return (nil, (cursor.visible, style)) }
        let viewport = CursorModel(x: Int(cursor.viewport_x), y: Int(cursor.viewport_y), visible: cursor.visible,
                                   style: style, blinking: cursor.blinking)
        return (viewport, nil)
    }

    /// Image placements come from the render state only (guide-images).
    private func readImages() throws -> [ImagePlacementModel] {
        var iterator: GhosttyRenderStateImageIterator? = imageIterator
        guard try vtValue(ghostty_render_state_get(state, GHOSTTY_RENDER_STATE_DATA_IMAGE_ITERATOR, &iterator),
                          "render_state_get(IMAGE_ITERATOR)") else { return [] }
        var out: [ImagePlacementModel] = []
        while ghostty_render_state_image_iterator_next(imageIterator) {
            var proto = GHOSTTY_IMAGE_PROTOCOL_KITTY
            try vt(ghostty_render_state_image_get(imageIterator, GHOSTTY_RENDER_STATE_IMAGE_DATA_PROTOCOL, &proto),
                   "image_get(PROTOCOL)")
            // Skip any protocol this renderer does not know (guide-images).
            guard proto == GHOSTTY_IMAGE_PROTOCOL_KITTY else { continue }
            func u32(_ k: GhosttyRenderStateImageData) throws -> UInt32 {
                var v: UInt32 = 0
                try vt(ghostty_render_state_image_get(imageIterator, k, &v), "image_get(\(k.rawValue))")
                return v
            }
            func i32(_ k: GhosttyRenderStateImageData) throws -> Int32 {
                var v: Int32 = 0
                try vt(ghostty_render_state_image_get(imageIterator, k, &v), "image_get(\(k.rawValue))")
                return v
            }
            func layer() throws -> UInt32 {
                var layer = GHOSTTY_IMAGE_LAYER_ABOVE_TEXT
                try vt(ghostty_render_state_image_get(imageIterator, GHOSTTY_RENDER_STATE_IMAGE_DATA_LAYER, &layer),
                       "image_get(LAYER)")
                return layer.rawValue
            }
            var generation: UInt64 = 0
            try vt(ghostty_render_state_image_get(imageIterator, GHOSTTY_RENDER_STATE_IMAGE_DATA_IMAGE_GENERATION,
                                                  &generation), "image_get(IMAGE_GENERATION)")
            out.append(ImagePlacementModel(
                imageID: try u32(GHOSTTY_RENDER_STATE_IMAGE_DATA_IMAGE_ID), generation: generation,
                column: try i32(GHOSTTY_RENDER_STATE_IMAGE_DATA_VIEWPORT_COL),
                row: try i32(GHOSTTY_RENDER_STATE_IMAGE_DATA_VIEWPORT_ROW),
                pixelWidth: try u32(GHOSTTY_RENDER_STATE_IMAGE_DATA_PIXEL_WIDTH),
                pixelHeight: try u32(GHOSTTY_RENDER_STATE_IMAGE_DATA_PIXEL_HEIGHT),
                sourceX: try u32(GHOSTTY_RENDER_STATE_IMAGE_DATA_SOURCE_X),
                sourceY: try u32(GHOSTTY_RENDER_STATE_IMAGE_DATA_SOURCE_Y),
                sourceWidth: try u32(GHOSTTY_RENDER_STATE_IMAGE_DATA_SOURCE_WIDTH),
                sourceHeight: try u32(GHOSTTY_RENDER_STATE_IMAGE_DATA_SOURCE_HEIGHT),
                z: try i32(GHOSTTY_RENDER_STATE_IMAGE_DATA_Z), layer: try layer(),
                offsetX: try u32(GHOSTTY_RENDER_STATE_IMAGE_DATA_CELL_OFFSET_X),
                offsetY: try u32(GHOSTTY_RENDER_STATE_IMAGE_DATA_CELL_OFFSET_Y)))
        }
        return out.sorted { ($0.layer, $0.z, $0.imageID) < ($1.layer, $1.z, $1.imageID) }
    }
}

func rgb(_ c: GhosttyColorRgb) -> RGB { RGB(c.r, c.g, c.b) }

/// Turns the colors of a style into the frame's.
private struct InkColors {
    let palette: [RGB]
    let foreground: RGB
    let bold: PaintSettings.Bold?

    func color(_ c: GhosttyStyleColor) -> RGB? {
        switch UInt32(c.tag) {
        case GHOSTTY_STYLE_COLOR_PALETTE.rawValue: palette[Int(c.value.palette)]
        case GHOSTTY_STYLE_COLOR_RGB.rawValue: rgb(c.value.rgb)
        default: nil
        }
    }

    /// Nil is the default foreground (terminal/style.zig fg).
    func foreground(_ style: GhosttyStyle) -> RGB? {
        let plain = color(style.fg_color)
        guard let bold, style.flags & StyleBit.bold != 0 else { return plain }
        if UInt32(style.fg_color.tag) == GHOSTTY_STYLE_COLOR_PALETTE.rawValue {
            let index = Int(style.fg_color.value.palette)
            return index < 8 ? palette[index + 8] : plain
        }
        guard plain == nil || plain == foreground, case .color(let color) = bold else { return plain }
        return RGB(color.red, color.green, color.blue)
    }
}
