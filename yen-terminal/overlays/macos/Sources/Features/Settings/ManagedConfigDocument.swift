import Foundation

enum ManagedConfigFileError: LocalizedError {
    case unreadable(name: String, reason: String)

    var errorDescription: String? {
        switch self {
        case .unreadable(let name, let reason): return "Could not read \(name): \(reason)"
        }
    }
}

/// Reads and writes `config.yen` for every writer in the app.
enum ManagedConfigFile {
    /// True for a link too, also when the file it points to is missing.
    static func exists(_ path: String) -> Bool {
        (try? FileManager.default.attributesOfItem(atPath: path)) != nil
    }

    /// The file's text with `\n` line ends, or nil when there is no file. An
    /// existing file that cannot be read throws, so no caller replaces it.
    static func read(_ path: String) throws -> String? {
        do {
            return try String(contentsOfFile: path, encoding: .utf8)
                .replacingOccurrences(of: "\r\n", with: "\n")
        } catch {
            guard exists(path) else { return nil }
            throw ManagedConfigFileError.unreadable(
                name: (path as NSString).lastPathComponent,
                reason: error.localizedDescription
            )
        }
    }

    /// The file's text with every relative path made absolute, for use outside
    /// the file's folder. The engine resolves a path from the folder of its file.
    static func readWithAbsolutePaths(_ path: String) throws -> String? {
        let folder = (path as NSString).deletingLastPathComponent
        return try read(path).map(ManagedConfigDocument.lines(of:))?.map { line in
            guard let entry = ManagedConfigDocument.entry(from: line),
                  ManagedConfigDocument.pathKeys.contains(entry.key) else { return line }
            let isOptional = entry.value.hasPrefix("?")
            var file = isOptional ? String(entry.value.dropFirst()) : entry.value
            if file.count >= 2, file.hasPrefix("\""), file.hasSuffix("\"") { file = String(file.dropFirst().dropLast()) }
            guard !file.isEmpty, !file.hasPrefix("/"), !file.hasPrefix("~/") else { return line }
            return "\(entry.key) = \"\(isOptional ? "?" : "")\((folder as NSString).appendingPathComponent(file))\""
        }.joined(separator: "\n")
    }

    /// Replaces the file in one step and leaves it readable only by its owner.
    static func write(_ contents: String, to path: String) throws {
        // An atomic write replaces a link with a plain file.
        let target = (path as NSString).resolvingSymlinksInPath
        // It would also replace a file the user made read-only.
        guard !exists(target) || FileManager.default.isWritableFile(atPath: target) else {
            throw CocoaError(.fileWriteNoPermission, userInfo: [NSFilePathErrorKey: target])
        }
        try FileManager.default.createDirectory(
            atPath: (target as NSString).deletingLastPathComponent,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        try contents.write(toFile: target, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: target)
    }
}

/// Pure, `@MainActor`-free model of the managed portion of a `config.yen`
/// document: the ordered managed key/value pairs plus the two governing
/// key-sets and the config-line parser. Extracted from `SettingsController` so
/// the merge algorithm is directly unit-testable without the singleton or disk.
struct ManagedConfigDocument: Equatable {
    struct Entry: Equatable {
        let key: String
        let value: String
    }

    /// Managed key/value pairs in write order.
    let settings: [Entry]
    /// Whether a theme is currently selected (governs theme-color stripping).
    let hasSelectedTheme: Bool
    /// Whether a background image is set (governs background-image-key stripping).
    let hasBackgroundImage: Bool
    /// Keys whose lines stay exactly as written. A missing one is not added.
    var unchangedKeys: Set<String> = []

    /// Keys that themes control — strip these when a theme is selected
    /// so the theme's colors actually take effect.
    static let themeColorKeys: Set<String> = [
        "background", "foreground",
        "cursor-color", "cursor-text",
        "selection-background", "selection-foreground",
        "search-background", "search-foreground",
        "search-selected-background", "search-selected-foreground",
        "bold-color",
        "palette",
    ]
    static let backgroundImageManagedKeys: Set<String> = [
        "background-image",
        "background-image-fit",
        "background-image-opacity",
        "background-image-position",
        "background-image-repeat",
    ]

    /// Written on every save, whatever the file says: persistent sessions depend
    /// on restored windows.
    static let forcedKeys: Set<String> = ["window-save-state"]

    /// Config keys that legitimately appear MORE THAN ONCE and accumulate.
    ///
    /// `palette` is also in `themeColorKeys`: choosing a theme removes every
    /// `palette` line, so that the theme's palette takes effect.
    ///
    /// The merge below de-duplicates each key that Settings writes. A repeatable
    /// key that Settings writes and this set omits has every occurrence after the
    /// first deleted from the user's `config.yen` when the panel changes that key,
    /// as a `font-family` fallback chain would.
    ///
    /// Derived from the upstream config schema: every field whose type is one of the
    /// `Repeatable*` families, plus `palette` and `keybind`, which accumulate through
    /// their own types. `tests/45-overlay-patching.test.ts` re-derives this set from
    /// the vendored `Config.zig` and fails when upstream adds a repeatable key we do
    /// not list, so this cannot rot silently across a vendor bump.
    static let repeatableKeys: Set<String> = [
        // These three accumulate through their own types, not a `Repeatable*` family:
        // `Keybinds`, `Palette`, `KeyRemapSet`. Config.zig documents key-remap as
        // "This configuration can be repeated to specify multiple remaps."
        "keybind",
        "palette",
        "key-remap",
        "config-file",
        "font-family",
        "font-family-bold",
        "font-family-italic",
        "font-family-bold-italic",
        "font-feature",
        "font-variation",
        "font-variation-bold",
        "font-variation-italic",
        "font-variation-bold-italic",
        "font-codepoint-map",
        "clipboard-codepoint-map",
        "env",
        "input",
        "link",
        "command-palette-entry",
        "custom-shader",
        "gtk-custom-css",
    ]

    /// Every key whose value is a file path, by the engine's own types.
    /// `tests/500-relative-paths-in-another-config-file.test.ts` derives them again.
    static let pathKeys: Set<String> = ["background-image", "bell-audio-path", "config-file", "custom-shader"]

    /// The engine ends a line at a line feed only. A split at any other separator
    /// would make a setting of what follows it in a comment.
    static func lines(of contents: String) -> [String] {
        contents.components(separatedBy: "\n")
    }

    static func activeConfigLine(_ line: String) -> String? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty, !trimmed.hasPrefix("#") else { return nil }
        return trimmed
    }

    /// The key and value as the engine reads them: one pair of double quotes
    /// around a value is not part of it, and an empty value returns the key to
    /// its default.
    static func entry(from line: String) -> Entry? {
        guard let trimmed = activeConfigLine(line), let separator = trimmed.firstIndex(of: "=") else { return nil }
        let key = trimmed[..<separator].trimmingCharacters(in: .whitespaces)
        var value = trimmed[trimmed.index(after: separator)...].trimmingCharacters(in: .whitespaces)
        guard !key.isEmpty else { return nil }
        if value.count >= 2, value.hasPrefix("\""), value.hasSuffix("\"") {
            value = String(value.dropFirst().dropLast())
        }
        return Entry(key: key, value: value)
    }

    /// The keys to leave alone, given the lines each setting would write when
    /// the file was last read or written, and now.
    static func unchangedKeys(since saved: [String: [Entry]], now: [String: [Entry]]) -> Set<String> {
        var keys = Set(now.keys.filter { now[$0] == saved[$0] })
        if keys.contains("theme") { keys.formUnion(themeColorKeys) }
        if keys.contains("background-image") { keys.formUnion(backgroundImageManagedKeys) }
        return keys.subtracting(forcedKeys)
    }

    static func key(from line: String) -> String? {
        guard let trimmed = activeConfigLine(line),
              let keyPart = trimmed.split(separator: "=", maxSplits: 1).first else {
            return nil
        }
        return String(keyPart.trimmingCharacters(in: .whitespaces))
    }

    /// Merge the managed settings into existing config lines, preserving comments
    /// and unknown keys. `earlierContents` is the text the engine reads first.
    func merged(intoExistingLines existingLines: [String], after earlierContents: String = "") -> [String] {
        var existingLines = existingLines
        for setting in settings
        where Self.repeatableKeys.contains(setting.key) && !unchangedKeys.contains(setting.key) {
            existingLines = Self.replacingFirstValue(with: setting, in: existingLines, after: earlierContents)
        }
        let merged = mergedSingleValues(intoExistingLines: existingLines)
        let imageKey = "background-image"
        guard !hasBackgroundImage, !unchangedKeys.contains(imageKey),
              Self.values(of: imageKey, in: Self.lines(of: earlierContents))
                .last?.value.isEmpty == false else { return merged }
        // With no line here, the image of the earlier file would stay.
        return merged + ["\(imageKey) = \"\""]
    }

    private static func values(of key: String, in lines: [String]) -> [(index: Int, value: String)] {
        lines.enumerated().compactMap { index, line in
            guard let entry = entry(from: line), entry.key == key else { return nil }
            return (index, entry.value)
        }
    }

    /// The engine adds each value of a repeatable key to one list across all
    /// files, and an empty value clears it. Only the first value is replaced, so
    /// a `font-family` fallback chain survives.
    private static func replacingFirstValue(
        with setting: Entry, in lines: [String], after earlierContents: String
    ) -> [String] {
        let own = values(of: setting.key, in: lines)
        let earlier = values(of: setting.key, in: Self.lines(of: earlierContents)).map(\.value)
            .split(separator: "", omittingEmptySubsequences: false).last ?? []
        let newLine = "\(setting.key) = \(setting.value)"
        var result = lines

        if let clearing = own.last(where: \.value.isEmpty) {
            if let first = own.first(where: { $0.index > clearing.index }) {
                result[first.index] = newLine
            } else {
                result.insert(newLine, at: clearing.index + 1)
            }
        } else if earlier.isEmpty {
            guard let first = own.first else { return lines + [newLine] }
            result[first.index] = newLine
        } else {
            let list = ["\(setting.key) = \"\"", newLine] + earlier.dropFirst().map { "\(setting.key) = \($0)" }
            result.insert(contentsOf: list, at: own.first?.index ?? lines.endIndex)
        }
        return result
    }

    private func mergedSingleValues(intoExistingLines existingLines: [String]) -> [String] {
        var existingKeys: Set<String> = []
        for line in existingLines {
            guard let key = Self.key(from: line) else { continue }
            existingKeys.insert(key)
        }

        let managedKeys = Set(settings.map(\.key))
        var newLines: [String] = []
        var writtenKeys: Set<String> = []

        for line in existingLines {
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.isEmpty || trimmed.hasPrefix("#") {
                newLines.append(line)
                continue
            }

            guard let key = Self.key(from: line) else {
                newLines.append(line)
                continue
            }
            if unchangedKeys.contains(key) {
                newLines.append(line)
                continue
            }

            // Repeatable keys accumulate — every occurrence must survive. Dropping the
            // tail here deletes user data on an unrelated Settings write. A key Settings
            // does not write keeps every line too: the engine uses the last one.
            if writtenKeys.contains(key) && managedKeys.contains(key) && !Self.repeatableKeys.contains(key) { continue }
            if key == "theme" && !hasSelectedTheme { continue }
            if Self.backgroundImageManagedKeys.contains(key) && !hasBackgroundImage { continue }
            if hasSelectedTheme && Self.themeColorKeys.contains(key) { continue }

            // `replacingFirstValue` already placed a repeatable key's value.
            if !Self.repeatableKeys.contains(key), let setting = settings.first(where: { $0.key == key }) {
                newLines.append("\(setting.key) = \(setting.value)")
            } else {
                newLines.append(line)
            }
            writtenKeys.insert(key)
        }

        for setting in settings where !existingKeys.contains(setting.key) && !unchangedKeys.contains(setting.key) {
            newLines.append("\(setting.key) = \(setting.value)")
        }

        return newLines
    }
}
