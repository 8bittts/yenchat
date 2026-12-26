import CoreText
import Foundation

/// Indices refer to parsed user features, excluding the shaper defaults.
public enum FontFeatureError: Error, Equatable {
    case customDrawer
    case invalidTag(index: Int)
    case valueOutOfRange(index: Int, value: UInt32)
}

struct PaneFontFeatures: Sendable, Equatable {
    private struct Entry: Equatable {
        let tag: String
        let value: Int32
    }
    private let values: [Entry]

    init?(_ setting: FontFeatureSetting) throws(FontFeatureError) {
        let count = setting.resolved(includingDefaults: false).count
        guard count > 0 else { return nil }
        let entries = setting.resolved()
        let defaults = entries.count - count
        var result = [Entry]()
        for (offset, feature) in entries.enumerated() {
            guard feature.tag.count == 4, feature.tag.allSatisfy({ (32...126).contains($0) }) else {
                throw .invalidTag(index: offset - defaults)
            }
            guard let value = Int32(exactly: feature.value) else {
                throw .valueOutOfRange(index: offset - defaults, value: feature.value)
            }
            result.append(Entry(tag: String(decoding: feature.tag, as: UTF8.self), value: value))
        }
        // Keep the last occurrence of each tag in assignment order, including explicit overrides of liga.
        var seen = Set<String>()
        values = result.reversed().filter { seen.insert($0.tag).inserted }.reversed()
    }

    func applying(to font: CTFont) -> CTFont {
        let settings: [[String: Any]] = values.map {
            [kCTFontOpenTypeFeatureTag as String: $0.tag, kCTFontOpenTypeFeatureValue as String: $0.value]
        }
        let descriptor = CTFontDescriptorCreateWithAttributes([kCTFontFeatureSettingsAttribute: settings] as CFDictionary)
        return CTFontCreateCopyWithAttributes(font, CTFontGetSize(font), nil, descriptor)
    }
}
