import GhosttyVt
import Testing
@testable import YenVT

struct PackedCellTests {
    // screen.h: a caller may decode a cell by the GhosttyCell descriptor of ghostty_type_json().
    @Test func everyFieldIsWhatTheLibraryReads() throws {
        let layout = try PackedCell.linked.get()
        func field<T>(_ raw: GhosttyCell, _ key: GhosttyCellData, _ start: T) throws -> T {
            var value = start
            try vt(ghostty_cell_get(raw, key, &value), "cell_get(\(key.rawValue))")
            return value
        }
        var random = SystemRandomNumberGenerator(), tags = Set<UInt32>(), wides = Set<UInt8>()
        for bit in 0..<4096 {
            // Each bit alone, then any value.
            let raw = bit < 64 ? 1 << UInt64(bit) : random.next(), cell = layout.read(raw)
            #expect(cell.tag == (try field(raw, GHOSTTY_CELL_DATA_CONTENT_TAG, GHOSTTY_CELL_CONTENT_CODEPOINT)))
            #expect(cell.scalar == (try field(raw, GHOSTTY_CELL_DATA_CODEPOINT, UInt32(7))))
            #expect(cell.style == (try field(raw, GHOSTTY_CELL_DATA_STYLE_ID, GhosttyStyleId(7))))
            #expect(UInt32(cell.wide) == UInt32(try field(raw, GHOSTTY_CELL_DATA_WIDE, GHOSTTY_CELL_WIDE_NARROW).rawValue))
            tags.insert(UInt32(cell.tag.rawValue))
            wides.insert(cell.wide)
        }
        #expect(tags.count == 4 && wides.count == 4)
    }

    @Test(arguments: ["", "{}", #"{"types":{"GhosttyCell":{"kind":"packed","underlying":"u32"}}}"#])
    func anotherLayoutIsRefused(json: String) {
        #expect(throws: VTError.self) { try PackedCell(json: json) }
    }
}
