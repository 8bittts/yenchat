import CoreText
import Foundation
import Testing
@testable import YenVT

struct PhysicalFontVariationTests {
    private let weight: UInt32 = 0x77676874
    private let yaxs: UInt32 = 0x59415853

    private func mono(italic: Bool = false) throws -> Data {
        let library = try #require(FileManager.default.urls(for: .libraryDirectory, in: .systemDomainMask).first)
        let name = italic ? "SFNSMonoItalic.ttf" : "SFNSMono.ttf"
        return try Data(contentsOf: library.appending(component: "Fonts").appending(component: name))
    }

    private func axes(_ face: PhysicalFont) throws -> [UInt32: Double] {
        try #require(CTFontCopyVariation(face.font) as? [UInt32: Double])
    }

    private func outlineWidth(_ face: PhysicalFont) throws -> CGFloat {
        var h = UniChar(72), glyph = CGGlyph()
        try #require(CTFontGetGlyphsForCharacters(face.font, &h, &glyph, 1))
        return try #require(CTFontCreatePathForGlyph(face.font, glyph, nil)).boundingBox.width
    }

    @Test func physicalVariationsSelectOnlyTheRequestedFaceAtBothScales() throws {
        let file = ConfigurationFile("""
            font-variation=wght=425.5
            font-variation-bold=wght=700
            font-variation-italic=wght=525
            font-variation-bold-italic=wght=750
            """, source: "faces")
        try #require(file.errors.isEmpty)
        let cases: [(FontVariationSetting.Face, Double)] = [
            (.regular, 425.5), (.bold, 700), (.italic, 525), (.boldItalic, 750)
        ]
        for (role, value) in cases {
            let bytes = try mono(italic: role == .italic || role == .boldItalic)
            for scale in [1, 2] {
                let base = try PhysicalFont(data: bytes, points: 16, scale: scale)
                let face = try PhysicalFont(data: bytes, points: 16, scale: scale,
                                            variations: file.fontVariations, face: role)
                #expect(try axes(face) == [weight: value])
                #expect(try outlineWidth(face) > outlineWidth(base))
                #expect(face != base)
                #expect(CTFontGetSize(face.font) == CGFloat(16 * scale))
                #expect(CTFontCopyAttribute(face.font, kCTFontURLAttribute) == nil)
                #expect(face.width == base.width)
                #expect(face.height == base.height)
                #expect(face.baseline == base.baseline)
            }
        }
    }

    @Test func physicalVariationsRetainCoreTextDescriptorOrderAcrossAxesAndDuplicates() throws {
        let data = try mono()
        let cases: [([String], [UInt32: Double])] = [
            (["wght=700", "wght=500"], [weight: 500]),
            (["wght=500", "wght=700"], [weight: 700]),
            (["wght=700", "wght=700"], [:]),
            (["wght=700", "slnt=-10"], [:]),
            (["slnt=-10", "wght=700"], [weight: 700]),
            (["wght=700", "slnt=-10", "YAXS=510"], [weight: 700, yaxs: 510]),
            (["wght=700", "YAXS=510", "wght=605.25"], [weight: 605.25, yaxs: 510])
        ]
        for (list, expected) in cases {
            let text = list.map { "font-variation=\($0)" }.joined(separator: "\n")
            let file = ConfigurationFile(text, source: "ordered")
            try #require(file.errors.isEmpty)
            let face = try PhysicalFont(data: data, points: 16, scale: 1, variations: file.fontVariations)
            #expect(try axes(face) == expected, "\(list)")
        }
    }

    @Test func physicalVariationsBoundFiniteAndNonfiniteValuesOnTheSelectedAxis() throws {
        let data = try mono()
        let high: [UInt32: Double] = [yaxs: 510, weight: 900]
        let low: [UInt32: Double] = [yaxs: 510]
        for (value, expected) in [("1000", high), ("1e300", high), ("+inf", high), ("1e309", high),
                                  ("-1", low), ("-infinity", low), ("NaN", low)] {
            let file = ConfigurationFile("""
                font-variation=YAXS=510
                font-variation=wght=700
                font-variation=wght=\(value)
                """, source: "bounds")
            try #require(file.errors.isEmpty)
            let face = try PhysicalFont(data: data, points: 16, scale: 1, variations: file.fontVariations)
            #expect(try axes(face) == expected, "\(value)")
        }
    }

    @Test func physicalVariationsLeaveUnselectedFacesAndStaticFontFeaturesIntact() throws {
        let file = ConfigurationFile("font-variation=wght=600\nfont-feature=-calt", source: "features")
        try #require(file.errors.isEmpty)
        let data = try mono()
        let regular = try PhysicalFont(data: data, points: 16, scale: 1, features: file.fontFeatures,
                                       variations: file.fontVariations)
        let bold = try PhysicalFont(data: data, points: 16, scale: 1, features: file.fontFeatures,
                                    variations: file.fontVariations, face: .bold)
        #expect(try axes(regular) == [weight: 600])
        #expect(try axes(bold).isEmpty)
        let fixed = try #require(InkFixture.cases().first).data
        let face = try PhysicalFont(data: fixed, points: 16, scale: 1, features: file.fontFeatures,
                                    variations: file.fontVariations)
        #expect(CTFontCopyPostScriptName(face.font) as String == "JetBrainsMono-Regular")
        #expect(GlyphRun.shape("->", font: face.font).isEmpty)
    }
}
