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
        #expect(try styles(axis: "wght", bit: 0x20)
            == ["Regular", "Thin", "Light", "Medium", "SemiBold", "ExtraLight", "Bold", "ExtraBold"])
    }

    /// The first 3 faces lean. The values of the others are on the upright side of the limit, or on it.
    @Test(arguments: [("ital", [1, 0.9, 0.75, 0, 0.1, 0.2, 0.3, 0.5]), ("slnt", [-12, -8, -5, 0, -1, -2, -3, -4])])
    func theSlantAxisDecidesWhatIsItalic(axis: String, values: [Double]) throws {
        let found = try styles(axis: axis, bit: 1, values: values)
        #expect(found.count == 8 && Set(found.suffix(3)) == ["Thin", "ExtraLight", "Light"], "\(found)")
    }

    /// The styles, best first, of YEN's font under a family that no Mac has, with another name and other values for its
    /// axis and with one style bit of `OS/2`.
    private func styles(axis: String, bit: Int, values: [Double]? = nil) throws -> [String] {
        var data = try #require(TextReference.fallbacks.data)
        func number(_ at: Int) -> Int { Int(data[at]) << 8 | Int(data[at + 1]) }
        func put(_ value: Int, _ at: Int) { (data[at], data[at + 1]) = (UInt8(value >> 8 & 255), UInt8(value & 255)) }
        func put(_ value: Double, _ at: Int) {
            let fixed = Int(value * 65536)
            put(fixed >> 16, at)
            put(fixed, at + 2)
        }
        func table(_ tag: String) throws -> Int {
            let record = try #require((0..<number(4)).map { 12 + 16 * $0 }.first { data[$0..<$0 + 4].elementsEqual(tag.utf8) })
            return number(record + 8) << 16 | number(record + 10)
        }
        let selection = try table("OS/2") + 62, names = try table("name"), axes = try table("fvar")
        put(number(selection) | bit, selection)
        if let values {
            let first = axes + number(axes + 4), size = number(axes + 14)
            for (at, value) in [values.min()!, 0, values.max()!].enumerated() { put(value, first + 4 + 4 * at) }
            try #require(number(axes + 8) == 1 && number(axes + 12) == values.count)
            for (at, value) in values.enumerated() { put(value, first + 20 + at * size + 4) }
        }
        for record in (0..<number(names + 2)).map({ names + 6 + 12 * $0 }) {
            // The name of the axis is in the file twice, as Mac text and as UTF-16.
            let text = names + number(names + 4) + number(record + 10), wide = number(record) != 1
            func bytes(_ name: String) -> [UInt8] { wide ? name.utf8.flatMap { [0, $0] } : Array(name.utf8) }
            guard data[text..<text + number(record + 8)].elementsEqual(bytes("Weight")) else { continue }
            data.replaceSubrange(text..<text + bytes(axis).count, with: bytes(axis))
            put(bytes(axis).count, record + 8)
        }
        let family = "Yen" + axis + "AxisFace"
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
