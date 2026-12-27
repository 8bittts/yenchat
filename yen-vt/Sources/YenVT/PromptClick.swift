// A click that moves the shell's cursor (Surface.zig maybePromptClick, terminal/Screen.zig promptClickMove).
import Foundation
import GhosttyVt

/// What the shell wants from a click at its prompt, on the primary screen. Owned by the terminal queue.
/// The library tells when a prompt starts but not its options, so they are read from the program's bytes.
final class PromptClicks: @unchecked Sendable {
    enum Way: Equatable {
        case arrows
        /// A mouse press, with the row counted from the prompt when `relative`.
        case press(relative: Bool)
    }

    private(set) var way: Way?
    /// The shell takes text at the cursor.
    private(set) var takesText = false
    private var promptStarted = false
    /// The start of a sequence that a write left incomplete.
    private var pending: [UInt8] = []

    private static let pendingLimit = 1024

    func saw(_ kind: GhosttySemanticPromptKind) {
        takesText = kind == GHOSTTY_SEMANTIC_PROMPT_INPUT_START
        if kind == GHOSTTY_SEMANTIC_PROMPT_PROMPT_START { promptStarted = true }
    }

    func reset() {
        way = nil
        takesText = false
    }

    func wrote(_ bytes: UnsafeRawBufferPointer, complete: Bool) {
        if promptStarted { read(Data(pending) + Data(bytes)) }
        promptStarted = false
        if complete {
            pending = []
        } else if let start = bytes.lastIndex(of: 0x1b) {
            pending = Array(bytes[start...].prefix(Self.pendingLimit))
        } else if !pending.isEmpty {
            pending = pending.count + bytes.count > Self.pendingLimit ? [] : pending + bytes
        }
    }

    private func read(_ data: Data) {
        var rest = data[...]
        while let mark = rest.range(of: Data("\u{1b}]133;".utf8)) {
            rest = rest[mark.upperBound...]
            let command = rest.prefix { $0 != 0x07 && $0 != 0x1b }
            let fields = command.split(separator: UInt8(ascii: ";"), omittingEmptySubsequences: false)
            guard let action = fields.first, action.elementsEqual("A".utf8) || action.elementsEqual("N".utf8) else { continue }
            way = Self.way(fields.dropFirst().map { String(decoding: $0, as: UTF8.self) }) ?? way
        }
    }

    private static func way(_ options: [String]) -> Way? {
        func value(_ key: String) -> Substring? {
            options.first { $0.hasPrefix(key + "=") }?.dropFirst(key.count + 1)
        }
        switch value("click_events") {
        case "1": return .press(relative: false)
        case "2": return .press(relative: true)
        default: return ["line", "m", "v", "w"].contains(value("cl")) ? .arrows : nil
        }
    }
}

extension Pane {
    /// Answers whether the click was for the shell, even when its cursor is there already.
    func clickPrompt() throws -> Bool {
        try core.perform { _ in
            guard let way = core.prompts.way, input.settings.movesCursorOnClick,
                  try core.flag(GHOSTTY_TERMINAL_DATA_CURSOR_AT_PROMPT) == true,
                  try input.gestureClickCount() > 0, try !input.gestureDragged(), try core.selection() == nil
            else { return false }
            let cell = input.cell(x: pointer.x, y: pointer.y, core.geometry)
            let click = try core.screenPoint(of: core.gridRef(x: cell.x, y: cell.y)), cursor = try core.cursorPoint()
            guard let prompt = try core.promptRow(above: cursor.y), click.y >= prompt else { return false }
            switch way {
            case .press(let relative):
                write(Array("\u{1b}[<0;\(cell.x + 1);\(relative ? click.y - prompt + 1 : cell.y + 1)M".utf8))
            case .arrows:
                let moves = try core.promptMoves(from: cursor, to: click)
                let arrow = (try mode(1) ? "\u{1b}O" : "\u{1b}[") + (moves > 0 ? "C" : "D")
                if moves != 0 { write(Array(String(repeating: arrow, count: abs(moves)).utf8)) }
            }
            return true
        }
    }
}

private struct PromptRow {
    var wraps = false, continues = false
    var kind = GHOSTTY_ROW_SEMANTIC_NONE
}

private struct PromptCell {
    var isInput: Bool
    var wide: GhosttyCellWide

    /// A wide character takes one arrow, which its first half counts for.
    var takesArrow: Bool { isInput && wide != GHOSTTY_CELL_WIDE_SPACER_TAIL && wide != GHOSTTY_CELL_WIDE_SPACER_HEAD }
}

private extension TerminalCore {
    func cursorPoint() throws -> GhosttyPointCoordinate {
        try perform { t in
            var x: UInt16 = 0, y: UInt16 = 0
            try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_CURSOR_X, &x), "terminal_get(CURSOR_X)")
            try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_CURSOR_Y, &y), "terminal_get(CURSOR_Y)")
            return try screenPoint(of: gridRef(x: x, y: UInt32(y), tag: GHOSTTY_POINT_TAG_ACTIVE))
        }
    }

    /// The first row of the prompt that the cursor is in.
    func promptRow(above cursor: UInt32) throws -> UInt32? {
        var found: UInt32?
        for y in (0...cursor).reversed() {
            let kind = try promptRow(y).kind
            if kind == GHOSTTY_ROW_SEMANTIC_PROMPT { return y }
            if kind == GHOSTTY_ROW_SEMANTIC_PROMPT_CONTINUATION { found = y } else if found != nil { break }
        }
        return found
    }

    /// Arrow keys between 2 cells of one line, positive to the right. The shell's cursor stops only on typed cells.
    func promptMoves(from cursor: GhosttyPointCoordinate, to clicked: GhosttyPointCoordinate) throws -> Int {
        let isInput = try promptCell(cursor.x, cursor.y).isInput
        guard prompts.takesText || isInput else { return 0 }
        var click = clicked
        switch try promptCell(click.x, click.y).wide {
        case GHOSTTY_CELL_WIDE_SPACER_TAIL: click.x -= 1
        case GHOSTTY_CELL_WIDE_SPACER_HEAD: click = GhosttyPointCoordinate(x: 0, y: click.y + 1)
        default: break
        }
        if (click.y, click.x) == (cursor.y, cursor.x) { return 0 }
        return (click.y, click.x) > (cursor.y, cursor.x)
            ? try movesRight(from: cursor, to: click, isInput: isInput) : try -movesLeft(from: cursor, to: click)
    }

    private func movesRight(from cursor: GhosttyPointCoordinate, to click: GhosttyPointCoordinate, isInput: Bool) throws -> Int {
        var count = 0
        for y in cursor.y...click.y {
            let row = try promptRow(y)
            if y != cursor.y, row.kind != GHOSTTY_ROW_SEMANTIC_PROMPT_CONTINUATION { break }
            for x in (y == cursor.y ? cursor.x + 1 : 0)..<geometry.cols where try promptCell(x, y).takesArrow {
                count += 1
                if (x, y) == (click.x, click.y) { return count }
            }
            // Past the end of the text the cursor goes behind the last character.
            if !row.wraps { return isInput ? count + 1 : count }
        }
        return count
    }

    private func movesLeft(from cursor: GhosttyPointCoordinate, to click: GhosttyPointCoordinate) throws -> Int {
        var count = 0
        for y in (click.y...cursor.y).reversed() {
            for x in (0..<(y == cursor.y ? cursor.x : geometry.cols)).reversed() where try promptCell(x, y).takesArrow {
                count += 1
                if (x, y) == (click.x, click.y) { return count }
            }
            if try !promptRow(y).continues { break }
        }
        return count
    }

    private func promptRow(_ y: UInt32) throws -> PromptRow {
        var ref = try gridRef(x: 0, y: y, tag: GHOSTTY_POINT_TAG_SCREEN), row: GhosttyRow = 0, found = PromptRow()
        try vt(ghostty_grid_ref_row(&ref, &row), "grid_ref_row")
        try vt(ghostty_row_get(row, GHOSTTY_ROW_DATA_WRAP, &found.wraps), "row_get(WRAP)")
        try vt(ghostty_row_get(row, GHOSTTY_ROW_DATA_WRAP_CONTINUATION, &found.continues), "row_get(WRAP_CONTINUATION)")
        try vt(ghostty_row_get(row, GHOSTTY_ROW_DATA_SEMANTIC_PROMPT, &found.kind), "row_get(SEMANTIC_PROMPT)")
        return found
    }

    private func promptCell(_ x: UInt16, _ y: UInt32) throws -> PromptCell {
        var ref = try gridRef(x: x, y: y, tag: GHOSTTY_POINT_TAG_SCREEN), cell: GhosttyCell = 0
        var content = GHOSTTY_CELL_SEMANTIC_OUTPUT, wide = GHOSTTY_CELL_WIDE_NARROW
        try vt(ghostty_grid_ref_cell(&ref, &cell), "grid_ref_cell")
        try vt(ghostty_cell_get(cell, GHOSTTY_CELL_DATA_SEMANTIC_CONTENT, &content), "cell_get(SEMANTIC_CONTENT)")
        try vt(ghostty_cell_get(cell, GHOSTTY_CELL_DATA_WIDE, &wide), "cell_get(WIDE)")
        return PromptCell(isInput: content == GHOSTTY_CELL_SEMANTIC_INPUT, wide: wide)
    }
}
