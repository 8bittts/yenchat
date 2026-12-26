import Foundation
import Testing
@testable import YenVT

struct BoxStrokeTests {
    @Test func physicalStraightStrokes() throws {
        try VTLibrary.bootstrap()
        for f in try InkFixture.cases() {
            // Pinned sprite/draw/box.zig linesChar. Light and heavy top rows, then left columns.
            let offsets: [Int]
            switch (f.points, f.scale) {
            case (13, 1): offsets = [8, 7, 3, 3]
            case (13, 2): offsets = [16, 15, 7, 6]
            case (16, 1): offsets = [10, 9, 4, 4]
            case (16, 2): offsets = [20, 19, 8, 7]
            default: throw VTError.host("Missing stroke fixture")
            }
            let g = Geometry(cols: 8, rows: 4, cellWidth: UInt32(f.w), cellHeight: UInt32(f.h))
            let core = try TerminalCore(geometry: g, scrollback: .reference, label: "strokes")
            let pipe = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink)
            core.write(Array("\u{1b}[?25l\u{1b}[2;3H\u{1b}[38;2;17;89;231m─━│┃\u{1b}[3;3H\u{1b}[1;3m─━│┃".utf8))
            let frame = try pipe.capture()
            let page = try f.page()
            let ink = try page.layout(frame, previous: nil).batches().filter { $0.color.w == 0 }
            try #require(ink.count == 8)
            for (i, quad) in ink.enumerated() {
                let j = i % 4, col = 2 + j, row = 1 + i / 4
                #expect(frame.lines[row].cells[col].wide == 0)
                #expect(quad.color == SIMD4<UInt8>(17, 89, 231, 0))
                let mask = try #require(page.pending.first { $0.tile.x == quad.origin.x && $0.tile.y == quad.origin.y })
                let band = offsets[j]..<(offsets[j] + f.scale * (1 + j % 2))
                var expected = [UInt8](repeating: 0, count: f.w * f.h)
                var actual = expected
                for z in expected.indices where band.contains(j < 2 ? z / f.w : z % f.w) { expected[z] = 255 }
                var spill = 0
                for (k, alpha) in mask.pixels.enumerated() where alpha > 0 {
                    let x = Int(quad.rect.x) - col * f.w + k % mask.tile.width
                    let y = Int(quad.rect.y) - row * f.h + k / mask.tile.width
                    if (0..<f.w).contains(x), (0..<f.h).contains(y) { actual[y * f.w + x] = alpha }
                    else { spill += 1 }
                }
                let diff = zip(actual, expected).filter { $0 != $1 }.count
                #expect(diff == 0 && spill == 0, "Stroke \(i), \(f.points)pt @\(f.scale)x")
            }
        }
    }
}

extension BoxStrokeTests {
    @Test func lightJunctionsFormContinuousGrid() throws {
        try VTLibrary.bootstrap()
        let lines = ["┌─┬─┐", "│ │ │", "├─┼─┤", "│ │ │", "└─┴─┘"]
        for f in try InkFixture.cases() {
            // Fixed light bands from the pinned JetBrains Mono grid and sprite/draw/box.zig.
            let columns: Range<Int>, rows: Range<Int>
            switch (f.w, f.h) {
            case (8, 17): (columns, rows) = (3..<4, 8..<9)
            case (16, 34): (columns, rows) = (7..<9, 16..<18)
            case (10, 21): (columns, rows) = (4..<5, 10..<11)
            case (19, 42): (columns, rows) = (8..<10, 20..<22)
            default: throw VTError.host("Missing junction fixture")
            }
            let g = Geometry(cols: 7, rows: 7, cellWidth: UInt32(f.w), cellHeight: UInt32(f.h))
            let core = try TerminalCore(geometry: g, scrollback: .reference, label: "junctions")
            let pipe = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink)
            let text = lines.map { " " + $0 }.joined(separator: "\r\n")
            core.write(Array(("\u{1b}[?25l\r\n" + text).utf8))
            let frame = try pipe.capture()
            let page = try f.page()
            let ink = try page.layout(frame, previous: nil).batches().filter { $0.color.w == 0 }
            let cells = lines.flatMap { Array($0) }
            let occupied = cells.indices.filter { cells[$0] != " " }
            try #require(ink.count == occupied.count)
            let across = columns.lowerBound..<(4 * f.w + columns.upperBound)
            let down = rows.lowerBound..<(4 * f.h + rows.upperBound)
            for (index, quad) in zip(occupied, ink) {
                let col = index % 5, row = index / 5
                let cell = frame.lines[row + 1].cells[col + 1]
                try #require(cell.text == String(cells[index]) && cell.wide == 0)
                let mask = try #require(page.pending.first {
                    !$0.tile.intrinsicColor && $0.tile.x == quad.origin.x && $0.tile.y == quad.origin.y
                })
                var actual = [UInt8](repeating: 0, count: f.w * f.h)
                var spill = 0
                for (k, alpha) in mask.pixels.enumerated() where alpha != 0 {
                    let x = Int(quad.rect.x) - (col + 1) * f.w + k % mask.tile.width
                    let y = Int(quad.rect.y) - (row + 1) * f.h + k / mask.tile.width
                    if (0..<f.w).contains(x), (0..<f.h).contains(y) { actual[y * f.w + x] = alpha }
                    else { spill += 1 }
                }
                // Three uninterrupted horizontal and vertical bands define the entire grid.
                let differences = actual.indices.filter { k in
                    let x = col * f.w + k % f.w, y = row * f.h + k / f.w
                    let horizontal = across.contains(x) && rows.contains(y % (2 * f.h))
                    let vertical = down.contains(y) && columns.contains(x % (2 * f.w))
                    return actual[k] != (horizontal || vertical ? 255 : 0)
                }
                #expect(differences.isEmpty && spill == 0, "\(cell.text) at \(col),\(row) on \(f.w)×\(f.h)")
            }
        }
    }
}
