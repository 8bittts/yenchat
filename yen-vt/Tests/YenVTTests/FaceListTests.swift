import CoreText
import Foundation
import Testing
@testable import YenVT

/// The order of the faces is `collection` in the engine's font/SharedGridSet.zig.
struct FaceListTests {
    private func face(_ scalar: UInt32, style: Int = 0, _ styles: PhysicalFont.Styles) throws -> CTFont {
        let grid = try PhysicalFont(data: TextReference.font("JetBrainsMono-Regular.ttf"), points: 13, scale: 2,
                                    settings: nil, styles: styles)
        let list = try FaceList(grid)
        guard case .face(let style, let position) = try #require(list.index(scalar, style: style, presentation: nil)) else {
            throw VTError.host("A sprite has no face")
        }
        return list.face(style, position).font
    }

    private func family(_ font: CTFont) -> String { CTFontCopyFamilyName(font) as String }

    @Test func laterFamiliesComeBeforeTheFontsOfYen() throws {
        // No Mac has the first family. It must neither stop the search nor offer a download.
        let chosen = PhysicalFont.Styles(families: ["YenNoSuchFamily", "Arial Unicode MS"], fallbacks: TextReference.fallbacks)
        let plain = PhysicalFont.Styles(fallbacks: TextReference.fallbacks)
        for style in 0..<4 {
            #expect(try family(face(0x2665, style: style, chosen)) == "Arial Unicode MS", "style \(style)")
            #expect(try family(face(0x2665, style: style, plain)) == "Symbols Nerd Font", "style \(style)")
        }
        // The user chose the size of this family, so nothing adjusts it.
        #expect(try CTFontGetSize(face(0x2665, chosen)) == 26)
    }

    @Test func missingBundledFontsLeaveTheSystemFonts() throws {
        let none = PhysicalFont.Styles(fallbacks: FallbackFonts(nil))
        #expect(try family(face(0x41, none)) == "YenReferenceFa")
        #expect(try family(face(0x2665, none)) != "Symbols Nerd Font")
    }

    @Test func missingNamedFamilyIsTheSystemMonospacedFont() {
        let missing = FontSpec(name: "YenNoSuchFamily", size: 13).font(bold: false, italic: false)
        let system = FontSpec.systemMonospaced.font(bold: false, italic: false)
        #expect(CTFontCopyPostScriptName(missing) == CTFontCopyPostScriptName(system))
        #expect(family(FontSpec(name: "Menlo", size: 13).font(bold: false, italic: false)) == "Menlo")
    }
}
