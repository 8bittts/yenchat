import CryptoKit
import Foundation
import GhosttyVt
import Testing
@testable import YenVT

/// Runs each recorded command line and compares its status, output, errors and files with the engine's.
/// `scripts/rebuild/138-vt-cli-answers.ts` writes the record, and `tests/761-vt-cli.test.ts` proves that it is current.
struct CLIAnswersTests {
    struct Case: Decodable, CustomTestStringConvertible {
        let args: [String]
        let env: [String: String]?
        let files: [String: String]?
        /// How many seconds ago a file changed.
        /// The width of the terminal, for a case that runs on one.
        let columns: UInt16?
        /// How many lines the terminal got, when `out` has only the first and last 8.
        let lines: Int?
        let status: Int32?
        let out: String
        let err: String
        let after: [String: String?]?

        var testDescription: String {
            (args + (env ?? [:]).sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }).joined(separator: " ")
        }
    }

    static let plainCases = cases.filter { $0.columns == nil }
    static let terminalCases = cases.filter { $0.columns != nil }
    static let cases: [Case] = {
        let path = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "CLIAnswers.json")
        guard let data = try? Data(contentsOf: path) else { return [] }
        return (try? JSONDecoder().decode([Case].self, from: data)) ?? []
    }()

    @Test func linkHelpExplainsWhatTheParserAccepts() throws {
        let home = try CLIHome([".config/yen/config.yen": "link-url = false\n"])
        defer { home.remove() }
        #expect(home.run(["+validate-config"]).status == 0)
        let invalid = try CLIHome([".config/yen/config.yen": "link = custom\n"])
        defer { invalid.remove() }
        #expect(invalid.run(["+validate-config"]).status == 1)
        let link = home.run(["+explain-config", "link"])
        let urls = home.run(["+explain-config", "link-url"])
        let docs = home.run(["+show-config", "--docs"], ["YEN_CLI_SUPPORT_ACTIONS": "1"])
        #expect(link.out.contains("Custom link rules are unsupported"))
        #expect(urls.out.contains("link-url = false"))
        #expect(docs.out.contains("link-url = false"))
        for result in [link, urls, docs] {
            #expect(result.status == 0)
            #expect(!result.out.contains("TODO:"))
            #expect(!result.out.contains("use `link` and disable this"))
        }
    }

    @Test func anActionOfACopyUsesTheFolderOfThatCopy() throws {
        struct Identifiers: Decodable {
            let own, fallback: [String]
        }
        let path = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "BundleIDs.json")
        let ids = try JSONDecoder().decode(Identifiers.self, from: Data(contentsOf: path))
        try #require(!ids.own.isEmpty && !ids.fallback.isEmpty)
        for id in ids.own { try checkFolder(id, id) }
        for id in ids.fallback { try checkFolder(id, "com.yenchat.yen") }
        try checkFolder(nil, "com.yenchat.yen")
    }

    private func checkFolder(_ bundle: String?, _ folder: String) throws {
        let support = "Library/Application Support"
        let field = folder == "com.yenchat.yen" ? "installed" : "copy"
        let home = try CLIHome(["\(support)/\(folder)/config.yen": "\(field) = 1\n",
                                ".config/yen/config.yen": "shared = 1\n", "editor": "#!/bin/sh\nprintf %s \"$1\" > \"$HOME/edited\"\n"])
        defer { home.remove() }
        #expect(home.run(["+validate-config"], bundle: bundle).out == """
            $HOME/.config/yen/config.yen:1:shared: unknown field
            $HOME/\(support)/\(folder)/config.yen:1:\(field): unknown field

            """)
        #expect(home.run(["+edit-config"], ["EDITOR": "$HOME/editor"], bundle: bundle).status == 0)
        #expect(home.text("edited") == "$HOME/\(support)/\(folder)/config.yen")
    }

    @Test(arguments: ["work space", "work\tspace"])
    func editConfigPassesOneFileAfterTheEditorOptions(_ folder: String) throws {
        let file = "\(folder)/yen/config.yen"
        let home = try CLIHome([
            file: "font-size = 12\n",
            "editor": "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$HOME/edited\"\n",
        ])
        defer { home.remove() }
        let result = home.run(["+edit-config"], [
            "XDG_CONFIG_HOME": "$HOME/\(folder)",
            "EDITOR": "./editor --line 20",
        ])
        #expect(result.status == 0)
        #expect(home.text("edited") == "--line\n20\n$HOME/\(file)\n")
    }

    @Test(arguments: ["work space", "work'\u{301}shop"])
    func editConfigKeepsTheShellArgumentsOfTheEditor(_ folder: String) throws {
        let file = "\(folder)/yen/config.yen"
        let home = try CLIHome([
            file: "font-size = 12\n",
            "editor": "#!/bin/sh\nprintf '%s\\000' \"$@\" > \"$HOME/edited\"\n",
        ])
        defer { home.remove() }
        let result = home.run(["+edit-config"], [
            "XDG_CONFIG_HOME": "$HOME/\(folder)",
            "VISUAL": "./editor \"$0\" \"$@\"",
        ])
        #expect(result.status == 0)
        let received = try #require(home.text("edited"))
        #expect(received.utf8.elementsEqual("/bin/sh\0$HOME/\(file)\0".utf8))
    }

    /// The template goes into the folder of the copy, never into the one of the installed app.
    @Test func anActionOfACopyWritesNoFileOfTheInstalledApp() throws {
        let home = try CLIHome([:])
        defer { home.remove() }
        #expect(home.run(["+show-config"], ["YEN_CLI_SUPPORT_ACTIONS": "1"], bundle: "com.yenchat.yenverify").status == 0)
        #expect(home.text("Library/Application Support/com.yenchat.yenverify/config.yen") != nil)
        #expect(home.text("Library/Application Support/com.yenchat.yen/config.yen") == nil)
    }

    @Test func vtCLIAnswersExist() {
        #expect(Self.plainCases.count > 70)
        #expect(Self.terminalCases.count > 6)
    }

    @Test func anActionFailsWhenItCannotWriteItsOutput() throws {
        let home = try CLIHome()
        defer { home.remove() }
        let readOnly = open("/dev/null", O_RDONLY)
        try #require(readOnly >= 0)
        defer { close(readOnly) }

        for args in [["+version"], ["+help"], ["+list-keybinds"], ["+explain-config", "font-size"]] {
            let written = home.run(args)
            try #require(written.status == 0 && !written.out.isEmpty)
            #expect(home.run(args, output: readOnly).status == 1, "\(args)")
        }
        #expect(home.run(["+validate-config"], output: readOnly).status == 0)
    }

    @Test(arguments: [["git", "status"], ["git", "--version"], ["date", "+%s"], ["echo", "+ssh"], ["git", "--help"]],
          [true, false])
    func vtCLIForwardsSSHArguments(_ words: [String], _ separator: Bool) throws {
        let home = try CLIHome(["bin/ssh": "#!/bin/sh\nprintf '%s\\n' \"$@\"\n"])
        defer { home.remove() }
        var options = ["+ssh", "--terminfo=false", "--forward-env=false"]
        if separator { options.append("--") }
        let forwarded = ["host"] + words
        let result = home.run(options + forwarded, ["PATH": "$HOME/bin"])
        #expect(result.status == 0)
        #expect(result.out == forwarded.joined(separator: "\n") + "\n")
    }

    @Test(arguments: plainCases) func vtCLIActionAnswersAsTheEngine(_ sample: Case) throws {
        let home = try CLIHome(sample.files ?? [:])
        defer { home.remove() }
        let found = home.run(sample.args, sample.env ?? [:])
        #expect(found.status == sample.status)
        #expect(found.err == sample.err)
        #expect(Self.comparable(found.out) == Self.comparable(sample.out), "\(found.out.prefix(2000))")
        for (name, text) in sample.after ?? [:] { #expect(home.text(name) == text, "\(name)") }
    }

    /// The two programs may send different bytes, so a terminal of the same width draws both.
    @Test(arguments: terminalCases) func vtCLIActionDrawsAsTheEngine(_ sample: Case) throws {
        let columns = try #require(sample.columns)
        let home = try CLIHome(sample.files ?? [:])
        defer { home.remove() }
        let found = try home.run(sample.args, sample.env ?? [:], columns: columns)
        #expect(found.status == sample.status)
        #expect(found.err == sample.err)
        var lines = found.out.components(separatedBy: "\r\n")
        if let count = sample.lines {
            #expect(lines.count == count)
            lines = lines.prefix(8) + lines.suffix(8)
        }
        let drawn = try Self.drawn(lines.joined(separator: "\r\n"), columns)
        let expected = try Self.drawn(sample.out, columns)
        #expect(drawn.count == expected.count)
        for (line, engine) in zip(drawn, expected) { #expect(line == engine) }
    }

    /// The text and styles on the screen, in one spelling for both programs.
    private static func drawn(_ text: String, _ columns: UInt16) throws -> [String] {
        let size = Geometry(cols: columns, rows: 1000, cellWidth: 8, cellHeight: 16)
        let screen = try TerminalCore(geometry: size, scrollback: .reference, label: "cli")
        screen.write(Array(text.utf8))
        return try lines(of: screen)
    }

    static func lines(of screen: TerminalCore) throws -> [String] {
        try screen.perform { terminal in
            var formatter: GhosttyFormatter?
            try vt(ghostty_formatter_terminal_new(nil, &formatter, terminal), "formatter_terminal_new")
            defer { ghostty_formatter_free(formatter) }
            var format = GHOSTTY_FORMATTER_FORMAT_HTML, trims = true
            try vt(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_EMIT, &format), "formatter_set(EMIT)")
            try vt(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_TRIM, &trims), "formatter_set(TRIM)")
            var bytes: UnsafeMutablePointer<UInt8>?, count = 0
            try vt(ghostty_formatter_format_alloc(formatter, nil, &bytes, &count), "formatter_format_alloc")
            defer { ghostty_free(nil, bytes, count) }
            let html = String(decoding: UnsafeBufferPointer(start: bytes, count: count), as: UTF8.self)
            let page = html.components(separatedBy: #"<div style="font-family: monospace; white-space: pre;">"#)
            let text = try #require(page.dropFirst().first?.dropLast("</div>".count))
            // The engine fills the rest of a line with plain spaces, which look like empty cells.
            return text.components(separatedBy: "\n").map { $0.replacing(/\ +$/, with: "") }
        }
    }

    @Test func crashReportsShowNoControlBytesAndNameAFolderThatDoesNotOpen() throws {
        let support = ["YEN_CLI_SUPPORT_ACTIONS": "1"], folder = "Library/Logs/DiagnosticReports"
        let home = try CLIHome(["\(folder)/yen-a\u{1b}[2Jb.ips": "x"])
        defer { home.remove() }
        #expect(try home.run(["+crash-report"], support, columns: 80).out.contains("yen-a[2Jb.ips ("))
        #expect(home.run(["+crash-report"], support).out.contains("yen-a\u{1b}[2Jb.ips ("))
        for closed in [folder, "Library/Logs"] {
            chmod("\(home.path)/\(closed)", 0)
            let found = try home.run(["+crash-report"], support, columns: 80)
            chmod("\(home.path)/\(closed)", 0o755)
            #expect(found.status == 1)
            #expect(found.err.hasPrefix("Unable to read $HOME/\(folder): "), "\(found.err)")
            #expect(!found.out.contains("No crash reports!"))
        }
    }

    /// The engine pages a long text and names an empty crash folder only on a terminal.
    @Test func vtCLIActionsKnowATerminal() throws {
        let home = try CLIHome(["pager": "#!/bin/sh\ncat > \"$HOME/paged\"\necho shown\n"])
        defer { home.remove() }
        var master: Int32 = 0, terminal: Int32 = 0
        try #require(openpty(&master, &terminal, nil, nil, nil) == 0)
        defer { [master, terminal].forEach { close($0) } }
        // A missing pager must fail this test and not wait for a reader.
        [master, terminal].forEach { _ = fcntl($0, F_SETFL, O_NONBLOCK) }
        let shown = {
            var bytes = [UInt8](repeating: 0, count: 1000)
            let count = read(master, &bytes, bytes.count)
            return String(decoding: bytes.prefix(max(0, count)), as: UTF8.self)
        }

        let support = ["YEN_CLI_SUPPORT_ACTIONS": "1", "PAGER": "$HOME/pager"]
        #expect(home.run(["+show-config", "--default"], support, output: terminal).status == 0)
        #expect(shown() == "shown\r\n")
        #expect(home.text("paged") == home.run(["+show-config", "--default"], support).out)
        #expect(home.run(["+crash-report"], support, output: terminal).status == 0)
        #expect(shown() == "No crash reports!\r\n")
    }

    /// The engine has no limit, so its record has no such case.
    @Test(arguments: [
        ["config.yen": "big"], ["config.yen": "theme", "themes/red": "small"], ["config.yen": "theme", "themes/red": "big"],
        ["config.yen": "include", "more": "big", "themes/red": "small"]
    ]) func vtCLIValidateConfigNamesAFileAboveTheLimit(_ files: [String: String]) throws {
        let big = String(repeating: "# a comment\n", count: 400_000)
        let texts = ["big": big, "small": "foreground = red\n", "theme": "theme = red\n",
                     "include": "theme = red\nconfig-file = more\n"]
        let home = try CLIHome(Dictionary(uniqueKeysWithValues: files.map { (".config/yen/\($0)", texts[$1] ?? "") }))
        defer { home.remove() }
        let tooLarge = files.first { $0.value == "big" }?.key
        for arguments in [["+validate-config"], ["+validate-config", "--config-file=\(home.path)/.config/yen/config.yen"]] {
            let found = home.run(arguments)
            #expect(found.status == (tooLarge == nil ? 0 : 1))
            let lines = found.out.split(separator: "\n").filter { $0.contains("is too large, and the rest of it is not read") }
            #expect(lines.count == (tooLarge == nil ? 0 : 1))
            #expect(lines.allSatisfy { $0.contains("/.config/yen/\(tooLarge ?? ""):") })
        }
    }

    /// macOS writes the reports. The ages read as the engine writes them (cli/crash_report.zig).
    @Test func vtCLICrashReportListsTheReportsOfTheSystem() throws {
        let reports = "Library/Logs/DiagnosticReports"
        let ages = ["yen-b.ips": 40_000_030.0, "yen-a.ips": 700_030, "yen-minute.ips": 90, "yen-later.ips": -9000]
        let others = ["\(reports)/Safari-1.ips", "\(reports)/yenverify-1.ips", "\(reports)/zmx-1.ips",
                      "\(reports)/yen-1.diag", "\(reports)/yen-2.ips/inner", ".local/state/yen/crash/old.yencrash"]
        let home = try CLIHome(Dictionary(uniqueKeysWithValues: (ages.keys.map { "\(reports)/\($0)" } + others).map { ($0, "x") }))
        defer { home.remove() }
        for (name, age) in ages { try home.age("\(reports)/\(name)", age) }
        let found = home.run(["+crash-report"], ["YEN_CLI_SUPPORT_ACTIONS": "1"])
        #expect(found.out == """
            yen-later.ips (now)
            yen-minute.ips (1m $S ago)
            yen-a.ips (1w 1d 2h 27m $S ago)
            yen-b.ips (1y 13w 6d 23h 7m $S ago)

            """)
        let help = home.run(["+crash-report", "--help"], ["YEN_CLI_SUPPORT_ACTIONS": "1"]).out
        #expect(help.contains("~/Library/Logs/DiagnosticReports") && !help.contains(".local/state"))
        #expect(!help.contains("send"))
    }

    /// The build lines name parts that this program does not have, so only the version above them must agree.
    private static func comparable(_ text: String) -> String {
        if text.hasPrefix("sha256:") { return text }
        if text.count >= 20_000 {
            let digest = SHA256.hash(data: Data(text.utf8))
            return "sha256:" + digest.map { ($0 < 16 ? "0" : "") + String($0, radix: 16) }.joined()
        }
        guard text.hasPrefix("YEN "), let end = text.range(of: "\nBuild Config\n") else { return text }
        return String(text[..<end.upperBound])
    }
}

/// A private home with the paths and variables of the recording script.
struct CLIHome {
    let path: String

    init(_ files: [String: String] = [:]) throws {
        let folder = Fixture.scratch.appendingPathComponent("cli-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder.appending(path: "tmp"), withIntermediateDirectories: true)
        path = String(cString: realpath(folder.path, nil))
        for (name, text) in files {
            let file = URL(filePath: path).appending(path: name)
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            let now = Int(Date().timeIntervalSince1970)
            let aged = text.replacing("$HOME", with: path).replacing(/\$NOW-(\d+)/) { "\(now - (Int($0.1) ?? 0))" }
            try Data(aged.utf8).write(to: file)
            if text.hasPrefix("#!") { chmod(file.path, 0o755) }
        }
    }

    func age(_ name: String, _ seconds: Double) throws {
        let time = Date(timeIntervalSinceNow: -seconds)
        try FileManager.default.setAttributes([.modificationDate: time], ofItemAtPath: "\(path)/\(name)")
    }

    func remove() { try? FileManager.default.removeItem(atPath: path) }

    func text(_ name: String) -> String? {
        guard let text = try? String(contentsOfFile: "\(path)/\(name)", encoding: .utf8) else { return nil }
        // The engine writes its cache in the order of a hash map.
        guard name.hasSuffix("/ssh_cache") else { return plain(text) }
        return plain(text).split(separator: "\n", omittingEmptySubsequences: false)
            .sorted { $0.utf16.lexicographicallyPrecedes($1.utf16) }.joined(separator: "\n")
    }

    func plain(_ text: String) -> String {
        text.replacing(path, with: "$HOME").replacing("click-repeat-interval = 321\n", with: "click-repeat-interval = $CLICK\n")
            .replacing(/yen-ssh-[\w-]{22}/, with: "yen-ssh-ID").replacing(/\|(1[789]|9)\d{8}\|/, with: "|$NOW|")
            .replacing(/20[0-4]\d-\d\d-\d\dT[\d:]{8}Z/, with: "$DATE")
            .replacing(/\ \d+s ago\)/, with: " $S ago)")
    }

    /// Runs the program that would replace this one, in the private home.
    private func run(_ command: [String], _ environment: [String: String]) -> CLISystem.Replacement {
        let process = Process()
        process.executableURL = URL(filePath: command[0])
        process.arguments = Array(command.dropFirst())
        process.environment = environment
        process.currentDirectoryURL = URL(filePath: path)
        do { try process.run() } catch { return .failed(errno: ENOENT) }
        process.waitUntilExit()
        return .status(process.terminationStatus)
    }

    /// Runs with the output on a terminal of this width.
    func run(
        _ arguments: [String], _ extra: [String: String], columns: UInt16
    ) throws -> (status: Int32?, out: String, err: String) {
        var master: Int32 = 0, terminal: Int32 = 0
        var size = winsize(ws_row: 60, ws_col: columns, ws_xpixel: 0, ws_ypixel: 0)
        try #require(openpty(&master, &terminal, nil, nil, &size) == 0)
        let reader = FileHandle(fileDescriptor: master, closeOnDealloc: true)
        let read = DispatchSemaphore(value: 0)
        nonisolated(unsafe) var bytes = Data()
        DispatchQueue.global().async {
            while let more = try? reader.read(upToCount: 65536), !more.isEmpty { bytes += more }
            read.signal()
        }
        let found = run(arguments, extra, output: terminal)
        close(terminal)
        try #require(read.wait(timeout: .now() + 10) == .success)
        return (found.status, plain(String(decoding: bytes, as: UTF8.self)), found.err)
    }

    func run(
        _ arguments: [String], _ extra: [String: String] = [:], input: Int32? = nil, output: Int32? = nil,
        bundle: String? = nil
    ) -> (status: Int32?, out: String, err: String) {
        var environment = ["CFFIXED_USER_HOME": path, "HOME": path, "PATH": "/usr/bin:/bin", "SHELL": "/bin/zsh",
                           "TMPDIR": "\(path)/tmp", "XDG_CACHE_HOME": "\(path)/.cache",
                           "XDG_CONFIG_HOME": "\(path)/.config", "XDG_STATE_HOME": "\(path)/.local/state"]
        environment.merge(extra.mapValues { $0.replacing("$HOME", with: path) }) { $1 }
        let place = { (text: String) in text.replacing("$HOME", with: path) }
        var host = ConfigurationValuesTests.host
        host.home = Array(path.utf8)
        host.shell = Array("/bin/zsh".utf8)
        var system = CLISystem(
            arguments: arguments.map(place), environment: environment, version: "2.0.0", host: host,
            support: "\(path)/Library/Application Support", resources: environment["YEN_RESOURCES_DIR"]
        )
        system.bundle = bundle
        system.directory = path
        system.fonts = TextReference.shipped
        let nothing = open("/dev/null", O_RDONLY)
        system.input = input ?? nothing
        let file = open("\(path)/tmp/out", O_CREAT | O_TRUNC | O_WRONLY | O_APPEND, 0o600)
        system.error = open("\(path)/tmp/err", O_CREAT | O_TRUNC | O_WRONLY | O_APPEND, 0o600)
        system.output = output ?? file
        defer { [nothing, file, system.error].forEach { close($0) } }
        system.replaceProcess = { command in run(command, environment) }
        let status = CLIAction.run(system)
        return (status, text("tmp/out") ?? "", text("tmp/err") ?? "")
    }
}
