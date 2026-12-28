import Foundation
import Testing
@testable import YenVT

/// Compares the reader with the engine's recorded answers. `tests/755-vt-config-values.test.ts` proves that the
/// record is still what the pinned engine says. `scripts/rebuild/139-vt-config-answers.ts` adds larger records.
struct ConfigurationValuesTests {
    struct Record: Decodable {
        struct Case: Decodable {
            let `in`: String
            let files: [String: String]?
            let app: Bool?
            let support: [String: String]?
            let out: [String: [String]]
            let err: [String]
        }

        let themes: [String: String]
        var base: [String: [String]]
        var cases: [Case]
    }

    struct CountedSet {
        let counts: [String: Int]
        init(_ lines: [String]) { counts = Dictionary(lines.map { ($0, 1) }, uniquingKeysWith: +) }
        func minus(_ other: Self) -> [String] {
            counts.filter { $0.value > other.counts[$0.key, default: 0] }.map(\.key).sorted()
        }
    }

    static let host = ConfigurationValues.Host(
        home: Array("$HOME".utf8), accountShell: Array("$SHELL".utf8), accountHome: Array("$ACCOUNT".utf8),
        shell: Array("/opt/shell".utf8), startedFromCommandLine: true, clickInterval: 321, channel: .stable
    )

    private static let records = {
        let folder = URL(filePath: #filePath).deletingLastPathComponent()
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        return names.filter { $0.hasPrefix("ConfigurationAnswers") }.map { folder.appending(path: $0) }
    }()

    @Test func vtConfigurationAnswersExist() { #expect(!Self.records.isEmpty) }

    @Test(arguments: records) func vtConfigurationValuesAgreeWithTheEngine(_ path: URL) throws {
        let record = try JSONDecoder().decode(Record.self, from: Data(contentsOf: path))
        #expect(record.cases.count >= 100)
        let differences = try differences(record)
        for line in differences.prefix(40) { Issue.record(Comment(rawValue: line)) }
        #expect(differences.isEmpty, "\(differences.count) differences in \(record.cases.count) files")
    }

    @Test func vtConfigurationComparisonFindsOneChangedDefault() throws {
        var record = try JSONDecoder().decode(Record.self, from: Data(contentsOf: try #require(Self.records.first)))
        record.cases = [.init(in: "", files: nil, app: nil, support: nil, out: [:], err: [])]
        #expect(try differences(record) == [])
        record.base["cursor-opacity"] = ["0.5"]
        #expect(try differences(record) == ["0 cursor-opacity: engine [\"0.5\"], reader [\"1\"]"])
    }

    @Test func vtInvalidBlurLeavesTheLastValidSettingAndRadiusAlone() {
        let cases = [("", "false", "0"), ("background-blur = true\n", "true", "20"),
                     ("background-blur = 37\n", "37", "37"), ("background-blur = macos-glass-clear\n", "macos-glass-clear", "-2")]
        for (prefix, setting, radius) in cases {
            for bad in ["x", "256", "-1"] {
                let file = ConfigurationFile(prefix + "background-blur = \(bad)", source: "x")
                let result = ConfigurationValues.resolve(file, themesDiffer: false, host: Self.host)
                #expect(result.diagnostics.count == 1)
                let shown = Shown.lines(of: result.values)
                #expect(shown["background-blur"] == [setting])
                #expect(shown["background-blur#c"] == [radius])
            }
        }
    }

    @MainActor @Test func vtConfigurationHostFollowsTheLaunch() {
        func shellCounts(_ environment: [String: String]) -> Bool {
            ConfigurationValues.Host.current(environment: environment, channel: .stable).startedFromCommandLine
        }
        #expect(shellCounts(["TERM_PROGRAM": "x"]))
        #expect(!shellCounts(["TERM_PROGRAM": "x", "YEN_MAC_LAUNCH_SOURCE": "app"]))
        let host = ConfigurationValues.Host.current(environment: ["HOME": "/h", "SHELL": "/s"], channel: .tip)
        #expect(host.home == Array("/h".utf8) && host.shell == Array("/s".utf8) && host.channel == .tip)
        #expect(host.accountHome?.first == UInt8(ascii: "/") && host.clickInterval > 0)
    }

    private func differences(_ record: Record) throws -> [String] {
        let root = try temporaryFolder()
        defer { try? FileManager.default.removeItem(at: root) }
        for (name, text) in record.themes { try write(text, to: root.appending(path: "home/.themes/\(name)")) }

        var differences: [String] = []
        for (index, sample) in record.cases.enumerated() {
            var expected = record.base
            let found = try answer(sample, in: root, palette: expected["palette"] ?? [])
            for (key, lines) in sample.out {
                if key.hasSuffix("+") {
                    expected[String(key.dropLast()), default: []] += lines
                } else if key == "palette" {
                    for line in lines { expected[key]?[Int(line.prefix { $0 != "=" })!] = line }
                } else {
                    expected[key] = lines
                }
            }
            // The reader keeps parsed features, bindings and remaps, so it reads the engine's lines again.
            expected["font-feature"] = Owned.features(expected["font-feature"] ?? [])
            expected["keybind"] = Bound.lines(of: Bound.reread(expected["keybind"] ?? [], key: "keybind"))
            expected["key-remap"] = Bound.remaps(expected["key-remap"] ?? [])
            // The engine writes an unset radius on error. YEN keeps the last valid assignment.
            if sample.err.contains(where: { $0.contains(":background-blur") || $0.hasPrefix("background-blur:") }) {
                let (setting, radius) = Self.lastValidBlur(in: found.file)
                expected["background-blur"] = [setting]
                expected["background-blur#c"] = [radius]
            }
            for key in Set(expected.keys).union(found.values.keys) where expected[key] != found.values[key] {
                var (engine, reader) = (expected[key] ?? [], found.values[key] ?? [])
                if ["keybind", "key-remap"].contains(key) {
                    let sets = (CountedSet(engine), CountedSet(reader))
                    (engine, reader) = (sets.0.minus(sets.1), sets.1.minus(sets.0))
                }
                differences.append("\(index) \(key): engine \(engine), reader \(reader)")
            }
            // The reader does not know what else a path is, nor the name of each cause.
            let errors = CountedSet(found.errors.map(Shown.text)), wanted = CountedSet(sample.err.map {
                Shown.text($0).replacing(/(file type is|it is a) \w+$/, with: "it is not a file").replacing(/: error.NotDir$/, with: "")
            })
            if errors.counts != wanted.counts {
                differences.append("\(index) errors: engine \(wanted.minus(errors)), reader \(errors.minus(wanted))")
            }
        }
        return differences
    }

    private static func lastValidBlur(in file: ConfigurationFile) -> (String, String) {
        for entry in file.entries.reversed() where entry.key == "background-blur" || entry.key == "background-blur-radius" {
            switch entry.value {
            case nil, "1", "t", "T", "true": return ("true", "20")
            case "", "0", "f", "F", "false": return ("false", "0")
            case "macos-glass-regular": return ("macos-glass-regular", "-1")
            case "macos-glass-clear": return ("macos-glass-clear", "-2")
            case let value?:
                if let radius: UInt8 = ConfigurationInteger.parse(value.utf8) { return (String(radius), String(radius)) }
            }
        }
        return ("false", "0")
    }

    /// Lines that stop the engine itself.
    @Test func vtConfigurationReportsWhatTheEngineCannot() {
        #expect(errors("background-image") == ["x:1:background-image: value required"])
        #expect(errors("bell-audio-path") == ["x:1:bell-audio-path: value required"])
        #expect(errors("background-image = ?\nbell-audio-path = ?") == [])
        let action = "title:x,action:\"cursor_key:normal:a,application:b\""
        #expect(errors("command-palette-entry = \(action)")
            == ["x:1:command-palette-entry: invalid value \"\(action)\""])
    }

    /// The engine gives these two errors no line. The reader names the line that set the path.
    @Test func vtConfigurationNamesTheLineOfAPathThatDoesNotResolve() throws {
        let root = try temporaryFolder()
        defer {
            _ = chmod(root.appending(path: "locked").path, 0o755)
            try? FileManager.default.removeItem(at: root)
        }
        try write("x", to: root.appending(path: "locked/x"))
        try #require(chmod(root.appending(path: "locked").path, 0) == 0)
        try write("title = a\nbackground-image = locked/x\ncustom-shader = config.yen/x",
                  to: root.appending(path: "config.yen"))
        let main = Array(root.appending(path: "config.yen").path.utf8)
        let file = ConfigurationTraversal.load(rootBytes: main).file
        let result = ConfigurationValues.resolve(file, themesDiffer: false, host: Self.host)
        #expect(result.diagnostics.map { "\($0)".replacing(root.path + "/", with: "") } == [
            "config.yen:2:background-image: error resolving file path locked/x: error.AccessDenied",
            "config.yen:3:custom-shader: error resolving file path config.yen/x"
        ])
        #expect(result.values.backgroundImage?.bytes == [] && result.values.customShader.items.map(\.bytes) == [[]])
    }

    /// An empty first root gives no folder, and a folder need not be UTF-8.
    @Test func vtConfigurationResolvesThemePathsFromTheFirstFileWithText() throws {
        var user = ConfigurationFile()
        let folder = Array("/b\u{e9}".unicodeScalars.map { UInt8($0.value) })
        let inputs = [(Array("/a".utf8), ""), (folder, "# note"), (Array("/c".utf8), "a")]
        for (path, text) in inputs {
            var input = Optional(Array(text.utf8))
            _ = user.append(source: "/x", folder: path) { defer { input = nil }; return input }
        }
        var file = ConfigurationFile()
        var input = Optional(Array("background-image = p".utf8))
        _ = file.append(source: "/theme/x", kind: .theme) { defer { input = nil }; return input }
        file.replay(user)
        let result = ConfigurationValues.resolve(file, themesDiffer: false, host: Self.host) { _, _ in
            .failure(.missing)
        }
        #expect(result.values.backgroundImage?.bytes == folder + Array("/p".utf8))
    }

    private func errors(_ text: String) -> [String] {
        ConfigurationValues.resolve(ConfigurationFile(text, source: "x"), themesDiffer: false, host: Self.host)
            .diagnostics.map { "\($0)" }
    }

    // MARK: The reader's answer

    private func answer(_ sample: Record.Case, in root: URL, palette: [String]) throws
        -> (values: [String: [String]], errors: [String], file: ConfigurationFile) {
        let dir = root.appending(path: "case/yen")
        try? FileManager.default.removeItem(at: root.appending(path: "case"))
        let home = root.appending(path: sample.support == nil ? "home" : "case/home").path
        func write(_ text: String, _ name: String, in folder: String) throws {
            // A name is Latin-1 text of its bytes, like every other text of a record.
            let name = String(decoding: name.unicodeScalars.map { UInt8($0.value) }, as: UTF8.self)
            try self.write(text.replacing("$HOME", with: home), to: folder + "/" + name)
        }
        try write(sample.in, "config.yen", in: dir.path)
        for (name, text) in sample.files ?? [:] { try write(text, name, in: dir.path) }
        let support = home + "/Library/Application Support/com.yenchat.yen"
        for (name, text) in sample.support ?? [:] { try write(text, name, in: support) }

        var host = Self.host
        host.home = Array(home.utf8)
        host.startedFromCommandLine = sample.app != true
        let main = Array(dir.appending(path: "config.yen").path.utf8)
        let load = if sample.support == nil {
            ConfigurationTraversal.load(rootBytes: main, homeBytes: host.home)
        } else {
            ConfigurationRoots(
                environment: ["HOME": home, "XDG_CONFIG_HOME": root.appending(path: "case").path], homeDirectory: home,
                applicationSupportDirectory: home + "/Library/Application Support", bundleIdentifier: "com.yenchat.yen"
            ).read()
        }
        let theme = load.resolvingTheme(.light, paths: .init(
            user: dir.path + "/themes", bundled: root.appending(path: "case/resources/themes").path, home: home))
        let resolution = theme.values(for: host)
        let plain = { (text: String) in
            guard text.utf8.count > root.path.utf8.count, text.contains(root.path) else { return text }
            return text.replacing(dir.path, with: "$DIR").replacing(home, with: "$HOME")
                .replacing(root.appending(path: "case").path, with: "$UP")
        }
        // The other types keep the place of an error, but not each key and value.
        let written = Dictionary(theme.file.tokens.map(Self.written)) { first, _ in first }
        let bindings = ConfigurationBindings(theme.file)
        let owned = Owned(theme, bindings: bindings, palette: palette)
        var values = owned.values
        for (key, lines) in Shown.lines(of: resolution.values) { values[key] = lines }
        // The engine prints the path that a home name becomes.
        values["theme"] = values["theme"]?.map { $0.replacing("~/", with: home + "/") }
        values["keybind"] = Bound.lines(of: bindings)
        values["key-remap"] = Bound.remaps(of: bindings)
        if values["click-repeat-interval"] == ["\(host.clickInterval)"] { values["click-repeat-interval"] = ["$CLICK"] }
        let ownedErrors = owned.errors.map { error in
            let (key, value) = written["\(error.source):\(error.line)"] ?? ("", "")
            let text = "\(key): \(Owned.message(error.text, key: key, value: value))"
            return Shown.Located(source: error.source, line: error.line, text: text)
        }
        let located = resolution.diagnostics.filter { if case .path = $0.issue { false } else { true } }
        let errors = (ownedErrors + Shown.placed(theme) + located.map(Shown.located)).map { error in
            // After a theme the engine repeats the user's errors without their lines.
            let place = error.source == String(decoding: theme.path ?? [], as: UTF8.self) || theme.path == nil
            let source = place ? "\(Shown.latin(error.source.utf8)):\(error.line):" : ""
            return plain(source + error.text).replacing("$DIR/", with: "", maxReplacements: 1)
        }
        let unplaced = Shown.unplaced(theme, resolution.diagnostics).map { plain(Shown.latin($0.utf8)) }
        return (values.mapValues { $0.map(plain) }, errors + unplaced, theme.file)
    }

    private static func written(_ token: ConfigurationScanner.Token) -> (String, (String, String)) {
        switch token {
        case .entry(let entry):
            ("\(entry.origin.source):\(entry.origin.line)",
             (Shown.latin(entry.key.utf8), Shown.latin((entry.value ?? "").utf8)))
        case .malformed(let origin, let key, let value):
            ("\(origin.source):\(origin.line)", (Shown.latin(key), Shown.latin(value ?? [])))
        }
    }

    private func temporaryFolder() throws -> URL {
        let scratch = ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"] ?? NSTemporaryDirectory()
        let root = URL(filePath: scratch).appending(path: "values-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return URL(filePath: String(cString: realpath(root.path, nil)))
    }

    private func write(_ text: String, to path: URL) throws { try write(text, to: path.path) }

    // A URL would decompose the name, and the engine shows the name on the disk.
    private func write(_ text: String, to path: String) throws {
        let folder = URL(filePath: path).deletingLastPathComponent()
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = try #require(fopen(path, "w"))
        defer { fclose(file) }
        let bytes = text.unicodeScalars.map { UInt8($0.value) }
        #expect(fwrite(bytes, 1, bytes.count, file) == bytes.count)
    }
}
