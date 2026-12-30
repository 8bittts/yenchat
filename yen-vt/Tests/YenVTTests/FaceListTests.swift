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

    // `indexForCell` in font/shaper/run.zig looks up a mark only when the face of the first character lacks one.
    @Test(arguments: ["1\u{FE0F}\u{20E3}", "\u{1F937}\u{200D}\u{2642}\u{FE0F}", "\u{1F469}\u{200D}\u{2695}\u{FE0F}"])
    func aFaceThatHoldsAWholeClusterAddsNoOther(cluster: String) throws {
        let grid = try PhysicalFont(data: TextReference.font("JetBrainsMono-Regular.ttf"), points: 13, scale: 2,
                                    settings: nil, styles: .init(fallbacks: TextReference.fallbacks))
        let used = try FaceList(grid), fresh = try FaceList(grid)
        let cells = [CellModel(text: cluster, foreground: nil, background: nil, flags: 0, wide: 1),
                     CellModel(text: "", foreground: nil, background: nil, flags: 0, wide: 2)]
        let row = RowModel(id: 1, revision: 1, cells: cells, selection: nil)
        var runs = [(start: Int, run: TextRun)]()
        RunSplitter(row: row, cursor: nil, faces: used).forEach { runs.append(($0, $1)) }
        guard case .face(let style, let position) = try #require(runs.first).run.face else {
            throw VTError.host("A sprite has no face")
        }
        #expect(family(used.face(style, position).font) == "Apple Color Emoji")
        // The next face that a character adds has the same place as in an unused list. The character is not in Menlo.
        let next = try #require(fresh.index(0x6C34, style: 0, presentation: nil))
        #expect(used.index(0x6C34, style: 0, presentation: nil) == next)
        guard case .face(let arrowStyle, let arrow) = try #require(used.index(0x21B3, style: 0, presentation: nil)) else {
            throw VTError.host("A sprite has no face")
        }
        #expect(family(used.face(arrowStyle, arrow).font) == "Menlo")
    }

    // font/shaper/run.zig: a run ends inside fi, fl and st, where the selection changes, and around the cursor.
    @Test(arguments: [
        (nil, nil, [0, 2, 5, 10]), (3...6, nil, [0, 2, 3, 5, 7, 10]), (nil, 8, [0, 2, 5, 8, 9, 10]),
        (0...12, 0, [0, 1, 2, 5, 10]),
    ] as [(ClosedRange<Int>?, Int?, [Int])])
    func aRunEndsWhereTheEngineEndsIt(selection: ClosedRange<Int>?, cursor: Int?, starts: [Int]) throws {
        let grid = try PhysicalFont(data: TextReference.font("JetBrainsMono-Regular.ttf"), points: 13, scale: 2,
                                    settings: nil, styles: .init(fallbacks: TextReference.fallbacks))
        let text = "xfi flax stop"
        let cells = text.map { CellModel(text: String($0), foreground: nil, background: nil, flags: 0, wide: 0) }
        let row = RowModel(id: 1, revision: 1, cells: cells, selection: selection)
        let faces = try FaceList(grid)
        // The list learns the characters in the first round.
        for _ in 0..<2 {
            var found = [Int](), kept = ""
            RunSplitter(row: row, cursor: cursor, faces: faces).forEach { start, run in
                found.append(start)
                #expect(run.units.map(\.cell) == Array(run.units.indices))
                kept += String(String.UnicodeScalarView(run.units.compactMap { Unicode.Scalar($0.scalar) }))
            }
            #expect(found == starts)
            #expect(kept == text)
        }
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
