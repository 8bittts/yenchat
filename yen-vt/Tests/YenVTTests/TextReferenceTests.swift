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
            let font = try group.settings().measure(data: #require(TextReference.fallbacks.data), points: group.points, scale: group.scale)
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
    @Test func laterFamiliesMatchTheEngine() throws { try check("families") }
    @Test func disabledStylesMatchTheEngine() throws { try check("styles-off") }
    /// These groups have no font of their own, so the engine finds an installed family or uses its own font.
    @Test func chosenFamiliesMatchTheEngine() throws { try check("chosen") }

    /// The inset of a triangle runs through sample points, so some edge pixels differ by one of 16 samples.
    @Test func outlineTrianglesDifferByOneSampleAtMost() throws {
        let groups = try TextReference.all().filter { $0.group.name.hasPrefix("triangles") }
        try #require(groups.count == 5)
        for reference in groups {
            let group = reference.group
            let font = try group.settings().measure(data: #require(TextReference.fallbacks.data), points: group.points, scale: group.scale)
            let result = try reference.compare(font: font)
            print("REFERENCE \(group.name) same \(result.same) different \(result.different.count) largest \(result.largest)")
            #expect(result.total == 3 && result.largest <= 16, "\(group.name)")
        }
    }

    /// Every group must have a test, or its difference stays unseen.
    @Test func everyGroupHasATest() throws {
        let checked = ["plain", "sprite", "fallback", "emoji", "wide-ligature", "synthetic", "break", "features", "adjust",
                       "thicken", "codepoint-map", "families", "styles-off", "triangles", "chosen"]
        for reference in try TextReference.all() {
            #expect(checked.contains { reference.group.name.hasPrefix($0) }, "\(reference.group.name)")
        }
    }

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
