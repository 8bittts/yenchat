import Foundation
import Testing
@testable import YenVT

/// Every expected pixel comes from the pinned engine. See `TextReference`.
struct TextReferenceTests {
    private func check(_ prefix: String, _ sources: SourceLocation = #_sourceLocation) throws {
        let groups = try TextReference.all().filter { $0.group.name.hasPrefix(prefix) }
        try #require(!groups.isEmpty)
        for reference in groups {
            let group = reference.group
            let font = try PhysicalFont(data: TextReference.font(group.font), points: group.points, scale: group.scale,
                                        settings: PaneFontFeatures(group.features), styles: group.styles)
            let grid = font.grid, lines = [
                grid.width, grid.height, grid.baseline, grid.underlineTop, grid.underlineThickness,
                grid.strikeTop, grid.strikeThickness, grid.overlineTop, grid.overlineThickness,
                grid.boxThickness, grid.cursorThickness, grid.cursorHeight,
            ]
            let sizes = [grid.faceWidth, grid.faceHeight, grid.faceY, grid.iconHeight, grid.iconHeightAlone]
            let measured = lines.map(Double.init) + sizes.map(Double.init)
            #expect(measured.count == reference.metrics.count && zip(measured, reference.metrics).allSatisfy { abs($0 - $1) < 1e-9 },
                    "\(group.name) grid \(measured)", sourceLocation: sources)
            let result = try reference.compare(font: font)
            print("REFERENCE \(group.name) same \(result.same) fuller \(result.fuller.count) different \(result.different.count)")
            #expect(result.total == group.texts.count, sourceLocation: sources)
            #expect(result.different.isEmpty, "\(group.name), drawn on macOS \(reference.system)", sourceLocation: sources)
        }
    }

    @Test func plainTextMatchesTheEngine() throws { try check("plain") }
    @Test func spritesMatchTheEngine() throws { try check("sprite") }
    @Test func fallbackTextMatchesTheEngine() throws { try check("fallback") }
    @Test func emojiMatchTheEngine() throws { try check("emoji") }
    @Test func wideLigaturesMatchTheEngine() throws { try check("wide-ligature") }
    @Test func syntheticStylesMatchTheEngine() throws { try check("synthetic") }
    @Test func shapingBreakMatchesTheEngine() throws { try check("break") }
    @Test func fontFeaturesMatchTheEngine() throws { try check("features") }
    @Test func adjustedMetricsMatchTheEngine() throws { try check("adjust") }
    @Test func thickenedTextMatchesTheEngine() throws { try check("thicken") }
    @Test func codepointMapMatchesTheEngine() throws { try check("codepoint-map") }

    @Test func comparisonFindsOneChangedPixel() throws {
        var reference = try #require(try TextReference.all().first { $0.group.name == "plain-13-2" })
        let plain = try #require(reference.texts.first { $0.text == "a - b" })
        reference.texts = [plain]
        let font = try PhysicalFont(data: TextReference.font(reference.group.font), points: 13, scale: 2)
        #expect(try reference.compare(font: font).same == 1)
        let at = try #require(plain.glyphs[0].mask.firstIndex { $0 > 1 })
        reference.texts[0].glyphs[0].mask[at] -= 1
        #expect(try reference.compare(font: font).different == [plain.text])
        reference.texts[0].glyphs = []
        #expect(try reference.compare(font: font).different == [plain.text])
    }
}
