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
    let scale: Int
    var regularFont: CTFont { fonts[0] }
    private let fonts: [CTFont]
    private let baseline: CGFloat
    var tileCount: Int { tiles.count }
    private var tiles: [Key: GlyphTile] = [:]
    private(set) var pending: [GlyphUpload] = []

    init(font: FontSpec, scale: Int, side: Int = 1024, maximum: Int? = nil) throws {
        let limit = maximum ?? side
        guard side <= limit, limit <= 4096, (1...4).contains(scale), (1...4096).contains(side),
              font.size.isFinite, font.size > 0, font.size <= 512 else {
            throw VTError.host("Invalid glyph page dimensions")
        }
        self.limit = limit
        masks = Shelf(side: side)
        colors = Shelf(side: min(256, side))
        self.scale = scale
        fonts = (0..<4).map { font.font(bold: $0 & 1 != 0, italic: $0 & 2 != 0) }
        baseline = CGFloat(font.cellSize().height) - CTFontGetDescent(fonts[0])
    }

    private init(replacing other: GlyphPage) {
        limit = other.limit
        masks = Shelf(side: other.maskSide)
        colors = Shelf(side: other.colorSide)
        scale = other.scale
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

    func tile(_ text: String, flags: UInt16, substitution: CGGlyph? = nil) throws -> GlyphTile {
        guard !text.isEmpty, text.utf8.count <= 4096 else { throw VTError.host("Invalid glyph text") }
        let key = Key(utf8: Array(text.utf8), traits: flags & 3, substitution: substitution)
        if let hit = tiles[key] { return hit }
        let font = fonts[Int(key.traits)]
        if var glyph = substitution {
            let ink = CTFontGetBoundingRectsForGlyphs(font, .horizontal, &glyph, nil, 1)
            return try store(key, ink: ink, colored: false) { context in
                var position = CGPoint.zero
                CTFontDrawGlyphs(font, &glyph, &position, 1, context)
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
        return try store(key, ink: CTLineGetImageBounds(line, nil), colored: colored) { CTLineDraw(line, $0) }
    }

    private func store(_ key: Key, ink: CGRect, colored: Bool, draw: (CGContext) -> Void) throws -> GlyphTile {
        let rect = try bounds(ink)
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
        let rect = CGRect(x: ink.minX * factor, y: (baseline - ink.maxY) * factor,
                          width: ink.width * factor, height: ink.height * factor)
            .integral.insetBy(dx: -1, dy: -1)
        guard rect.width <= CGFloat(limit), rect.height <= CGFloat(limit),
              abs(rect.minX) <= CGFloat(limit), abs(rect.minY) <= CGFloat(limit) else {
            throw VTError.host("Glyph exceeds page dimensions")
        }
        return rect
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
            context.translateBy(x: CGFloat(-tile.dx), y: CGFloat(tile.height + tile.dy))
            context.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
            context.textPosition = CGPoint(x: 0, y: -baseline)
            context.setShouldSmoothFonts(false)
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

    init(device: any MTLDevice, font: FontSpec, scale: Int, side: Int = 1024, maximum: Int = 4096) throws {
        let page = try GlyphPage(font: font, scale: scale, side: side, maximum: maximum)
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
