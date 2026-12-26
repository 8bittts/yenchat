import Foundation
import Testing
@testable import YenVT

// Five zones per axis: exterior, first rail, center, second rail, exterior.
// Each row's high bit is the leftmost zone. Masks are literal drawings.
private let pictures: [(String, [Int])] = [
    ("═",[0,31,0,31,0]), ("║",[10,10,10,10,10]),
    ("╒",[0,7,4,7,4]), ("╓",[0,0,15,10,10]), ("╔",[0,15,8,11,10]),
    ("╕",[0,28,4,28,4]), ("╖",[0,0,30,10,10]), ("╗",[0,30,2,26,10]),
    ("╘",[4,7,4,7,0]), ("╙",[10,10,15,0,0]), ("╚",[10,11,8,15,0]),
    ("╛",[4,28,4,28,0]), ("╜",[10,10,30,0,0]), ("╝",[10,26,2,30,0]),
    ("╞",[4,7,4,7,4]), ("╟",[10,10,11,10,10]), ("╠",[10,11,8,11,10]),
    ("╡",[4,28,4,28,4]), ("╢",[10,10,26,10,10]), ("╣",[10,26,2,26,10]),
    ("╤",[0,31,0,31,4]), ("╥",[0,0,31,10,10]), ("╦",[0,31,0,27,10]),
    ("╧",[4,31,0,31,0]), ("╨",[10,10,31,0,0]), ("╩",[10,27,0,31,0]),
    ("╪",[4,31,4,31,4]), ("╫",[10,10,31,10,10]), ("╬",[10,27,0,27,10])
]

private func expected(_ rows: [Int], _ w: Int, _ h: Int) -> [UInt8] {
    let xs: [Int], ys: [Int]
    switch (w, h) {
    case (8,17): (xs,ys) = ([2,3,4,5], [7,8,9,10])
    case (16,34): (xs,ys) = ([5,7,9,11], [14,16,18,20])
    case (10,21): (xs,ys) = ([3,4,5,6], [9,10,11,12])
    case (19,42): (xs,ys) = ([6,8,10,12], [18,20,22,24])
    default: preconditionFailure("Missing fixture")
    }
    return (0..<(w*h)).map { i in
        let x = xs.filter { $0 <= i % w }.count
        let y = ys.filter { $0 <= i / w }.count
        return rows[y] & (16 >> x) == 0 ? 0 : 255
    }
}

struct DoubleBoxTests {
    @Test func doubleBoxMasks() throws {
        try VTLibrary.bootstrap()
        for f in try InkFixture.cases() {
            let page = try f.page()
            for (text, rows) in pictures {
                let tile = try page.tile(text, flags: 0)
                let mask = try #require(page.pending.first { $0.tile == tile })
                try #require(!tile.intrinsicColor && tile.dx >= 0 && tile.dy >= 0 &&
                    tile.dx + tile.width <= f.w && tile.dy + tile.height <= f.h)
                var actual = [UInt8](repeating: 0, count: f.w * f.h)
                for (i, alpha) in mask.pixels.enumerated() {
                    actual[(tile.dy + i / tile.width) * f.w + tile.dx + i % tile.width] = alpha
                }
                #expect(actual == expected(rows, f.w, f.h), "Double box \(text) at \(f.w)x\(f.h)")
            }
        }
    }
}
