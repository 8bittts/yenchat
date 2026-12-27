import CoreText
import Foundation
import Synchronization
import Testing
@testable import YenVT

struct GlyphStyleVariationTests {
    private func mono(italic: Bool = false) throws -> Data {
        let library = try #require(FileManager.default.urls(for: .libraryDirectory, in: .systemDomainMask).first)
        let name = italic ? "SFNSMonoItalic.ttf" : "SFNSMono.ttf"
        return try Data(contentsOf: library.appending(component: "Fonts").appending(component: name))
    }

    private func ink(_ page: GlyphPage, _ flags: UInt16) throws -> [UInt8] {
        let tile = try page.tile("H", flags: flags)
        let pixels = try #require(page.pending.first { $0.tile == tile }).pixels
        try #require(pixels.contains { $0 > 0 })
        return pixels
    }

    private func referenceInk(_ font: CTFont, grid: PhysicalFont, tile: GlyphTile) throws -> [UInt8] {
        var code = UniChar(72), glyph = CGGlyph()
        try #require(CTFontGetGlyphsForCharacters(font, &code, &glyph, 1))
        var pixels = [UInt8](repeating: 0, count: tile.width * tile.height)
        try pixels.withUnsafeMutableBytes { buffer in
            let space = try #require(CGColorSpace(name: CGColorSpace.linearGray))
            let context = try #require(CGContext(data: buffer.baseAddress, width: tile.width, height: tile.height,
                                                 bitsPerComponent: 8, bytesPerRow: tile.width, space: space,
                                                 bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue))
            context.setShouldSmoothFonts(false)
            context.setAllowsFontSubpixelPositioning(true)
            context.setShouldSubpixelPositionFonts(true)
            context.setAllowsFontSubpixelQuantization(false)
            context.setShouldSubpixelQuantizeFonts(false)
            context.setFillColor(gray: 1, alpha: 1)
            var origin = CGPoint(x: grid.inset - CGFloat(tile.dx), y: CGFloat(tile.dy + tile.height - grid.topBaseline))
            CTFontDrawGlyphs(font, &glyph, &origin, 1, context)
        }
        try #require(pixels.contains { $0 > 0 })
        return pixels
    }

    private func arrow(_ page: GlyphPage, _ flags: UInt16) throws -> [Int: CGGlyph] {
        let cells = "->".map { CellModel(text: String($0), foreground: nil, background: nil, flags: flags, wide: 0) }
        return try page.ligatures(RowModel(id: [1], revision: 1, cells: cells, selection: nil), cursor: nil)
    }

    @Test func physicalGlyphStylesDoNotInheritTheRegularWeight() throws {
        let bytes = try mono()
        func page(_ text: String) throws -> GlyphPage {
            let file = ConfigurationFile(text, source: "styles")
            try #require(file.errors.isEmpty)
            let face = try PhysicalFont(data: bytes, points: 16, scale: 1, variations: file.fontVariations)
            return try GlyphPage(raster: .physical(face))
        }
        let base = try page("")
        let regular = try page("font-variation=wght=425")
        #expect(try ink(base, 0) != ink(regular, 0))
        let keys = ["font-variation-bold", "font-variation-italic", "font-variation-bold-italic"]
        for (index, key) in keys.enumerated() {
            let flags = UInt16(index + 1)
            let varied = try page("\(key)=wght=790")
            #expect(try ink(base, flags) == ink(regular, flags))
            #expect(try ink(base, flags) != ink(varied, flags))
            #expect(try ink(base, 0) == ink(varied, 0))
        }
    }

    @Test func physicalGlyphStylesUseMatchedBytesAndRemeasureAtTheDisplayScale() throws {
        let upright = try mono(), italic = try mono(italic: true)
        let file = ConfigurationFile("""
            font-variation=wght=425.5
            font-variation-bold=wght=780
            font-variation-italic=wght=510
            font-variation-bold-italic=wght=725
            font-feature=-calt
            """, source: "faces")
        try #require(file.errors.isEmpty)
        let styles = PhysicalFont.Styles(variations: file.fontVariations, bold: upright, italic: italic, boldItalic: italic)
        let resolve = try GlyphPresenter.physicalRaster(physicalData: upright, points: 16,
                                                        features: file.fontFeatures, styles: { styles })
        let roles: [FontVariationSetting.Face] = [.regular, .bold, .italic, .boldItalic]
        var previous: GlyphRaster?
        for scale in [1, 2, 1] {
            let raster = try resolve(scale, previous)
            let page = try GlyphPage(raster: raster)
            let grid = try #require(page.physical)
            #expect(grid.displayScale == scale)
            #expect(CTFontGetSize(page.regularFont) == CGFloat(16 * scale))
            for (index, role) in roles.enumerated() {
                let single = try PhysicalFont(data: index < 2 ? upright : italic, points: 16, scale: scale,
                                              features: file.fontFeatures, variations: file.fontVariations, face: role)
                let reference = try GlyphPage(raster: .physical(single))
                #expect(try ink(page, UInt16(index)) == ink(reference, 0), "\(role) at \(scale)")
            }
            previous = raster
        }
    }

    @Test func physicalGlyphStyleChangesInvalidateOnlyThePreviousRaster() throws {
        let upright = try mono(), italic = try mono(italic: true)
        let state = Mutex(PhysicalFont.Styles(bold: upright, italic: italic, boldItalic: italic))
        let resolve = try GlyphPresenter.physicalRaster(physicalData: upright, points: 16,
                                                        styles: { state.withLock { $0 } })
        var old = try resolve(1, nil)
        let keys = ["font-variation-bold", "font-variation-italic", "font-variation-bold-italic"]
        var assignments = ""
        for (index, key) in keys.enumerated() {
            assignments += "\(key)=wght=770\n"
            let file = ConfigurationFile(assignments, source: "change")
            try #require(file.errors.isEmpty)
            state.withLock { $0.variations = file.fontVariations }
            let next = try resolve(1, old)
            #expect(next != old)
            #expect(try resolve(1, next) == next)
            let before = try GlyphPage(raster: old), after = try GlyphPage(raster: next)
            #expect(try ink(before, 0) == ink(after, 0))
            #expect(try ink(before, UInt16(index + 1)) != ink(after, UInt16(index + 1)))
            old = next
        }
        state.withLock { $0.italic = upright }
        let replaced = try resolve(1, old)
        #expect(replaced != old)
        let before = try GlyphPage(raster: old), after = try GlyphPage(raster: replaced)
        #expect(try ink(before, StyleBit.italic) != ink(after, StyleBit.italic))
    }

    @Test func physicalGlyphStyleRejectsInvalidExplicitFaceData() throws {
        let data = try mono()
        let resolve = try GlyphPresenter.physicalRaster(physicalData: data, points: 16,
                                                        styles: { .init(italic: Data()) })
        #expect(throws: VTError.self) { try GlyphPage(raster: resolve(1, nil)) }
    }

    @Test func physicalGlyphStyleShapesWithTheSameFaceAndFeaturesAsItsTile() throws {
        let upright = try #require(InkFixture.cases().first).data
        let italic = try mono(italic: true)
        let file = ConfigurationFile("font-variation-italic=wght=630", source: "alternate")
        let styles = PhysicalFont.Styles(variations: file.fontVariations, bold: upright, italic: italic)
        let reference = try PhysicalFont(data: italic, points: 16, scale: 1, variations: file.fontVariations, face: .italic)
        let grid = try PhysicalFont(data: upright, points: 16, scale: 1)
        for enabled in [true, false] {
            let config = ConfigurationFile(enabled ? "font-feature=+calt" : "font-feature=-calt", source: "arrows")
            let resolve = try GlyphPresenter.physicalRaster(physicalData: upright, points: 16,
                                                            features: config.fontFeatures, styles: { styles })
            let page = try GlyphPage(raster: resolve(1, nil))
            #expect(try arrow(page, 0) == (enabled ? [0: 1742, 1: 881] : [:]))
            #expect(try arrow(page, StyleBit.bold) == (enabled ? [0: 1742, 1: 881] : [:]))
            #expect(try arrow(page, StyleBit.italic).isEmpty)
            let tile = try page.tile("H", flags: StyleBit.italic)
            #expect(try ink(page, StyleBit.italic) == referenceInk(reference.font, grid: grid, tile: tile))
        }
    }

    @Test func physicalGlyphSymbolicStylesHonorDisabledAlternatesWithoutVariations() throws {
        let bytes = try #require(InkFixture.cases().first).data
        let file = ConfigurationFile("font-feature=-calt", source: "alternates")
        try #require(file.errors.isEmpty)
        let resolve = try GlyphPresenter.physicalRaster(physicalData: bytes, points: 16, features: file.fontFeatures)
        let page = try GlyphPage(raster: resolve(1, nil))
        for flags in UInt16(0)...3 {
            #expect(try arrow(page, flags).isEmpty, "style \(flags)")
        }
    }

    @Test func physicalGlyphStyleBoundsAndNaNKeepAStableRaster() throws {
        let data = try mono()
        for (input, expected) in [("1e300", "900"), ("inf", "900"), ("-inf", "294.673"), ("NaN", "294.673")] {
            let file = ConfigurationFile("font-variation-bold=wght=\(input)", source: "bounded")
            let styles = PhysicalFont.Styles(variations: file.fontVariations, bold: data)
            let resolve = try GlyphPresenter.physicalRaster(physicalData: data, points: 16, styles: { styles })
            let raster = try resolve(1, nil)
            #expect(try resolve(1, raster) == raster)
            let bounded = ConfigurationFile("font-variation=wght=\(expected)", source: "endpoint")
            let single = try PhysicalFont(data: data, points: 16, scale: 1, variations: bounded.fontVariations)
            let page = try GlyphPage(raster: raster), reference = try GlyphPage(raster: .physical(single))
            #expect(try ink(page, StyleBit.bold) == ink(reference, 0), "\(input)")
        }
    }
}
