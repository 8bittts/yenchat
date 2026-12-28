import AppKit

extension NSFont {
    /// An installed font by its family, full or PostScript name.
    /// A lookup by name alone lets macOS offer to download a font that is missing.
    static func installed(_ name: String, size: CGFloat) -> NSFont? {
        let wanted = [kCTFontFamilyNameAttribute, kCTFontNameAttribute, kCTFontDisplayNameAttribute].map {
            CTFontDescriptorCreateWithAttributes([$0: name] as CFDictionary)
        }
        let collection = CTFontCollectionCreateWithFontDescriptors(wanted as CFArray, nil)
        let found = CTFontCollectionCreateMatchingFontDescriptors(collection) as? [CTFontDescriptor] ?? []
        guard found.contains(where: { CTFontDescriptorCopyAttribute($0, kCTFontURLAttribute) != nil }) else { return nil }
        return CTFontCreateWithNameAndOptions(name as CFString, size, nil, .preventAutoDownload)
    }
}
