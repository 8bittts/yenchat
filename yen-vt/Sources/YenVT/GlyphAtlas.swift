import CoreGraphics
import CoreText
import Foundation
import Metal

struct GlyphTile: Equatable {
    let x, y, width, height: Int
    /// Physical pixels relative to the top left of the terminal cell.
    let dx, dy: Int
}

struct GlyphUpload {
    let tile: GlyphTile
    let rgba: [UInt8]
}

/// One font and scale per page. Only the render thread owns the page and its texture.
final class GlyphPage {
    private struct Key: Hashable {
        // Swift String equality folds canonically equivalent scalar sequences.
        let utf8: [UInt8]
        let traits: UInt16
    }

    let side: Int
    let scale: Int
    private let fonts: [CTFont]
    private let baseline: CGFloat
    private var tiles: [Key: GlyphTile] = [:]
    private(set) var pending: [GlyphUpload] = []
    private var x = 0
    private var y = 0
    private var shelfHeight = 0

    init(font: FontSpec, scale: Int, side: Int = 1024) throws {
        guard (1...4).contains(scale), (1...4096).contains(side),
              font.size.isFinite, font.size > 0, font.size <= 512 else {
            throw VTError.host("Invalid glyph page dimensions")
        }
        self.side = side
        self.scale = scale
        fonts = (0..<4).map { font.font(bold: $0 & 1 != 0, italic: $0 & 2 != 0) }
        baseline = CGFloat(font.cellSize().height) - CTFontGetDescent(fonts[0])
    }

    func tile(_ text: String, flags: UInt16) throws -> GlyphTile {
        guard !text.isEmpty, text.utf8.count <= 4096 else { throw VTError.host("Invalid glyph text") }
        let key = Key(utf8: Array(text.utf8), traits: flags & 3)
        if let hit = tiles[key] { return hit }
        let attributes: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): fonts[Int(key.traits)],
            NSAttributedString.Key(kCTForegroundColorFromContextAttributeName as String): true,
        ]
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes))
        let rect = try bounds(line)
        let w = Int(rect.width), h = Int(rect.height)
        let wrap = x + w > side
        let left = wrap ? 0 : x
        let top = wrap ? y + shelfHeight : y
        guard top + h <= side else { throw VTError.host("Glyph page full") }
        let tile = GlyphTile(x: left, y: top, width: w, height: h, dx: Int(rect.minX), dy: Int(rect.minY))
        let rgba = try rasterize(line, tile: tile)
        pending.append(GlyphUpload(tile: tile, rgba: rgba))
        tiles[key] = tile
        x = left + w
        y = top
        shelfHeight = wrap ? h : max(shelfHeight, h)
        return tile
    }

    private func bounds(_ line: CTLine) throws -> CGRect {
        let ink = CTLineGetImageBounds(line, nil)
        let factor = CGFloat(scale)
        if ink.isNull || ink.isEmpty { return CGRect(x: 0, y: 0, width: 1, height: 1) }
        // Include the antialiasing fringe after aligning the baseline to the cell.
        let rect = CGRect(x: ink.minX * factor, y: (baseline - ink.maxY) * factor,
                          width: ink.width * factor, height: ink.height * factor)
            .integral.insetBy(dx: -1, dy: -1)
        guard rect.width <= CGFloat(side), rect.height <= CGFloat(side),
              abs(rect.minX) <= CGFloat(side), abs(rect.minY) <= CGFloat(side) else {
            throw VTError.host("Glyph exceeds page dimensions")
        }
        return rect
    }

    private func rasterize(_ line: CTLine, tile: GlyphTile) throws -> [UInt8] {
        var bytes = [UInt8](repeating: 0, count: tile.width * tile.height * 4)
        try bytes.withUnsafeMutableBytes { raw in
            guard let space = CGColorSpace(name: CGColorSpace.sRGB),
                  let context = CGContext(data: raw.baseAddress, width: tile.width, height: tile.height,
                    bitsPerComponent: 8, bytesPerRow: tile.width * 4, space: space,
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
                throw VTError.host("Cannot allocate glyph bitmap")
            }
            context.translateBy(x: CGFloat(-tile.dx), y: CGFloat(tile.height + tile.dy))
            context.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
            context.textPosition = CGPoint(x: 0, y: -baseline)
            context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
            CTLineDraw(line, context)
        }
        return bytes
    }

    fileprivate func uploaded() { pending.removeAll(keepingCapacity: true) }
}

final class MetalGlyphAtlas {
    let page: GlyphPage
    let texture: any MTLTexture

    init(device: any MTLDevice, font: FontSpec, scale: Int, side: Int = 1024) throws {
        let page = try GlyphPage(font: font, scale: scale, side: side)
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm,
            width: page.side, height: page.side, mipmapped: false)
        descriptor.storageMode = .private
        descriptor.usage = .shaderRead
        guard let texture = device.makeTexture(descriptor: descriptor) else {
            throw VTError.host("Cannot allocate glyph texture")
        }
        self.texture = texture
        self.page = page
    }

    /// Submit on the drawing queue before sampling. Discard the atlas if submission fails.
    func encodeUploads(into commands: any MTLCommandBuffer) throws {
        guard !page.pending.isEmpty else { return }
        let size = page.pending.reduce(0) { $0 + $1.rgba.count }
        guard let buffer = texture.device.makeBuffer(length: size, options: .storageModeShared),
              let encoder = commands.makeBlitCommandEncoder() else {
            throw VTError.host("Cannot stage glyph uploads")
        }
        var offset = 0
        for entry in page.pending {
            let tile = entry.tile
            entry.rgba.withUnsafeBytes { bytes in
                buffer.contents().advanced(by: offset).copyMemory(from: bytes.baseAddress!, byteCount: bytes.count)
            }
            encoder.copy(from: buffer, sourceOffset: offset, sourceBytesPerRow: tile.width * 4,
                         sourceBytesPerImage: 0,
                         sourceSize: MTLSize(width: tile.width, height: tile.height, depth: 1),
                         to: texture, destinationSlice: 0, destinationLevel: 0,
                         destinationOrigin: MTLOrigin(x: tile.x, y: tile.y, z: 0))
            offset += entry.rgba.count
        }
        encoder.endEncoding()
        page.uploaded()
    }
}
