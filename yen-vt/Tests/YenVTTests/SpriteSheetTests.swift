import CoreGraphics
import Foundation
import ImageIO
import Testing
@testable import YenVT

/// One of the engine's sprite sheets: 16 by 16 code points, each with its quarter-cell margin.
/// Tests/Sprites holds copies of Ghostty's src/font/sprite/testdata, named <first>-<width>x<height>x<thickness>.
struct SpriteSheet {
    let first: UInt32
    let width, height, light: Int
    private let pixels: Data
    private let stride: Int
    private var pitch: Int { width + 2 * (width / 4) }
    private var rows: Int { height + 2 * (height / 4) }
    var name: String { "\(width)x\(height)x\(light)" }

    static func all(_ first: UInt32) throws -> [SpriteSheet] {
        try [(9, 17, 1), (11, 21, 2), (12, 24, 3), (18, 36, 4)].map { try Self(first, $0, $1, $2) }
    }

    private init(_ first: UInt32, _ width: Int, _ height: Int, _ light: Int) throws {
        self.first = first
        self.width = width
        self.height = height
        self.light = light
        let name = "\(String(first, radix: 16, uppercase: true))-\(width)x\(height)x\(light).png"
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../Sprites/\(name)")
        let source = try #require(CGImageSourceCreateWithURL(file as CFURL, nil))
        let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        pixels = try #require(image.dataProvider?.data) as Data
        stride = image.bytesPerRow
        try #require(image.bitsPerPixel == 8 && image.width == 16 * (width + 2 * (width / 4)))
        try #require(image.height == 16 * (height + 2 * (height / 4)))
    }

    func ink(_ code: UInt32) -> [UInt8] {
        let (row, column) = Int(code - first).quotientAndRemainder(dividingBy: 16)
        return (0..<rows).flatMap { y in
            let start = (row * rows + y) * stride + column * pitch
            return pixels[start..<(start + pitch)]
        }
    }
}

struct SpriteSheetTests {
    @Test func hugeCellIsRefusedBeforeItIsDrawn() throws {
        func peak() -> Int {
            var usage = rusage()
            getrusage(RUSAGE_SELF, &usage)
            return usage.ru_maxrss
        }
        var styles = PhysicalFont.Styles()
        styles.adjustments[.cellWidth] = .absolute(65535)
        styles.adjustments[.cellHeight] = .absolute(20_000)
        let font = try PhysicalFont(data: TextReference.font("GeistMono-Regular.ttf"), points: 13, scale: 2,
                                    settings: nil, styles: styles)
        let before = peak()
        #expect(throws: GlyphPage.Full.self) { try GlyphPage.sampledBox("\u{2588}", grid: font, limit: 16384) }
        // The drawing of this cell needs about 3 GB.
        #expect(peak() - before < 200_000_000)
    }

    private func expectSheet(_ first: UInt32, _ ranges: ClosedRange<UInt32>...) throws {
        var wrong = [String]()
        for sheet in try SpriteSheet.all(first) {
            for code in ranges.joined() {
                let ink = Sprite.mask(code, width: sheet.width, height: sheet.height, light: sheet.light)
                if ink != sheet.ink(code) { wrong.append("\(String(code, radix: 16)) \(sheet.name)") }
            }
        }
        #expect(wrong.isEmpty, "\(wrong)")
    }

    // sprite/draw/box.zig:638-777.
    @Test func roundedCornersAndDiagonalsMatchTheEngineSheets() throws {
        try expectSheet(0x2500, 0x256D...0x2573)
    }

    // sprite/draw/block.zig:30, geometric_shapes.zig:26, 50 and 72.
    @Test func blocksAndCornerTrianglesMatchTheEngineSheets() throws {
        try expectSheet(0x2500, 0x2580...0x259F, 0x25E2...0x25E5, 0x25F9...0x25FA, 0x25FF...0x25FF)
    }

    // The long edge of this triangle passes through sample points. The engine's rounding noise puts 3 of them
    // on the other side of the edge. The first sample of a pixel is worth 15 of 255 and each further one 16.
    @Test func outlinedTriangleDiffersFromTheEngineInThreeSamples() throws {
        let differences = try SpriteSheet.all(0x2500).map { sheet in
            let ink = try #require(Sprite.mask(0x25F8, width: sheet.width, height: sheet.height, light: sheet.light))
            return zip(ink, sheet.ink(0x25F8)).map { abs(Int($0) - Int($1)) }.filter { $0 != 0 }
        }
        #expect(differences == [[16], [15, 16], [], []])
    }

    // sprite/draw/braille.zig:57.
    @Test func brailleMatchesTheEngineSheets() throws {
        try expectSheet(0x2800, 0x2800...0x28FF)
    }

    // sprite/draw/powerline.zig. The engine leaves the other stylized symbols to the font.
    @Test func powerlineMatchesTheEngineSheets() throws {
        try expectSheet(0xE000, 0xE0B0...0xE0BF, 0xE0D2...0xE0D2, 0xE0D4...0xE0D4)
        for code: UInt32 in [0xE0A0, 0xE0AF, 0xE0C0, 0xE0D3] {
            #expect(Sprite.mask(code, width: 9, height: 17, light: 1) == nil)
        }
    }

    // sprite/draw/branch.zig:43. The symbols cross the F500 and F600 sheets.
    @Test func branchSymbolsMatchTheEngineSheets() throws {
        try expectSheet(0xF500, 0xF5D0...0xF5FF)
        try expectSheet(0xF600, 0xF600...0xF60D)
    }

    // sprite/draw/symbols_for_legacy_computing.zig. 1FB93 has no character and draws nothing.
    @Test func legacyComputingMatchesTheEngineSheets() throws {
        try expectSheet(0x1FB00, 0x1FB00...0x1FBAF, 0x1FBBD...0x1FBBF, 0x1FBCE...0x1FBCF, 0x1FBD0...0x1FBEF)
    }

    // sprite/draw/symbols_for_legacy_computing_supplement.zig. The octants are 1CD00-1CDE5.
    @Test func legacyComputingSupplementMatchesTheEngineSheets() throws {
        try expectSheet(0x1CC00, 0x1CC1B...0x1CC1E, 0x1CC21...0x1CC2F, 0x1CC30...0x1CC3F)
        try expectSheet(0x1CD00, 0x1CD00...0x1CDE5)
        try expectSheet(0x1CE00, 0x1CE00...0x1CE01, 0x1CE0B...0x1CE0C, 0x1CE16...0x1CE19, 0x1CE51...0x1CEAF)
    }

    // sprite/Face.zig hasCodepoint. The font chooser asks this before it looks for a font.
    @Test func spriteCoverageMatchesTheDrawnCharacters() {
        for code: UInt32 in 0x2500...0x1FBFF {
            let drawn = Sprite.mask(code, width: 9, height: 17, light: 1) != nil
            if Sprite.covers(code) != drawn { Issue.record("\(String(code, radix: 16))") }
        }
        #expect([0x2580, 0x28FF, 0x25FF, 0xE0B0, 0xF60D, 0x1FB00, 0x1CEAF].allSatisfy(Sprite.covers))
        #expect(![0x41, 0x2550, 0x25A0, 0xE0A0, 0xE0D3, 0x1FBF0, 0x1CEB0].contains(where: Sprite.covers))
        // Coverage does not depend on the size of the cell.
        #expect(Sprite.mask(0x2580, width: 1, height: 1, light: 2) != nil && Sprite.covers(0x2580))
    }

    @Test func everyShapeOnTheEngineSheetsHasASprite() throws {
        var shapes = 0
        for first: UInt32 in [0x2500, 0x2800, 0xE000, 0xF500, 0xF600, 0x1CC00, 0x1CD00, 0x1CE00, 0x1FB00] {
            for sheet in try SpriteSheet.all(first) {
                for code in first...(first + 0xFF) where sheet.ink(code).contains(where: { $0 != 0 }) {
                    let text = String(try #require(Unicode.Scalar(code)))
                    let (w, h, light) = (sheet.width, sheet.height, sheet.light)
                    let drawn = Sprite.mask(code, width: w, height: h, light: light) != nil
                        || GlyphPage.boxStrokes(text, width: w, height: h, light: light) != nil
                    #expect(drawn, "\(String(code, radix: 16))")
                    shapes += 1
                }
            }
        }
        #expect(shapes > 3000)
    }

    // A zoomed-out pane has cells of a few pixels, where strokes are wider than the shapes.
    @Test func everyCellSizeDrawsWithoutATrap() {
        let codes: [ClosedRange<UInt32>] = [0x2580...0x25FF, 0x2800...0x2801, 0xE0B0...0xE0D4, 0xF5D0...0xF60D,
                                            0x1CC1B...0x1CC3F, 0x1CE00...0x1CEAF, 0x1FB3C...0x1FBEF]
        for (width, height) in [(1, 1), (1, 2), (2, 3), (3, 7), (4, 4), (5, 2), (7, 13), (16, 5)] {
            let size = (width + 2 * (width / 4)) * (height + 2 * (height / 4))
            for light in 1...min(width, height) {
                let masks = codes.joined().compactMap { Sprite.mask($0, width: width, height: height, light: light) }
                #expect(masks.count == 413 && masks.allSatisfy { $0.count == size })
            }
        }
    }

    @Test func pagesDrawSpritesInsteadOfFontGlyphs() throws {
        for f in try InkFixture.cases() {
            let page = try f.page(), light = f.font.underline.count
            for text in ["█", "▒", "▗", "⣿", "⠁", "◢", "◿"] {
                let code = try #require(text.unicodeScalars.first).value
                let whole = try #require(Sprite.mask(code, width: f.w, height: f.h, light: light))
                let tile = try page.tile(text, flags: 0)
                let upload = try #require(page.pending.first { $0.tile == tile })
                let px = f.w / 4, py = f.h / 4, pitch = f.w + 2 * px
                var placed = [UInt8](repeating: 0, count: whole.count)
                for y in 0..<tile.height {
                    for x in 0..<tile.width {
                        placed[(y + tile.dy + py) * pitch + x + tile.dx + px] = upload.pixels[y * tile.width + x]
                    }
                }
                #expect(placed == whole, "\(text) \(f.w)x\(f.h)")
            }
        }
    }

    @Test func blankBrailleTakesOneEmptyPixel() throws {
        for f in try InkFixture.cases() {
            let page = try f.page(), tile = try page.tile("\u{2800}", flags: 0)
            #expect(tile.width == 1 && tile.height == 1 && page.pending.first?.pixels == [0])
        }
    }
}
