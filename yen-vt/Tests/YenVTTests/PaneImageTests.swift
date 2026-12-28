import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
@testable import YenVT

/// Kitty images in the three layers of the engine's frame (renderer/generic.zig drawFrame, renderer/image.zig draw).
struct PaneImageTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen
    private let hidden = "\u{1b}[?25l", home = "\u{1b}[H"
    private let red: [UInt8] = [255, 0, 0, 255], blue: [UInt8] = [0, 0, 255, 255], clear: [UInt8] = [255, 0, 0, 128]

    /// An image of single pixels, stretched over cells by `c` and `r`.
    private func image(_ pixels: [[UInt8]], width: Int? = nil, _ keys: String) -> String {
        let w = width ?? pixels.count
        let data = Data(pixels.flatMap { $0 }).base64EncodedString()
        return "\u{1b}_Ga=T,q=2,C=1,f=32,s=\(w),v=\(pixels.count / w),\(keys);\(data)\u{1b}\\"
    }

    private func check(_ output: String, looksLike wanted: String, sourceLocation: SourceLocation = #_sourceLocation) throws {
        for f in try InkFixture.cases() {
            let picture = try Screen(f.font).readback(hidden + output)
            let reference = try Screen(f.font).readback(hidden + wanted)
            #expect(picture.rgba.elementsEqual(reference.rgba), "\(f.points) points, scale \(f.scale)",
                    sourceLocation: sourceLocation)
        }
    }

    @Test func anExplicitBackgroundMatchingTheDefaultCoversAnImageBehindCells() throws {
        try check("\u{1b}[48;2;0;0;0m \u{1b}[0m " + home + image([red], "c=2,r=1,z=-1073741825"),
                  looksLike: "\u{1b}[48;2;0;0;0m \u{1b}[48;2;255;0;0m ")
    }

    @Test func imageAboveTextCoversIt() throws {
        try check("aMgMb" + "\u{1b}[1;2H" + image([red], "c=3,r=1,z=0"), looksLike: "a\u{1b}[41;31m\u{1b}[48;2;255;0;0m   \u{1b}[0mb")
    }

    @Test func imageBelowTextCoversTheCellColor() throws {
        try check("a\u{1b}[44mMg\u{1b}[0mb" + "\u{1b}[1;2H" + image([red], "c=2,r=1,z=-1"),
                  looksLike: "a\u{1b}[48;2;255;0;0mMg\u{1b}[0mb")
    }

    // The protocol puts z below -1073741824 under cells that have a color.
    @Test func imageBelowBackgroundsShowsOnlyInDefaultCells() throws {
        try check("a\u{1b}[44mM\u{1b}[0mgb" + "\u{1b}[1;2H" + image([red], "c=2,r=1,z=-1073741825"),
                  looksLike: "a\u{1b}[44mM\u{1b}[48;2;255;0;0mg\u{1b}[0mb")
    }

    @Test func higherImagesCoverLowerOnes() throws {
        try check(image([blue], "i=1,c=2,r=1,z=5") + image([red], "i=2,c=3,r=1,z=4") + image([red], "i=3,c=1,r=1,z=5"),
                  looksLike: "\u{1b}[48;2;255;0;0m \u{1b}[48;2;0;0;255m \u{1b}[48;2;255;0;0m ")
    }

    @Test func imageStartsAtItsOffsetInTheCell() throws {
        for f in try InkFixture.cases() {
            let picture = try Screen(f.font).readback(hidden + "\u{1b}[2;3H" + image([red, red, red, red], width: 2, "X=3,Y=2,z=1"))
            for i in 0..<(picture.width * picture.height) {
                let x = i % picture.width - 2 * f.w - 3, y = i / picture.width - f.h - 2
                let wanted = (0..<2).contains(x) && (0..<2).contains(y) ? RGB(255, 0, 0) : RGB(0, 0, 0)
                try #require(picture.pixel(x: i % picture.width, y: i / picture.width) == wanted, "\(x), \(y)")
            }
        }
    }

    // The texture is sampled as light and then encoded again (shaders.metal image_fragment).
    @Test func stretchedImageMixesItsPixelsAsLight() throws {
        let f = try #require(try InkFixture.cases().last)
        let picture = try Screen(f.font).readback(hidden + image([[0, 0, 0, 255], [255, 255, 255, 255]], "c=6,r=1,z=1"))
        let width = Double(6 * f.w)
        let wrong = (0..<(6 * f.w)).filter { x in
            let light = min(1, max(0, (Double(x) + 0.5) / width * 2 - 0.5))
            guard light == 0 || light > 0.2 else { return false }
            let wanted = light == 0 ? 0 : 1.055 * pow(light, 1 / 2.4) - 0.055
            return abs(Double(picture.pixel(x: x, y: 5).r) - 255 * wanted) > 2
        }
        #expect(wrong.isEmpty, "columns \(wrong)")
    }

    @Test func translucentImageBlendsOnceAlsoInAPartialRedraw() throws {
        for f in try InkFixture.cases() {
            for blending in [PaintSettings.Blending.native, .linear] {
                for z in ["z=1", "z=-1", "z=-1073741825"] {
                    let screen = try Screen(f.font)
                    screen.core.perform { _ in screen.core.paint.blending = blending }
                    let start = hidden + "\u{1b}[1;2H" + image([clear], "c=3,r=3,\(z)")
                    let first = try screen.readback(start)
                    #expect(first.pixel(x: f.w + 2, y: f.h + 2) == RGB(blending == .native ? 128 : 188, 0, 0))
                    for change in ["\u{1b}[2;2Hg\u{1b}[44mM", "\u{1b}[0m\u{1b}[3;1Hj_g", "\u{1b}[2;2H  "] {
                        let part = try screen.readback(change)
                        try #require((screen.previous?.layout.rows.count ?? 3) < 3)
                        screen.previous = nil
                        #expect(try screen.readback("").rgba.elementsEqual(part.rgba), "\(z), \(f.points) points")
                    }
                }
            }
        }
    }

    @Test func imageThatScrolledPartlyAwayKeepsItsPlace() throws {
        for f in try InkFixture.cases() {
            let half = 2 * f.w * f.h
            let pixels = [[UInt8]](repeating: red, count: half) + [[UInt8]](repeating: blue, count: half)
            let picture = try Screen(f.font).readback(hidden + image(pixels, width: f.w, "z=1") + "\u{1b}[3;1H\n\n")
            let reference = try Screen(f.font).readback(hidden + "\u{1b}[48;2;0;0;255m \u{1b}[2;1H ")
            #expect(picture.rgba.elementsEqual(reference.rgba), "\(f.points) points, scale \(f.scale)")
        }
    }

    @Test func deletedImageLeavesTheScreen() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try Screen(f.font)
        let shown = try screen.readback(hidden + "ab" + image([red], "i=4,c=2,r=1,z=1"))
        let after = try screen.readback("\u{1b}_Ga=d,d=I,i=4,q=2\u{1b}\\")
        #expect(!shown.rgba.elementsEqual(after.rgba))
        #expect(try Screen(f.font).readback(hidden + "ab").rgba.elementsEqual(after.rgba))
    }

    // font/shaper/run.zig draws a blank for U+10EEEE. The library places the image parts.
    @Test func placeholderCellsShowOnlyTheImage() throws {
        for f in try InkFixture.cases() {
            let pixels = [[UInt8]](repeating: red, count: 2 * f.w * f.h)
            let send = image(pixels, width: 2 * f.w, "U=1,i=5,c=2,r=1")
            let cells = "\u{1b}[38;5;5m\u{10EEEE}\u{0305}\u{0305}\u{10EEEE}\u{0305}\u{030D}\u{1b}[0mb"
            let picture = try Screen(f.font).readback(hidden + send + home + cells)
            let reference = try Screen(f.font).readback(hidden + "\u{1b}[48;2;255;0;0m  \u{1b}[0mb")
            #expect(picture.rgba.elementsEqual(reference.rgba), "\(f.points) points, scale \(f.scale)")
        }
    }

    // renderer/generic.zig updateFrame ticks animations and wakes for the next picture.
    @Test func animationShowsItsNextPictureWhenItIsDue() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try Screen(f.font)
        func data(_ pixel: [UInt8]) -> String { Data(pixel).base64EncodedString() }
        screen.core.write(Array((hidden + image([red], "i=6,c=1,r=1,z=1")
            + "\u{1b}_Ga=f,i=6,f=32,s=1,v=1,z=40,q=2;\(data(blue))\u{1b}\\"
            + "\u{1b}_Ga=a,i=6,r=1,z=40,q=2\u{1b}\\\u{1b}_Ga=a,i=6,s=3,v=1,q=2\u{1b}\\").utf8))
        var seen = [RGB]()
        for _ in 0..<4 {
            let frame = try screen.pipeline.capture()
            seen.append(try screen.readback(frame).pixel(x: 1, y: 1))
            let next = try #require(frame.changes, "No wake for the next picture")
            #expect(next <= .now() + .milliseconds(41))
            while DispatchTime.now() < next { usleep(1000) }
        }
        #expect(zip(seen, seen.dropFirst()).allSatisfy { $0 != $1 }, "\(seen)")
        #expect(Set(seen) == [RGB(255, 0, 0), RGB(0, 0, 255)])
        screen.core.write(Array("\u{1b}_Ga=a,i=6,s=1,q=2\u{1b}\\".utf8))
        #expect(try screen.pipeline.capture().changes == nil)
    }

    // The engine's decoder keeps straight alpha (pkg/wuffs/src/png.zig RGBA_NONPREMUL), and drawing multiplies once.
    @Test func pngPixelsKeepTheirStraightAlpha() throws {
        let pixels: [[UInt8]] = [[200, 100, 50, 255], [200, 100, 50, 128], [200, 100, 50, 0], [0, 0, 255, 1]]
        let straight = CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue)
        let provider = try #require(CGDataProvider(data: Data(pixels.flatMap { $0 }) as CFData))
        let image = try #require(CGImage(width: 4, height: 1, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: 16,
                                         space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: straight,
                                         provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent))
        let png = NSMutableData()
        let file = try #require(CGImageDestinationCreateWithData(png, UTType.png.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(file, image, nil)
        try #require(CGImageDestinationFinalize(file))
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 6)
        defer { pane.close() }
        pane.writeOutput("\u{1b}_Ga=T,q=2,f=100,z=1;\((png as Data).base64EncodedString())\u{1b}\\")
        #expect(try pane.capture().imagePixels.values.first?.rgba == pixels.flatMap { $0 })
    }

    @Test func pngWithoutAlphaIsOpaque() throws {
        let gray = try #require(CGColorSpace(name: CGColorSpace.genericGrayGamma2_2))
        let color = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        for (space, depth, bytes) in [(gray, 8, [0, 255] as [UInt8]), (color, 24, [0, 0, 0, 255, 255, 255]),
                                      (color, 48, [0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 255, 255])] {
            let provider = try #require(CGDataProvider(data: Data(bytes) as CFData))
            let image = try #require(CGImage(width: 2, height: 1, bitsPerComponent: depth == 48 ? 16 : 8, bitsPerPixel: depth,
                                             bytesPerRow: bytes.count, space: space, bitmapInfo: [], provider: provider,
                                             decode: nil, shouldInterpolate: false, intent: .defaultIntent))
            let png = NSMutableData()
            let file = try #require(CGImageDestinationCreateWithData(png, UTType.png.identifier as CFString, 1, nil))
            CGImageDestinationAddImage(file, image, nil)
            try #require(CGImageDestinationFinalize(file))
            let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 6)
            defer { pane.close() }
            pane.writeOutput("\u{1b}_Ga=T,q=2,f=100,z=1;\((png as Data).base64EncodedString())\u{1b}\\")
            #expect(try pane.capture().imagePixels.values.first?.rgba == [0, 0, 0, 255, 255, 255, 255, 255], "\(depth) bits")
        }
    }

    @Test func bothDrawersMultiplyAlphaOnce() throws {
        let f = try #require(try InkFixture.cases().first)
        for (alpha, wanted) in [(UInt8(255), RGB(200, 100, 50)), (128, RGB(100, 50, 25)), (0, RGB(0, 0, 0))] {
            let send = hidden + image([[UInt8]](repeating: [200, 100, 50, alpha], count: 256), width: 16, "z=1")
            #expect(try Screen(f.font).readback(send).pixel(x: 4, y: 4) == wanted, "Metal, alpha \(alpha)")
            let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 6)
            defer { pane.close() }
            pane.writeOutput("\u{1b}]11;#000000\u{7}" + send)
            #expect(try pane.draw(try pane.capture()).pixel(x: 4, y: 4) == wanted, "CoreGraphics, alpha \(alpha)")
        }
    }

    // The engine frees its copy after the upload (renderer/image.zig:809).
    @Test func drawnImageKeepsOnlyItsTexture() throws {
        let font = try #require(try InkFixture.cases().first).font
        let screen = try Screen(font)
        screen.core.write(Array((hidden + image([red, clear], "c=2,r=1,z=1")).utf8))
        let frame = try screen.pipeline.capture()
        let pixels = try #require(frame.imagePixels.values.first)
        #expect(pixels.heldBytes == 8)
        let first = try screen.readback(frame)
        #expect(pixels.heldBytes == 0)

        // A pane that was hidden draws with a new presenter, and a copy of the screen needs the bytes.
        let returned = try Screen(font).readback(screen.pipeline.capture())
        #expect(returned.rgba.elementsEqual(first.rgba))
        #expect(pixels.rgba == red + clear && pixels.heldBytes == 0)
        #expect(screen.pipeline.imagePixelCopies == 1)
    }
}
