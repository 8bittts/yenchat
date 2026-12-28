import CoreText
import Foundation

/// The installed fonts that fit a request, the best one first, as the engine's discovery finds them.
struct FontDiscovery {
    var family: String?
    var style: String?
    var bold = false
    var italic = false
    var monospace = false
    var codepoint: Unicode.Scalar?

    func fonts() -> [CTFont] {
        // Only an installed name is safe: macOS offers to download the font of another one.
        guard family.map(Self.isInstalled) ?? true else { return [] }
        let request = CTFontDescriptorCreateWithAttributes(attributes as CFDictionary)
        let collection = CTFontCollectionCreateWithFontDescriptors([request] as CFArray, nil)
        let found = CTFontCollectionCreateMatchingFontDescriptors(collection) as? [CTFontDescriptor] ?? []
        let ranked = found.map { descriptor -> (score: UInt32, descriptor: CTFontDescriptor) in
            (score(CTFontCreateWithFontDescriptor(descriptor, 12, nil), descriptor), descriptor)
        }
        return ranked.sorted { $0.score > $1.score }.map { entry in
            // The character set selected the font and must not limit it.
            let all = [kCTFontCharacterSetAttribute: kCFNull] as CFDictionary
            return CTFontCreateWithFontDescriptor(CTFontDescriptorCreateCopyWithAttributes(entry.descriptor, all), 12, nil)
        }
    }

    private static func isInstalled(_ family: String) -> Bool {
        let names = CTFontManagerCopyAvailableFontFamilyNames() as? [String] ?? []
        return names.contains { $0.caseInsensitiveCompare(family) == .orderedSame }
    }

    private var attributes: [CFString: Any] {
        var result: [CFString: Any] = [:]
        result[kCTFontFamilyNameAttribute] = family
        result[kCTFontStyleNameAttribute] = style
        if let codepoint { result[kCTFontCharacterSetAttribute] = CharacterSet(charactersIn: codepoint...codepoint) as CFCharacterSet }
        var traits: CTFontSymbolicTraits = []
        if bold { traits.insert(.traitBold) }
        if italic { traits.insert(.traitItalic) }
        if monospace { traits.insert(.traitMonoSpace) }
        if !traits.isEmpty { result[kCTFontTraitsAttribute] = [kCTFontSymbolicTrait: traits.rawValue] }
        return result
    }

    /// From the least to the most important: more glyphs, the style's name, bold, italic, the exact style, fixed
    /// width and the character.
    private func score(_ font: CTFont, _ descriptor: CTFontDescriptor) -> UInt32 {
        let traits = Traits(font, descriptor)
        let name = CTFontDescriptorCopyAttribute(descriptor, kCTFontStyleNameAttribute) as? String ?? ""
        let wanted = styles
        // Each wanted word in the name lowers the count of the letters that nobody asked for.
        let matched = wanted.filter { name.range(of: $0, options: .caseInsensitive) != nil }.map(\.utf8.count).reduce(0, +)
        let extra = min(255, max(0, name.utf8.count - matched))
        let flags = [traits.bold == bold, traits.italic == italic,
                     name.caseInsensitiveCompare(wanted[0]) == .orderedSame, traits.monospace, hasCodepoint(font)]
        let count = UInt32(min(Int(UInt16.max), CTFontGetGlyphCount(font)))
        return flags.enumerated().reduce(count | UInt32(255 - extra) << 16) { $0 | ($1.element ? 1 << UInt32(24 + $1.offset) : 0) }
    }

    private var styles: [String] {
        if let style { return [style] }
        switch (bold, italic) {
        case (true, true): return ["bold italic", "bold", "italic", "oblique"]
        case (true, false): return ["bold", "upright"]
        case (false, true): return ["italic", "regular", "oblique"]
        case (false, false): return ["regular", "upright"]
        }
    }

    private func hasCodepoint(_ font: CTFont) -> Bool {
        guard let codepoint else { return false }
        let units = Array(String(codepoint).utf16)
        var glyphs = [CGGlyph](repeating: 0, count: units.count)
        return CTFontGetGlyphsForCharacters(font, units, &glyphs, units.count)
    }

    private struct Traits {
        var bold: Bool
        var italic: Bool
        let monospace: Bool

        /// The font's own tables and axes say more than its descriptor.
        init(_ font: CTFont, _ descriptor: CTFontDescriptor) {
            let values = CTFontDescriptorCopyAttribute(descriptor, kCTFontTraitsAttribute) as? [CFString: Any]
            let traits = CTFontSymbolicTraits(rawValue: values?[kCTFontSymbolicTrait] as? UInt32 ?? 0)
            monospace = traits.contains(.traitMonoSpace)
            let head = Self.word(font, kCTFontTableHead, at: 44)
            let selection = Self.word(font, kCTFontTableOS2, at: 62)
            bold = traits.contains(.traitBold) || head & 1 != 0 || selection & 1 << 5 != 0
            italic = traits.contains(.traitItalic) || head & 2 != 0 || selection & 1 != 0
            applyAxes(font)
        }

        private static func word(_ font: CTFont, _ table: Int, at offset: Int) -> UInt16 {
            guard let data = CTFontCopyTable(font, CTFontTableTag(table), []) as Data?, data.count >= offset + 2 else { return 0 }
            return UInt16(data[data.startIndex + offset]) << 8 | UInt16(data[data.startIndex + offset + 1])
        }

        private mutating func applyAxes(_ font: CTFont) {
            guard let axes = CTFontCopyVariationAxes(font) as? [[CFString: Any]],
                  let values = CTFontCopyVariation(font) as? [Int: Double] else { return }
            var hasItalicAxis = false
            for axis in axes {
                guard let id = axis[kCTFontVariationAxisIdentifierKey] as? Int else { continue }
                let value = values[id] ?? axis[kCTFontVariationAxisDefaultValueKey] as? Double ?? 0
                switch axis[kCTFontVariationAxisNameKey] as? String {
                case "wght": bold = value > 600
                case "ital":
                    italic = value > 0.5
                    hasItalicAxis = true
                case "slnt" where !hasItalicAxis: italic = value <= -5
                default: break
                }
            }
        }
    }
}
