import CoreGraphics
import Testing
@testable import YenVT

struct GlyphRunTests {
    private func row(_ text: String) -> RowModel {
        RowModel(id: [1], revision: 1, cells: text.map {
            CellModel(text: String($0), foreground: nil, background: nil, flags: 0, wide: 0)
        }, selection: nil)
    }

    @Test func adjacentCellsKeepTheirGridColumns() {
        var line = row(" -> -> -> -> -> -> -> -> -> -> ")
        line.cells[4].foreground = RGB(1,2,3)
        line.cells[7].background = RGB(1,2,3)
        line.cells[10].flags = StyleBit.bold
        line.cells[13].wide = 1
        line.cells[16].text = "-\u{301}"
        line.cells[19].flags = StyleBit.invisible
        line.selection = 22...22
        let changed = GlyphRun.substitutions(line, cursor: 26) { text, _ in
            #expect(text == "->")
            return [10, 11]
        }
        #expect(changed == [1: 10, 2: 11, 7: 10, 8: 11, 28: 10, 29: 11])
    }

    @Test func substitutionsRespectSelectionAndStyleWithinRun() {
        var line = row("->->")
        line.selection = 0...1
        for i in 0..<4 { line.cells[i].flags = StyleBit.italic }
        let changed = GlyphRun.substitutions(line, cursor: nil) { text, flags in
            #expect(text == "->")
            #expect(flags == StyleBit.italic)
            return [20, 21]
        }
        #expect(changed == [0: 20, 1: 21, 2: 20, 3: 21])
    }

    @Test func incompleteOrReorderedClustersStayOnTheCellPath() {
        let line = row("->")
        let partial = GlyphRun.substitutions(line, cursor: nil) { _, _ in [10] }
        #expect(partial.isEmpty)
        #expect(!GlyphRun.aligned(indices: [1,0], positions: [.zero, CGPoint(x: 7.8, y: 0)], advance: 7.8))
        #expect(!GlyphRun.aligned(indices: [0,1], positions: [.zero, CGPoint(x: 7.8, y: 1)], advance: 7.8))
        #expect(!GlyphRun.aligned(indices: [0,1], positions: [.zero, CGPoint(x: 6, y: 0)], advance: 7.8))
        #expect(GlyphRun.aligned(indices: [0,1], positions: [.zero, CGPoint(x: 7.8, y: 0)], advance: 7.8))
    }

    private func runs(_ line: RowModel) -> [String] {
        var texts = [String]()
        _ = GlyphRun.substitutions(line, cursor: nil) { text, _ in
            texts.append(text)
            return []
        }
        return texts
    }

    // shaper/run.zig comparableStyle: the background is painted under the glyph and does not break a run.
    @Test func backgroundChangeKeepsTheRun() {
        var line = row("->")
        line.cells[1].background = RGB(1,2,3)
        #expect(runs(line) == ["->"])
    }

    // shaper/run.zig breaks a run inside fl, fi and st.
    @Test func badLigaturesSplitTheRun() {
        #expect(runs(row("affix")) == ["aff", "ix"])
        #expect(runs(row("afflux")) == ["aff", "lux"])
        #expect(runs(row("asstop")) == ["ass", "top"])
    }
}
