import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers
@testable import YenVT

extension Pane {
    func draw(_ frame: FrameModel, scale: CGFloat = 1) throws -> Bitmap {
        let drawer = CoreGraphicsDrawer(font: currentFont)
        return try render(frame, images: frame.imagePixels, drawer: drawer, scale: scale)
    }
}

/// Keep a single cache across frames in tests that exercise reuse and font changes.
final class ReferenceRenderer {
    private let pane: Pane
    private let fixed: Bool
    private var current: CoreGraphicsDrawer

    init(_ pane: Pane, drawer: CoreGraphicsDrawer? = nil) {
        self.pane = pane
        fixed = drawer != nil
        current = drawer ?? CoreGraphicsDrawer(font: pane.currentFont)
    }

    enum Failure: Error { case customDrawer }

    func applyFontFeatures(_ setting: FontFeatureSetting) throws {
        if fixed, try PaneFontFeatures(setting) != nil { throw Failure.customDrawer }
        try pane.applyFontFeatures(setting)
    }

    var drawer: CoreGraphicsDrawer {
        if fixed { return current }
        let font = pane.currentFont
        if current.font != font { current = CoreGraphicsDrawer(font: font) }
        return current
    }

    func draw(_ frame: FrameModel) throws -> Bitmap {
        try render(frame, images: frame.imagePixels, drawer: drawer, scale: 1)
    }
}

/// An offscreen RGBA bitmap a frame is drawn into: no window, no screen.
struct Bitmap: Sendable {
    let width: Int
    let height: Int
    let rgba: [UInt8]

    /// The color of one pixel, top-left origin.
    func pixel(x: Int, y: Int) -> RGB {
        let i = (y * width + x) * 4
        return RGB(rgba[i], rgba[i + 1], rgba[i + 2])
    }

    func image() -> CGImage? {
        guard let provider = CGDataProvider(data: Data(rgba) as CFData) else { return nil }
        return CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
                       space: CGColorSpace(name: CGColorSpace.sRGB)!,
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                       provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    }

    func writePNG(to url: URL) throws {
        guard let image = image(),
              let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
            throw VTError.host("cannot create a PNG at \(url.lastPathComponent)")
        }
        CGImageDestinationAddImage(dest, image, nil)
        guard CGImageDestinationFinalize(dest) else { throw VTError.host("PNG write failed") }
    }
}

func render(_ frame: FrameModel, images: [UInt64: ImagePixels], drawer: CoreGraphicsDrawer, scale: CGFloat) throws -> Bitmap {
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
