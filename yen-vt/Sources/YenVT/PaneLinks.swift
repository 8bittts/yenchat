// Links under the pointer (Surface.zig: linkAtPos, linkAtPin, mouseRefreshLinks).
import Foundation
import GhosttyVt

struct PaneLink {
    let kind: HostLinkKind
    let text: String
    let range: GhosttySelection
}

/// What changed for the app when the pointer or the modifier keys moved.
enum LinkHover: Equatable {
    /// Nil text shows no preview.
    case over(preview: String?)
    /// Off a link, with the pointer shape to go back to.
    case off(shape: String)
}

extension Pane {
    /// Follow the pointer to a link. Answers nil when nothing changed.
    func followLink() throws -> LinkHover? {
        try core.perform { _ in
            let was = pointer.overLink
            pointer.overLink = false
            guard let link = try hoveredLink() else {
                if was { display.request() }
                return was ? .off(shape: try core.pointerShape()) : nil
            }
            pointer.overLink = true
            display.request()
            let previews = input.settings.linkPreviews
            return .over(preview: previews == .all || previews == .hyperlinks && link.kind == .osc8 ? link.text : nil)
        }
    }

    func shownLink() throws -> PaneLink? {
        try core.perform { _ in pointer.overLink ? try pointedLink() : nil }
    }

    func clickedLink() throws -> PaneLink? {
        try core.perform { _ in try input.gestureDragged() ? nil : try shownLink() }
    }

    private func hoveredLink() throws -> PaneLink? {
        guard pointer.x >= 0, pointer.y >= 0 else { return nil }
        if try input.tracksMouse() {
            guard try pointer.shift && !programGetsShift() else { return nil }
        }
        // A drag cancels the click, so it shows no link either.
        if pointer.leftPressed, let anchor = try input.gestureAnchor(), try !isPointed(anchor) { return nil }
        return try pointedLink()
    }

    private func isPointed(_ ref: GhosttyGridRef) throws -> Bool {
        try core.perform { t in
            var ref = ref, point = GhosttyPointCoordinate()
            let cell = input.cell(x: pointer.x, y: pointer.y, core.geometry)
            return try vtValue(ghostty_terminal_point_from_grid_ref(t, &ref, GHOSTTY_POINT_TAG_VIEWPORT, &point),
                               "terminal_point_from_grid_ref") && point.x == cell.x && point.y == cell.y
        }
    }

    /// The link that a click with the present modifier keys opens.
    private func pointedLink() throws -> PaneLink? {
        try core.perform { _ in
            var mods = pointer.mods & UInt16(GHOSTTY_MODS_SHIFT | GHOSTTY_MODS_CTRL | GHOSTTY_MODS_ALT | GHOSTTY_MODS_SUPER)
            // Shift that only frees the pointer from the program does not count.
            if try input.tracksMouse(), try !programGetsShift() {
                mods &= ~UInt16(GHOSTTY_MODS_SHIFT)
            }
            guard mods == UInt16(GHOSTTY_MODS_SUPER) else { return nil }
            let cell = input.cell(x: pointer.x, y: pointer.y, core.geometry)
            let ref = try core.gridRef(x: cell.x, y: cell.y)
            if input.settings.followsHyperlinks, let uri = try core.hyperlink(at: ref) {
                return PaneLink(kind: .osc8, text: uri, range: GhosttySelection(start: ref, end: ref, rectangle: false))
            }
            guard let range = try pointedURL() else { return nil }
            return PaneLink(kind: .unknown, text: try core.text(selection: range, unwrap: true, trim: false), range: range)
        }
    }

    /// The URL or path under the pointer in its line, whatever keys are down.
    func pointedURL() throws -> GhosttySelection? {
        try core.perform { _ in
            guard input.settings.matchesURLs else { return nil }
            let cell = input.cell(x: pointer.x, y: pointer.y, core.geometry)
            guard let (text, cells) = try core.line(at: core.gridRef(x: cell.x, y: cell.y)) else { return nil }
            let target = try core.screenPoint(of: core.gridRef(x: cell.x, y: cell.y))
            let matches = LinkPattern.expression.matches(in: text, range: NSRange(location: 0, length: cells.count))
            for match in matches where match.range.length > 0 {
                let first = cells[match.range.location], last = cells[match.range.upperBound - 1]
                guard (first.y, first.x) <= (target.y, target.x), (target.y, target.x) <= (last.y, last.x) else { continue }
                return GhosttySelection(start: try core.gridRef(x: first.x, y: first.y, tag: GHOSTTY_POINT_TAG_SCREEN),
                                        end: try core.gridRef(x: last.x, y: last.y, tag: GHOSTTY_POINT_TAG_SCREEN),
                                        rectangle: false)
            }
            return nil
        }
    }

    /// Columns to underline in each viewport row while the pointer is over a link.
    func linkColumns() throws -> [Int: [Int]] {
        try core.perform { _ in
            guard let link = try shownLink() else { return [:] }
            return link.kind == .osc8 ? try core.cells(linkedTo: link.text, at: link.range.start) : try core.viewportCells(of: link.range)
        }
    }
}

extension InputEncoder {
    /// The viewport cell nearest to a position in the area.
    func cell(x: Double, y: Double, _ g: Geometry) -> (x: UInt16, y: UInt32) {
        let area = area(g)
        let column = UInt16(saturating: (x - Double(area.left)) / Double(max(g.cellWidth, 1)))
        let row = UInt32(saturating: (y - Double(area.top)) / Double(max(g.cellHeight, 1)))
        return (min(column, g.cols - 1), min(row, UInt32(g.rows) - 1))
    }
}

private struct LinkRun {
    let y: UInt32
    let x: ClosedRange<UInt16>
    let id: Substring
}

private extension TerminalCore {
    func hyperlink(at ref: GhosttyGridRef) throws -> String? {
        var ref = ref, length = 0
        let status = ghostty_grid_ref_hyperlink_uri(&ref, nil, 0, &length)
        if status != GHOSTTY_OUT_OF_SPACE { try vt(status, "grid_ref_hyperlink_uri") }
        guard length > 0 else { return nil }
        var uri = [UInt8](repeating: 0, count: length)
        try vt(ghostty_grid_ref_hyperlink_uri(&ref, &uri, length, &length), "grid_ref_hyperlink_uri")
        return String(decoding: uri, as: UTF8.self)
    }

    /// The text of a line across its soft wraps, and the screen cell of each UTF-16 unit.
    /// A prompt and the text beside it are separate lines.
    func line(at ref: GhosttyGridRef) throws -> (text: String, cells: [GhosttyPointCoordinate])? {
        try perform { t in
            var options = GhosttyTerminalSelectLineOptions()
            options.size = MemoryLayout<GhosttyTerminalSelectLineOptions>.size
            options.ref = ref
            options.semantic_prompt_boundary = true
            var line = GhosttySelection()
            guard try vtValue(ghostty_terminal_select_line(t, &options, &line), "terminal_select_line") else { return nil }
            let start = try screenPoint(of: line.start), end = try screenPoint(of: line.end)
            var text = "", cells: [GhosttyPointCoordinate] = []
            for y in start.y...max(start.y, end.y) {
                for x in (y == start.y ? start.x : 0)...(y == end.y ? end.x : geometry.cols - 1) {
                    guard let cell = try cellText(at: gridRef(x: x, y: y, tag: GHOSTTY_POINT_TAG_SCREEN)) else { continue }
                    text += cell
                    cells += Array(repeating: GhosttyPointCoordinate(x: x, y: y), count: cell.utf16.count)
                }
            }
            return (text, cells)
        }
    }

    /// Nil for the empty half of a wide character.
    private func cellText(at ref: GhosttyGridRef) throws -> String? {
        var ref = ref, scalars = [UInt32](repeating: 0, count: 8), count = 0
        var status = ghostty_grid_ref_graphemes(&ref, &scalars, scalars.count, &count)
        if status == GHOSTTY_OUT_OF_SPACE {
            scalars = [UInt32](repeating: 0, count: count)
            status = ghostty_grid_ref_graphemes(&ref, &scalars, scalars.count, &count)
        }
        try vt(status, "grid_ref_graphemes")
        if count > 0 { return String(String.UnicodeScalarView(scalars.prefix(count).compactMap(Unicode.Scalar.init))) }
        var cell: GhosttyCell = 0, wide = GHOSTTY_CELL_WIDE_NARROW
        try vt(ghostty_grid_ref_cell(&ref, &cell), "grid_ref_cell")
        try vt(ghostty_cell_get(cell, GHOSTTY_CELL_DATA_WIDE, &wide), "cell_get(WIDE)")
        return wide == GHOSTTY_CELL_WIDE_NARROW ? " " : nil
    }

    /// The viewport cells of the hyperlink at `ref`, and not of another one with the same address.
    func cells(linkedTo uri: String, at ref: GhosttyGridRef) throws -> [Int: [Int]] {
        try perform { _ in
            let runs = try linkRuns(uri), place = try screenPoint(of: ref)
            let y = place.y - (try screenPoint(of: gridRef(x: 0, y: 0)).y)
            var found = runs.indices.filter { runs[$0].y == y && runs[$0].x.contains(place.x) }, next = 0
            while next < found.count {
                let run = found[next]
                next += 1
                found += try runs.indices.filter { try !found.contains($0) && isOneLink(runs, min(run, $0), max(run, $0)) }
            }
            return found.reduce(into: [:]) { cells, run in
                cells[Int(runs[run].y), default: []] += runs[run].x.map(Int.init)
            }
        }
    }

    /// The cells beside each other that belong to one link, in the order of the text.
    private func linkRuns(_ uri: String) throws -> [LinkRun] {
        try (0..<UInt32(geometry.rows)).flatMap { y -> [LinkRun] in
            var ref = try gridRef(x: 0, y: y), row: GhosttyRow = 0, linked = false
            try vt(ghostty_grid_ref_row(&ref, &row), "grid_ref_row")
            try vt(ghostty_row_get(row, GHOSTTY_ROW_DATA_HYPERLINK, &linked), "row_get(HYPERLINK)")
            guard linked else { return [] }
            let columns = try (0..<geometry.cols).filter { try hyperlink(at: gridRef(x: $0, y: y)) == uri }
            return try RangeSet(columns.map { $0..<$0 + 1 }).ranges.flatMap { try linkRuns(y, $0.lowerBound...$0.upperBound - 1) }
        }
    }

    private func linkRuns(_ y: UInt32, _ x: ClosedRange<UInt16>) throws -> [LinkRun] {
        let ids = try linkStarts((x.lowerBound, y), (x.upperBound, y))
        guard ids.count > 1 else { return [LinkRun(y: y, x: x, id: ids.first ?? "")] }
        let links = try Dictionary(grouping: x) { try linkStarts((x.lowerBound, y), ($0, y)).count - 1 }
        return ids.indices.compactMap { n in
            links[n].map { LinkRun(y: y, x: $0[0]...$0[$0.count - 1], id: ids[n]) }
        }
    }

    private func isOneLink(_ runs: [LinkRun], _ first: Int, _ second: Int) throws -> Bool {
        let a = runs[first], b = runs[second]
        guard a.id == b.id else { return false }
        if !a.id.isEmpty { return true }
        // The formatter starts a link again after other text and on each page of the history.
        let pages = Set(try (a.y...b.y).map { try gridRef(x: 0, y: $0).node }).count
        if second == first + 1, try linkStarts((a.x.lowerBound, a.y), (b.x.upperBound, b.y)).count <= pages { return true }
        guard a.y < b.y, a.x.overlaps(b.x) else { return false }
        let x = max(a.x.lowerBound, b.x.lowerBound)
        return try linkStarts((x, a.y), (x, b.y), rectangle: true).count <= pages
    }

    /// The ids of the links that start in a range of the viewport, empty for a link without one. The library has no
    /// call for the identity of a link, but its VT text starts a link again wherever that changes.
    private func linkStarts(_ start: (x: UInt16, y: UInt32), _ end: (x: UInt16, y: UInt32),
                            rectangle: Bool = false) throws -> [Substring] {
        let range = GhosttySelection(start: try gridRef(x: start.x, y: start.y), end: try gridRef(x: end.x, y: end.y),
                                     rectangle: rectangle)
        return try text(selection: range, emit: GHOSTTY_FORMATTER_FORMAT_VT)
            .matches(of: /\u{1b}\]8;(?:id=([^;]*))?;[^\u{1b}]/.matchingSemantics(.unicodeScalar)).map { $0.1 ?? "" }
    }

    func viewportCells(of range: GhosttySelection) throws -> [Int: [Int]] {
        try perform { _ in
            let start = try screenPoint(of: range.start), end = try screenPoint(of: range.end)
            let top = try screenPoint(of: gridRef(x: 0, y: 0)).y
            var found: [Int: [Int]] = [:]
            for y in max(start.y, top)...max(start.y, top, min(end.y, top + UInt32(geometry.rows) - 1)) {
                found[Int(y - top)] = Array(Int(y == start.y ? start.x : 0)...Int(y == end.y ? end.x : geometry.cols - 1))
            }
            return found
        }
    }
}
