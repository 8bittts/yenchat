import Testing
@testable import YenVT

struct SymbolWidthTests {
    /// The cases of "Cell constraint widths" in the engine's renderer/cell.zig, on a row of 4 columns.
    @Test(arguments: [
        ("\u{E8EF}", [0: 2]), ("\u{E8EF}z", [0: 1]), ("\u{E8EF} z", [0: 2]), ("\u{E8EF}\u{A0}z", [0: 1]),
        ("   \u{E8EF}", [3: 1]), ("z\u{E8EF}", [1: 2]), ("\u{E8EF}\u{E8EF}", [0: 1, 1: 1]),
        ("\u{E8EF} \u{E8EF}", [0: 2, 2: 2]), ("\u{E8EF}\u{E0B0}", [0: 1]), ("\u{E0B2}\u{E8EF}", [1: 2]),
        ("\u{E0B2}", [0: 2]), ("\u{E0B2} z", [0: 2]),
        // isSpace names one more space. A plain character never leaves its cell.
        ("\u{E8EF}\u{2002}z", [0: 2]), ("a z", [0: 1]),
    ] as [(String, [Int: Int])])
    func symbolsUseTheEmptyCellAfterThem(text: String, widths: [Int: Int]) throws {
        let grid = try PhysicalFont(data: TextReference.font("JetBrainsMono-Regular.ttf"), points: 13, scale: 2,
                                    settings: nil, styles: .init(fallbacks: TextReference.fallbacks))
        let page = try GlyphPage(raster: .physical(grid))
        let characters = text.map(String.init) + Array(repeating: "", count: 4 - text.count)
        let cells = characters.map { CellModel(text: $0, foreground: nil, background: nil, flags: 0, wide: 0) }
        let placed = page.substitutions(RowModel(id: [], revision: 0, cells: cells, selection: nil), cursor: nil)
        for (column, width) in widths {
            #expect(placed[column]?.map(\.cells) == [width], "column \(column)")
        }
    }
}
