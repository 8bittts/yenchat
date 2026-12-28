import GhosttyVt

extension [InputSettings.CopiedCodepoints] {
    /// Replace codepoints of a copy. The library's formatter has no such option, so this follows
    /// terminal/formatter.zig writeCodepointWithReplacement: the text of the cells changes, and not the markup.
    /// `written` says for each space of the text whether a program wrote it. Nothing replaces a blank cell.
    func applied(to text: String, as emit: GhosttyFormatterFormat, written: [Bool]) -> String {
        if isEmpty { return text }
        var spaces = written.makeIterator()
        switch emit {
        case GHOSTTY_FORMATTER_FORMAT_PLAIN:
            return replaced(text.unicodeScalars, &spaces)
        case GHOSTTY_FORMATTER_FORMAT_HTML:
            return outside(/<[^>]*>/, text) { escaped(replaced(unescaped($0).unicodeScalars, &spaces)) }
        default:
            return outside(/\u{1b}\[[^@-~]*[@-~]|\u{1b}\][^\u{7}\u{1b}]*(?:\u{7}|\u{1b}\\)/, text) { replaced($0.unicodeScalars, &spaces) }
        }
    }

    var changesSpaces: Bool { contains { $0.range.contains(0x20) } }

    private func replaced(_ scalars: some Sequence<Unicode.Scalar>, _ spaces: inout IndexingIterator<[Bool]>) -> String {
        var result = String.UnicodeScalarView()
        for scalar in scalars {
            let kept = scalar.value < 0x20 || scalar == " " && spaces.next() != true
            if !kept, let entry = last(where: { $0.range.contains(scalar.value) }) {
                result.append(contentsOf: entry.text.unicodeScalars)
            } else {
                result.append(scalar)
            }
        }
        return String(result)
    }

    private func outside(_ markup: some RegexComponent, _ text: String, _ change: (Substring) -> String) -> String {
        var result = "", rest = text.startIndex
        for match in text.matches(of: markup.regex.matchingSemantics(.unicodeScalar)) {
            result += change(text[rest..<match.range.lowerBound]) + text[match.range]
            rest = match.range.upperBound
        }
        return result + change(text[rest...])
    }

    private static var names: [(String, String)] { [("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&amp;", "&")] }

    private func unescaped(_ text: Substring) -> String {
        let decoded = String(text).replacing(/&#(\d+);/) { match in
            UInt32(match.1).flatMap(Unicode.Scalar.init).map(String.init) ?? String(match.0)
        }
        return Self.names.reduce(decoded) { $0.replacing($1.0, with: $1.1) }
    }

    private func escaped(_ text: String) -> String {
        text.unicodeScalars.reduce(into: "") { result, scalar in
            let name = Self.names.first { $0.1.unicodeScalars.first == scalar }?.0
            result += name ?? (scalar.isASCII && scalar != "'" ? String(scalar) : "&#\(scalar.value);")
        }
    }
}
