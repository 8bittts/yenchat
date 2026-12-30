import Foundation
import GhosttyVt

/// Reads a raw cell without a library call for each field. The places of the fields come from the type manifest of
/// the linked library, which screen.h names as the only source for them.
struct PackedCell {
    struct Fields {
        let tag: GhosttyCellContentTag
        /// The character, or 0 in a cell without text.
        let scalar: UInt32
        let style: GhosttyStyleId
        /// GhosttyCellWide.
        let wide: UInt8
    }

    private struct Bits: Decodable {
        let lsb, width: UInt64
        var mask: UInt64 { 1 << width - 1 }
    }

    private struct Manifest: Decodable {
        struct Types: Decodable { let GhosttyCell: Cell }
        struct Cell: Decodable {
            struct Fields: Decodable { let content_tag, style_id, wide: Bits, content: Content }
            let kind, underlying: String
            let bits: Fields
        }
        struct Content: Decodable {
            struct Arms: Decodable { let CODEPOINT, CODEPOINT_GRAPHEME: Arm }
            struct Arm: Decodable { let bits: [String: Bits] }
            let lsb: UInt64
            let arms: Arms
        }
        let types: Types
    }

    static let linked = Swift.Result { try PackedCell(json: String(cString: ghostty_type_json())) }

    private let tag, style, wide, scalar: (shift: UInt64, mask: UInt64)

    init(json: String) throws {
        guard let cell = try? JSONDecoder().decode(Manifest.self, from: Data(json.utf8)).types.GhosttyCell,
              cell.kind == "packed", cell.underlying == "u64",
              let single = cell.bits.content.arms.CODEPOINT.bits["codepoint"],
              let first = cell.bits.content.arms.CODEPOINT_GRAPHEME.bits["codepoint"],
              single.lsb == first.lsb, single.width == first.width, cell.bits.style_id.width <= 16 else {
            throw VTError.host("Unknown cell layout")
        }
        func place(_ bits: Bits, in base: UInt64 = 0) -> (UInt64, UInt64) { (base + bits.lsb, bits.mask) }
        tag = place(cell.bits.content_tag)
        style = place(cell.bits.style_id)
        wide = place(cell.bits.wide)
        scalar = place(single, in: cell.bits.content.lsb)
    }

    @inline(__always)
    func read(_ raw: GhosttyCell) -> Fields {
        let tag = GhosttyCellContentTag(rawValue: .init(truncatingIfNeeded: raw >> tag.shift & tag.mask))
        let text = tag == GHOSTTY_CELL_CONTENT_CODEPOINT || tag == GHOSTTY_CELL_CONTENT_CODEPOINT_GRAPHEME
        return Fields(tag: tag, scalar: text ? UInt32(truncatingIfNeeded: raw >> scalar.shift & scalar.mask) : 0,
                      style: GhosttyStyleId(truncatingIfNeeded: raw >> style.shift & style.mask),
                      wide: UInt8(truncatingIfNeeded: raw >> wide.shift & wide.mask))
    }
}
