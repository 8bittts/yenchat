// Kitty images: decoded by the library (PNG through the decoder installed in
// VTLibrary.bootstrap), placed through the render state, cached by generation.
import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
@testable import YenVT

private let esc = "\u{1b}"

private func rgbaSquare(_ c: RGB, side: Int) -> [UInt8] {
    (0..<(side * side)).flatMap { _ in [c.r, c.g, c.b, 255] }
}

private func png(_ c: RGB, side: Int) throws -> Data {
    let bytes = rgbaSquare(c, side: side)
    let provider = try #require(CGDataProvider(data: Data(bytes) as CFData))
    let image = try #require(CGImage(width: side, height: side, bitsPerComponent: 8, bitsPerPixel: 32,
                                     bytesPerRow: side * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                     bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                                     provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent))
    let out = NSMutableData()
    let dest = try #require(CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(dest, image, nil)
    #expect(CGImageDestinationFinalize(dest))
    return out as Data
}

@Suite("Images")
struct ImageTests {
    @Test func rawRGBAImageIsPlacedAndDrawn() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 6)
        defer { pane.close() }
        let red = RGB(255, 0, 0)
        let payload = Data(rgbaSquare(red, side: 16)).base64EncodedString()
        pane.writeOutput("\(esc)_Ga=T,f=32,s=16,v=16,i=7;\(payload)\(esc)\\")
        let frame = try pane.capture()
        #expect(frame.images.count == 1)
        #expect(frame.images.first?.imageID == 7)
        let bitmap = try pane.draw(frame)
        #expect(bitmap.pixel(x: 4, y: 4) == red)
        try saveEvidence(bitmap, "kitty-rgba.png")
        // The same generation is not copied again.
        let again = try pane.capture()
        #expect(again.images.first?.generation == frame.images.first?.generation)
    }

    @Test func pngImageUsesTheInstalledDecoder() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 6)
        defer { pane.close() }
        let blue = RGB(0, 0, 255)
        let payload = try png(blue, side: 16).base64EncodedString()
        pane.writeOutput("\(esc)_Ga=T,f=100,i=8;\(payload)\(esc)\\")
        let frame = try pane.capture()
        #expect(frame.images.count == 1)
        let bitmap = try pane.draw(frame)
        #expect(bitmap.pixel(x: 4, y: 4) == blue)
    }

    // The file medium is on when the host gives a temporary folder, as the
    // reference enables every medium; off otherwise (the library default).
    @Test func fileMediumFollowsConfiguration() throws {
        let file = Fixture.scratch.appendingPathComponent("image.rgba")
        try Data(rgbaSquare(RGB(0, 255, 0), side: 8)).write(to: file)
        let path = Data(file.path.utf8).base64EncodedString()
        let on = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 6, kittyTemp: Fixture.scratch.path)
        defer { on.close() }
        on.writeOutput("\(esc)_Ga=T,t=f,f=32,s=8,v=8,i=9;\(path)\(esc)\\")
        #expect(try on.capture().images.count == 1)
        let off = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 6)
        defer { off.close() }
        off.writeOutput("\(esc)_Ga=T,t=f,f=32,s=8,v=8,i=9;\(path)\(esc)\\")
        #expect(try off.capture().images.isEmpty)
    }
}
