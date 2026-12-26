import CoreGraphics
import CoreText
import Foundation
import Metal

struct GlyphTile: Equatable {
    let x, y, width, height: Int
    /// Physical pixels relative to the top left of the terminal cell.
    let dx, dy: Int
    let intrinsicColor: Bool
    var depth: Int { intrinsicColor ? 4 : 1 }
}

struct GlyphUpload {
    let tile: GlyphTile
    let pixels: [UInt8]
    var alignedSize: Int { (pixels.count + 3) & ~3 }
}

/// One font and scale per page. Only the render thread owns the page and its textures.
final class GlyphPage {
    struct Full: Error {}
    private struct Key: Hashable {
        // Swift String equality folds canonically equivalent scalar sequences.
        let utf8: [UInt8]
        let traits: UInt16
        let substitution: CGGlyph?
        let fitWide: Bool
    }

    private struct Shelf {
        var side: Int
        var x = 0
        var y = 0
        var height = 0

        mutating func place(_ rect: CGRect, colored: Bool, limit: Int) throws -> GlyphTile {
            let w = Int(rect.width), h = Int(rect.height)
            while true {
                let wrap = x + w > side
                let left = wrap ? 0 : x
                let top = wrap ? y + height : y
                if w <= side && top + h <= side {
                    x = left + w
                    y = top
                    height = wrap ? h : max(height, h)
                    return GlyphTile(x: left, y: top, width: w, height: h, dx: Int(rect.minX),
                                     dy: Int(rect.minY), intrinsicColor: colored)
                }
                guard side < limit else { throw Full() }
                side = min(limit, side * 2)
            }
        }
    }

    private var masks: Shelf
    private var colors: Shelf
    private let limit: Int
    var maskSide: Int { masks.side }
    var colorSide: Int { colors.side }
    let raster: GlyphRaster
    var scale: Int { raster.scale }
    var physical: PhysicalFont? {
        if case .physical(let face) = raster { return face }
        return nil
    }
    var regularFont: CTFont { fonts[0] }
    private let fonts: [CTFont]
    private let baseline: CGFloat
    var tileCount: Int { tiles.count }
    private var bitmapFace: CTFont?
    private var tiles: [Key: GlyphTile] = [:]
    private(set) var pending: [GlyphUpload] = []

    convenience init(font: FontSpec, scale: Int, side: Int = 1024, maximum: Int? = nil) throws {
        try self.init(raster: .points(font, scale: scale), side: side, maximum: maximum)
    }

    init(raster: GlyphRaster, side: Int = 1024, maximum: Int? = nil) throws {
        let limit = maximum ?? side
        guard side <= limit, limit <= 4096, (1...4).contains(raster.scale), (1...4096).contains(side) else {
            throw VTError.host("Invalid glyph page dimensions")
        }
        self.limit = limit
        masks = Shelf(side: side)
        colors = Shelf(side: min(256, side))
        self.raster = raster
        switch raster {
        case .points(let font, _):
            guard font.size.isFinite, font.size > 0, font.size <= 512 else {
                throw VTError.host("Invalid glyph page dimensions")
            }
            fonts = (0..<4).map { font.font(bold: $0 & 1 != 0, italic: $0 & 2 != 0) }
            baseline = CGFloat(font.cellSize().height) - CTFontGetDescent(fonts[0])
        case .physical(let face):
            fonts = (0..<4).map {
                FontSpec.styled(face.font, size: CTFontGetSize(face.font), bold: $0 & 1 != 0, italic: $0 & 2 != 0)
            }
            baseline = CGFloat(face.topBaseline)
        }
    }

    private init(replacing other: GlyphPage) {
        limit = other.limit
        masks = Shelf(side: other.maskSide)
        colors = Shelf(side: other.colorSide)
        raster = other.raster
        fonts = other.fonts
        baseline = other.baseline
    }

    func layout(_ frame: FrameModel, previous: GlyphLayout?) throws -> GlyphLayout {
        let hadTiles = !tiles.isEmpty
        do {
            return try GlyphLayout(frame, page: self, previous: previous)
        } catch is Full where hadTiles {
            return try GlyphLayout(frame, page: GlyphPage(replacing: self), previous: nil)
        }
    }

    func substitutions(_ row: RowModel, cursor: Int?) -> [Int: CGGlyph] {
        GlyphRun.substitutions(row, cursor: cursor) { text, flags in
            GlyphRun.shape(text, font: fonts[Int(flags & 3)])
        }
    }

    func tile(_ text: String, flags: UInt16, substitution: CGGlyph? = nil, wide: Bool = false) throws -> GlyphTile {
        guard !text.isEmpty, text.utf8.count <= 4096 else { throw VTError.host("Invalid glyph text") }
        let key = Key(utf8: Array(text.utf8), traits: flags & 3, substitution: substitution,
                      fitWide: wide && physical != nil)
        if let hit = tiles[key] { return hit }
        let font = fonts[Int(key.traits)]
        if var glyph = substitution {
            let ink = CTFontGetBoundingRectsForGlyphs(font, .horizontal, &glyph, nil, 1)
            return try store(key, ink: ink, colored: false) { context in
                var position = CGPoint.zero
                CTFontDrawGlyphs(font, &glyph, &position, 1, context)
            }
        }
        if let physical, !wide, let strokes = Self.boxStrokes(text, grid: physical) {
            let bounds = strokes.reduce(CGRect.null) { $0.union($1) }
            return try store(key, bitmap: bounds, colored: false) { context in
                // Cell coordinates start at the top left of the cell. The bitmap starts at the crop's bottom left.
                context.translateBy(x: -bounds.minX, y: bounds.maxY)
                context.scaleBy(x: 1, y: -1)
                for stroke in strokes { context.fill(stroke) }
            }
        }
        let attributes: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTForegroundColorFromContextAttributeName as String): true,
        ]
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes))
        let runs = CTLineGetGlyphRuns(line) as! [CTRun]
        let colored = runs.contains { run in
            let attributes = CTRunGetAttributes(run) as NSDictionary
            guard let value = attributes[kCTFontAttributeName] else { return false }
            return CTFontGetSymbolicTraits(value as! CTFont).contains(.traitColorGlyphs)
        }
        if key.fitWide, colored, runs.count > 1, Self.missingEmojiFace(text, runs: runs) {
            // Ghostty's run iterator substitutes once when no face covers the whole grapheme.
            return try tile("\u{FFFD}", flags: flags)
        }
        if key.fitWide, colored, runs.count == 1, let physical,
           let tile = try wideBitmap(key, run: runs[0], grid: physical) {
            return tile
        }
        return try store(key, ink: CTLineGetImageBounds(line, nil), colored: colored) { CTLineDraw(line, $0) }
    }

    private static func boxStrokes(_ text: String, grid: PhysicalFont) -> [CGRect]? {
        guard let first = text.unicodeScalars.first, (0x2500...0x253C).contains(first.value) else { return nil }
        // Ghostty defaults box thickness to underline thickness and floors the leading edge.
        let thickness = grid.underline.count * (text == "━" || text == "┃" ? 2 : 1)
        let w = grid.width, h = grid.height
        let dx = min(w, thickness), dy = min(h, thickness)
        let x = (w - dx) / 2, y = (h - dy) / 2
        let horizontal = CGRect(x: 0, y: y, width: w, height: dy)
        let vertical = CGRect(x: x, y: 0, width: dx, height: h)
        // Overlap at the center is equivalent to stopping at the through stroke only for opaque light arms.
        let left = CGRect(x: 0, y: y, width: x + dx, height: dy)
        let right = CGRect(x: x, y: y, width: w - x, height: dy)
        let up = CGRect(x: x, y: 0, width: dx, height: y + dy)
        let down = CGRect(x: x, y: y, width: dx, height: h - y)
        switch text {
        case "─", "━": return [horizontal]
        case "│", "┃": return [vertical]
        case "┌": return [right, down]
        case "┐": return [left, down]
        case "└": return [right, up]
        case "┘": return [left, up]
        case "├": return [vertical, right]
        case "┤": return [vertical, left]
        case "┬": return [horizontal, down]
        case "┴": return [horizontal, up]
        case "┼": return [horizontal, vertical]
        default: return nil
        }
    }

    private static func missingEmojiFace(_ text: String, runs: [CTRun]) -> Bool {
        let scalars = text.unicodeScalars
        guard scalars.first?.properties.isEmoji == true else { return false }
        let presentation = scalars.dropFirst().first
        // A presentation selector applies to the base. Neither it nor the joiner needs a glyph.
        let units = text.utf16.filter { $0 != 0x200D && $0 != 0xFE0E && $0 != 0xFE0F }
        var glyphs = [CGGlyph](repeating: 0, count: units.count)
        for run in runs {
            guard let value = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName] else { return false }
            let face = value as! CTFont
            let color = CTFontGetSymbolicTraits(face).contains(.traitColorGlyphs)
            if presentation == "\u{FE0F}" && !color || presentation == "\u{FE0E}" && color { continue }
            if CTFontGetGlyphsForCharacters(face, units, &glyphs, units.count) { return false }
        }
        return true
    }

    private func wideBitmap(_ key: Key, run: CTRun, grid: PhysicalFont) throws -> GlyphTile? {
        guard CTRunGetGlyphCount(run) == 1,
              let value = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName] else { return nil }
        let face = value as! CTFont
        if bitmapFace != face {
            guard let table = CTFontCopyTable(face, 0x73626978, []), CFDataGetLength(table) > 0 else { return nil }
            bitmapFace = face
        }
        var glyph = CGGlyph()
        CTRunGetGlyphs(run, CFRange(), &glyph)
        let ink = CTFontGetBoundingRectsForGlyphs(face, .horizontal, &glyph, nil, 1)
        guard glyph != 0, ink.width > 0, ink.height > 0, ink.width.isFinite, ink.height.isFinite else { return nil }

        // SharedGrid pads by 0.025 advances per side. Ghostty rounds both sbix bearings independently.
        let factor = min(1.95 * grid.advance / ink.width, grid.faceHeight / ink.height)
        let w = ink.width * factor, h = ink.height * factor
        let cw = CGFloat(grid.width), ch = CGFloat(grid.height)
        let x = max(0.025 * grid.advance, (grid.advance + cw - w) / 2) + grid.inset
        let y = grid.faceY + (grid.faceHeight - h) / 2
        let top = (ch - h - y).rounded()
        let rect = CGRect(x: x.rounded(), y: top, width: cw - (cw - w - x).rounded() - x.rounded(),
                          height: ch - top - y.rounded())
        guard !rect.isEmpty else { return nil }
        guard rect.width <= CGFloat(limit), rect.height <= CGFloat(limit) else { throw Full() }

        // Raster color space affects sbix alpha. Convert to the atlas's sRGB only after CoreText draws.
        let info = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        guard let space = CGColorSpace(name: CGColorSpace.displayP3),
              let context = CGContext(data: nil, width: Int(rect.width), height: Int(rect.height),
                                      bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: info) else {
            throw VTError.host("Cannot allocate emoji bitmap")
        }
        configureText(context)
        context.scaleBy(x: rect.width / ink.width, y: rect.height / ink.height)
        var position = CGPoint(x: -ink.minX, y: -ink.minY)
        CTFontDrawGlyphs(face, &glyph, &position, 1, context)
        guard let image = context.makeImage() else { throw VTError.host("Cannot copy emoji bitmap") }
        return try store(key, bitmap: rect, colored: true) { target in
            target.setBlendMode(.copy)
            target.draw(image, in: CGRect(origin: .zero, size: rect.size))
        }
    }

    private func store(_ key: Key, ink: CGRect, colored: Bool, draw: (CGContext) -> Void) throws -> GlyphTile {
        let rect = try bounds(ink)
        return try store(key, bitmap: rect, colored: colored) { context in
            context.translateBy(x: -rect.minX + (physical?.inset ?? 0), y: rect.maxY)
            context.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
            context.textPosition = CGPoint(x: 0, y: -baseline)
            draw(context)
        }
    }

    private func store(_ key: Key, bitmap rect: CGRect, colored: Bool, draw: (CGContext) -> Void) throws -> GlyphTile {
        var shelf = colored ? colors : masks
        let tile = try shelf.place(rect, colored: colored, limit: limit)
        let pixels = try rasterize(tile, draw: draw)
        if colored { colors = shelf } else { masks = shelf }
        pending.append(GlyphUpload(tile: tile, pixels: pixels))
        tiles[key] = tile
        return tile
    }

    private func bounds(_ ink: CGRect) throws -> CGRect {
        let factor = CGFloat(scale)
        if ink.isNull || ink.isEmpty { return CGRect(x: 0, y: 0, width: 1, height: 1) }
        // Include the antialiasing fringe after aligning the baseline to the cell.
        let rect = CGRect(x: ink.minX * factor + (physical?.inset ?? 0), y: (baseline - ink.maxY) * factor,
                          width: ink.width * factor, height: ink.height * factor)
            .integral.insetBy(dx: -1, dy: -1)
        guard rect.width <= CGFloat(limit), rect.height <= CGFloat(limit),
              abs(rect.minX) <= CGFloat(limit), abs(rect.minY) <= CGFloat(limit) else {
            throw VTError.host("Glyph exceeds page dimensions")
        }
        return rect
    }

    private func configureText(_ context: CGContext) {
        context.setShouldSmoothFonts(false)
        guard physical != nil else { return }
        context.setAllowsFontSubpixelPositioning(true)
        context.setShouldSubpixelPositionFonts(true)
        context.setAllowsFontSubpixelQuantization(false)
        context.setShouldSubpixelQuantizeFonts(false)
    }

    private func rasterize(_ tile: GlyphTile, draw: (CGContext) -> Void) throws -> [UInt8] {
        var bytes = [UInt8](repeating: 0, count: tile.width * tile.height * tile.depth)
        try bytes.withUnsafeMutableBytes { raw in
            let alpha: CGImageAlphaInfo = tile.intrinsicColor ? .premultipliedLast : .alphaOnly
            guard let space = CGColorSpace(name: tile.intrinsicColor ? CGColorSpace.sRGB : CGColorSpace.linearGray),
                  let context = CGContext(data: raw.baseAddress, width: tile.width, height: tile.height,
                    bitsPerComponent: 8, bytesPerRow: tile.width * tile.depth, space: space,
                    bitmapInfo: alpha.rawValue) else {
                throw VTError.host("Cannot allocate glyph bitmap")
            }
            configureText(context)
            context.setFillColor(gray: 1, alpha: 1)
            draw(context)
        }
        return bytes
    }

    fileprivate func uploaded() { pending.removeAll(keepingCapacity: true) }
}

final class MetalGlyphAtlas {
    private(set) var page: GlyphPage
    private(set) var masks: any MTLTexture
    private(set) var colors: any MTLTexture

    convenience init(device: any MTLDevice, font: FontSpec, scale: Int, side: Int = 1024, maximum: Int = 4096) throws {
        try self.init(device: device, raster: .points(font, scale: scale), side: side, maximum: maximum)
    }

    init(device: any MTLDevice, raster: GlyphRaster, side: Int = 1024, maximum: Int = 4096) throws {
        let page = try GlyphPage(raster: raster, side: side, maximum: maximum)
        self.page = page
        masks = try Self.texture(device, .r8Unorm, page.maskSide)
        colors = try Self.texture(device, .rgba8Unorm, page.colorSide)
    }

    func layout(_ frame: FrameModel, previous: GlyphLayout?) throws -> GlyphLayout {
        let layout = try page.layout(frame, previous: previous)
        page = layout.page
        return layout
    }

    private static func texture(_ device: any MTLDevice, _ format: MTLPixelFormat, _ side: Int) throws -> any MTLTexture {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: side, height: side, mipmapped: false)
        descriptor.storageMode = .private
        descriptor.usage = .shaderRead
        guard let texture = device.makeTexture(descriptor: descriptor) else {
            throw VTError.host("Cannot allocate glyph texture")
        }
        return texture
    }

    private func grow(_ old: any MTLTexture, side: Int, encoder: any MTLBlitCommandEncoder) throws -> any MTLTexture {
        guard old.width < side else { return old }
        let next = try Self.texture(old.device, old.pixelFormat, side)
        encoder.copy(from: old, sourceSlice: 0, sourceLevel: 0, sourceOrigin: MTLOrigin(),
                     sourceSize: MTLSize(width: old.width, height: old.height, depth: 1),
                     to: next, destinationSlice: 0, destinationLevel: 0, destinationOrigin: MTLOrigin())
        return next
    }

    /// Submit on the drawing queue before sampling. Discard the atlas if submission fails.
    func encodeUploads(into commands: any MTLCommandBuffer) throws {
        guard !page.pending.isEmpty else { return }
        let size = page.pending.reduce(0) { $0 + $1.alignedSize }
        guard let buffer = masks.device.makeBuffer(length: size, options: .storageModeShared),
              let encoder = commands.makeBlitCommandEncoder() else {
            throw VTError.host("Cannot stage glyph uploads")
        }
        defer { encoder.endEncoding() }
        masks = try grow(masks, side: page.maskSide, encoder: encoder)
        colors = try grow(colors, side: page.colorSide, encoder: encoder)
        var offset = 0
        for entry in page.pending {
            let tile = entry.tile
            entry.pixels.withUnsafeBytes { bytes in
                buffer.contents().advanced(by: offset).copyMemory(from: bytes.baseAddress!, byteCount: bytes.count)
            }
            encoder.copy(from: buffer, sourceOffset: offset, sourceBytesPerRow: tile.width * tile.depth,
                         sourceBytesPerImage: 0,
                         sourceSize: MTLSize(width: tile.width, height: tile.height, depth: 1),
                         to: tile.intrinsicColor ? colors : masks, destinationSlice: 0, destinationLevel: 0,
                         destinationOrigin: MTLOrigin(x: tile.x, y: tile.y, z: 0))
            offset += entry.alignedSize
        }
        page.uploaded()
    }
}
