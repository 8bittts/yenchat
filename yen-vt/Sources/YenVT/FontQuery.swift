import CoreText
import Foundation

/// A search through the installed fonts. It never asks for a font by name alone, because CoreText then
/// offers to download it. The order of the results is Score in the engine's font/discovery.zig.
struct FontQuery {
    var family: String?
    var scalar: UInt32 = 0
    var points: CGFloat = 0
    var bold = false, italic = false
    /// The name of a style. It takes the place of the bold and italic search.
    var style: String?
    /// Only fonts of one width.
    var monospace = false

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
        if let style { attributes[kCTFontStyleNameAttribute] = style }
        var traits = CTFontSymbolicTraits()
        if bold { traits.insert(.traitBold) }
        if italic { traits.insert(.traitItalic) }
        if monospace { traits.insert(.traitMonoSpace) }
        // A family without the wanted style gives no font.
        if !traits.isEmpty { attributes[kCTFontTraitsAttribute] = [kCTFontSymbolicTrait: traits.rawValue] as CFDictionary }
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

    /// The axis values of a font by the names of the axes. The engine compares names, not tags.
    private static func axes(_ font: CTFont) -> [String: Double] {
        guard let values = CTFontCopyVariation(font) as? [UInt32: Double],
              let axes = CTFontCopyVariationAxes(font) as? [[CFString: Any]] else { return [:] }
        return axes.reduce(into: [:]) { result, axis in
            guard let name = axis[kCTFontVariationAxisNameKey] as? String,
                  let id = axis[kCTFontVariationAxisIdentifierKey] as? UInt32 else { return }
            result[name] = values[id] ?? axis[kCTFontVariationAxisDefaultValueKey] as? Double ?? 0
        }
    }

    private func score(_ font: CTFont, _ match: CTFontDescriptor) -> Int {
        let stated = CTFontDescriptorCopyAttribute(match, kCTFontTraitsAttribute) as? [String: Any]
        let traits = CTFontSymbolicTraits(rawValue: stated?[kCTFontSymbolicTrait as String] as? UInt32 ?? 0)
        func bit(_ tag: UInt32, _ byte: Int, _ mask: UInt8) -> Bool {
            guard let table = CTFontCopyTable(font, tag, []) as Data?, table.count > byte else { return false }
            return table[byte] & mask != 0
        }
        // The style bits of `head` and `OS/2` also count, because some fonts set only those.
        var isBold = traits.contains(.traitBold) || bit(0x68656164, 45, 1) || bit(0x4F532F32, 63, 0x20)
        var isItalic = traits.contains(.traitItalic) || bit(0x68656164, 45, 2) || bit(0x4F532F32, 63, 1)
        let axes = Self.axes(font)
        if let weight = axes["wght"] { isBold = weight > 600 }
        if let slant = axes["ital"].map({ $0 > 0.5 }) ?? axes["slnt"].map({ $0 <= -5 }) { isItalic = slant }
        let name = (CTFontDescriptorCopyAttribute(match, kCTFontStyleNameAttribute) as? String ?? "").lowercased()
        let usual = switch (bold, italic) {
        case (true, true): ["bold italic", "bold", "italic", "oblique"]
        case (true, false): ["bold", "upright"]
        case (false, true): ["italic", "regular", "oblique"]
        case (false, false): ["regular", "upright"]
        }
        let words = style.map { [$0.lowercased()] } ?? usual
        let extra = words.reduce(name.utf8.count) { name.contains($1) ? max(0, $0 - $1.utf8.count) : $0 }
        var result = min(CTFontGetGlyphCount(font), 0xFFFF)
        result |= max(0, 255 - extra) << 16
        for (at, flag) in [isBold == bold, isItalic == italic, name == words[0], traits.contains(.traitMonoSpace),
                           scalar > 0 && font.glyph(scalar) != nil].enumerated() where flag {
            result |= 1 << (24 + at)
        }
        return result
    }
}

/// A face that a search found. Several threads can use one font object of Core Text at the same time.
struct InstalledFace: Equatable, @unchecked Sendable {
    let font: CTFont
}

extension CTFont {
    func glyph(_ scalar: UInt32) -> CGGlyph? {
        guard let scalar = Unicode.Scalar(scalar) else { return nil }
        let units = Array(String(scalar).utf16)
        var glyphs = [CGGlyph](repeating: 0, count: units.count)
        return CTFontGetGlyphsForCharacters(self, units, &glyphs, units.count) ? glyphs[0] : nil
    }
}
