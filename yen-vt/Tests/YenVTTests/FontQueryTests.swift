import CoreText
import Foundation
import Testing
@testable import YenVT

/// The order is Score and the filter is toCoreTextDescriptor in the engine's font/discovery.zig.
struct FontQueryTests {
    @Test func aSearchForFixedWidthLeavesOutOtherFonts() {
        let all = FontQuery().fonts(), fixed = FontQuery(monospace: true).fonts()
        func families(_ fonts: [CTFont]) -> Set<String> { Set(fonts.map { CTFontCopyFamilyName($0) as String }) }
        #expect(families(all).isSuperset(of: ["Menlo", "Helvetica"]))
        #expect(families(fixed).contains("Menlo") && !families(fixed).contains("Helvetica"))
        #expect(fixed.allSatisfy { CTFontGetSymbolicTraits($0).contains(.traitMonoSpace) })
    }

    /// The axis value decides, so the bold bit of the file does not make the faces up to 600 bold.
    @Test func theWeightAxisDecidesWhatIsBold() throws {
        #expect(try styles(bit: 0x20, axes: [("wght", [100, 200, 300, 400, 500, 600, 700, 800])])
            == ["Regular", "Thin", "Light", "Medium", "SemiBold", "ExtraLight", "Bold", "ExtraBold"])
    }

    private static let leaning = [1, 0.9, 0.75, 0, 0.1, 0.2, 0.3, 0.5], slanted = [-12.0, -8, -5, 0, -1, -2, -3, -4]

    /// The first 3 faces lean. The values of the others are on the upright side of the limit, or on it.
    /// Where a font has both axes, only `ital` counts, whichever comes first.
    @Test(arguments: [
        [("ital", leaning)], [("slnt", slanted)],
        [("ital", leaning), ("slnt", slanted.reversed())], [("slnt", slanted.reversed()), ("ital", leaning)],
    ])
    func theSlantAxisDecidesWhatIsItalic(axes: [(String, [Double])]) throws {
        let found = try styles(bit: 1, axes: axes)
        #expect(found.count == 8 && Set(found.suffix(3)) == ["Thin", "ExtraLight", "Light"], "\(found)")
    }

    /// The styles, best first, of YEN's font under a family that no Mac has, with other axes and one style bit of `OS/2`.
    /// Each axis has a value for each of the 8 named faces of the font.
    private func styles(bit: Int, axes: [(name: String, values: [Double])]) throws -> [String] {
        var data = try #require(TextReference.fallbacks.data)
        func number(_ at: Int) -> Int { Int(data[at]) << 8 | Int(data[at + 1]) }
        func bytes(_ value: Int) -> [UInt8] { [UInt8(value >> 8 & 255), UInt8(value & 255)] }
        func long(_ value: Int) -> [UInt8] { bytes(value >> 16) + bytes(value) }
        func fixed(_ value: Double) -> [UInt8] { long(Int(value * 65536)) }
        func put(_ new: [UInt8], _ at: Int) { data.replaceSubrange(at..<at + new.count, with: new) }
        func record(_ tag: String) -> Int? {
            (0..<number(4)).map { 12 + 16 * $0 }.first { data[$0..<$0 + 4].elementsEqual(tag.utf8) }
        }
        func table(_ tag: String) throws -> Int {
            let at = try #require(record(tag)) + 8
            return number(at) << 16 | number(at + 2)
        }
        let selection = try table("OS/2") + 62, names = try table("name"), old = try table("fvar")
        put(bytes(number(selection) | bit), selection)

        // The names of the axes take the places of the license (13) and its address (14).
        for (at, axis) in axes.enumerated() {
            for record in (0..<number(names + 2)).map({ names + 6 + 12 * $0 }) where number(record + 6) == 13 + at {
                let text = number(record) == 1 ? Array(axis.name.utf8) : axis.name.utf8.flatMap { [0, $0] }
                put(text, names + number(names + 4) + number(record + 10))
                put(bytes(text.count), record + 8)
            }
        }
        let size = 4 + 4 * axes.count, faces = number(old + 12)
        var fvar = [1, 0, 16, 2, axes.count, 20, faces, size].flatMap(bytes)
        for (at, axis) in axes.enumerated() {
            fvar += Array(axis.name.utf8) + [axis.values.min()!, axis.values[3], axis.values.max()!].flatMap(fixed)
            fvar += bytes(0) + bytes(13 + at)
        }
        for face in 0..<faces {
            fvar += bytes(number(old + number(old + 4) + 20 + face * number(old + 14))) + bytes(0)
            fvar += axes.flatMap { fixed($0.values[face]) }
        }
        try put(long(data.count) + long(fvar.count), #require(record("fvar")) + 8)
        data += fvar
        // These tables hold a value for each axis of the old font.
        for tag in ["gvar", "HVAR", "MVAR", "avar", "STAT"] { if let at = record(tag) { put(long(0), at + 12) } }

        let family = "Yen" + axes.map(\.name).joined() + "AxisFace"
        for (old, new) in [("JetBrains Mono", family.prefix(14)), ("JetBrainsMono", family.prefix(13))] {
            let from = Data(old.utf8.flatMap { [0, $0] })
            while let hit = data.range(of: from) { data.replaceSubrange(hit, with: new.utf8.flatMap { [0, $0] }) }
        }
        let file = Fixture.scratch.appendingPathComponent("\(UUID().uuidString).ttf")
        try data.write(to: file)
        try #require(CTFontManagerRegisterFontsForURL(file as CFURL, .process, nil))
        defer { CTFontManagerUnregisterFontsForURL(file as CFURL, .process, nil) }
        return FontQuery(family: String(family.prefix(14))).fonts().map { CTFontCopyName($0, kCTFontStyleNameKey) as String? ?? "" }
    }
}
