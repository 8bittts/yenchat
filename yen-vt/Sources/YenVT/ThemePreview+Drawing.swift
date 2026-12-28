import GhosttyVt

extension ThemePreview {
    static let listWidth = 32

    private var foreground: RGBColor { isDark ? .gray(0xff) : .gray(0) }
    private var background: RGBColor { isDark ? .gray(0) : .gray(0xff) }
    private var standard: CLIScreen.Style { .init(foreground: foreground, background: background) }
    private var pointedStyle: CLIScreen.Style { .init(foreground: foreground, background: .gray(isDark ? 0x22 : 0xbb)) }
    private var chosenStyle: CLIScreen.Style {
        .init(foreground: RGBColor(red: 0, green: 0xaa, blue: 0), background: .gray(isDark ? 0x33 : 0xaa))
    }
    private var failed: CLIScreen.Style {
        .init(foreground: RGBColor(red: 0xff, green: 0, blue: 0), background: background)
    }

    mutating func screen(columns: Int, rows: Int) -> CLIScreen {
        var screen = CLIScreen(columns: columns, rows: rows)
        // Keep the selected theme in the list.
        window = min(max(window, current - rows + 1), current)
        drawList(&screen)
        if let selected {
            let area = screen.area(Self.listWidth, 0, columns, rows)
            let theme = read(selected.path)
            if let failure = theme.failure {
                draw(selected, failure, &screen, area)
            } else {
                draw(selected, theme, &screen, area)
            }
        } else {
            let all = screen.area(0, 0, columns, rows)
            screen.fill(all, standard)
            screen.print("No theme found!", standard, all, row: rows / 2 - 1, column: columns / 2 - 7)
        }
        switch mode {
        case .normal: break
        case .help: drawHelp(&screen)
        case .search: drawSearch(&screen)
        case .save: drawSave(&screen)
        }
        return screen
    }

    private func drawList(_ screen: inout CLIScreen) {
        let list = screen.area(0, 0, Self.listWidth, screen.rows)
        screen.fill(list, standard)
        for (row, index) in filtered.dropFirst(window).prefix(list.height).enumerated() {
            let theme = themes[index]
            let isCurrent = window + row == current
            let style = isCurrent ? chosenStyle : pointed == row ? pointedStyle : standard
            if isCurrent {
                screen.fill(screen.area(0, row, list.width, 1), style)
                screen.print("❯", style, list, row: row, column: 0)
            }
            screen.print(theme.name, style, list, row: row, column: 2, link: theme.link)
            if isCurrent { screen.print(" ❮", style, list, row: row, column: list.width - 2) }
        }
    }

    private func drawHelp(_ screen: inout CLIScreen) {
        let inside = dialog(60, 22, &screen)
        for (row, line) in Self.help.split(separator: "\n").enumerated() {
            let parts = line.split(separator: "|")
            for (text, column) in zip([String(parts[0]), "—", String(parts[1])], [2, 15, 17]) {
                screen.print(text, standard, inside, row: row + 1, column: column)
            }
        }
    }

    private mutating func drawSearch(_ screen: inout CLIScreen) {
        let inside = screen.box(screen.area(20, screen.rows - 5, screen.columns - 40, 3), standard)
        let (cells, cursor) = search.shown(width: inside.width)
        for (text, column) in cells { screen.print(String(text), standard, inside, row: 0, column: column) }
        if cursor < inside.width, inside.height > 0 { screen.cursor = (inside.column + cursor, inside.row) }
    }

    private func drawSave(_ screen: inout CLIScreen) {
        guard let selected else { return }
        let inside = dialog(92, 17, &screen)
        if let failure { screen.print(failure, failed, inside, row: 0, column: 2, wraps: false) }
        let lines = """
        To apply this theme, add the following line to your YEN configuration:

        theme = \(selected.name.filter { $0 != "\n" })

        Save the configuration file and then reload it to apply the new theme.

        Or press 'w' to write an auto theme file to your system's preferred default config path.
        Then add the following line to your YEN configuration and reload:

        config-file = ?auto/theme.yen

        For more details on configuration and themes, visit the YEN documentation:

        https://yen.chat/#guide
        """
        for (row, line) in lines.split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
            screen.print(String(line), standard, inside, row: row + 1, column: 2)
        }
    }

    private func dialog(_ width: Int, _ height: Int, _ screen: inout CLIScreen) -> CLIScreen.Area {
        screen.box(screen.area(max(0, screen.columns / 2 - width / 2), max(0, screen.rows / 2 - height / 2),
                               width, height), standard)
    }

    private func draw(_ theme: Theme, _ failure: String, _ screen: inout CLIScreen, _ area: CLIScreen.Area) {
        screen.fill(area, standard)
        let middle = area.height / 2
        let texts = [("Unable to open \(theme.name) from:", ""), (theme.path, theme.link), (failure, "")]
        for (row, (text, link)) in zip([max(0, middle - 1), middle, middle + 1], texts) {
            screen.print(text, failed, area, row: row, column: Self.center(text, area), link: link)
        }
    }

    private static func center(_ text: String, _ area: CLIScreen.Area) -> Int {
        max(0, area.width / 2 - text.utf8.count / 2)
    }

    private static let help = """
    ^C, q, ESC|Quit.
    F1, ?, ^H|Toggle help window.
    f|Cycle through theme filters.
    k, ↑|Move up 1 theme.
    ScrollUp|Move up 1 theme.
    PgUp, ^U|Move up 20 themes.
    j, ↓|Move down 1 theme.
    ScrollDown|Move down 1 theme.
    PgDown, ^D|Move down 20 themes.
    h, x|Show palette numbers in hexadecimal.
    d|Show palette numbers in decimal.
    c|Copy theme name to the clipboard.
    C|Copy theme path to the clipboard.
    Home, g|Go to the start of the list.
    End, G|Go to the end of the list.
    /|Start search.
    ^X, ^/|Clear search.
    ⏎|Save theme or close search window.
    w|Write theme to auto config file.
    """
}

// MARK: The colors of a theme

extension ThemePreview {
    private func draw(_ theme: Theme, _ file: ThemeFile, _ screen: inout CLIScreen, _ area: CLIScreen.Area) {
        let styles = file.styles
        var top = 0
        func part(_ height: Int) -> CLIScreen.Area {
            defer { top += height }
            return screen.area(area.column, top, area.width, height)
        }
        let title = part(4)
        screen.fill(title, styles.standard)
        var name = styles.standard
        (name.bold, name.italic) = (true, true)
        screen.print(theme.name, name, title, row: 1, column: Self.center(theme.name, title), link: theme.link)
        screen.print(theme.path, styles.standard, title, row: 2, column: Self.center(theme.path, title), link: theme.link,
                     wraps: false)
        if !file.errors.isEmpty {
            let problems = part(2 + file.errors.count)
            let text = "Problems were encountered trying to load the theme:"
            screen.print(text, failed, problems, row: 0, column: Self.center(text, problems))
            for (row, error) in file.errors.enumerated() {
                screen.print(error, failed, problems, row: 2 + row, column: 2, wraps: false)
            }
        }
        drawPalette(styles, &screen, part(6))
        drawCode(styles, &screen, part(28))
        if top < area.height { drawText(styles, &screen, part(area.height - top)) }
    }

    private func drawPalette(_ styles: ThemeFile.Styles, _ screen: inout CLIScreen, _ area: CLIScreen.Area) {
        screen.fill(area, styles.standard)
        for index in 0..<16 {
            let (row, column) = (index / 8 * 3, index % 8 * 8)
            let number = String(index, radix: isHexadecimal ? 16 : 10)
            let zeros = String(repeating: isHexadecimal ? "0" : " ", count: 2 - number.count)
            screen.print(" \(zeros)\(number)", styles.standard, area, row: row, column: column)
            for line in [row, row + 1] {
                screen.print("████", styles.palette(index), area, row: line, column: column + 4)
            }
        }
    }

    private func drawCode(_ styles: ThemeFile.Styles, _ screen: inout CLIScreen, _ area: CLIScreen.Area) {
        screen.fill(area, styles.standard)
        for (row, line) in Self.code.split(separator: "\n").enumerated() {
            let runs = line.split(separator: "|").map { (text: String($0.dropFirst()), style: styles.code($0.first)) }
            screen.print(runs, area, row: row, column: 2)
            guard line.hasPrefix("#─"), area.width > 10 else { continue }
            screen.print(String(repeating: "─", count: area.width - 10), styles.palette(238), area, row: row, column: 10)
        }
    }

    private func drawText(_ styles: ThemeFile.Styles, _ screen: inout CLIScreen, _ area: CLIScreen.Area) {
        screen.fill(area, styles.standard)
        let words = Self.words
        var (row, column, index) = (1, 2, 0)
        while row < area.height {
            let word = words[index % words.count]
            if column + word.count > area.width { (row, column) = (row + 1, 2) }
            screen.print(word, styles.word(word), area, row: row, column: column)
            column += word.count + 1
            index += 1
        }
    }

    /// The first character of each part names its style, as in `ThemeFile.Styles.code`.
    private static let code = #"""
    g→|. |lbat|. |uziggzagg.zig
    #───────┬
    #       │ |.File: |bziggzagg.zig
    #───────┼
    #   1   │ |mconst|. std |m= @import|.(|G"std"|.);
    #   2   │
    #   3   │ |mpub |Bfn |gmain|.(init: |Bstd.process.Init|.) |m!|Bvoid|. {
    #   4   │     |mvar |.buf:|B [1024]u8|m =|. undefined;
    #   5   │     |mvar |.stdout |m=|. std.Io.File.stdout().writer(init.io, &buf);
    #   6   │     |mconst |.w |m=|. &stdout.interface;
    #   7   │
    #   8   │     |mvar |.i:|B usize|m =|l 1|.;
    #   9   │     |mwhile |.(i |m<= |l16|.) : (i |m+= |l1|.) {
    #  10   │         |mif |.(i |m% |l15 |m== |l0|.) {
    #  11   │             |mtry |.w.writeAll(|G"ZiggZagg|B\n|G"|.);
    #  12   │         |.} |melse if |.(i |m% |l3 |m== |l0|.) {
    #  13   │             |mtry |.w.writeAll(|G"Zigg|B\n|G"|.);
    #  14   │         |.} |melse if |.(i |m% |l5 |m== |l0|.) {
    #  15   │             |mtry |.w.writeAll(|G"Zagg|B\n|G"|.);
    #  16   │         |.} |melse |.{
    #  17   │             |mtry |sw.print("{d}\n", .{i})|k;
    #  18   │         |.}
    #  19   │     |.}
    #  20   │     |mtry |.w.flush();
    #  21   │ |.}
    #───────┴
    cyen |.on |l\#u{f418} main |r[+] |.via |y\#u{e6a9} v0.16.0 |.via |l\#u{f313}  impure (yen-env)
    l✦ |.at |y10:36:15 |g→
    """#

    /// The text ends with a new line, so an empty word follows the last one.
    private static let words = (text + "\n").split(omittingEmptySubsequences: false) { $0 == " " || $0 == "\n" }
        .map(String.init)

    private static let text = """
    Lorem ipsum dolor sit amet, consectetur adipiscing elit. Cras hendrerit aliquet
    turpis non dictum. Mauris pulvinar nisl sit amet dui cursus tempus. Pellentesque
    ut dui justo. Etiam quis magna sagittis nisi pretium consequat vitae ut nisl.
    Sed at metus id odio pulvinar sodales. Vestibulum sollicitudin, sem id tristique
    vestibulum, neque ante dictum tortor, in convallis mi enim ac lorem. Suspendisse
    orci ex, ullamcorper sed leo vitae, mattis egestas nisl. Morbi id est vel
    ipsum mollis convallis vel at mauris. Duis vehicula facilisis placerat. Aliquam
    venenatis auctor ipsum vel elementum. Proin ac tincidunt lacus. Sed facilisis
    tellus ullamcorper bibendum lobortis. Pellentesque porta, lacus quis efficitur
    pulvinar, sem mi varius ante, sed finibus diam ante et risus.

    Morbi ut sollicitudin justo. Nulla mattis mi ac mauris tincidunt tempor. Morbi
    vel gravida erat. Ut eu risus quis nisi facilisis aliquet varius id orci.
    Pellentesque tortor diam, porttitor nec urna nec, convallis consectetur dui.
    Vestibulum et hendrerit ipsum. Morbi pharetra dictum turpis in elementum. Ut
    nec volutpat nunc, at venenatis leo. Morbi eget nulla luctus, tincidunt dui vel,
    cursus urna. Maecenas ac pellentesque nisi. Quisque ut lorem porta, eleifend
    metus id, pellentesque tellus.

    Vivamus gravida convallis felis, at hendrerit dolor. Vestibulum tincidunt id
    augue quis hendrerit. Praesent venenatis elit quis posuere gravida. Praesent
    at massa a purus maximus tempus. Proin dui leo, feugiat et erat ac, tincidunt
    aliquam risus. Aenean rutrum hendrerit turpis, sit amet consectetur justo porta
    non. Sed auctor justo elit, sed mollis odio ullamcorper nec. Pellentesque ac
    hendrerit tortor. Praesent quis viverra dui, sit amet imperdiet magna.

    Mauris iaculis maximus felis, aliquet vehicula neque sagittis nec. Duis
    convallis purus enim, vel scelerisque purus dignissim eu. Donec congue sapien
    a neque rhoncus, sit amet accumsan libero tincidunt. Proin vitae placerat urna.
    Donec dolor sapien, fringilla sed semper sit amet, sollicitudin sit amet orci.
    Mauris maximus convallis vehicula. Aliquam urna ipsum, fermentum ac iaculis vel,
    blandit eget lorem. Sed enim ante, sodales a diam in, convallis interdum quam.
    Duis non urna risus. Proin ac neque at risus ullamcorper mattis eu vel nunc.
    Proin et ipsum euismod, ullamcorper justo et, imperdiet est. Curabitur quis
    arcu faucibus, bibendum nisl nec, hendrerit sapien. Curabitur vitae ante risus.
    Praesent eget sagittis tortor.

    Mauris aliquam nec nibh eu congue. Nullam congue auctor vestibulum. Donec
    posuere sapien nec massa efficitur tincidunt. Vestibulum ante ipsum primis in
    faucibus orci luctus et ultrices posuere cubilia curae; Proin molestie, nisl
    in tincidunt condimentum, ante metus fermentum felis, ac molestie lacus dui vel
    dolor. Donec ornare laoreet posuere. Etiam id tincidunt ante. Maecenas semper
    diam ac tortor facilisis egestas. Nam eu bibendum nisl. Integer tempor nisl nec
    ex consectetur, quis lobortis enim finibus. Sed ac erat posuere, fermentum metus
    sed, suscipit nisl.
    """
}

private extension RGBColor {
    static func gray(_ value: UInt8) -> RGBColor { RGBColor(red: value, green: value, blue: value) }
}

private extension ThemePreview.Theme {
    /// The address of the file, with each byte outside this set as its number.
    var link: String {
        "file://" + path.utf8.map { byte in
            let character = Character(Unicode.Scalar(byte))
            let isPlain = character.isASCII && (character.isLetter || character.isNumber || "-._~!$&'()*+,;=/:@".contains(character))
            let number = String(byte, radix: 16, uppercase: true)
            return isPlain ? String(character) : "%" + (byte < 16 ? "0" : "") + number
        }.joined()
    }
}

/// A theme file on its own, on top of the default colors.
struct ThemeFile {
    var colors = ConfigurationColors()
    /// Each error without the path of the file.
    var errors: [String] = []
    /// Why the file does not open.
    var failure: String?

    /// The styles of the samples.
    struct Styles {
        let standard, cursor, selection: CLIScreen.Style
        private let colors: [RGBColor]

        init(_ theme: ConfigurationColors) {
            let (foreground, background) = (theme.foreground, theme.background)
            func color(_ value: TerminalColorValue?, _ other: RGBColor) -> RGBColor {
                switch value {
                case .rgb(let color): color
                case .cellForeground: foreground
                case .cellBackground: background
                case nil: other
                }
            }
            standard = .init(foreground: foreground, background: background)
            cursor = .init(foreground: color(theme.cursorText, background), background: color(theme.cursorColor, foreground))
            selection = .init(foreground: color(theme.selectionForeground, background),
                              background: color(theme.selectionBackground, foreground))
            colors = RGBColor.defaultPalette.enumerated().map { theme.palette[UInt8($0.offset)] ?? $0.element }
        }

        func palette(_ index: Int) -> CLIScreen.Style {
            .init(foreground: colors[index], background: standard.background)
        }

        func code(_ name: Character?) -> CLIScreen.Style {
            var style = standard
            switch name {
            case "b": style.bold = true
            case "s": return selection
            case "k": return cursor
            case "u":
                style = palette(6)
                style.underline = .single
            default:
                let numbers: [Character: Int] = [
                    "r": 1, "g": 2, "y": 3, "l": 4, "m": 5, "c": 6, "G": 10, "B": 12, "#": 238
                ]
                return name.flatMap { numbers[$0] }.map(palette) ?? standard
            }
            return style
        }

        func word(_ word: String) -> CLIScreen.Style {
            var style = standard
            switch word {
            case "ipsum": return palette(2)
            case "consectetur": style.bold = true
            case "reprehenderit": style.italic = true
            case "Praesent": (style.bold, style.italic) = (true, true)
            case "auctor": style.underline = .single
            case "dui": style.underline = .double
            case "erat": style.underline = .dashed
            case "enim": style.underline = .dotted
            case "odio": style.underline = .curly
            default: break
            }
            return style
        }
    }

    var styles: Styles { Styles(colors) }
}
