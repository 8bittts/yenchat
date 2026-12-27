import Foundation

/// The theme preview of `+list-themes`: its state and what each key does. `ThemePreview+Drawing` draws it.
struct ThemePreview {
    struct Theme {
        let name: String
        let path: String
        let isDark: Bool
    }

    enum Mode { case normal, help, search, save }
    enum Filter: String { case all, dark, light }
    /// What a key asks of the program.
    enum Request: Equatable { case quit, copy(String), write(name: String) }

    let themes: [Theme]
    /// Reads the theme that shows.
    let read: (String) -> ThemeFile
    private(set) var filter: Filter
    /// The places of the themes that the filter and the search let through.
    private(set) var filtered: [Int] = []
    private(set) var current = 0
    private(set) var mode = Mode.normal
    private(set) var isHexadecimal = false
    private(set) var isDark = false
    /// The row of the list below the mouse.
    private(set) var pointed: Int?
    /// The first theme of the list on the screen.
    var window = 0
    var search = SearchText()
    /// Why the theme was not written.
    var failure: String?

    init(themes: [Theme], filter: Filter, read: @escaping (String) -> ThemeFile) {
        self.themes = themes
        self.filter = filter
        self.read = read
        updateFiltered()
    }

    var selected: Theme? { filtered.isEmpty ? nil : themes[filtered[current]] }

    mutating func update(_ event: CLIEvent) -> Request? {
        pointed = nil
        switch event {
        case .appearance(let isDark): self.isDark = isDark
        case .mouse(let pointer, let column, let row):
            if mode == .normal { point(pointer, column: column, row: row) }
        case .key(.control("c")): return .quit
        case .key(let key):
            switch mode {
            case .normal: return press(key)
            case .help: return pressInHelp(key)
            case .search: type(key)
            case .save: return pressInSave(key)
            }
        }
        return nil
    }

    private mutating func press(_ key: CLIEvent.Key) -> Request? {
        if move(key) { return nil }
        switch key {
        case .text("q"), .escape: return .quit
        case .text("?"), .f1, .control("h"): mode = .help
        case .text("/"): mode = .search
        case .enter where selected != nil:
            failure = nil
            mode = .save
        case .control("x"), .control("/"): clearSearch()
        case .text("h"), .text("x"): isHexadecimal = true
        case .text("d"): isHexadecimal = false
        case .text("c"): return selected.map { .copy($0.name) }
        case .text("C"): return selected.map { .copy($0.path) }
        case .text("f"):
            filter = switch filter {
            case .all: .dark
            case .dark: .light
            case .light: .all
            }
            updateFiltered()
        default: break
        }
        return nil
    }

    /// Moves the selection, or returns false for another key.
    private mutating func move(_ key: CLIEvent.Key) -> Bool {
        switch key {
        case .home, .text("g"): move(by: -themes.count)
        case .end, .text("G"): move(by: themes.count)
        case .down, .text("j"), .text("+"): move(by: 1)
        case .up, .text("k"), .text("-"): move(by: -1)
        case .pageDown, .control("d"): move(by: 20)
        case .pageUp, .control("u"): move(by: -20)
        default: return false
        }
        return true
    }

    private mutating func move(by count: Int) {
        current = max(0, min(current + count, filtered.count - 1))
    }

    private mutating func pressInHelp(_ key: CLIEvent.Key) -> Request? {
        switch key {
        case .text("q"): return .quit
        case .text("?"), .escape, .f1, .control("h"): mode = .normal
        default: break
        }
        return nil
    }

    private mutating func pressInSave(_ key: CLIEvent.Key) -> Request? {
        switch key {
        case .text("q"): return .quit
        case .escape, .enter: mode = .normal
        case .text("w"): return selected.map { .write(name: $0.name) }
        default: break
        }
        return nil
    }

    private mutating func type(_ key: CLIEvent.Key) {
        switch key {
        case .escape, .enter: mode = .normal
        case .control("x"), .control("/"): clearSearch()
        default:
            search.type(key)
            updateFiltered()
        }
    }

    private mutating func clearSearch() {
        search = SearchText()
        updateFiltered()
    }

    private mutating func point(_ pointer: CLIEvent.Pointer, column: Int, row: Int) {
        if pointer == .wheelUp { move(by: -1) }
        if pointer == .wheelDown { move(by: 1) }
        guard column < Self.listWidth else { return }
        if pointer == .release, window + row < filtered.count { current = window + row }
        pointed = row
    }

    /// Each word of the search must be in the name with its letters in order. The selected theme stays selected.
    private mutating func updateFiltered() {
        let words = Self.lowercased(search.text).split(separator: UInt8(ascii: " "))
        let shown = themes.indices.filter { index in
            guard filter == .all || (filter == .dark) == themes[index].isDark else { return false }
            let name = Self.lowercased(themes[index].name)
            return words.allSatisfy { word in
                var rest = word
                for letter in name where letter == rest.first { rest.removeFirst() }
                return rest.isEmpty
            }
        }
        guard shown != filtered else { return }
        let name = selected?.name
        let offset = current - window
        filtered = shown
        current = shown.firstIndex { themes[$0].name == name } ?? 0
        // A short list shows from its start.
        window = shown.count <= 10 ? 0 : max(0, current - offset)
    }

    /// The engine compares only the letters of ASCII without their case.
    static func lowercased(_ name: String) -> [UInt8] {
        name.utf8.map { (0x41...0x5a).contains($0) ? $0 + 32 : $0 }
    }
}

/// The text of the search with the cursor between its 2 parts, and the keys of a shell line.
struct SearchText {
    private(set) var before = ""
    private(set) var after = ""
    /// The characters that a narrow box leaves out.
    private var hidden = 0

    var text: String { before + after }

    mutating func type(_ key: CLIEvent.Key) {
        switch key {
        case .text(let character): before.append(character)
        case .backspace, .control("h"): _ = before.popLast()
        case .delete, .control("d"): after = String(after.dropFirst())
        case .left, .control("b"): moveLeft(before.suffix(1).count)
        case .right, .control("f"): moveRight(after.prefix(1).count)
        case .home, .control("a"): moveLeft(before.count)
        case .end, .control("e"): moveRight(after.count)
        case .control("k"): after = ""
        case .control("u"): before = ""
        case .alt(.text("b")), .alt(.left): moveLeft(Self.word(before.reversed()))
        case .alt(.text("f")), .alt(.right): moveRight(Self.word(after))
        case .alt(.backspace): before.removeLast(Self.word(before.reversed()))
        case .alt(.text("d")): after.removeFirst(Self.word(after))
        case .control("w"):
            before.removeLast(Self.count(before.reversed(), skipping: \.isWhitespace) { !$0.isWhitespace })
        default: break
        }
    }

    private mutating func moveLeft(_ count: Int) {
        after = before.suffix(count) + after
        before.removeLast(count)
    }

    private mutating func moveRight(_ count: Int) {
        before += after.prefix(count)
        after.removeFirst(count)
    }

    private static func word(_ text: some Collection<Character>) -> Int {
        let isInWord = { (character: Character) in character.isLetter || character.isNumber || character == "_" }
        return count(text, skipping: { !isInWord($0) }, while: isInWord)
    }

    /// The length of the characters to skip and of those after them.
    private static func count(
        _ text: some Collection<Character>, skipping skips: (Character) -> Bool, while takes: (Character) -> Bool
    ) -> Int {
        let rest = text.drop(while: skips)
        return text.count - rest.drop(while: takes).count
    }

    /// The characters for a box of this width, each with its column, and the column of the cursor.
    mutating func shown(width: Int) -> (cells: [(text: Character, column: Int)], cursor: Int) {
        guard width > 0 else { return ([], 0) }
        hidden = min(hidden, before.count)
        while true {
            let used = before.dropFirst(hidden).reduce(0) { $0 + CLIScreen.width($1) }
            guard used >= width else { break }
            hidden += used - width + 1
        }
        var cells: [(text: Character, column: Int)] = [], column = 0, cursor = 0
        for (index, character) in text.enumerated().dropFirst(hidden) {
            if index == before.count { cursor = column }
            guard column + CLIScreen.width(character) <= width else {
                cells.append(("…", width - 1))
                break
            }
            cells.append((character, column))
            column += CLIScreen.width(character)
        }
        if after.isEmpty { cursor = column }
        if hidden > 0 { cells.append(("…", 0)) }
        return (cells, cursor)
    }
}
