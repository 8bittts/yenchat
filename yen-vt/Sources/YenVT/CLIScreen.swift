import GhosttyVt

/// The cells of a full-screen action. Each frame is complete, so nothing depends on the one before it.
struct CLIScreen {
    /// The numbers of the terminal's own sequence.
    enum Underline: Int { case none, single, double, curly, dotted, dashed }

    struct Style: Equatable {
        var foreground: RGBColor?
        var background: RGBColor?
        var bold = false
        var italic = false
        var underline = Underline.none

        fileprivate var sequence: String {
            var codes = "0"
            if bold { codes += ";1" }
            if italic { codes += ";3" }
            if underline == .single { codes += ";4" }
            if let foreground { codes += ";38;2;\(foreground.red);\(foreground.green);\(foreground.blue)" }
            if let background { codes += ";48;2;\(background.red);\(background.green);\(background.blue)" }
            // A terminal that does not know this form drops the whole sequence.
            return "\u{1b}[\(codes)m" + (underline.rawValue > 1 ? "\u{1b}[4:\(underline.rawValue)m" : "")
        }
    }

    private struct Cell {
        var text: Character = " "
        var width = 1
        var style = Style()
        var link = ""
    }

    /// A part of the screen that text wraps in.
    struct Area { let column, row, width, height: Int }

    let columns: Int
    let rows: Int
    var cursor: (column: Int, row: Int)?
    private var cells: [Cell]

    init(columns: Int, rows: Int) {
        self.columns = columns
        self.rows = rows
        cells = Array(repeating: Cell(), count: columns * rows)
    }

    /// The part of these cells that is on the screen.
    func area(_ column: Int, _ row: Int, _ width: Int, _ height: Int) -> Area {
        let (column, row) = (min(max(0, column), columns), min(max(0, row), rows))
        return Area(column: column, row: row, width: min(max(0, width), columns - column),
                    height: min(max(0, height), rows - row))
    }

    mutating func fill(_ area: Area, _ style: Style) {
        for row in 0..<area.height {
            for column in 0..<area.width { set(Cell(style: style), column, row, area) }
        }
    }

    /// Draws an empty box and returns its inside.
    mutating func box(_ area: Area, _ style: Style) -> Area {
        fill(area, style)
        let (right, bottom) = (area.width - 1, area.height - 1)
        for column in 0..<area.width {
            for row in [0, bottom] { set(Cell(text: "─", style: style), column, row, area) }
        }
        for row in 0..<area.height {
            for column in [0, right] { set(Cell(text: "│", style: style), column, row, area) }
        }
        for (corner, column, row) in [("╭", 0, 0), ("╮", right, 0), ("╰", 0, bottom), ("╯", right, bottom)] {
            set(Cell(text: Character(corner), style: style), column, row, area)
        }
        return Area(column: area.column + min(1, area.width), row: area.row + min(1, area.height),
                    width: max(0, area.width - 2), height: max(0, area.height - 2))
    }

    /// The text goes on in the next row of the area, or ends at its edge when it does not wrap.
    mutating func print(
        _ runs: [(text: String, style: Style)], _ area: Area, row: Int, column: Int, link: String = "", wraps: Bool = true
    ) {
        var (row, column) = (row, column)
        for (text, style) in runs {
            for character in text {
                let width = Self.width(character)
                guard width > 0 else { continue }
                if column >= area.width {
                    guard wraps else { return }
                    (row, column) = (row + 1, 0)
                }
                guard row < area.height else { return }
                set(Cell(text: character, width: width, style: style, link: link), column, row, area)
                column += width
            }
        }
    }

    mutating func print(
        _ text: String, _ style: Style, _ area: Area, row: Int, column: Int, link: String = "", wraps: Bool = true
    ) {
        print([(text, style)], area, row: row, column: column, link: link, wraps: wraps)
    }

    private mutating func set(_ cell: Cell, _ column: Int, _ row: Int, _ area: Area) {
        guard 0..<area.width ~= column, 0..<area.height ~= row else { return }
        cells[(area.row + row) * columns + area.column + column] = cell
    }

    /// The columns of a character. A control character has none, so no text can act on the terminal.
    static func width(_ character: Character) -> Int {
        let scalars = character.unicodeScalars.map(\.value)
        guard !character.unicodeScalars.contains(where: { $0.properties.generalCategory == .control }) else { return 0 }
        var width: UInt8 = 0
        ghostty_unicode_grapheme_width(scalars, scalars.count, &width)
        return Int(width)
    }

    /// The whole frame. The terminal shows it at once.
    var bytes: [UInt8] {
        var text = "\u{1b}[?2026h\u{1b}[?25l\u{1b}[0m"
        var style = Style(), link = ""
        for row in 0..<rows {
            text += "\u{1b}[\(row + 1);1H"
            var column = 0
            while column < columns {
                var cell = cells[row * columns + column]
                if column + cell.width > columns { cell = Cell(style: cell.style) }
                if cell.link != link { text += "\u{1b}]8;;\(cell.link)\u{1b}\\" }
                if cell.style != style { text += cell.style.sequence }
                (style, link) = (cell.style, cell.link)
                text.append(cell.text)
                column += cell.width
                // Terminals do not agree about the width of each character.
                if !cell.text.isASCII, column < columns { text += "\u{1b}[\(column + 1)G" }
            }
        }
        text += (link.isEmpty ? "" : "\u{1b}]8;;\u{1b}\\") + "\u{1b}[0m"
        if let cursor { text += "\u{1b}[\(cursor.row + 1);\(cursor.column + 1)H\u{1b}[?25h" }
        return Array((text + "\u{1b}[?2026l").utf8)
    }
}
