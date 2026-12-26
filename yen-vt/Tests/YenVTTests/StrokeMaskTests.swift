import Foundation
import Testing
@testable import YenVT

struct StrokeMaskTests {
    @Test func mixedJunctionMasksMatchPinnedSprites() throws {
        // UnicodeData arm assignments, grouped by direction independently of the renderer.
        let glyphs = (0x250C...0x254B).map { Character(Unicode.Scalar($0)!) }
        try #require(Set(glyphs).count == 64)
        for f in try InkFixture.cases() {
            let w = f.w, h = f.h
            let (x, y, xx, yy) = try bands(w, h)
            let page = try f.page()
            for glyph in glyphs {
                let u = "┖┗┚┛┞┠┡┣┦┨┩┫┸┹┺┻╀╂╃╄╇╉╊╋".contains(glyph) ? xx :
                    ("└┕┘┙├┝┟┢┤┥┧┪┴┵┶┷┼┽┾┿╁╅╆╈".contains(glyph) ? x : 0..<0)
                let r = "┍┏┕┗┝┡┢┣┮┯┲┳┶┷┺┻┾┿╄╆╇╈╊╋".contains(glyph) ? yy :
                    ("┌┎└┖├┞┟┠┬┭┰┱┴┵┸┹┼┽╀╁╂╃╅╉".contains(glyph) ? y : 0..<0)
                let d = "┎┏┒┓┟┠┢┣┧┨┪┫┰┱┲┳╁╂╅╆╈╉╊╋".contains(glyph) ? xx :
                    ("┌┍┐┑├┝┞┡┤┥┦┩┬┭┮┯┼┽┾┿╀╃╄╇".contains(glyph) ? x : 0..<0)
                let l = "┑┓┙┛┥┩┪┫┭┯┱┳┵┷┹┻┽┿╃╅╇╈╉╋".contains(glyph) ? yy :
                    ("┐┒┘┚┤┦┧┨┬┮┰┲┴┶┸┺┼┾╀╁╂╄╆╊".contains(glyph) ? y : 0..<0)
                // A single heavy arm ends at the near edge of a light through stroke.
                let cross = [u, r, d, l].allSatisfy { !$0.isEmpty }
                let xs = cross && l == y && r == y && u != d ? x : (u.count > d.count ? u : d)
                let ys = cross && u == x && d == x && l != r ? y : (l.count > r.count ? l : r)
                var expected = [UInt8](repeating: 0, count: w * h)
                for k in expected.indices {
                    let col = k % w, row = k / w
                    let ink = (xs.contains(col) && ys.contains(row))
                        || (row < ys.lowerBound && u.contains(col))
                        || (row >= ys.upperBound && d.contains(col))
                        || (col < xs.lowerBound && l.contains(row))
                        || (col >= xs.upperBound && r.contains(row))
                    if ink { expected[k] = 255 }
                }
                try checkMask(page, glyph, w, h, expected)
            }
        }
    }

    @Test func halfAndMixedStraightsMatchPinnedBands() throws {
        let glyphs = "╴╵╶╷╸╹╺╻╼╽╾╿"
        for f in try InkFixture.cases() {
            let w = f.w, h = f.h
            let (x, y, heavyX, heavyY) = try bands(w, h)
            let page = try f.page()
            for glyph in glyphs {
                let across = "╴╶╸╺╼╾".contains(glyph)
                let center = across ? x : y
                let thin = across ? y : x, thick = across ? heavyY : heavyX
                let leading = "╴╵╼╽".contains(glyph) ? thin : ("╸╹╾╿".contains(glyph) ? thick : 0..<0)
                let trailing = "╶╷╾╿".contains(glyph) ? thin : ("╺╻╼╽".contains(glyph) ? thick : 0..<0)
                // Each end includes the entire light center band, even on a heavy half.
                let expected: [UInt8] = (0..<(w * h)).map { k in
                    let along = across ? k % w : k / w, offset = across ? k / w : k % w
                    let ink = (along < center.upperBound && leading.contains(offset))
                        || (along >= center.lowerBound && trailing.contains(offset))
                    return ink ? 255 : 0
                }
                try checkMask(page, glyph, w, h, expected)
            }
        }
    }

    @Test func physicalDashMasks() throws {
        for f in try InkFixture.cases() {
            // Axis masks in order: triple, quadruple, double light, double heavy.
            let horizontal, vertical: [String]
            switch (f.w, f.h) {
            case (8, 17):
                horizontal = ["##.##.#.", "#.#.#.#.", "###.###.", ".##..##."]
                vertical = ["####..####..###..", "###..##..##..##..", "#######..######.."]
            case (16, 34):
                horizontal = [".####..###..###.", ".##..##..##..##.", ".######..######.", "..####....####.."]
                vertical = ["########....#######....#######....", "#####....#####....####....####....",
                            "#############....#############...."]
            case (10, 21):
                horizontal = ["###.##.##.", "##.##.#.#.", "####.####.", ".###..###."]
                vertical = ["####...####...####...", "####..###..###..###..", "#########..########.."]
            case (19, 42):
                horizontal = [".####...###...###..", ".###..###..###..##.", ".########..#######.", "..######....#####.."]
                vertical = ["##########....##########....##########....", "#######....#######....######....######....",
                            "#################....#################...."]
            default: throw VTError.host("Missing dashed fixture")
            }
            let page = try f.page()
            for glyph in "┄┅┆┇┈┉┊┋╌╍╎╏" {
                let across = "┄┅┈┉╌╍".contains(glyph)
                let index = "┄┅┆┇".contains(glyph) ? 0 : ("┈┉┊┋".contains(glyph) ? 1 : 2)
                let pattern = across ? horizontal[glyph == "╍" ? 3 : index] : vertical[index]
                let thickness = f.scale * ("┅┇┉┋╍╏".contains(glyph) ? 2 : 1)
                try check(page, glyph, f.w, f.h, across, pattern, thickness)
            }
        }
    }

    @Test func undersizedHeavyDashesBecomeLightSolids() throws {
        let data = try InkFixture.cases()[0].data
        let font = try PhysicalFont(data: data, points: 5.25, scale: 1)
        let page = try GlyphPage(raster: .physical(font))
        try #require(font.width < 4 && font.height < 8)
        for glyph in "┅┉╍┋" {
            let across = glyph != "┋"
            let pattern = String(repeating: "#", count: across ? font.width : font.height)
            try check(page, glyph, font.width, font.height, across, pattern, 1)
        }
    }

    private func check(_ page: GlyphPage, _ glyph: Character, _ w: Int, _ h: Int,
                       _ across: Bool, _ pattern: String, _ thickness: Int) throws {
        let axis = Array(pattern)
        try #require(axis.count == (across ? w : h))
        let start = ((across ? h : w) - thickness) / 2
        var expected = [UInt8](repeating: 0, count: w * h)
        for i in axis.indices where axis[i] == "#" {
            for j in start..<(start + thickness) { expected[across ? j * w + i : i * w + j] = 255 }
        }
        try checkMask(page, glyph, w, h, expected)
    }

    private func checkMask(_ page: GlyphPage, _ glyph: Character, _ w: Int, _ h: Int,
                           _ expected: [UInt8]) throws {
        try #require(expected.count == w * h)
        for flags: UInt16 in [0, 3] {
            let tile = try page.tile(String(glyph), flags: flags)
            let mask = try #require(page.pending.first { $0.tile == tile })
            try #require(!tile.intrinsicColor)
            var actual = [UInt8](repeating: 0, count: w * h)
            var spill = 0
            for (k, alpha) in mask.pixels.enumerated() where alpha != 0 {
                let col = tile.dx + k % tile.width, row = tile.dy + k / tile.width
                if (0..<w).contains(col), (0..<h).contains(row) { actual[row * w + col] = alpha }
                else { spill += 1 }
            }
            let diff = zip(expected, actual).filter { $0 != $1 }.count
            #expect(diff == 0 && spill == 0, "\(glyph) at \(w)×\(h) flags \(flags)")
        }
    }

    private typealias Band = Range<Int>

    private func bands(_ w: Int, _ h: Int) throws -> (Band, Band, Band, Band) {
        switch (w, h) {
        case (8, 17): return (3..<4, 8..<9, 3..<5, 7..<9)
        case (16, 34): return (7..<9, 16..<18, 6..<10, 15..<19)
        case (10, 21): return (4..<5, 10..<11, 4..<6, 9..<11)
        case (19, 42): return (8..<10, 20..<22, 7..<11, 19..<23)
        default: throw VTError.host("Missing stroke fixture")
        }
    }
}
