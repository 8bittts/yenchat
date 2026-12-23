// Kitty images: decoded by the library (PNG through the decoder installed in
// VTLibrary.bootstrap), placed through the render state, cached by generation.
import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
import YenVTTestSupport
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

    // The reference turns on every Kitty medium with its temporary folder
    // (src/termio/Termio.zig, `.allWithTempDir(global.tmpDirPath())`); the
    // pane does the same when the host gives a temporary folder. A t=t file
    // must sit in that folder and carry "tty-graphics-protocol" in its name,
    // and the terminal deletes it once loaded.
    @Test func temporaryFileMediumFollowsConfiguration() throws {
        let dir = Fixture.scratch.appendingPathComponent("kitty-temp").resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        func plant(_ name: String) throws -> URL {
            let file = dir.appendingPathComponent("tty-graphics-protocol-\(name).rgba")
            try Data(rgbaSquare(RGB(255, 0, 255), side: 8)).write(to: file)
            return file
        }
        func load(_ pane: Pane, _ file: URL) {
            let path = Data(file.path.utf8).base64EncodedString()
            pane.writeOutput("\(esc)_Ga=T,t=t,f=32,s=8,v=8,i=10;\(path)\(esc)\\")
        }
        let onFile = try plant("on")
        let on = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 6, kittyTemp: dir.path)
        defer { on.close() }
        load(on, onFile)
        let frame = try on.capture()
        #expect(frame.images.count == 1)
        #expect(try on.draw(frame).pixel(x: 2, y: 2) == RGB(255, 0, 255))
        #expect(!FileManager.default.fileExists(atPath: onFile.path))
        let offFile = try plant("off")
        let off = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 6)
        defer { off.close() }
        load(off, offFile)
        #expect(try off.capture().images.isEmpty)
        #expect(FileManager.default.fileExists(atPath: offFile.path))
    }

    // t=s: the client names a POSIX shared memory object; the terminal maps
    // it, reads the pixels and unlinks it. Off, the object is left alone.
    @Test func sharedMemoryMediumFollowsConfiguration() throws {
        let pixels = rgbaSquare(RGB(0, 255, 255), side: 8)
        func plant(_ tag: String) throws -> String {
            let name = "/yenvt-\(getpid())-\(tag)"
            _ = yen_vt_test_shm_unlink(name)
            let rc = pixels.withUnsafeBytes { yen_vt_test_shm_create(name, $0.baseAddress, $0.count) }
            try #require(rc == 0, "shared memory creation failed: \(rc)")
            #expect(yen_vt_test_shm_exists(name) == 1)
            return name
        }
        func load(_ pane: Pane, _ name: String) {
            let encoded = Data(name.utf8).base64EncodedString()
            pane.writeOutput("\(esc)_Ga=T,t=s,f=32,s=8,v=8,i=11;\(encoded)\(esc)\\")
        }
        let onName = try plant("on")
        defer { _ = yen_vt_test_shm_unlink(onName) }
        let on = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 6,
                                  kittyTemp: Fixture.scratch.path)
        defer { on.close() }
        load(on, onName)
        let frame = try on.capture()
        #expect(frame.images.count == 1)
        #expect(try on.draw(frame).pixel(x: 2, y: 2) == RGB(0, 255, 255))
        #expect(yen_vt_test_shm_exists(onName) == 0)
        let offName = try plant("off")
        defer { _ = yen_vt_test_shm_unlink(offName) }
        let off = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 6)
        defer { off.close() }
        load(off, offName)
        #expect(try off.capture().images.isEmpty)
        #expect(yen_vt_test_shm_exists(offName) == 1)
    }
}
