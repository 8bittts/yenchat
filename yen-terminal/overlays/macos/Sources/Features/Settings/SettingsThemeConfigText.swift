import Foundation

// The text transforms Settings applies to `config.yen` for a theme: reading the
// selected theme, matching a theme name, applying a theme, overriding keys, and
// rolling a preview back. Pure functions of their arguments; nothing here reads
// or holds settings state. They stay static on `SettingsController` because the
// theme preview coordinator and the tests call them there.
extension SettingsController {
    // MARK: - Theme Names

    static func extractThemeName(from contents: String) -> String {
        for line in contents.components(separatedBy: .newlines) {
            guard let entry = Self.configEntry(from: line),
                  entry.key.lowercased() == "theme" else {
                continue
            }
            return normalizedThemeName(entry.value)
        }

        return ""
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
        return folded
            .lowercased()
            .replacingOccurrences(of: "[\\s\\-_]+", with: "", options: .regularExpression)
    }

    // MARK: - Theme Preview Snapshot

    struct ThemePreviewConfigSnapshot: Equatable {
        let contents: String
        let wasMissing: Bool
    }

    enum ThemePreviewConfigReadError: Error, Equatable, LocalizedError {
        case unreadableExistingConfig(String)

        var errorDescription: String? {
            switch self {
            case .unreadableExistingConfig(let reason):
                return "Could not read config.yen: \(reason)"
            }
        }
    }

    static func themePreviewConfigSnapshot(
        fileExists: () -> Bool,
        readContents: () throws -> String
    ) throws -> ThemePreviewConfigSnapshot {
        do {
            return ThemePreviewConfigSnapshot(contents: try readContents(), wasMissing: false)
        } catch {
            guard fileExists() else {
                return ThemePreviewConfigSnapshot(contents: "", wasMissing: true)
            }
            throw ThemePreviewConfigReadError.unreadableExistingConfig(error.localizedDescription)
        }
    }

    // MARK: - Config Text

    private static func extractKeyValues(for keys: Set<String>, from contents: String) -> [String: String] {
        guard !keys.isEmpty else { return [:] }
        var values: [String: String] = [:]

        for line in contents.components(separatedBy: .newlines) {
            guard let entry = Self.configEntry(from: line),
                  keys.contains(entry.key),
                  values[entry.key] == nil else {
                continue
            }
            values[entry.key] = entry.value
        }

        return values
    }

    /// Merge-safe rollback of preview-modified keys. Returns nil when rollback should
    /// remove the config file entirely (baseline was missing and no keys remain).
    static func configByRollingBackThemePreview(
        currentContents: String,
        baselineContents: String?,
        baselineWasMissing: Bool,
        previewThemeName: String
    ) -> String? {
        let rollbackKeys = themeColorKeys.union(["theme"])
        let baselineValues = extractKeyValues(for: rollbackKeys, from: baselineContents ?? "")
        let currentValues = extractKeyValues(for: rollbackKeys, from: currentContents)

        var overrides: [(String, String?)] = []
        let previewThemeStillActive = currentValues["theme"] == previewThemeName
        if previewThemeStillActive {
            overrides.append(("theme", baselineValues["theme"]))
            for key in themeColorKeys.sorted() where currentValues[key] == nil {
                overrides.append((key, baselineValues[key]))
            }
        }

        guard !overrides.isEmpty else {
            return currentContents
        }

        var merged = configByApplyingKeyOverrides(overrides, to: currentContents)

        // `configByApplyingKeyOverrides` writes ONE line per key, and the baseline
        // extraction above keeps only the first occurrence — so a hand-authored 16-line
        // `palette` block came back as a single line and fifteen were lost on revert.
        // `palette` is the only repeatable key in `themeColorKeys`, but this is written
        // against the shared set so a future addition is covered automatically.
        if previewThemeStillActive {
            let repeatableRollbackKeys = rollbackKeys
                .intersection(ManagedConfigDocument.repeatableKeys)
                .sorted()
            var restoredTail: [String] = []
            for key in repeatableRollbackKeys where currentValues[key] == nil {
                let baselineOccurrences = extractAllKeyValues(for: key, from: baselineContents ?? "")
                // The first occurrence is already restored by the override above.
                for value in baselineOccurrences.dropFirst() {
                    restoredTail.append("\(key) = \(value)")
                }
            }
            if !restoredTail.isEmpty {
                merged += (merged.hasSuffix("\n") ? "" : "\n") + restoredTail.joined(separator: "\n")
            }
        }

        if baselineWasMissing
            && merged.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return nil
        }

        return merged
    }

    /// Every occurrence of `key` in `contents`, in file order.
    ///
    /// `extractKeyValues` keeps only the FIRST occurrence, which silently truncates a
    /// repeatable key. Used by theme-preview rollback to put a multi-line `palette` block
    /// back intact.
    private static func extractAllKeyValues(for key: String, from contents: String) -> [String] {
        contents
            .components(separatedBy: .newlines)
            .compactMap { line in
                guard let entry = Self.configEntry(from: line), entry.key == key else { return nil }
                return entry.value
            }
    }

    /// Apply theme selection to raw config text:
    /// - replace/add `theme = ...`
    /// - remove explicit color keys so theme colors take effect
    static func configByApplyingTheme(_ themeName: String, to contents: String) -> String {
        if contents.isEmpty {
            return "theme = \(themeName)"
        }

        var newLines: [String] = []
        var wroteTheme = false

        for line in contents.components(separatedBy: .newlines) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.isEmpty || trimmed.hasPrefix("#") {
                newLines.append(line)
                continue
            }

            guard let key = Self.configKey(from: line) else {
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

            if Self.themeColorKeys.contains(key) {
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

        for line in contents.components(separatedBy: .newlines) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty, !trimmed.hasPrefix("#") else {
                newLines.append(line)
                continue
            }

            guard let key = Self.configKey(from: line) else {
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
