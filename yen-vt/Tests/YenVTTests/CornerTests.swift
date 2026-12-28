import Testing
@testable import YenVT

struct CornerTests {
    @Test func cornerOverhangSurvivesAtlasCrop() throws {
        let cases = try InkFixture.cases().filter { $0.w == 8 || $0.w == 10 }
        try #require(cases.count == 2)
        for f in cases {
            let page = try f.page()
            for text in ["╮", "╯"] {
                let tile = try page.tile(text, flags: 0)
                let upload = try #require(page.pending.first { $0.tile == tile })
                #expect(tile.dx == -1 && !tile.intrinsicColor)
                #expect(stride(from: 0, to: upload.pixels.count, by: tile.width).contains { upload.pixels[$0] == 127 })
            }
        }
    }

    // sprite/draw/box.zig:694 has no size limit. A 50 point font on a 2x display passes 128 pixels.
    @Test func largeCellsKeepRoundedCorners() throws {
        let w = 70, h = 150, light = 9, pitch = w + 2 * (w / 4)
        for code in UInt32(0x256D)...0x2570 {
            let mask = try #require(Sprite.mask(code, width: w, height: h, light: light))
            let below = code <= 0x256E, right = code == 0x256D || code == 0x2570
            let row = (below ? h - 1 : 0) + h / 4, column = (right ? w - 1 : 0) + w / 4
            let level = (0..<w).filter { mask[row * pitch + $0 + w / 4] == 255 }
            let upright = (0..<h).filter { mask[($0 + h / 4) * pitch + column] == 255 }
            #expect(level == Array(30..<39) && upright == Array(70..<79))
        }
    }
}
