import Foundation

/// URLs and file paths in text. The parts and their reasons are in the pinned engine's config/url.zig.
enum LinkPattern {
    static let expression = try! NSRegularExpression(pattern: [url, rootedPath, barePath].joined(separator: "|"))

    static func first(in text: String) -> String? {
        let all = NSRange(text.startIndex..., in: text)
        return expression.firstMatch(in: text, range: all).flatMap { Range($0.range, in: text) }.map { String(text[$0]) }
    }

    private static let url = #"(?:https?://|mailto:|ftp://|file:|ssh:|git://|ssh://|tel:|magnet:|ipfs://|ipns://|gemini://|gopher://|news:)"#
        + #"(?:(?:\[[:0-9a-fA-F]+\](?::[0-9]+)?)|[\w\-.~:/?#@!$&*+,;=%]+(?:[\(\[]\w*[\)\]])?)+(?<![,.])"#

    private static let path = #"[\w\-.~:\/?#@!$&*+;=%]"#
    private static let pathEnd = #"(?:(?<![:.;!?])|(?<=\/\.)(?!\.)|(?<=\/\.\.)(?!\.))"#
    private static let nextWord = #"(?<![:;!?]) (?!\w+:\/\/)(?!\.{0,2}\/)(?!~\/)"#

    private static let rootedPath =
        #"(?:\.\.\/|\.\/|(?<!\w)~\/|(?:[\w][\w\-.]*\/)*(?<!\w)\$[A-Za-z_]\w*\/|\.[\w][\w\-.]*\/|(?<![\w~\/])\/(?!\/))"#
        + "(?:(?=\(path)*\\.)\(path)+(?:\(nextWord)\(path)*[\\/.])*\(pathEnd)"
        + "|(?!\(path)*\\.)\(path)+(?:\(nextWord)\(path)+)*\(pathEnd))"

    /// ICU needs a bound on a look-behind, and no shell variable has more digits than this.
    private static let barePath = "(?=\(path)*\\.\(path))" + #"(?<!\$\d{0,20})(?<!\w)[\w][\w\-.]*\/"# + "\(path)+\(pathEnd)"
}
