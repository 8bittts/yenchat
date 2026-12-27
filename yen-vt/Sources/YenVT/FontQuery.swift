import CoreText
import Foundation

/// A search through the installed fonts. It never asks for a font by name alone, because CoreText then
/// offers to download it. The order of the results is Score in the engine's font/discovery.zig.
struct FontQuery {
    var family: String?
    var scalar: UInt32 = 0
    var points: CGFloat = 0

    /// The fonts for one character, best first. CoreText knows the user's language, so it picks the Han faces.
    static func fonts(covering scalar: UInt32, points: CGFloat, near primary: CTFont) -> [CTFont] {
        if (0x4E00...0x9FFF).contains(scalar), let face = system(scalar, near: primary) { return [face] }
        let found = FontQuery(scalar: scalar, points: points).fonts()
        return found.isEmpty ? system(scalar, near: primary).map { [$0] } ?? [] : found
    }

    private static func system(_ scalar: UInt32, near primary: CTFont) -> CTFont? {
        guard let text = Unicode.Scalar(scalar).map({ String($0) }) else { return nil }
        let font = CTFontCreateForString(primary, text as CFString, CFRange(location: 0, length: text.utf16.count))
        return CTFontCopyPostScriptName(font) as String == "LastResort" ? nil : font
    }

    func fonts() -> [CTFont] {
        var attributes: [CFString: Any] = [:]
        if let family { attributes[kCTFontFamilyNameAttribute] = family }
        if let scalar = Unicode.Scalar(scalar), scalar.value > 0 {
            attributes[kCTFontCharacterSetAttribute] = CharacterSet(charactersIn: scalar...scalar) as CFCharacterSet
        }
        if points > 0 { attributes[kCTFontSizeAttribute] = Int32(points.rounded()) }
        let wanted = CTFontDescriptorCreateWithAttributes(attributes as CFDictionary)
        let collection = CTFontCollectionCreateWithFontDescriptors([wanted] as CFArray, nil)
        let matches = CTFontCollectionCreateMatchingFontDescriptors(collection) as? [CTFontDescriptor] ?? []
        // A match keeps the character set of the search, which would limit the font to it.
        let open = [kCTFontCharacterSetAttribute: kCFNull as Any] as CFDictionary
        return matches.map { match in
            let font = CTFontCreateWithFontDescriptorAndOptions(
                CTFontDescriptorCreateCopyWithAttributes(match, open), 12, nil, .preventAutoDownload)
            return (font: font, score: score(font, match))
        }.sorted { $0.score > $1.score }.map(\.font)
    }

    private func score(_ font: CTFont, _ match: CTFontDescriptor) -> Int {
        let traits = CTFontGetSymbolicTraits(font)
        func bit(_ tag: UInt32, _ byte: Int, _ mask: UInt8) -> Bool {
            guard let table = CTFontCopyTable(font, tag, []) as Data?, table.count > byte else { return false }
            return table[byte] & mask != 0
        }
        // The style bits of `head` and `OS/2` also count, because some fonts set only those.
        let bold = traits.contains(.traitBold) || bit(0x68656164, 45, 1) || bit(0x4F532F32, 63, 0x20)
        let italic = traits.contains(.traitItalic) || bit(0x68656164, 45, 2) || bit(0x4F532F32, 63, 1)
        let name = (CTFontDescriptorCopyAttribute(match, kCTFontStyleNameAttribute) as? String ?? "").lowercased()
        let words = ["regular", "upright"]
        let extra = words.reduce(name.utf8.count) { name.contains($1) ? max(0, $0 - $1.utf8.count) : $0 }
        var result = min(CTFontGetGlyphCount(font), 0xFFFF)
        result |= max(0, 255 - extra) << 16
        for (at, flag) in [!bold, !italic, name == words[0], traits.contains(.traitMonoSpace),
                           scalar > 0 && font.glyph(scalar) != nil].enumerated() where flag {
            result |= 1 << (24 + at)
        }
        return result
    }
}

extension CTFont {
    func glyph(_ scalar: UInt32) -> CGGlyph? {
        guard let scalar = Unicode.Scalar(scalar) else { return nil }
        let units = Array(String(scalar).utf16)
        var glyphs = [CGGlyph](repeating: 0, count: units.count)
        return CTFontGetGlyphsForCharacters(self, units, &glyphs, units.count) ? glyphs[0] : nil
    }
}
