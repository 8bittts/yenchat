import CoreText
import Foundation
import Testing
@testable import YenVT

struct PhysicalFontTests {
    private func fixture() throws -> Data {
        let path = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        return try Data(contentsOf: URL(fileURLWithPath: path).appendingPathComponent("JetBrainsMono-Regular.ttf"))
    }

    @Test func gridAtPhysicalSize() throws {
        let bytes = try fixture()
        // JetBrains Mono 2.304, 1000 units/em. hmtx 600, typo 1020/-300/0, post -155/50, strike 320/50.
        for (pt, scale, width, height, bottom, underline, strike) in [
            (13, 1, 8, 17, 4, 15, 9), (13, 2, 16, 34, 8, 30, 18),
            (16, 1, 10, 21, 5, 18, 11), (16, 2, 19, 42, 10, 37, 22),
            (11, 1, 7, 15, 3, 14, 8), (11, 2, 13, 29, 7, 25, 15)
        ] {
            let f = try PhysicalFont(data: bytes, points: CGFloat(pt), scale: scale)
            let measured = [f.width, f.height, f.baseline, f.topBaseline]
            #expect(measured == [width, height, bottom, height - bottom])
            #expect(abs(f.inset - (CGFloat(width) - CGFloat(pt * scale) * 0.6) / 2) < 0.001)
            #expect(abs(f.faceHeight - CGFloat(pt * scale) * 1.32) < 0.001)
            #expect(abs(f.faceY - (CGFloat(bottom) - CGFloat(pt * scale) * 0.3)) < 0.001)
            #expect(f.underline == underline..<(underline + scale))
            #expect(f.strike == strike..<(strike + scale))
            #expect(CTFontGetSize(f.font) == CGFloat(pt * scale))
            #expect(abs(f.advance - CGFloat(pt * scale) * 0.6) < 0.001)
        }
    }

    @Test func shapingUsesFeatureOrderFromUnregisteredData() throws {
        let bytes = try fixture()
        for scale in [1, 2] {
            for (value, enabled) in [("", true), ("+calt,-calt", false), ("-calt,+calt", true)] {
                var features = FontFeatureSetting()
                features.assign(value)
                let f = try PhysicalFont(data: bytes, points: 16, scale: scale, features: features)
                #expect(CTFontCopyPostScriptName(f.font) as String == "JetBrainsMono-Regular")
                #expect(CTFontCopyAttribute(f.font, kCTFontURLAttribute) == nil)
                let ids = GlyphRun.shape("->", font: f.font)
                #expect(ids == (enabled ? [1742, 881] : []))
                #expect(f.width == (scale == 1 ? 10 : 19))
            }
        }
    }

    @Test func physicalFaceRejectsInvalidBytesAndSizes() throws {
        let bytes = try fixture()
        for bad in [Data(), Data("broken".utf8), Data(bytes.prefix(12))] {
            #expect(throws: VTError.self) { try PhysicalFont(data: bad, points: 13, scale: 1) }
        }
        for size in [CGFloat.zero, -1, .infinity, .nan, 513] {
            #expect(throws: VTError.self) { try PhysicalFont(data: bytes, points: size, scale: 1) }
        }
        for scale in [-1, 0, 3] {
            #expect(throws: VTError.self) { try PhysicalFont(data: bytes, points: 13, scale: scale) }
        }
        var invalid = FontFeatureSetting()
        invalid.assign("-calt,éé")
        #expect(throws: FontFeatureError.invalidTag(index: 1)) {
            try PhysicalFont(data: bytes, points: 13, scale: 1, features: invalid)
        }
        var overflow = FontFeatureSetting()
        overflow.assign("cv01=4294967295")
        #expect(throws: FontFeatureError.valueOutOfRange(index: 0, value: .max)) {
            try PhysicalFont(data: bytes, points: 13, scale: 1, features: overflow)
        }
    }
}
