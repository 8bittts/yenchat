/// Characters that a font can draw wider than their cell, and how many cells each may cover.
/// The rules are constraintWidth in the engine's renderer/cell.zig and is_symbol in build/uucode_config.zig.
enum CellSymbols {
    /// No character before this one is a symbol or has an icon rule.
    static let first: UInt32 = 0x2190

    static func contains(_ scalar: UInt32) -> Bool {
        if scalar < first { return false }
        return switch scalar {
        case 0x2190...0x21FF, 0x2460...0x24FF, 0x2600...0x26FF, 0x2700...0x27BF, 0x1F100...0x1F1FF,
             0x1F300...0x1F5FF, 0x1F600...0x1F64F, 0x1F680...0x1F6FF: true
        case 0xE000...0xF8FF, 0xF0000...0xFFFFD, 0x100000...0x10FFFD: true
        default: false
        }
    }

    /// Characters that draw lines and shapes, so that the next symbol does not belong to them.
    private static func isGraphic(_ scalar: UInt32) -> Bool {
        switch scalar {
        case 0x2500...0x259F, 0xE0B0...0xE0D7, 0x1CC00...0x1CEBF, 0x1FB00...0x1FBFF: true
        default: false
        }
    }

    static func width(_ column: Int, in cells: [CellModel]) -> Int {
        if cells[column].wide == 1 { return 2 }
        func scalar(_ column: Int) -> UInt32 { cells[column].content.scalar }
        guard contains(scalar(column)), column + 1 < cells.count else { return 1 }
        // Neighboring icons keep one size.
        if column > 0, contains(scalar(column - 1)), !isGraphic(scalar(column - 1)) { return 1 }
        return [0, 0x20, 0x2002].contains(scalar(column + 1)) ? 2 : 1
    }
}
