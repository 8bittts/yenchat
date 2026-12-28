import CoreGraphics
import Foundation
import Testing
@testable import YenVT

/// `alpha-blending` and `window-colorspace` (renderer/shaders/shaders.metal cell_text_fragment and load_color).
struct ColorBlendingTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen
    private let hidden = "\u{1b}[?25l"

    private func screen(_ f: InkFixture, _ change: (inout PaintSettings) -> Void) throws -> Screen {
        let screen = try Screen(f.font)
        screen.core.perform { _ in change(&screen.core.paint) }
        return screen
    }

    /// The sRGB transfer function of IEC 61966-2-1, which Display P3 shares.
    private func encoded(_ v: Double) -> Double { v <= 0.0031308 ? v * 12.92 : 1.055 * pow(v, 1 / 2.4) - 0.055 }
    private func decoded(_ v: Double) -> Double { v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }

    @Test func linearBlendingMixesLight() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try screen(f) { $0.blending = .linear }
        let image = try screen.readback(hidden + "\u{1b}[2;4m \u{1b}[38;2;255;0;0;48;2;0;255;0m ")
        // 128 of 255 of the light.
        #expect(image.pixel(x: 1, y: f.underline) == RGB(188, 188, 188))
        #expect(image.pixel(x: f.w + 1, y: f.underline) == RGB(188, 187, 0))
        #expect(image.pixel(x: f.w + 1, y: 0) == RGB(0, 255, 0))
    }

    @Test func linearTextWeighsItsCoverageAsLight() throws {
        for f in try InkFixture.cases() {
            let text = hidden + "a g M \u{1b}[4:3m \u{1b}[24m "
            // Each pixel gets ink once. White on black, so each byte of the native picture is the coverage.
            let native = try Screen(f.font).readback(text)
            let linear = try screen(f) { $0.blending = .linear }.readback(text)
            let wrong = zip(native.rgba, linear.rgba).filter { abs(encoded(Double($0) / 255) * 255 - Double($1)) > 1 }
            #expect(wrong.isEmpty, "\(f.points) points, scale \(f.scale): \(wrong.count)")
        }
    }

    // The correction gives gray text the weight it has in a gamma-encoded blend.
    @Test func correctedLinearTextLooksLikeNativeText() throws {
        for f in try InkFixture.cases() {
            for colors in ["", "\u{1b}[38;2;0;0;0;48;2;255;255;255m", "\u{1b}[38;2;230;230;230;48;2;100;100;100m"] {
                let text = hidden + colors + "\u{1b}[2J\u{1b}[Ha g M \u{1b}[4:3m \u{1b}[24m "
                let native = try Screen(f.font).readback(text)
                let corrected = try screen(f) { $0.blending = .corrected }.readback(text)
                let wrong = zip(native.rgba, corrected.rgba).filter { abs(Int($0) - Int($1)) > 1 }
                #expect(wrong.isEmpty, "\(f.points) points, scale \(f.scale): \(wrong.count)")
            }
        }
    }

    @Test func translucentBackgroundIsPremultipliedAsLight() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try screen(f) { $0.blending = .linear; $0.backgroundOpacity = 0.5 }
        let image = try screen.readback("\u{1b}]11;#c86432\u{7}" + hidden)
        for (channel, value) in [200.0, 100, 50].enumerated() {
            #expect(abs(encoded(decoded(value / 255) * 128 / 255) * 255 - Double(image.rgba[channel])) <= 1)
        }
        #expect(image.rgba[3] == 128)
    }

    // The atlas holds sRGB, and the layer reads the picture as Display P3.
    @Test func colorGlyphsKeepTheirLookInDisplayP3() throws {
        let f = try #require(try InkFixture.cases().last)
        let plain = try Screen(f.font).readback(hidden + "\u{1F7E5}")
        let place = (x: f.w, y: f.h / 2)
        let color = plain.pixel(x: place.x, y: place.y)
        try #require(Int(color.r) > Int(color.g) + 100)
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let wide = try #require(CGColorSpace(name: CGColorSpace.displayP3))
        let source = try #require(CGColor(colorSpace: space, components: [color.r, color.g, color.b, 255].map { CGFloat($0) / 255 }))
        let wanted = try #require(source.converted(to: wide, intent: .relativeColorimetric, options: nil)?.components)
        for blending in [PaintSettings.Blending.native, .linear] {
            let image = try screen(f) { $0.displayP3 = true; $0.blending = blending }.readback(hidden + "\u{1F7E5}")
            for channel in 0..<3 {
                let value = Double(image.rgba[4 * (place.y * image.width + place.x) + channel])
                #expect(abs(wanted[channel] * 255 - value) <= 1.5, "channel \(channel)")
            }
        }
    }

    @Test func configuredColorsAreDisplayP3Values() throws {
        let f = try #require(try InkFixture.cases().first)
        let text = hidden + "\u{1b}[38;2;250;10;20mM\u{1b}[48;2;0;200;0m "
        let plain = try Screen(f.font).readback(text)
        #expect(try screen(f) { $0.displayP3 = true }.readback(text).rgba.elementsEqual(plain.rgba))
    }

    // Red on black: 5.0 to 1 in sRGB and 5.25 to 1 in Display P3, with the weights of the shader.
    @Test func contrastMeasuresTheConfiguredColorSpace() throws {
        let f = try #require(try InkFixture.cases().first)
        for wide in [false, true] {
            let screen = try screen(f) { $0.displayP3 = wide; $0.minimumContrast = 5.1 }
            let image = try screen.readback(hidden + "\u{1b}[4;38;2;255;0;0m ")
            #expect(image.pixel(x: 1, y: f.underline) == (wide ? RGB(255, 0, 0) : RGB(255, 255, 255)))
        }
    }
}
