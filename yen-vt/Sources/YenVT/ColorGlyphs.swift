import CoreText
import Foundation

/// The glyphs of a face that carry their own colors, as in ColorState of the engine's font/face/coretext.zig.
struct ColorGlyphs {
    let bitmaps: Bool
    private var documents = [ClosedRange<CGGlyph>]()

    init(_ face: CTFont) {
        guard CTFontGetSymbolicTraits(face).contains(.traitColorGlyphs) else {
            bitmaps = false
            return
        }
        bitmaps = CTFontCopyTable(face, 0x73626978, []).map { CFDataGetLength($0) > 0 } ?? false
        guard !bitmaps, let table = CTFontCopyTable(face, 0x53564720, []) as Data? else { return }
        func value(_ at: Int, _ size: Int) -> Int? {
            at + size <= table.count ? table[at..<(at + size)].reduce(0) { $0 << 8 | Int($1) } : nil
        }
        guard value(0, 2) == 0, let list = value(2, 4), let count = value(list, 2) else { return }
        for record in 0..<count {
            let at = list + 2 + 12 * record
            guard let first = value(at, 2), let last = value(at + 2, 2), first <= last else { return }
            documents.append(CGGlyph(first)...CGGlyph(last))
        }
    }

    func contains(_ glyph: CGGlyph) -> Bool {
        bitmaps || documents.contains { $0.contains(glyph) }
    }
}
