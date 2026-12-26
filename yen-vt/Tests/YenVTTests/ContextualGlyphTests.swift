import CoreText
import Foundation
import Testing
@testable import YenVT

struct ContextualGlyphTests {
    @Test func arrowsKeepTheirColumnsAcrossFallbackCells() throws {
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let file = URL(fileURLWithPath: root).appendingPathComponent("JetBrainsMono-Regular.ttf")
        let provider = try #require(CGDataProvider(url: file as CFURL))
        let face = try #require(CGFont(provider))
        let font = CTFontCreateWithGraphicsFont(face, 13, nil, nil)
        let settings: [[String: Any]] = [[kCTFontOpenTypeFeatureTag as String: "calt",
                                          kCTFontOpenTypeFeatureValue as String: 0]]
        let descriptor = CTFontDescriptorCreateWithAttributes([kCTFontFeatureSettingsAttribute: settings] as CFDictionary)
        let off = CTFontCreateCopyWithAttributes(font, 13, nil, descriptor)
        var cells = ["x", "-", ">", "🙂", "", "-", ">", "e\u{301}", "-", ">", "y"].map {
            CellModel(text: $0, foreground: nil, background: nil, flags: 0, wide: 0)
        }
        cells[3].wide = 1
        cells[4].wide = 2
        let line = RowModel(id: [1], revision: 1, cells: cells, selection: nil)
        func substitutions(_ face: CTFont, cursor: Int? = nil) -> [Int: CGGlyph] {
            GlyphRun.substitutions(line, cursor: cursor) { text, _ in GlyphRun.shape(text, font: face) }
        }
        // JetBrains Mono 2.304 uses an empty glyph followed by an arrow spanning both cells.
        #expect(substitutions(font) == [1: 1742, 2: 881, 5: 1742, 6: 881, 8: 1742, 9: 881])
        #expect(substitutions(font, cursor: 6) == [1: 1742, 2: 881, 8: 1742, 9: 881])
        #expect(substitutions(off).isEmpty)
    }
}
