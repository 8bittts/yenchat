import Foundation

/// Repairs the `theme` key in the managed config before the engine loads it.
///
/// The engine draws its built-in colors when no `theme` key is set, and it
/// reports an error when the key names a file it cannot open. Both happen
/// without any user action: a first launch has no key, and a release that
/// removes a bundled theme leaves the old name behind. An unavailable
/// default must not prevent a repair that restores a user's own theme.
enum ThemeConfigRepair {
    static let defaultThemeName = "YEN"

    /// Bundled themes the app ships under another file name than Ghostty does,
    /// because a bundle path must not carry the upstream name. A config written
    /// for Ghostty keeps its theme.
    static let renamedBundledThemes = ["Ghostty Default Style Dark": "YEN Default Style Dark"]

    struct Environment {
        let configPath: String
        let userThemesDirectory: String
        let bundledThemesDirectory: String
        /// The other config files the engine loads by default. A theme or a
        /// color key in one of them is the user's own choice and wins.
        let otherConfigPaths: [String]

        static func live(
            processEnvironment: [String: String] = ProcessInfo.processInfo.environment,
            homeDirectory: String = FileManager.default.homeDirectoryForCurrentUser.path,
            resourcePath: String = Bundle.main.resourcePath ?? "",
            bundleIdentifier: String = Bundle.main.bundleIdentifier ?? "com.yenchat.yen"
        ) -> Environment {
            let configPath = SettingsController.resolveConfigPath(
                environment: processEnvironment,
                homeDirectory: homeDirectory,
                bundleIdentifier: bundleIdentifier
            )
            let explicitConfigPath = processEnvironment["YEN_CONFIG_PATH"]?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let xdgOverride = processEnvironment["XDG_CONFIG_HOME"]?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let xdgRoot = xdgOverride.hasPrefix("/") ? xdgOverride : "\(homeDirectory)/.config"
            let configDirectory = (configPath as NSString).deletingLastPathComponent
            return Environment(
                configPath: configPath,
                userThemesDirectory: "\(xdgRoot)/yen/themes",
                bundledThemesDirectory: "\(resourcePath)/yen/themes",
                // An explicit config path replaces the default file list.
                otherConfigPaths: explicitConfigPath.isEmpty
                    ? [
                        "\(xdgRoot)/yen/config",
                        "\(xdgRoot)/yen/config.yen",
                        "\(configDirectory)/config",
                    ]
                    : []
            )
        }
    }

    /// Returns the repaired contents, or nil when the file must stay as it is.
    static func repairedContents(
        _ contents: String,
        themeResolves: (String) -> Bool,
        otherConfigFilesExist: Bool,
        canWriteDefault: Bool = true
    ) -> String? {
        let defaultAvailable = canWriteDefault && themeResolves(defaultThemeName)

        let lines = ManagedConfigDocument.lines(of: contents)
        let renamedLines = lines.map { pointedAtRenamedThemes($0, themeResolves: themeResolves) }
        if renamedLines != lines { return renamedLines.joined(separator: "\n") }

        let themeLineIndex = lines.lastIndex { ManagedConfigDocument.key(from: $0) == "theme" }

        if let themeLineIndex {
            // `theme =` with no value is an explicit reset to the engine default.
            guard let entry = ManagedConfigDocument.entry(from: lines[themeLineIndex]) else { return nil }
            let reference = SettingsController.normalizedThemeName(entry.value)
            guard !reference.isEmpty else { return nil }
            // A `light:,dark:` pair and a theme given by path are left to the engine.
            if reference.contains(":") || reference.contains(",") { return nil }
            if reference.hasPrefix("/") || reference.hasPrefix("~") { return nil }
            if themeResolves(engineName(in: lines[themeLineIndex])) { return nil }

            // A user theme saved as `Name.yen` and referenced as `Name` is the
            // user's own theme under the wrong name, not a removed one.
            let own = [reference, "\(reference).yen"].first(where: themeResolves)
            let replacement = own ?? defaultThemeName
            guard replacement != defaultThemeName || defaultAvailable else { return nil }
            var repaired = lines
            repaired[themeLineIndex] = "theme = \(replacement)"
            return repaired.joined(separator: "\n")
        }

        // No theme key. Explicit colors here, or any other config file, mean the
        // look is hand-authored, so the default theme must not be laid over it.
        if otherConfigFilesExist || !defaultAvailable { return nil }
        let hasExplicitColors = lines.contains { line in
            guard let key = ManagedConfigDocument.key(from: line) else { return false }
            return ManagedConfigDocument.themeColorKeys.contains(key)
        }
        if hasExplicitColors { return nil }

        if contents.isEmpty { return "theme = \(defaultThemeName)\n" }
        return contents + (contents.hasSuffix("\n") ? "" : "\n") + "theme = \(defaultThemeName)\n"
    }

    /// The name the engine looks for. It removes one pair of double quotes, spaces and tabs, and nothing else.
    private static func engineName(in line: String) -> String {
        let blanks = CharacterSet(charactersIn: " \t")
        let name = line.drop { $0 != "=" }.dropFirst().trimmingCharacters(in: blanks.union(["\r"]))
        guard name.count >= 2, name.hasPrefix("\""), name.hasSuffix("\"") else { return name }
        return name.dropFirst().dropLast().trimmingCharacters(in: blanks)
    }

    /// A `theme` line with each renamed theme under its shipped name, alone or in
    /// a `light:,dark:` pair. A user theme file with the Ghostty name wins.
    private static func pointedAtRenamedThemes(_ line: String, themeResolves: (String) -> Bool) -> String {
        guard let entry = ManagedConfigDocument.entry(from: line), entry.key == "theme" else { return line }
        let parts = SettingsController.normalizedThemeName(entry.value).components(separatedBy: ",")
        let renamed = parts.map { part -> String in
            let scheme = ["light:", "dark:"].first { part.trimmingCharacters(in: .whitespaces).hasPrefix($0) } ?? ""
            let name = part.trimmingCharacters(in: .whitespaces).dropFirst(scheme.count)
                .trimmingCharacters(in: .whitespaces)
            guard let shipped = renamedBundledThemes[name], !themeResolves(name), themeResolves(shipped) else {
                return part
            }
            return scheme + shipped
        }
        return renamed == parts ? line : "theme = \(renamed.joined(separator: ","))"
    }

    static func canLoadTheme(_ name: String, userDirectory: String, bundledDirectory: String) -> Bool {
        for directory in [userDirectory, bundledDirectory] {
            let path = (directory as NSString).appendingPathComponent(name)
            var info = stat()
            if stat(path, &info) == 0 {
                return info.st_mode & S_IFMT == S_IFREG && access(path, R_OK) == 0
            }
            // The engine tries the next location only when the file was missing.
            if errno != ENOENT { return false }
        }
        return false
    }

    /// Repairs the config file in place. Returns true when the file was written.
    @discardableResult
    static func repairConfigFile(
        in environment: Environment,
        fileManager: FileManager = .default
    ) -> Bool {
        // An existing file that cannot be read is never overwritten.
        guard let contents = try? ManagedConfigFile.read(environment.configPath) ?? "" else { return false }

        // A theme behind a link with no target is away, not gone.
        let isAway: (String) -> Bool = { reference in
            var path = (environment.userThemesDirectory as NSString).appendingPathComponent(reference)
            while path != "/", !path.isEmpty {
                if ManagedConfigFile.exists(path) { return !fileManager.fileExists(atPath: path) }
                path = (path as NSString).deletingLastPathComponent
            }
            return false
        }
        let themeResolves: (String) -> Bool = { reference in
            if reference != defaultThemeName, isAway(reference) { return true }
            return [environment.userThemesDirectory, environment.bundledThemesDirectory].contains { directory in
                var isDirectory: ObjCBool = false
                let path = (directory as NSString).appendingPathComponent(reference)
                return fileManager.fileExists(atPath: path, isDirectory: &isDirectory) && !isDirectory.boolValue
            }
        }
        guard let repaired = repairedContents(
            contents,
            themeResolves: themeResolves,
            otherConfigFilesExist: environment.otherConfigPaths.contains { fileManager.fileExists(atPath: $0) },
            canWriteDefault: canLoadTheme(
                defaultThemeName,
                userDirectory: environment.userThemesDirectory,
                bundledDirectory: environment.bundledThemesDirectory
            )
        ) else { return false }

        do {
            try ManagedConfigFile.write(repaired, to: environment.configPath)
            return true
        } catch {
            return false
        }
    }
}
