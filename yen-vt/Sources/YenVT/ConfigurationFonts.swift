import CoreText

public struct ConfigurationFonts: Sendable {
    public typealias Face = FontVariationSetting.Face

    public struct Family: Equatable, Sendable {
        public let name: String
        public let origin: ConfigurationFile.Origin
    }

    public enum Style: Equatable, Sendable {
        case `default`, disabled, named(String)
    }

    public struct Selection: Sendable {
        public fileprivate(set) var families: [Family] = []
        public fileprivate(set) var style: Style = .default
        public fileprivate(set) var styleOrigin: ConfigurationFile.Origin?
    }

    private var selections: [Face: Selection] = [:]

    /// Inheritance uses the final regular list, after theme and configuration replay.
    public subscript(_ face: Face) -> Selection {
        var selection = selections[face] ?? Selection()
        if face != .regular, selection.families.isEmpty, let regular = selections[.regular] {
            selection.families = regular.families
        }
        return selection
    }

    /// The first installed face of each family. A search again without weight and slant finds a font that has them
    /// only as axes (`collection` in the engine's font/SharedGridSet.zig).
    func installed(_ variations: FontVariationSetting) -> [Face: [InstalledFace]] {
        Dictionary(uniqueKeysWithValues: Face.allCases.map { role in
            let selection = self[role]
            var name: String?
            if case .named(let style) = selection.style { name = style }
            return (role, selection.families.compactMap { family in
                var query = FontQuery(family: family.name, style: name)
                query.bold = name == nil && (role == .bold || role == .boldItalic)
                query.italic = name == nil && (role == .italic || role == .boldItalic)
                if let face = query.fonts().first { return InstalledFace(font: face) }
                guard role != .regular, !variations[role].isEmpty else { return nil }
                (query.bold, query.italic) = (false, false)
                return query.fonts().first.map(InstalledFace.init)
            })
        })
    }

    enum Key {
        case family(Face), style(Face)

        init?(_ name: String) {
            switch name {
            case "font-family": self = .family(.regular)
            case "font-family-bold": self = .family(.bold)
            case "font-family-italic": self = .family(.italic)
            case "font-family-bold-italic": self = .family(.boldItalic)
            case "font-style": self = .style(.regular)
            case "font-style-bold": self = .style(.bold)
            case "font-style-italic": self = .style(.italic)
            case "font-style-bold-italic": self = .style(.boldItalic)
            default: return nil
            }
        }
    }

    mutating func assign(_ value: String, to key: Key, at origin: ConfigurationFile.Origin) {
        switch key {
        case .family(let face):
            if value.isEmpty {
                selections[face]?.families.removeAll()
            } else {
                let family = Family(name: value, origin: origin)
                selections[face, default: Selection()].families.append(family)
            }
        case .style(let face):
            selections[face, default: Selection()].style = switch value {
            case "", "default": .default
            case "false": .disabled
            default: .named(value)
            }
            selections[face]?.styleOrigin = origin
        }
    }
}
