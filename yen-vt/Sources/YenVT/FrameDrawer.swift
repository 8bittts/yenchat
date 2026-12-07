// The drawing step, behind a protocol so a later slice can replace it (a
// Metal renderer, a glyph atlas) without touching the terminal, effects,
// input or render-state layers. The one drawer here is CoreGraphics plus
// CoreText, one CTLine per cell: correct for one pane, and slow and
// incomplete by design. Its limits against the reference are recorded in
// _docs/16-rebuild.md, "Direct VT pane".
import CoreGraphics
import CoreText
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Decoded RGBA pixels of one image generation, top-left origin.
public struct ImagePixels: Sendable {
    public let width: Int
    public let height: Int
    public let rgba: [UInt8]
}

public protocol FrameDrawing: Sendable {
    /// Draw `frame` into `context`, whose origin is the bottom-left corner of
    /// a bitmap `frame.cols * cellWidth` by `frame.rows * cellHeight` points
    /// at `scale`.
    func draw(_ frame: FrameModel, images: [UInt64: ImagePixels], into context: CGContext, scale: CGFloat)
}

public struct FontSpec: Sendable, Equatable {
    public var name: String
    public var size: CGFloat

    public init(name: String, size: CGFloat) {
        self.name = name
        self.size = size
    }

    /// The system monospaced font, with no user font read.
    public static let systemMonospaced = FontSpec(name: "", size: 13)

    func font(bold: Bool, italic: Bool) -> CTFont {
        var base: CTFont = name.isEmpty
            ? CTFontCreateUIFontForLanguage(.userFixedPitch, size, nil) ?? CTFontCreateWithName("Menlo" as CFString, size, nil)
            : CTFontCreateWithName(name as CFString, size, nil)
        var traits = CTFontSymbolicTraits()
        if bold { traits.insert(.traitBold) }
        if italic { traits.insert(.traitItalic) }
        if !traits.isEmpty, let styled = CTFontCreateCopyWithSymbolicTraits(base, size, nil, traits, traits) {
            base = styled
        }
        return base
    }

    /// Cell size in points: the advance of "M" and the line height.
    public func cellSize() -> (width: Int, height: Int) {
        let f = font(bold: false, italic: false)
        var glyph = CGGlyph()
        var m: UniChar = 0x4D
        _ = CTFontGetGlyphsForCharacters(f, &m, &glyph, 1)
        var advance = CGSize.zero
        _ = CTFontGetAdvancesForGlyphs(f, .horizontal, &glyph, &advance, 1)
        let height = CTFontGetAscent(f) + CTFontGetDescent(f) + CTFontGetLeading(f)
        return (Int(advance.width.rounded(.up)), Int(height.rounded(.up)))
    }
}

/// What the drawer shaped and uploaded, counted for the tests.
struct DrawStats: Sendable, Equatable {
    var shapedRows = 0
    var reusedRows = 0
    var texturesMade = 0
}

final class DrawCaches: @unchecked Sendable {
    private let lock = NSLock()
    private var _stats = DrawStats()
    var stats: DrawStats { lock.lock(); defer { lock.unlock() }; return _stats }
    func count(_ edit: (inout DrawStats) -> Void) { lock.lock(); edit(&_stats); lock.unlock() }
}

public struct CoreGraphicsDrawer: FrameDrawing {
    public let font: FontSpec
    let caches = DrawCaches()
    let caching: Bool

    public init(font: FontSpec) {
        self.init(font: font, caching: true)
    }

    init(font: FontSpec, caching: Bool) {
        self.font = font
        self.caching = caching
    }

    public func draw(_ frame: FrameModel, images: [UInt64: ImagePixels], into ctx: CGContext, scale: CGFloat) {
        let cw = CGFloat(frame.cellWidth)
        let ch = CGFloat(frame.cellHeight)
        let height = CGFloat(frame.rows) * ch
        ctx.saveGState()
        ctx.scaleBy(x: scale, y: scale)
        fill(ctx, frame.background, CGRect(x: 0, y: 0, width: CGFloat(frame.cols) * cw, height: height))
        let regular = font.font(bold: false, italic: false)
        let descent = CTFontGetDescent(regular)
        caches.count { $0.shapedRows += frame.lines.count }
        for (y, line) in frame.lines.enumerated() {
            let top = height - CGFloat(y + 1) * ch
            for (x, cell) in line.cells.enumerated() where cell.wide != 2 {
                let span: CGFloat = cell.wide == 1 ? 2 : 1
                let rect = CGRect(x: CGFloat(x) * cw, y: top, width: cw * span, height: ch)
                let inverse = cell.flags & 0x10 != 0
                let selected = line.selection.map { $0.contains(x) } ?? false
                var fg = cell.foreground ?? frame.foreground
                var bg = cell.background ?? frame.background
                if inverse != selected { swap(&fg, &bg) }
                if bg != frame.background { fill(ctx, bg, rect) }
                guard !cell.text.isEmpty, cell.flags & 0x20 == 0 else { continue }
                drawText(ctx, cell, fg: fg, at: CGPoint(x: rect.minX, y: top + descent))
            }
        }
        drawImages(ctx, frame, images, height: height)
        drawCursor(ctx, frame, height: height)
        ctx.restoreGState()
    }

    private func drawText(_ ctx: CGContext, _ cell: CellModel, fg: RGB, at point: CGPoint) {
        let f = font.font(bold: cell.flags & 0x1 != 0, italic: cell.flags & 0x2 != 0)
        let alpha: CGFloat = cell.flags & 0x4 != 0 ? 0.5 : 1
        let attrs: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): f,
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): cg(fg, alpha: alpha),
        ]
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: cell.text, attributes: attrs))
        ctx.textPosition = point
        CTLineDraw(line, ctx)
    }

    private func drawImages(_ ctx: CGContext, _ frame: FrameModel, _ images: [UInt64: ImagePixels], height: CGFloat) {
        for p in frame.images {
            guard let px = images[p.generation], let image = cgImage(px) else { continue }
            caches.count { $0.texturesMade += 1 }
            let src = CGRect(x: Int(p.sourceX), y: Int(p.sourceY),
                             width: Int(p.sourceWidth == 0 ? UInt32(px.width) : p.sourceWidth),
                             height: Int(p.sourceHeight == 0 ? UInt32(px.height) : p.sourceHeight))
            guard let cropped = image.cropping(to: src) else { continue }
            let x = CGFloat(p.column) * CGFloat(frame.cellWidth)
            let top = CGFloat(p.row) * CGFloat(frame.cellHeight)
            let w = CGFloat(p.pixelWidth)
            let h = CGFloat(p.pixelHeight)
            ctx.draw(cropped, in: CGRect(x: x, y: height - top - h, width: w, height: h))
        }
    }

    private func drawCursor(_ ctx: CGContext, _ frame: FrameModel, height: CGFloat) {
        guard let c = frame.cursor, c.visible, c.y < frame.rows else { return }
        let rect = CGRect(x: CGFloat(c.x) * CGFloat(frame.cellWidth),
                          y: height - CGFloat(c.y + 1) * CGFloat(frame.cellHeight),
                          width: CGFloat(frame.cellWidth), height: CGFloat(frame.cellHeight))
        ctx.setStrokeColor(cg(frame.cursorColor ?? frame.foreground, alpha: 1))
        ctx.setLineWidth(1)
        ctx.stroke(rect.insetBy(dx: 0.5, dy: 0.5))
    }

    private func fill(_ ctx: CGContext, _ color: RGB, _ rect: CGRect) {
        ctx.setFillColor(cg(color, alpha: 1))
        ctx.fill(rect)
    }

    private func cg(_ c: RGB, alpha: CGFloat) -> CGColor {
        CGColor(srgbRed: CGFloat(c.r) / 255, green: CGFloat(c.g) / 255, blue: CGFloat(c.b) / 255, alpha: alpha)
    }

    private func cgImage(_ px: ImagePixels) -> CGImage? {
        guard let provider = CGDataProvider(data: Data(px.rgba) as CFData) else { return nil }
        return CGImage(width: px.width, height: px.height, bitsPerComponent: 8, bitsPerPixel: 32,
                       bytesPerRow: px.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                       provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    }
}

/// An offscreen RGBA bitmap a frame is drawn into: no window, no screen.
public struct Bitmap: Sendable {
    public let width: Int
    public let height: Int
    public let rgba: [UInt8]

    /// The color of one pixel, top-left origin.
    public func pixel(x: Int, y: Int) -> RGB {
        let i = (y * width + x) * 4
        return RGB(rgba[i], rgba[i + 1], rgba[i + 2])
    }

    public func image() -> CGImage? {
        guard let provider = CGDataProvider(data: Data(rgba) as CFData) else { return nil }
        return CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
                       space: CGColorSpace(name: CGColorSpace.sRGB)!,
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                       provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    }

    public func writePNG(to url: URL) throws {
        guard let image = image(),
              let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
            throw VTError.host("cannot create a PNG at \(url.lastPathComponent)")
        }
        CGImageDestinationAddImage(dest, image, nil)
        guard CGImageDestinationFinalize(dest) else { throw VTError.host("PNG write failed") }
    }
}

func render(_ frame: FrameModel, images: [UInt64: ImagePixels], drawer: FrameDrawing, scale: CGFloat) throws -> Bitmap {
    let width = Int(CGFloat(frame.cols * frame.cellWidth) * scale)
    let height = Int(CGFloat(frame.rows * frame.cellHeight) * scale)
    guard width > 0, height > 0 else { throw VTError.host("empty frame") }
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    try pixels.withUnsafeMutableBytes { raw in
        guard let ctx = CGContext(data: raw.baseAddress, width: width, height: height, bitsPerComponent: 8,
                                  bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
            throw VTError.host("cannot create a bitmap context")
        }
        drawer.draw(frame, images: images, into: ctx, scale: scale)
    }
    return Bitmap(width: width, height: height, rgba: pixels)
}
