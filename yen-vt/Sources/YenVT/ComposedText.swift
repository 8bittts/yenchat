import GhosttyVt

/// The text an input method is composing, in cells. Ghostty's rules: Surface.preeditCallback cuts it into
/// code points, and State.Preedit.range places them.
struct ComposedText {
    struct Cell {
        let column: Int
        let text: String
        let wide: Bool
    }

    let row: Int
    let columns: ClosedRange<Int>
    let cells: [Cell]

    init?(_ frame: FrameModel) {
        guard let text = frame.preedit, let cursor = frame.cursor, frame.lines.indices.contains(cursor.y),
              (0..<frame.cols).contains(cursor.x) else { return nil }
        let characters = text.unicodeScalars.map { (String($0), Int(ghostty_unicode_codepoint_width($0.value))) }
            .filter { $0.1 > 0 }
        guard !characters.isEmpty else { return nil }
        let last = frame.cols - 1
        // Text that does not fit starts with the character that crosses the room, and moves left by the excess.
        let room = frame.cols - cursor.x
        var width = 0, first = characters.count
        while first > 0, width <= room {
            first -= 1
            width += characters[first].1
        }
        let start = max(0, cursor.x - max(0, width - room))
        var column = start, cells = [Cell]()
        for (text, width) in characters[first...] where column <= last {
            cells.append(Cell(column: column, text: text, wide: width > 1))
            column += width
        }
        row = cursor.y
        columns = start...min(last, column - 1)
        self.cells = cells
    }
}
