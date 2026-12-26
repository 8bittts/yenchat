// The prototype draws one CTLine per cell. Keep the renderer replaceable.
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
    var features: PaneFontFeatures?
    private var face: Data?

    init?(face: Data, size: CGFloat) {
        guard let provider = CGDataProvider(data: face as CFData), CGFont(provider) != nil else { return nil }
        self.init(name: "", size: size)
        self.face = face
    }

    public var name: String
    public var size: CGFloat

    public init(name: String, size: CGFloat) {
        self.name = name
        self.size = size
    }

    /// The system monospaced font, with no user font read.
    public static let systemMonospaced = FontSpec(name: "", size: 13)

    func font(bold: Bool, italic: Bool) -> CTFont {
        var base: CTFont
        if let face, let provider = CGDataProvider(data: face as CFData), let graphics = CGFont(provider) {
            base = CTFontCreateWithGraphicsFont(graphics, size, nil, nil)
        } else {
            base = name.isEmpty
                ? CTFontCreateUIFontForLanguage(.userFixedPitch, size, nil) ?? CTFontCreateWithName("Menlo" as CFString, size, nil)
                : CTFontCreateWithName(name as CFString, size, nil)
        }
        base = Self.styled(base, size: size, bold: bold, italic: italic)
        return features?.applying(to: base) ?? base
    }

    static func styled(_ base: CTFont, size: CGFloat, bold: Bool, italic: Bool) -> CTFont {
        var traits = CTFontSymbolicTraits()
        if bold { traits.insert(.traitBold) }
        if italic { traits.insert(.traitItalic) }
        if !traits.isEmpty, let styled = CTFontCreateCopyWithSymbolicTraits(base, size, nil, traits, traits) {
            return styled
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

/// A physical frame and its font are already in backing pixels.
enum GlyphRaster: Equatable {
    case points(FontSpec, scale: Int)
    case physical(PhysicalFont)

    var scale: Int {
        switch self {
        case .points(_, let scale): scale
        case .physical: 1
        }
    }

    func validate(_ frame: FrameModel) throws {
        if case .physical(let face) = self,
           frame.cellWidth != face.width || frame.cellHeight != face.height {
            throw VTError.host("Physical frame and font metrics differ")
        }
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
