import CoreText
import Foundation

/// The fonts that YEN carries, so that text and icons look the same on every Mac.
/// The order and the weights are `collection` in the engine's font/SharedGridSet.zig.
public final class FallbackFonts: Sendable {
    public static let none = FallbackFonts(nil) { _ in }
    static let regular = "JetBrainsMono[wght].ttf", italic = "JetBrainsMono-Italic[wght].ttf"
    static let symbols = "SymbolsNerdFont-Regular.ttf"

    private let files: [String: Data]

    /// The host names the folder in its bundle and decides what a missing or damaged font means.
    public init(_ folder: URL?, missing: (String) throws -> Void) rethrows {
        var files = [String: Data]()
        for name in [Self.regular, Self.italic, Self.symbols] {
            let data = folder.flatMap { try? Data(contentsOf: $0.appending(path: name), options: .mappedIfSafe) }
            if let data, (try? PhysicalFont.load(data, size: 12)) != nil { files[name] = data } else { try missing(name) }
        }
        self.files = files
    }

    /// The font that sets the grid when the user has no family.
    var data: Data? { files[Self.regular] }

    func text(bold: Bool, italic: Bool) -> CTFont? {
        guard let font = font(italic ? Self.italic : Self.regular) else { return nil }
        return bold ? PhysicalFont.applying([.init(tag: Array("wght".utf8), value: 700)], to: font) : font
    }

    func symbols() -> CTFont? { font(Self.symbols) }

    private func font(_ name: String) -> CTFont? { files[name].flatMap { try? PhysicalFont.load($0, size: 12) } }
}
