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

    /// YEN's font with 3 changes: a family that no Mac has, an axis with the name `wght`, and the bold bit of `OS/2`.
    /// The axis value then decides, so the faces up to 600 are not bold.
    @Test func theWeightAxisDecidesWhatIsBold() throws {
        var data = try #require(TextReference.fallbacks.data)
        func number(_ at: Int) -> Int { Int(data[at]) << 8 | Int(data[at + 1]) }
        func put(_ value: Int, _ at: Int) { (data[at], data[at + 1]) = (UInt8(value >> 8), UInt8(value & 255)) }
        func table(_ tag: String) throws -> Int {
            let record = try #require((0..<number(4)).map { 12 + 16 * $0 }.first { data[$0..<$0 + 4].elementsEqual(tag.utf8) })
            return number(record + 8) << 16 | number(record + 10)
        }
        let selection = try table("OS/2") + 62, names = try table("name")
        put(number(selection) | 0x20, selection)
        for record in (0..<number(names + 2)).map({ names + 6 + 12 * $0 }) {
            let text = names + number(names + 4) + number(record + 10), count = number(record + 8)
            if data[text..<text + count].elementsEqual("Weight".utf8.flatMap { [0, $0] }) {
                data.replaceSubrange(text..<text + 8, with: "wght".utf8.flatMap { [0, $0] })
                put(8, record + 8)
            }
        }
        for (old, new) in [("JetBrains Mono", "YenWeightFaces"), ("JetBrainsMono", "YenWeightFace")] {
            let from = Data(old.utf8.flatMap { [0, $0] })
            while let hit = data.range(of: from) { data.replaceSubrange(hit, with: new.utf8.flatMap { [0, $0] }) }
        }
        let file = Fixture.scratch.appendingPathComponent("\(UUID().uuidString).ttf")
        try data.write(to: file)
        try #require(CTFontManagerRegisterFontsForURL(file as CFURL, .process, nil))
        defer { CTFontManagerUnregisterFontsForURL(file as CFURL, .process, nil) }
        let fonts = FontQuery(family: "YenWeightFaces").fonts()
        let styles = fonts.map { CTFontCopyName($0, kCTFontStyleNameKey) as String? ?? "" }
        #expect(styles == ["Regular", "Thin", "Light", "Medium", "SemiBold", "ExtraLight", "Bold", "ExtraBold"])
    }
}
