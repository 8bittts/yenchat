import Foundation

// The text transforms Settings applies to `config.yen` for a theme: reading the
// selected theme, matching a theme name, applying a theme and overriding keys.
// Pure functions of their arguments; nothing here reads or holds settings state.
// They stay static on `SettingsController` because the tests call them there.
extension SettingsController {
    // MARK: - Theme Names

    /// The last `theme` line decides, as in the engine.
    static func extractThemeName(from contents: String) -> String {
        ManagedConfigDocument.lines(of: contents)
            .compactMap { ManagedConfigDocument.entry(from: $0) }
            .last { $0.key == "theme" }
            .map { normalizedThemeName($0.value) } ?? ""
    }

    nonisolated static func themeSelectionMatches(
        selectedTheme: String,
        catalogThemeName: String
    ) -> Bool {
        let selectedKey = normalizedThemeLookupKey(selectedTheme)
        let catalogKey = normalizedThemeLookupKey(catalogThemeName)
        guard !selectedKey.isEmpty, !catalogKey.isEmpty else { return false }
        return selectedKey == catalogKey
    }

    nonisolated static func normalizedThemeName(_ rawValue: String) -> String {
        let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count >= 2 else { return trimmed }
        if (trimmed.hasPrefix("\"") && trimmed.hasSuffix("\""))
            || (trimmed.hasPrefix("'") && trimmed.hasSuffix("'")) {
            return String(trimmed.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return trimmed
    }

    nonisolated static func normalizedThemeLookupKey(_ rawValue: String) -> String {
        let normalizedName = normalizedThemeName(rawValue)
        guard !normalizedName.isEmpty else { return "" }

        var baseName = normalizedName
        let lowercasedName = normalizedName.lowercased()
        if lowercasedName.hasSuffix(".yentheme") {
            baseName = String(normalizedName.dropLast(9))
        } else if lowercasedName.hasSuffix(".yen") {
            baseName = String(normalizedName.dropLast(4))
        }

        let folded = baseName.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: .current)
        // The catalog sort calls this for each theme, so no regular expression.
        return folded
            .lowercased()
            .filter { !$0.isWhitespace && $0 != "-" && $0 != "_" }
    }

    // MARK: - Config Text

    /// Apply theme selection to raw config text:
    /// - replace/add `theme = ...`
    /// - remove explicit color keys so theme colors take effect
    static func configByApplyingTheme(_ themeName: String, to contents: String) -> String {
        if contents.isEmpty {
            return "theme = \(themeName)"
        }

        var newLines: [String] = []
        var wroteTheme = false

        for line in ManagedConfigDocument.lines(of: contents) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.isEmpty || trimmed.hasPrefix("#") {
                newLines.append(line)
                continue
            }

            guard let key = ManagedConfigDocument.key(from: line) else {
                newLines.append(line)
                continue
            }

            if key == "theme" {
                if !wroteTheme {
                    newLines.append("theme = \(themeName)")
                    wroteTheme = true
                }
                continue
            }

            if ManagedConfigDocument.themeColorKeys.contains(key) {
                continue
            }

            newLines.append(line)
        }

        if !wroteTheme {
            newLines.append("theme = \(themeName)")
        }

        return newLines.joined(separator: "\n")
    }

    /// Apply/remove specific key overrides while preserving comments and unknown keys.
    /// If a value is nil, that key is removed from the resulting config.
    static func configByApplyingKeyOverrides(_ overrides: [(String, String?)], to contents: String) -> String {
        if contents.isEmpty {
            return overrides.compactMap { key, value in
                guard let value else { return nil }
                return "\(key) = \(value)"
            }.joined(separator: "\n")
        }

        let overrideMap = Dictionary(overrides.map { ($0.0, $0.1) }, uniquingKeysWith: { _, last in last })
        var newLines: [String] = []
        var writtenKeys: Set<String> = []

        for line in ManagedConfigDocument.lines(of: contents) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty, !trimmed.hasPrefix("#") else {
                newLines.append(line)
                continue
            }

            guard let key = ManagedConfigDocument.key(from: line) else {
                newLines.append(line)
                continue
            }
            guard let overrideValue = overrideMap[key] else {
                newLines.append(line)
                continue
            }

            if writtenKeys.contains(key) {
                continue
            }

            writtenKeys.insert(key)
            if let overrideValue {
                newLines.append("\(key) = \(overrideValue)")
            }
            // nil override removes existing line
        }

        for (key, value) in overrides where !writtenKeys.contains(key) {
            guard let value else { continue }
            newLines.append("\(key) = \(value)")
        }

        return newLines.joined(separator: "\n")
    }
}
