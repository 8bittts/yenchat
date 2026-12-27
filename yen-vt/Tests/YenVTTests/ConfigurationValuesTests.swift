import Foundation
import Testing
@testable import YenVT

/// Compares the reader with the engine's recorded answers. `tests/755-vt-config-values.test.ts` proves that the
/// record is still what the pinned engine says. `scripts/rebuild/136-vt-config-answers.ts` adds larger records.
struct ConfigurationValuesTests {
    struct Record: Decodable {
        struct Case: Decodable {
            let `in`: String
            let files: [String: String]?
            let app: Bool?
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
        record.cases = [.init(in: "", files: nil, app: nil, out: [:], err: [])]
        #expect(try differences(record) == [])
        record.base["cursor-opacity"] = ["0.5"]
        #expect(try differences(record) == ["0 cursor-opacity: engine [\"0.5\"], reader [\"1\"]"])
    }

    @Test @MainActor func vtConfigurationHostFollowsTheLaunch() {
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
            // The reader keeps parsed features, and ConfigurationKeyRemapTests covers the remaps.
            expected["font-feature"] = Owned.features(expected["font-feature"] ?? [])
            expected["key-remap"] = nil
            // After an error the engine's blur is half written: a radius it never set.
            if sample.err.contains(where: { $0.contains(":background-blur") }) {
                for key in ["background-blur", "background-blur#c"] { expected[key] = found.values[key] }
            }
            for key in Set(expected.keys).union(found.values.keys) where expected[key] != found.values[key] {
                differences.append("\(index) \(key): engine \(expected[key] ?? []), reader \(found.values[key] ?? [])")
            }
            let errors = CountedSet(found.errors), wanted = CountedSet(sample.err)
            if errors.counts != wanted.counts {
                differences.append("\(index) errors: engine \(wanted.minus(errors)), reader \(errors.minus(wanted))")
            }
        }
        return differences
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
            _ = user.append(source: ConfigurationTraversal.label(path + Array("/x".utf8))) { defer { input = nil }; return input }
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
        -> (values: [String: [String]], errors: [String]) {
        let dir = root.appending(path: "case/yen")
        try? FileManager.default.removeItem(at: root.appending(path: "case"))
        let home = root.appending(path: "home").path
        try write(sample.in.replacing("$HOME", with: home), to: dir.appending(path: "config.yen"))
        for (name, text) in sample.files ?? [:] { try write(text, to: dir.appending(path: name)) }

        var host = Self.host
        host.home = Array(home.utf8)
        host.startedFromCommandLine = sample.app != true
        let main = Array(dir.appending(path: "config.yen").path.utf8)
        let theme = ConfigurationTraversal.load(rootBytes: main, homeBytes: host.home)
            .resolvingTheme(.light, paths: .init(user: "/none", bundled: nil, home: home))
        let resolution = ConfigurationValues.resolve(
            theme.file, themesDiffer: theme.reference.map { $0.light != $0.dark } ?? false, host: host
        )
        let plain = { (text: String) in
            guard text.utf8.count > root.path.utf8.count, text.contains(root.path) else { return text }
            return text.replacing(dir.path, with: "$DIR").replacing(root.appending(path: "case").path, with: "$UP")
                .replacing(home, with: "$HOME")
        }
        // The other types keep the place of an error, but not each key and value.
        let written = Dictionary(theme.file.tokens.map(Self.written)) { first, _ in first }
        let owned = Owned(theme, bindings: ConfigurationBindings(theme.file), palette: palette)
        var values = owned.values
        for (key, lines) in Shown.lines(of: resolution.values) { values[key] = lines }
        if values["click-repeat-interval"] == ["\(host.clickInterval)"] { values["click-repeat-interval"] = ["$CLICK"] }
        let ownedErrors = owned.errors.map { error in
            let (key, value) = written["\(error.source):\(error.line)"] ?? ("", "")
            let text = "\(key): \(Owned.message(error.text, key: key, value: value))"
            return Shown.Located(source: error.source, line: error.line, text: text)
        }
        let errors = (ownedErrors + resolution.diagnostics.map(Shown.located)).map { error in
            // After a theme the engine repeats the user's errors without their lines.
            let place = error.source == String(decoding: theme.path ?? [], as: UTF8.self) || theme.path == nil
            let source = place ? "\(error.source):\(error.line):" : ""
            return plain(source + error.text).replacing("$DIR/", with: "", maxReplacements: 1)
        }
        return (values.mapValues { $0.map(plain) }, errors)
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

    private func write(_ text: String, to path: URL) throws {
        try FileManager.default.createDirectory(at: path.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(text.unicodeScalars.map { UInt8($0.value) }).write(to: path)
    }
}
