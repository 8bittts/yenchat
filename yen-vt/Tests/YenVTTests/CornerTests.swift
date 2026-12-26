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
}
