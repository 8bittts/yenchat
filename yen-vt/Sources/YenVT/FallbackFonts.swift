import CoreText
import Foundation

/// The fonts that YEN carries, so that text and icons look the same on every Mac.
/// The order and the weights are `collection` in the engine's font/SharedGridSet.zig.
final class FallbackFonts: Sendable {
    static let bundled = FallbackFonts(Bundle.main.resourceURL?.appending(path: "fonts", directoryHint: .isDirectory))
    static let regular = "JetBrainsMono[wght].ttf", italic = "JetBrainsMono-Italic[wght].ttf"
    static let symbols = "SymbolsNerdFont-Regular.ttf"

    private let files: [String: Data]

    convenience init(_ folder: URL?) {
        self.init { name in folder.flatMap { try? Data(contentsOf: $0.appending(path: name), options: .mappedIfSafe) } }
    }

    init(_ read: (String) throws -> Data?) rethrows {
        var files = [String: Data]()
        for name in [Self.regular, Self.italic, Self.symbols] { files[name] = try read(name) }
        self.files = files
    }

    func text(bold: Bool, italic: Bool) -> CTFont? {
        guard let font = font(italic ? Self.italic : Self.regular) else { return nil }
        return bold ? PhysicalFont.applying([.init(tag: Array("wght".utf8), value: 700)], to: font) : font
    }

    func symbols() -> CTFont? { font(Self.symbols) }

    private func font(_ name: String) -> CTFont? { files[name].flatMap { try? PhysicalFont.load($0, size: 12) } }
}
