import CoreText
import Foundation

extension CLIAction {
    static func listFonts(
        _ arguments: CLIArguments, _ system: CLISystem
    ) throws(CLIArguments.Failure) -> Int32 {
        var request = FontDiscovery()
        try arguments.parse([
            "family": .text { request.family = $0 }, "style": .text { request.style = $0 },
            "bold": .flag { request.bold = $0 }, "italic": .flag { request.italic = $0 }
        ])
        request.monospace = request.family == nil
        var families: [String] = []
        var names: [String: [String]] = [:]
        for font in request.fonts() {
            let family = CTFontCopyFamilyName(font) as String
            if names[family] == nil { families.append(family) }
            names[family, default: []].append(CTFontCopyDisplayName(font) as String)
        }
        // A request for one family keeps the order in which the font is chosen.
        if request.family == nil {
            families.sort { $0.utf8.lexicographicallyPrecedes($1.utf8) }
            names = names.mapValues { $0.sorted { $0.utf8.lexicographicallyPrecedes($1.utf8) } }
        }
        system.output(families.map { family in
            "\(family)\n" + (names[family] ?? []).map { "  \($0)\n" }.joined() + "\n"
        }.joined())
        return 0
    }

    static func listThemes(
        _ arguments: CLIArguments, _ system: CLISystem
    ) throws(CLIArguments.Failure) -> Int32 {
        var showsPath = false, color = "all"
        try arguments.parse([
            "path": .flag { showsPath = $0 }, "plain": .flag { _ in },
            "color": .choice(["all", "dark", "light"]) { color = $0 }
        ])
        let folders = [("user", CLIConfiguration.Paths(system).themes)]
            + (system.resources.map { [("resources", $0 + "/themes")] } ?? [])
        let themes = folders.flatMap { place, folder in
            names(in: folder).map { (name: $0, place: place, path: "\(folder)/\($0)") }
        }.sorted { lowercased($0.name).lexicographicallyPrecedes(lowercased($1.name)) }
        // The engine has a text for this but never shows it.
        guard !themes.isEmpty else { return 1 }

        var lines = ""
        // Each theme applies on top of the one before it, as in the engine.
        var file = ConfigurationFile()
        for theme in themes {
            let path = Array(theme.path.utf8)
            guard ConfigurationInput.isNonemptyRegularFile(path), case .success(let read) = ConfigurationInput.open(path)
            else { return 1 }
            _ = file.append(source: theme.path, read: read)
            guard color == "all" || (color == "dark") == isDark(file.colors.background) else { continue }
            lines += "\(theme.name) (\(theme.place))" + (showsPath ? " \(theme.path)" : "") + "\n"
        }
        system.output(lines)
        return 0
    }

    /// macOS writes a report for each crash of an app without its own handler. Earlier versions had one, and only that
    /// one writes to its folder, so every file there counts.
    static func crashReport(
        _ arguments: CLIArguments, _ system: CLISystem
    ) throws(CLIArguments.Failure) -> Int32 {
        try arguments.parse([:])
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .contentModificationDateKey]
        let files = { (folder: String) in
            (try? FileManager.default.contentsOfDirectory(
                at: URL(filePath: folder), includingPropertiesForKeys: Array(keys))) ?? []
        }
        let written = files(system.home + "/Library/Logs/DiagnosticReports").filter { file in
            file.lastPathComponent.hasPrefix("yen-") && file.pathExtension == "ips"
        }
        let reports = (files(system.state + "/yen/crash") + written).compactMap { file -> (name: String, time: Date)? in
            guard let values = try? file.resourceValues(forKeys: keys), values.isRegularFile == true,
                  let time = values.contentModificationDate else { return nil }
            return (file.lastPathComponent, time)
        }.sorted { $0.time > $1.time }
        if reports.isEmpty && system.isTerminal(system.output) { system.output("No crash reports!\n") }
        let now = Date()
        system.output(reports.map { report in
            let age = now.timeIntervalSince(report.time)
            let since = age > 0 ? Shown.duration(UInt64(age) * 1_000_000_000) + " ago" : "now"
            return "\(report.name) (\(since))\n"
        }.joined())
        return 0
    }

    private static func names(in folder: String) -> [String] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder)) ?? []
        return names.filter { name in
            var info = stat()
            guard name != ".DS_Store", lstat("\(folder)/\(name)", &info) == 0 else { return false }
            return [S_IFREG, S_IFLNK].contains(info.st_mode & S_IFMT)
        }
    }

    private static func lowercased(_ name: String) -> [UInt8] {
        name.utf8.map { (0x41...0x5a).contains($0) ? $0 + 32 : $0 }
    }

    private static func isDark(_ color: RGBColor) -> Bool {
        let (red, green, blue) = (Float(color.red) / 255, Float(color.green) / 255, Float(color.blue) / 255)
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue < 0.5
    }
}

extension CLIAction {
    /// The actions that only the GTK app has. They read their arguments and then say so.
    func refuse(_ arguments: CLIArguments, _ system: CLISystem) throws(CLIArguments.Failure) -> Int32 {
        do {
            if self == .toggleQuickTerminal {
                try arguments.parse(["class": .text { _ in }])
            } else {
                for argument in arguments.values.prefix(while: { $0 != "-e" }) {
                    try check(argument, home: system.home, directory: system.directory)
                }
            }
        } catch .help {
            throw .help
        } catch {
            system.errorOutput("Error parsing args: error.\(error.engineName)\n")
            return 1
        }
        system.errorOutput("+\(rawValue) is not supported on this platform.\n")
        return 1
    }

    private func check(_ argument: String, home: String, directory: String) throws(CLIArguments.Failure) {
        if argument == "--help" || argument == "-h" { throw .help }
        let value = argument.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).dropFirst().first
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        guard let value else { return }
        if argument.hasPrefix("--surface-id="), self == .newTab {
            guard case .failure(let failure) = CLIArguments.unsigned(value) else { return }
            throw failure
        }
        guard argument.hasPrefix("--working-directory="), value != "home", value != "inherit" else { return }
        let path = value.hasPrefix("~/") ? home + value.dropFirst() : value
        guard !value.isEmpty, access(path.hasPrefix("/") ? path : "\(directory)/\(path)", F_OK) == 0 else {
            throw .fileNotFound
        }
    }
}
