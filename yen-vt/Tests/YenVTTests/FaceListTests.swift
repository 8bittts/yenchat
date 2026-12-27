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
        let own = try InstalledFace(font: PhysicalFont.load(TextReference.font("JetBrainsMono-Regular.ttf"), size: 12))
        let families = ["YenNoSuchFamily", "Arial Unicode MS"].compactMap { FontQuery(family: $0).fonts().first.map(InstalledFace.init) }
        let chosen = PhysicalFont.Styles(chosen: [.regular: [own] + families], fallbacks: TextReference.fallbacks)
        let plain = PhysicalFont.Styles(fallbacks: TextReference.fallbacks)
        for style in 0..<4 {
            #expect(try family(face(0x2665, style: style, chosen)) == "Arial Unicode MS", "style \(style)")
            #expect(try family(face(0x2665, style: style, plain)) == "Symbols Nerd Font", "style \(style)")
        }
        // The user chose the size of this family, so nothing adjusts it.
        #expect(try CTFontGetSize(face(0x2665, chosen)) == 26)
    }

    @Test func theHostHearsOfEachMissingFont() throws {
        var missing = [String]()
        _ = FallbackFonts(TextReference.shipped) { missing.append($0) }
        #expect(missing.isEmpty)
        let folder = Fixture.scratch.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let regular = "JetBrainsMono[wght].ttf"
        try FileManager.default.copyItem(at: TextReference.shipped.appending(path: regular), to: folder.appending(path: regular))
        try Data("no font".utf8).write(to: folder.appending(path: "SymbolsNerdFont-Regular.ttf"))
        let rest = FallbackFonts(folder) { missing.append($0) }
        #expect(missing == ["JetBrainsMono-Italic[wght].ttf", "SymbolsNerdFont-Regular.ttf"])
        #expect(rest.text(bold: false, italic: false) != nil)
        #expect(rest.symbols() == nil)
        missing = []
        _ = FallbackFonts(nil) { missing.append($0) }
        #expect(missing.count == 3)
        // The host decides: a Debug app stops, and a release goes on with the fonts of the system.
        #expect(throws: VTError.self) { try FallbackFonts(nil) { throw VTError.host($0) } }
    }

    @Test func theHostGivesTheFontsToEachPane() throws {
        let font = try TextReference.font("JetBrainsMono-Regular.ttf")
        let settings = HostSettings(font: font, fallbacks: TextReference.fallbacks)
        for scheme in [ColorScheme.light, .dark] {
            #expect(settings.resolved(scheme).face.settings.styles.fallbacks === TextReference.fallbacks)
        }
    }

    @Test func missingBundledFontsLeaveTheSystemFonts() throws {
        let none = PhysicalFont.Styles(fallbacks: .none)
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
