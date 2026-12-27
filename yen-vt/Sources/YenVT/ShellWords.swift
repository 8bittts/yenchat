/// One argument of a command line. `source` is the text the shell reads, so quotes and expansions survive a rewrite.
struct ShellWord: Equatable {
    var value: String
    var source: String

    init(value: String, source: String) {
        self.value = value
        self.source = source
    }

    init(literal: String) {
        self.init(value: literal, source: Self.quoted(literal))
    }

    static func quoted(_ text: String) -> String {
        "'" + text.replacing("'", with: "'\\''") + "'"
    }

    /// Split on blanks outside quotes. The shell still parses the sources, so expansions stay unread in `value`.
    static func split(_ line: String) -> [Self] {
        var words: [Self] = []
        var word: Self?
        var quote: Unicode.Scalar?
        var escaped = false
        for scalar in line.unicodeScalars {
            if quote == nil, !escaped, scalar == " " || scalar == "\t" {
                if let done = word { words.append(done) }
                word = nil
                continue
            }
            var next = word ?? Self(value: "", source: "")
            next.source.unicodeScalars.append(scalar)
            if escaped {
                if quote == "\"", !"\"\\$`".unicodeScalars.contains(scalar) { next.value.append("\\") }
                next.value.unicodeScalars.append(scalar)
                escaped = false
            } else if scalar == "\\", quote != "'" {
                escaped = true
            } else if scalar == quote {
                quote = nil
            } else if quote == nil, scalar == "'" || scalar == "\"" {
                quote = scalar
            } else {
                next.value.unicodeScalars.append(scalar)
            }
            word = next
        }
        if let word { words.append(word) }
        return words
    }
}
