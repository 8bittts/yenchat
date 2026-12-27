import CoreText
import Foundation
import Testing
@testable import YenVT

struct PhysicalPaneResolverTests {
    private let weight: UInt32 = 0x77676874

    private func mono(italic: Bool = false) throws -> Data {
        let library = try #require(FileManager.default.urls(for: .libraryDirectory, in: .systemDomainMask).first)
        let name = italic ? "SFNSMonoItalic.ttf" : "SFNSMono.ttf"
        return try Data(contentsOf: library.appending(component: "Fonts").appending(component: name))
    }

    @Test func physicalResolverKeepsAbsentAndResetStyleAxesIndependentOfRegular() throws {
        let defaults = PhysicalPaneSettings(configuration: ConfigurationFile("", source: "defaults"))
        #expect(defaults.styles == .init())
        #expect(defaults.features.resolved(includingDefaults: false).isEmpty)
        #expect(defaults.features.resolved() == [.init(tag: Array("liga".utf8), value: 1)])

        let file = ConfigurationFile("""
            font-family=SF Mono
            font-variation=wght=425.5
            font-variation-bold=wght=720
            font-variation-bold=""
            font-variation-bold-italic=wght=750
            font-variation-bold-italic=
            """, source: "styles")
        try #require(file.errors.isEmpty)
        let upright = try mono(), italic = try mono(italic: true)
        for explicit in [false, true] {
            let settings = PhysicalPaneSettings(configuration: file, bold: explicit ? upright : nil,
                                                italic: explicit ? italic : nil, boldItalic: explicit ? italic : nil)
            let face = try settings.measure(data: upright, points: 16, scale: 1)
            #expect(CTFontCopyVariation(face.font) as? [UInt32: Double] == [weight: 425.5])
            for role in [FontVariationSetting.Face.bold, .italic, .boldItalic] {
                #expect(settings.styles.variations[role].isEmpty)
                let actual = try face.styled(role).font
                let base = try defaults.measure(data: explicit && role != .bold ? italic : upright, points: 16, scale: 1)
                let expected = try explicit ? base.font : base.styled(role).font
                #expect(CTFontCopyPostScriptName(actual) as String == CTFontCopyPostScriptName(expected) as String)
                #expect(CTFontCopyVariation(actual) as? [UInt32: Double] == CTFontCopyVariation(expected) as? [UInt32: Double])
            }
        }
    }

    @Test func physicalResolverUsesFinalIncludedValuesAndPreservesRawCoordinates() throws {
        let root = Array("/root".utf8), included = Array("/included".utf8)
        let initial = Array("""
            config-file=/included
            font-feature=+calt
            font-variation=wght=380
            font-variation-bold=wght=700
            font-variation-italic=slnt=-0
            font-variation-bold-italic=wght=720
            """.utf8)
        let tag: [UInt8] = [97, 98, 255, 99]
        let final = Array("""
            font-feature=""
            font-feature=-calt,+liga
            font-variation=
            font-variation=wght=+475.5
            font-variation-bold
            font-variation-bold=wght=bad
            font-variation-bold-italic=""
            font-variation-bold-italic=wght=-NaN
            font-variation-italic=
            """.utf8) + tag + Array("=-0x1.2p+2".utf8)
        let traversal = ConfigurationTraversal(rootBytes: root, resolveRelative: { _, _ in .failure(.other) }) { path in
            guard path == root || path == included else { return .failure(.missing) }
            var bytes: [UInt8]? = path == root ? initial : final
            return .success({
                defer { bytes = nil }
                return bytes
            })
        }
        try #require(traversal.diagnostics.isEmpty)
        let file = traversal.file
        #expect(file.errors.map(\.issue) == [.fontVariation(.bold, .valueRequired), .fontVariation(.bold, .invalidValue)])
        let settings = PhysicalPaneSettings(configuration: file)
        #expect(settings.features.resolved(includingDefaults: false) == [
            .init(tag: Array("calt".utf8), value: 0), .init(tag: Array("liga".utf8), value: 1)
        ])
        let axes = settings.styles.variations
        #expect(axes[.regular].map(\.value) == [475.5])
        #expect(axes[.bold].map(\.value) == [700])
        #expect(axes[.italic].map(\.tag) == [Array("slnt".utf8), tag])
        #expect(axes[.italic].map(\.value.bitPattern) == [(-0.0 as Double).bitPattern, (-4.5 as Double).bitPattern])
        try #require(axes[.boldItalic].count == 1)
        let value = axes[.boldItalic][0].value
        #expect(value.isNaN && value.sign == .minus)
    }

    @Test func physicalResolverKeepsFaceOrderAndBoundsAtMeasurement() throws {
        let file = ConfigurationFile("""
            font-variation=slnt=-10
            font-variation=wght=+425
            font-variation-bold=wght=700
            font-variation-bold=wght=+Inf
            font-variation-italic=wght=520
            font-variation-italic=slnt=-10
            font-variation-bold-italic=wght=+0x2d5
            """, source: "ordered")
        try #require(file.errors.isEmpty)
        let upright = try mono(), italic = try mono(italic: true)
        let settings = PhysicalPaneSettings(configuration: file, bold: upright, italic: italic, boldItalic: italic)
        #expect(settings.styles.variations[.bold].map(\.value) == [700, .infinity])
        #expect(settings.styles.variations[.italic].map(\.value) == [520, -10])
        let expected: [(FontVariationSetting.Face, Bool, [UInt32: Double])] = [
            (.regular, false, [weight: 425]), (.bold, false, [weight: 900]),
            (.italic, true, [:]), (.boldItalic, true, [weight: 725])
        ]
        for scale in [1, 2] {
            let face = try settings.measure(data: upright, points: 16, scale: scale)
            for (role, slanted, axes) in expected {
                let font = try face.styled(role).font
                #expect(CTFontGetSymbolicTraits(font).contains(.traitItalic) == slanted)
                #expect(CTFontCopyVariation(font) as? [UInt32: Double] == axes)
                #expect(CTFontGetSize(font) == CGFloat(16 * scale))
            }
        }
    }

    @Test func physicalResolverRespectsMatchedStaticBytesAndFeatureResets() throws {
        let fixed = try #require(InkFixture.cases().first).data
        let upright = try mono()
        for reset in [false, true] {
            for role in [FontVariationSetting.Face.bold, .italic, .boldItalic] {
                let text = "\(role.rawValue)=wght=750\nfont-feature=+calt,-calt" + (reset ? "\nfont-feature=" : "")
                let file = ConfigurationFile(text, source: "features")
                try #require(file.errors.isEmpty)
                let settings = PhysicalPaneSettings(configuration: file, bold: role == .bold ? fixed : nil,
                                                    italic: role == .italic ? fixed : nil,
                                                    boldItalic: role == .boldItalic ? fixed : nil)
                let face = try settings.measure(data: upright, points: 16, scale: 1)
                let matched = try face.styled(role).font
                #expect(CTFontCopyPostScriptName(matched) as String == "JetBrainsMono-Regular")
                #expect(GlyphRun.shape("->", font: matched) == (reset ? [1742, 881] : []))
            }
        }
        let file = ConfigurationFile("font-feature=cv01=2147483648", source: "overflow")
        let settings = PhysicalPaneSettings(configuration: file)
        #expect(throws: FontFeatureError.valueOutOfRange(index: 0, value: 2147483648)) {
            try settings.measure(data: upright, points: 16, scale: 1)
        }
    }
}
