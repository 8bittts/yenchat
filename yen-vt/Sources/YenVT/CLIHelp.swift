import Foundation

/// One group of the engine's help texts, by name.
struct CLIHelp {
    static let actions = Self(CLIHelpText.actions)
    static let options = Self(CLIHelpText.options)
    static let bindings = Self(CLIHelpText.bindings)

    let names: [String]
    private let texts: [String: String]

    private init(_ source: String) {
        var names: [String] = []
        var texts: [String: String] = [:]
        for entry in ("\n" + source).components(separatedBy: "\n>>> ").dropFirst() {
            let parts = entry.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false)
            names.append(String(parts[0]))
            texts[names.last!] = parts.count == 2 ? String(parts[1]) : nil
        }
        self.names = names
        self.texts = texts
    }

    func text(_ name: String) -> String? { texts[name] }
    subscript(_ name: String) -> String { texts[name] ?? "" }
}
