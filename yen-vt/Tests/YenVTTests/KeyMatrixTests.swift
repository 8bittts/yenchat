import Foundation
import GhosttyVt
import Testing
@testable import YenVT

/// The bytes that Ghostty's own encoder sends for the keys of 14 keyboard layouts. `Tests/Keys/engine-keys.sh` writes them.
struct KeyMatrixTests {
    private struct Row {
        let name: Substring
        let key: HostKey
        let optionAsAlt: OptionAsAlt
        let sent: [String]

        init(_ line: Substring) throws {
            let fields = line.split(separator: "\t")
            try #require(fields.count == 13)
            func bytes(_ hex: Substring) -> [UInt8] {
                stride(from: 0, to: hex.count & ~1, by: 2).compactMap { UInt8(hex.dropFirst($0).prefix(2), radix: 16) }
            }
            name = line
            key = HostKey(keyCode: try #require(UInt32(fields[2])), action: fields[1] == "press" ? .press : .release,
                          mods: try #require(UInt16(fields[3])), consumedMods: try #require(UInt16(fields[4])),
                          text: String(decoding: bytes(fields[7]), as: UTF8.self), unshifted: try #require(UInt32(fields[8])),
                          composing: fields[6] == "composing")
            optionAsAlt = fields[5] == "alt" ? .both : .none
            sent = fields[9...].map { $0 == "-" ? "" : String($0) }
        }
    }

    /// The modes of the 4 last columns.
    private static let modes = ["", "\u{1b}[>4;2m", "\u{1b}[>1u", "\u{1b}[>31u"]

    private static func rows() throws -> [Row] {
        let folder = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let packed = NSData(data: try Data(contentsOf: folder.appending(path: "Keys/key-matrix.deflate")))
        let text = String(decoding: try packed.decompressed(using: .zlib) as Data, as: UTF8.self)
        return try text.split(separator: "\n").map(Row.init)
    }

    /// The keys whose bytes differ from the engine's.
    private func differences(_ rows: [Row], mode: Int, _ setting: (OptionAsAlt) -> OptionAsAlt = { $0 }) throws -> [String] {
        try VTLibrary.bootstrap()
        let core = try TerminalCore(geometry: Geometry(cols: 80, rows: 24, cellWidth: 8, cellHeight: 16),
                                    scrollback: .reference, label: "key-matrix")
        core.write(Array(Self.modes[mode].utf8))
        let encoder = try InputEncoder(core: core, optionAsAlt: .none)
        return try rows.compactMap { row in
            encoder.optionAsAlt = setting(row.optionAsAlt)
            let sent = try encoder.encode(row.key.input).map { String(format: "%02x", $0) }.joined()
            return sent == row.sent[mode] ? nil : "\(row.name) sent \(sent)"
        }
    }

    @Test(arguments: 0..<4) func eachLayoutSendsTheBytesOfTheEngine(mode: Int) throws {
        let rows = try Self.rows()
        #expect(rows.count == 9856)
        #expect(Set(rows.map { $0.name.prefix { $0 != "\t" } }).count == 14)
        let different = try differences(rows, mode: mode)
        #expect(different.isEmpty, "\(different.count) keys, first \(different.prefix(5))")
    }

    @Test func theReversedOptionSettingChangesTheBytes() throws {
        let rows = try Self.rows().filter { $0.key.mods == UInt16(GHOSTTY_MODS_ALT) }
        #expect(try !differences(rows, mode: 0) { $0 == .both ? .none : .both }.isEmpty)
    }
}
