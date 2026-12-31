import Foundation
import GhosttyVt
import Testing
@testable import YenVT

/// Types the recorded keys into the theme preview on a terminal and compares each frame with the engine's.
/// `scripts/rebuild/138-vt-cli-answers.ts` writes the record, and `tests/761-vt-cli.test.ts` proves that it is current.
struct ThemePreviewTests {
    struct Record: Decodable {
        /// The recorded path appears in visible text, links and the clipboard.
        let folder: String
        let themes: [String: String]
        let broken: Broken
        let cases: [Case]
    }

    /// The engine draws the errors of a theme from memory that it used again. These are the real ones.
    struct Broken: Decodable {
        let name: String
        let errors: [String]
    }

    struct Case: Decodable, CustomTestStringConvertible {
        let name: String
        let args: [String]
        let columns, rows: UInt16
        /// The answers of the terminal, and then what a person types before each frame.
        let steps, frames: [String]
        let after: [String: String?]?

        var testDescription: String { name }
    }

    static let record: Record? = {
        let path = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "ThemePreview.json")
        return try? JSONDecoder().decode(Record.self, from: Data(contentsOf: path))
    }()

    @Test func vtThemePreviewRecordExists() {
        #expect((Self.record?.cases.count ?? 0) > 20)
    }

    private func stage(_ record: Record, in themes: URL) throws {
        try FileManager.default.createDirectory(at: themes, withIntermediateDirectories: true)
        for (name, text) in record.themes {
            // Foundation decomposes the filename when creating it. The preview also links its exact bytes.
            let fd = open("\(themes.path)/\(name)", O_WRONLY | O_CREAT | O_EXCL, 0o600)
            try #require(fd >= 0)
            let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            try file.write(contentsOf: Data(text.utf8))
            try file.close()
        }
    }

    @Test func vtThemePreviewKeepsTheRecordedFilenameBytes() throws {
        let record = try #require(Self.record)
        let home = try CLIHome()
        defer { home.remove() }
        let themes = URL(filePath: home.path).appending(path: "themes")
        try stage(record, in: themes)
        let actual = try FileManager.default.contentsOfDirectory(atPath: themes.path)
        #expect(Set(actual.map { Data($0.utf8) }) == Set(record.themes.keys.map { Data($0.utf8) }))
    }

    @Test(arguments: record?.cases ?? []) func vtThemePreviewDrawsAsTheEngine(_ sample: Case) throws {
        let record = try #require(Self.record)
        var template = Array("/private/tmp/yen-themes-swXXXXXX".utf8CString)
        let folder = String(cString: try #require(mkdtemp(&template)))
        defer { try? FileManager.default.removeItem(atPath: folder) }
        try stage(record, in: URL(filePath: folder).appending(path: "themes"))
        // Keep the drawn width and the base64 boundary of the path copied with C.
        try #require(folder.utf8.count == record.folder.utf8.count && (folder.utf8.count + 1).isMultiple(of: 3))
        let old = Data((record.folder + "/").utf8).base64EncodedString()
        let new = Data((folder + "/").utf8).base64EncodedString()
        let frames = sample.frames.map { $0.replacing(record.folder, with: folder).replacing(old, with: new) }
        let home = try CLIHome([:])
        defer { home.remove() }
        let terminal = try PreviewTerminal(columns: sample.columns, rows: sample.rows)
        let engine = try PreviewTerminal.screen(columns: sample.columns, rows: sample.rows)
        terminal.start(home, sample.args, ["YEN_RESOURCES_DIR": folder])
        var output = try terminal.frame(), errorFrames = 0
        for (index, (keys, frame)) in zip(sample.steps, frames).enumerated() {
            engine.write(Array(frame.replacing("␛", with: "\u{1b}").utf8))
            if index == sample.steps.count - 1 {
                terminal.type(keys)
                #expect(try terminal.end() == 0)
            } else if index > 0 || keys.contains("[?997") {
                terminal.type(keys)
                output += try terminal.frame()
            }
            let (ours, theirs) = try (PreviewTerminal.state(terminal.screen), PreviewTerminal.state(engine))
            #expect(ours.cursor == theirs.cursor, "step \(index)")
            let hasErrors = ours.lines.contains { $0.contains("Problems were encountered") }
            let differs = zip(ours.lines, theirs.lines).enumerated().first { row, lines in
                lines.0 != lines.1 && !(hasErrors && (6..<6 + record.broken.errors.count).contains(row))
            }
            if hasErrors {
                errorFrames += 1
                for (line, error) in zip(ours.lines[6...], record.broken.errors) {
                    // The path is 3 rows above.
                    let text = error.replacing("\(record.folder)/themes/\(record.broken.name):", with: "")
                    #expect(text != error && line.contains(">\(text.replacing("\"", with: "&quot;"))</div>"), "\(line)")
                }
            }
            if let (row, lines) = differs {
                Issue.record("step \(index) row \(row)\n\(lines.0)\n\(lines.1)")
                break
            }
            #expect(ours.lines.count == theirs.lines.count)
            #expect(ours.links == theirs.links, "step \(index)")
        }
        #expect(errorFrames == (sample.name == "a theme with errors" ? 1 : 0))
        let copies = { (text: String) in text.matches(of: /\]52;c;[A-Za-z0-9+\/=]+/).map { String($0.0) } }
        #expect(copies(output) == copies(frames.joined()))
        for (name, text) in sample.after ?? [:] { #expect(home.text(name) == text, "\(name)") }
    }

    /// What a terminal shows and does after the preview must be what it was before, however it ends.
    @Test(arguments: ["q", "\u{1b}", "\u{3}", "\u{1b}[27u", "\u{1b}[99;5u", "SIGTERM", "SIGHUP"])
    func vtThemePreviewGivesTheTerminalBack(_ end: String) throws {
        let home = try CLIHome(["res/themes/one": "background = #102030\n"])
        defer { home.remove() }
        let terminal = try PreviewTerminal(columns: 80, rows: 24)
        terminal.screen.write(Array("a line\r\n$ yen +list-themes\r\n".utf8))
        let (screen, settings) = try (PreviewTerminal.state(terminal.screen), terminal.settings)
        let handlers = Self.handlers
        terminal.start(home, ["+list-themes"], ["YEN_RESOURCES_DIR": "$HOME/res"])
        _ = try terminal.frame()
        let during = try PreviewTerminal.state(terminal.screen)
        #expect(during.modes == [true, true, true, true, true])
        #expect(terminal.settings != settings)
        switch end {
        case "SIGTERM": kill(getpid(), SIGTERM)
        case "SIGHUP": kill(getpid(), SIGHUP)
        default: terminal.type(end)
        }
        let status: Int32? = switch end {
        case "SIGTERM": 128 + SIGTERM
        case "SIGHUP": 128 + SIGHUP
        default: 0
        }
        #expect(try terminal.end() == status)
        #expect(try PreviewTerminal.state(terminal.screen) == screen)
        #expect(terminal.settings == settings)
        #expect(Self.handlers == handlers)
    }

    private static var handlers: [UInt] {
        [SIGHUP, SIGINT, SIGQUIT, SIGTERM].map { signal in
            var action = sigaction()
            sigaction(signal, nil, &action)
            return unsafeBitCast(action.__sigaction_u.__sa_handler, to: UInt.self)
        }
    }

    @Test func vtThemePreviewEndsWhenItCannotWrite() throws {
        let home = try CLIHome(["res/themes/one": "background = #102030\n"])
        defer { home.remove() }
        let (keyboard, display) = try (PreviewTerminal(columns: 80, rows: 24), PreviewTerminal(columns: 80, rows: 24))
        let settings = keyboard.settings
        keyboard.start(home, ["+list-themes"], ["YEN_RESOURCES_DIR": "$HOME/res"], output: display)
        _ = try display.frame()
        display.closeWindow()
        keyboard.type("j")
        #expect(try keyboard.end() == 1)
        #expect(keyboard.settings == settings)
    }

    @Test func vtThemePreviewFollowsTheWindow() throws {
        let home = try CLIHome(["res/themes/one": "background = #102030\n"])
        defer { home.remove() }
        let terminal = try PreviewTerminal(columns: 80, rows: 24)
        terminal.start(home, ["+list-themes"], ["YEN_RESOURCES_DIR": "$HOME/res"])
        _ = try terminal.frame()
        for (columns, rows) in [(100, 30), (33, 3), (32, 2), (5, 1), (1, 1), (41, 4)] as [(UInt16, UInt16)] {
            terminal.resize(columns: columns, rows: rows)
            #expect(try terminal.frame().contains("\u{1b}[\(rows);1H"))
            // No size of a window stops the program.
            for key in ["?", "?", "/", "e", "\r", "\r", "\r"] {
                terminal.type(key)
                #expect(try terminal.frame().contains("\u{1b}[\(rows);1H"))
            }
            terminal.type("\u{18}")
            _ = try terminal.frame()
        }
        terminal.type("q")
        #expect(try terminal.end() == 0)
    }

    /// A theme is a file from anywhere, and the terminal must not act on its name, its path or its text.
    @Test func vtThemePreviewShowsNoControlBytes() throws {
        let names = ["a\u{1b}]0;x\u{7}b", "c\nd", "e\u{9b}31mf", "g\u{7f}h", "i\rj", "k%\u{1b}\\l"]
        let text = "background = \u{1b}[31m\nnon\u{1b}sense = \u{9b}1\u{7}\n"
        let folder = "r\u{1b}es"
        let home = try CLIHome(Dictionary(uniqueKeysWithValues: names.map { ("\(folder)/themes/\($0)", text) }))
        defer { home.remove() }
        let terminal = try PreviewTerminal(columns: 200, rows: 40)
        terminal.start(home, ["+list-themes"], ["YEN_RESOURCES_DIR": "$HOME/\(folder)"])
        var output = try terminal.frame()
        #expect(try PreviewTerminal.state(terminal.screen).lines.joined().contains("a]0;xb"))
        for key in ["C", "\r", "\r"] + names.map({ _ in "j" }) {
            terminal.type(key)
            output += try terminal.frame()
        }
        terminal.type("q")
        #expect(try terminal.end() == 0)
        let sequence = /\x1b(\[[0-9;:?<>]*[A-Za-z]|\](8;;[!-~]*|2;YEN Theme Preview|52;c;[A-Za-z0-9+\/=]*)\x1b\\)/
        #expect(output.contains(sequence))
        let rest = output.replacing(sequence, with: "")
        #expect(!rest.unicodeScalars.contains { $0.properties.generalCategory == .control })

        let list = try home.run(["+list-themes", "--path"], ["YEN_RESOURCES_DIR": "$HOME/\(folder)"], columns: 200).out
        #expect(list.contains("a]0;xb (resources)"))
        #expect(!list.replacing("\r\n", with: "").unicodeScalars.contains { $0.properties.generalCategory == .control })
        // A program that reads the list needs the real names.
        #expect(home.run(["+list-themes"], ["YEN_RESOURCES_DIR": "$HOME/\(folder)"]).out.contains(names[0]))
    }

    /// Keys need a terminal too, so an input from a file gets the plain list.
    @Test func vtThemePreviewNeedsTwoTerminals() throws {
        let home = try CLIHome(["res/themes/one": "background = #102030\n"])
        defer { home.remove() }
        let environment = ["YEN_RESOURCES_DIR": "$HOME/res"]
        #expect(try home.run(["+list-themes"], environment, columns: 80).out == "one (resources)\r\n")
        for (arguments, output) in [(["+list-themes", "--plain"], true), (["+list-themes"], false)] {
            let terminal = try PreviewTerminal(columns: 80, rows: 24)
            terminal.start(home, arguments, environment, toFile: !output)
            #expect(try terminal.end() == 0)
            #expect(terminal.received == (output ? "one (resources)\r\n" : ""))
        }
    }

    @Test func vtThemePreviewKeepsAThemeThatDoesNotOpen() throws {
        let home = try CLIHome(["res/themes/b": "background = #102030\n", "res/themes/empty": ""])
        defer { home.remove() }
        symlink("nowhere", "\(home.path)/res/themes/a")
        let terminal = try PreviewTerminal(columns: 200, rows: 24)
        terminal.start(home, ["+list-themes"], ["YEN_RESOURCES_DIR": "$HOME/res"])
        _ = try terminal.frame()
        let shown = try PreviewTerminal.state(terminal.screen).lines.joined()
        #expect(shown.contains("Unable to open a from:"))
        #expect(shown.contains("error.FileNotFound"))
        terminal.type("G")
        _ = try terminal.frame()
        #expect(try PreviewTerminal.state(terminal.screen).lines.joined().contains("error.FileIsEmpty"))
        terminal.type("q")
        #expect(try terminal.end() == 0)
    }

    /// The engine counts the bytes of the name, so its row has a gap.
    @Test func vtThemePreviewFillsTheRowOfTheSelectedTheme() throws {
        let home = try CLIHome(["res/themes/夜 café": "background = #102030\n"])
        defer { home.remove() }
        let terminal = try PreviewTerminal(columns: 80, rows: 24)
        terminal.start(home, ["+list-themes"], ["YEN_RESOURCES_DIR": "$HOME/res"])
        _ = try terminal.frame()
        let row = try PreviewTerminal.state(terminal.screen).lines[0]
        #expect(row.contains(">&#10095; &#22812; cafe&#769;\(String(repeating: " ", count: 21)) &#10094;</div>"), "\(row)")
        terminal.type("q")
        #expect(try terminal.end() == 0)
    }

    @Test(arguments: ["free", "linked", "locked", "bad name"]) func vtThemePreviewWritesTheTheme(_ place: String) throws {
        let name = place == "bad name" ? "a\nkeybind = clear" : "one"
        let support = "Library/Application Support/com.yenchat.yen"
        let home = try CLIHome(["res/themes/\(name)": "background = #102030\n", "\(support)/config.yen": "title = x\n",
                                "real": "theme = old\n"])
        defer { home.remove() }
        let folder = "\(home.path)/\(support)"
        mkdir("\(folder)/auto", 0o755)
        if place == "linked" { symlink("\(home.path)/real", "\(folder)/auto/theme.yen") }
        if place == "locked" { chmod("\(folder)/auto", 0o555) }
        defer { chmod("\(folder)/auto", 0o755) }
        let terminal = try PreviewTerminal(columns: 120, rows: 40)
        terminal.start(home, ["+list-themes"], ["YEN_RESOURCES_DIR": "$HOME/res"])
        _ = try terminal.frame()
        for key in ["\r", "w"] {
            terminal.type(key)
            _ = try terminal.frame()
        }
        let shown = try PreviewTerminal.state(terminal.screen).lines.joined()
        let writes = ["free", "linked"].contains(place)
        #expect(shown.contains("color: rgb(255, 0, 0)") == !writes, "\(shown)")
        #expect(home.text("\(support)/auto/theme.yen") == (writes ? "theme = one\n" : nil))
        #expect(home.text("real") == (place == "linked" ? "theme = one\n" : "theme = old\n"))
        #expect(try FileManager.default.contentsOfDirectory(atPath: "\(folder)/auto").count == (writes ? 1 : 0))
        terminal.type("q")
        #expect(try terminal.end() == 0)
    }

    /// The file keeps its place and mode, as list_themes.zig:220 opens it to write. A link can lead to the configuration.
    @Test(arguments: ["read only", "private", "new", "folder", "configuration", "hard link"])
    func vtThemePreviewWritesInPlace(_ place: String) throws {
        let support = "Library/Application Support/com.yenchat.yen"
        let home = try CLIHome(["res/themes/one": "background = #102030\n", "\(support)/config.yen": "title = x\n"])
        defer { home.remove() }
        let folder = "\(home.path)/\(support)", file = "\(folder)/auto/theme.yen"
        mkdir("\(folder)/auto", 0o755)
        func old(_ mode: mode_t) throws {
            try Data("theme = a longer old name\n".utf8).write(to: URL(filePath: file))
            chmod(file, mode)
        }
        switch place {
        case "read only": try old(0o444)
        case "private": try old(0o600)
        case "new": symlink("\(home.path)/kept.yen", file)
        case "folder": mkdir(file, 0o755)
        case "configuration": symlink("../config.yen", file)
        default: link("\(folder)/config.yen", file)
        }
        func info() -> [UInt64] {
            var info = stat()
            lstat(file, &info)
            return [UInt64(info.st_mode), info.st_ino]
        }
        let before = info()
        let terminal = try PreviewTerminal(columns: 120, rows: 40)
        terminal.start(home, ["+list-themes"], ["YEN_RESOURCES_DIR": "$HOME/res"])
        _ = try terminal.frame()
        for key in ["\r", "w"] {
            terminal.type(key)
            _ = try terminal.frame()
        }
        let shown = try PreviewTerminal.state(terminal.screen).lines.joined()
        let writes = ["private", "new"].contains(place)
        #expect(shown.contains("color: rgb(255, 0, 0)") == !writes, "\(shown)")
        #expect(info() == before)
        #expect(home.text("\(support)/config.yen") == "title = x\n")
        #expect(home.text("kept.yen") == (place == "new" ? "theme = one\n" : nil))
        if place == "private" { #expect(home.text("\(support)/auto/theme.yen") == "theme = one\n") }
        if place == "read only" { #expect(home.text("\(support)/auto/theme.yen") == "theme = a longer old name\n") }
        if ["configuration", "hard link"].contains(place) { #expect(shown.contains("your configuration")) }
        terminal.type("q")
        #expect(try terminal.end() == 0)
    }

    /// kqueue refuses /dev/tty, so the preview reads the terminal behind it. A child process can have its own one.
    /// An exit test cannot do this: its child starts without the sanitizer's library, and the sanitizer then ends it.
    @Test func vtThemePreviewReadsKeysFromTheControllingTerminal() throws {
        let marker = "YEN_VT_TERMINAL_CHILD", receipt = "Verified keys from the controlling terminal"
        if ProcessInfo.processInfo.environment[marker] == "1" {
            try Self.readKeysFromTheControllingTerminal()
            return print(receipt)
        }
        let child = try TestChild.process("ThemePreviewTests/vtThemePreviewReadsKeysFromTheControllingTerminal", [marker: "1"])
        let output = Pipe()
        child.standardOutput = output
        child.standardError = output
        try child.run()
        let log = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        child.waitUntilExit()
        try #require(child.terminationReason == .exit && child.terminationStatus == 0, "\(log)")
        try #require(!log.contains("WARNING: ThreadSanitizer"), "\(log)")
        try #require(log.split(separator: "\n").contains(Substring(receipt)), "\(log)")
    }

    private static func readKeysFromTheControllingTerminal() throws {
        let home = try CLIHome(["res/themes/one": "background = #102030\n"])
        defer { home.remove() }
        let terminal = try PreviewTerminal(columns: 80, rows: 24)
        // The end of the test closes the terminal of this session.
        signal(SIGHUP, SIG_IGN)
        let input = try terminal.control(), settings = terminal.settings
        terminal.start(home, ["+list-themes"], ["YEN_RESOURCES_DIR": "$HOME/res"], input: input)
        _ = try terminal.frame()
        terminal.type("q")
        try #require(try terminal.end() == 0)
        try #require(terminal.settings == settings)
    }

    @Test func vtThemePreviewSaysWhyItCannotReadKeys() throws {
        let home = try CLIHome()
        defer { home.remove() }
        let file = "\(home.path)/err"
        var system = CLISystem(arguments: [], environment: [:], version: "2.0.0", host: ConfigurationValuesTests.host,
                               support: home.path, resources: nil)
        system.input = -1
        system.error = open(file, O_CREAT | O_WRONLY, 0o600)
        defer { close(system.error) }
        let preview = ThemePreview(themes: [], filter: .all) { ThemeFile($0, system) }
        #expect(system.show(preview) == 1)
        #expect(home.text("err") == "The preview cannot read keys from this input: Bad file descriptor\n")
    }

    @Test func vtTerminalKeysAreRead() {
        func read(_ text: String) -> [CLIEvent] {
            var keys = CLIKeys()
            return keys.events(Array(text.utf8)) + keys.events([], isLast: true)
        }
        #expect(read("aé夜") == [.key(.text("a")), .key(.text("é")), .key(.text("夜"))])
        #expect(read("\u{3}\r\u{7f}\u{1f}\u{8}") == [
            .key(.control("c")), .key(.enter), .key(.backspace), .key(.control("/")), .key(.control("h"))
        ])
        #expect(read("\u{1b}[A\u{1b}OB\u{1b}[5~\u{1b}[6~\u{1b}[H\u{1b}[F\u{1b}OP\u{1b}[11~\u{1b}[3~") == [
            .key(.up), .key(.down), .key(.pageUp), .key(.pageDown), .key(.home), .key(.end), .key(.f1), .key(.f1),
            .key(.delete)
        ])
        #expect(read("\u{1b}[27u\u{1b}[104;5u\u{1b}[104;69u\u{1b}[57414u\u{1b}[57419u\u{1b}[57413u") == [
            .key(.escape), .key(.control("h")), .key(.control("h")), .key(.enter), .key(.up), .key(.text("+"))
        ])
        #expect(read("\u{1b}b\u{1b}[1;3C\u{1b}[98;3u\u{1b}\u{7f}") == [
            .key(.alt(.text("b"))), .key(.alt(.right)), .key(.alt(.text("b"))), .key(.alt(.backspace))
        ])
        #expect(read("\u{1b}[<65;3;4M\u{1b}[<0;3;4m\u{1b}[<35;1;1M") == [
            .mouse(.wheelDown, column: 2, row: 3), .mouse(.release, column: 2, row: 3), .mouse(.other, column: 0, row: 0)
        ])
        #expect(read("\u{1b}[?997;1n\u{1b}[?997;2n") == [.appearance(isDark: true), .appearance(isDark: false)])
        // A key with a modifier that no action has, and answers that nobody asked for.
        #expect(read("\u{1b}[1;5A\u{1b}[13;2u\u{1b}[?62;22c\u{1b}[?2031;2$y\u{1b}[57441u\u{1b}[I\u{1b}[99999999999999999999u") == [])
        #expect(read("\u{1b}") == [.key(.escape)])
        #expect(read("\u{1b}\u{1b}[A") == [.key(.escape), .key(.up)])
        #expect(read("\u{1b}[") == [])
        #expect(read("\u{1b}[" + String(repeating: "1", count: 5000) + "ab") == [.key(.text("b"))])
    }

    @Test func vtTerminalKeysArriveInParts() {
        var keys = CLIKeys()
        var events: [CLIEvent] = []
        let bytes = Array("\u{1b}[Bé\u{1b}[<64;10;12M夜\u{1b}OP".utf8)
        for byte in bytes {
            events += keys.events([byte])
        }
        #expect(!keys.isWaiting)
        #expect(events == [
            .key(.down), .key(.text("é")), .mouse(.wheelUp, column: 9, row: 11), .key(.text("夜")), .key(.f1)
        ])
        #expect(keys.events([0xff, 0xc3, 0x61]) == [.key(.text("a"))])
    }
}

/// A terminal with a person at it: a pseudo terminal, and the library that draws what it gets.
final class PreviewTerminal: @unchecked Sendable {
    struct State: Equatable {
        /// The text and the styles of each row.
        var lines: [String]
        var links: [String]
        var cursor: [Int]
        /// The alternate screen, any mouse report, its long form, the appearance reports and the exact keys.
        var modes: [Bool]
    }

    let screen: TerminalCore
    private var master: Int32 = 0
    private var terminal: Int32 = 0
    private var bytes: [UInt8] = []
    private var status: Int32?
    private let ended = DispatchSemaphore(value: 0)

    init(columns: UInt16, rows: UInt16) throws {
        screen = try Self.screen(columns: columns, rows: rows)
        var size = winsize(ws_row: rows, ws_col: columns, ws_xpixel: 0, ws_ypixel: 0)
        try #require(openpty(&master, &terminal, nil, nil, &size) == 0)
    }

    deinit {
        closeWindow()
        close(terminal)
    }

    static func screen(columns: UInt16, rows: UInt16) throws -> TerminalCore {
        let size = Geometry(cols: columns, rows: rows, cellWidth: 8, cellHeight: 16)
        return try TerminalCore(geometry: size, scrollback: .reference, label: "preview")
    }

    var received: String { String(decoding: bytes, as: UTF8.self) }
    var settings: [UInt] {
        var value = termios()
        tcgetattr(terminal, &value)
        return [value.c_iflag, value.c_oflag, value.c_cflag, value.c_lflag]
    }

    func start(
        _ home: CLIHome, _ arguments: [String], _ environment: [String: String], output: PreviewTerminal? = nil,
        toFile: Bool = false, input: Int32? = nil
    ) {
        let (input, display) = (input ?? terminal, output?.terminal ?? terminal)
        Thread.detachNewThread { [self] in
            status = home.run(arguments, environment, input: input, output: toFile ? nil : display).status
            ended.signal()
        }
    }

    /// Makes this the controlling terminal of a new session, and opens it as /dev/tty.
    func control() throws -> Int32 {
        // Foundation makes its child the leader of a group, which setsid refuses.
        try #require(setpgid(0, getpgid(getppid())) == 0)
        try #require(setsid() > 0 && ioctl(terminal, UInt(TIOCSCTTY), 0) == 0)
        let device = open("/dev/tty", O_RDWR)
        try #require(device >= 0)
        return device
    }

    func type(_ keys: String) { CLISystem.write(Array(keys.utf8), to: master) }

    func resize(columns: UInt16, rows: UInt16) {
        var size = winsize(ws_row: rows, ws_col: columns, ws_xpixel: 0, ws_ypixel: 0)
        _ = ioctl(master, TIOCSWINSZ, &size)
        // Only a program that the terminal started gets the signal from it.
        kill(getpid(), SIGWINCH)
    }

    func closeWindow() {
        if master >= 0 { close(master) }
        master = -1
    }

    /// Reads to the end of the next frame.
    func frame() throws -> String {
        let end = Array("\u{1b}[?2026l".utf8)
        var frame: [UInt8] = []
        while !frame.suffix(end.count).elementsEqual(end) { frame += try #require(read(wait: 10_000)) }
        return String(decoding: frame, as: UTF8.self)
    }

    /// Reads until the action returns.
    func end() throws -> Int32? {
        let limit = Date().addingTimeInterval(10)
        while ended.wait(timeout: .now()) != .success {
            _ = read(wait: 20)
            try #require(Date() < limit)
        }
        while read(wait: 0) != nil {}
        return status
    }

    private func read(wait: Int32) -> [UInt8]? {
        var input = pollfd(fd: master, events: Int16(POLLIN), revents: 0)
        guard master >= 0, poll(&input, 1, wait) > 0 else { return nil }
        var chunk = [UInt8](repeating: 0, count: 65536)
        let count = Darwin.read(master, &chunk, chunk.count)
        guard count > 0 else { return nil }
        bytes += chunk[..<count]
        screen.write(Array(chunk[..<count]))
        return Array(chunk[..<count])
    }

    /// Each link with its text. The engine leaves a link on the empty cells and the mark after it, which do not count.
    private static func links(_ page: [String]) -> [String] {
        var links: [(address: Substring, text: String)] = [], address: Substring = ""
        for part in page.joined().matches(of: /<a href="([^"]*)">|(<\/a>)|<[^>]*>|([^<]+)/) {
            if let link = part.1 { address = link }
            if part.2 != nil { address = "" }
            let text = (part.3 ?? "").filter { $0 != " " }.replacing("&#10095;", with: "")
            guard !address.isEmpty, !text.isEmpty else { continue }
            if links.last?.address == address { links[links.count - 1].text += text } else { links.append((address, text)) }
        }
        return links.map { "\($0.address) \($0.text)" }
    }

    static func state(_ screen: TerminalCore) throws -> State {
        let page = try CLIAnswersTests.lines(of: screen)
        return try screen.perform { terminal in
            var x: UInt16 = 0, y: UInt16 = 0, isVisible = false, hasMouse = false
            var active = GHOSTTY_TERMINAL_SCREEN_PRIMARY, keys: UInt8 = 0
            try vt(ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_CURSOR_X, &x), "terminal_get")
            try vt(ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_CURSOR_Y, &y), "terminal_get")
            try vt(ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_CURSOR_VISIBLE, &isVisible), "terminal_get")
            try vt(ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_MOUSE_TRACKING, &hasMouse), "terminal_get")
            try vt(ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_ACTIVE_SCREEN, &active), "terminal_get")
            try vt(ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_KITTY_KEYBOARD_FLAGS, &keys), "terminal_get")
            let modes = try [UInt16(1006), 2031].map { mode in
                var config = GhosttyTerminalModeConfig()
                config.mode = ghostty_mode_new(mode, false)
                try vt(ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_MODE, &config), "terminal_get")
                return config.value
            }
            return State(lines: page.map { $0.replacing(/<a [^>]*>|<\/a>/, with: "") }, links: links(page), cursor: isVisible ? [Int(x), Int(y)] : [],
                         modes: [active == GHOSTTY_TERMINAL_SCREEN_ALTERNATE, hasMouse] + modes + [keys != 0])
        }
    }
}
