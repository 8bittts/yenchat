// Shared test fixtures: a scratch home, explicit child environments, and
// waits with deadlines. Every child is started by a Pane, which records its
// pid; no test touches a process it did not start.
import Dispatch
import Foundation
import GhosttyVt
import Testing
@testable import YenVT

enum Fixture {
    /// The runner points this at a folder inside its scratch tree.
    static let scratch: URL = {
        let base = ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"]
            ?? FileManager.default.temporaryDirectory.path
        let url = URL(fileURLWithPath: base).appendingPathComponent("yen-vt-tests-\(getpid())")
        try? FileManager.default.createDirectory(at: url.appendingPathComponent("home"), withIntermediateDirectories: true)
        return url
    }()

    static var home: String { scratch.appendingPathComponent("home").path }

    /// Frames go here only when the runner asks for evidence.
    static let evidence: URL? = ProcessInfo.processInfo.environment["YEN_VT_EVIDENCE"].map(URL.init(fileURLWithPath:))

    /// The pinned JetBrains Mono that the runner stages beside the scratch folder.
    static func font() throws -> Data {
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        return try Data(contentsOf: URL(fileURLWithPath: root).appendingPathComponent("JetBrainsMono-Regular.ttf"))
    }

    /// The whole environment a child gets: nothing is inherited.
    static func environment(_ extra: [String: String] = [:]) -> [String: String] {
        var env = ["HOME": home, "ZDOTDIR": home, "PATH": "/usr/bin:/bin", "LANG": "en_US.UTF-8",
                   "PS1": "$ ", "PROMPT": "$ ", "HISTFILE": "", "SAVEHIST": "0"]
        env.merge(extra) { $1 }
        return env
    }

    /// An interactive zsh that reads no startup file and keeps no history.
    static func shell() -> LaunchSpec {
        LaunchSpec(executable: "/bin/zsh", arguments: ["-f", "-i"], environment: environment(), workingDirectory: home)
    }

    /// A child that prints `query`, then prints every byte it receives as
    /// two hex digits, so the screen shows exactly what reached the pty.
    static func hexEcho(query: String) -> LaunchSpec {
        // The title "ready" says the tty is raw and the query is out.
        let script = #"stty raw -echo; printf "%b\\e]2;ready\\a" "$Q"; while read -rk1 c; do printf '%02x' "'$c"; done"#
        return LaunchSpec(executable: "/bin/zsh", arguments: ["-f", "-c", script],
                          environment: environment(["Q": query, "LC_ALL": "C"]), workingDirectory: home)
    }

    static func command(_ script: String, cwd: String? = nil) -> LaunchSpec {
        LaunchSpec(executable: "/bin/zsh", arguments: ["-f", "-c", script], environment: environment(),
                   workingDirectory: cwd ?? home)
    }

    /// The identity the reference reports for build 313 (EID-xtversion).
    static let identity = Identity.yen(version: "1.0.313")

    static func pane(_ launch: LaunchSpec, cols: UInt16 = 80, rows: UInt16 = 24, identity: Identity = identity,
                     clipboard: PaneClipboard = DenyingClipboard(), optionAsAlt: OptionAsAlt = .none,
                     holdTimeout: TimeInterval = 5, switches: PaneTestSwitches = PaneTestSwitches(),
                     kittyTemp: String? = nil, recorder: EventRecorder = EventRecorder(),
                     startup: StartupSettings = StartupSettings()) throws -> Pane {
        var config = PaneConfiguration(launch: launch, cols: cols, rows: rows, identity: identity,
                                       optionAsAlt: optionAsAlt, renderHoldTimeout: holdTimeout,
                                       kittyTempDirectory: kittyTemp, label: "test")
        config.theme = startup.theme
        config.graphemeClustering = startup.graphemeClustering
        config.cursorBlink = startup.cursorBlink
        return try Pane(configuration: config, clipboard: clipboard, sink: recorder.sink, testSwitches: switches)
    }

    /// A shell that runs `body` for each typed line and asks for a frame only then. A start text of its own would
    /// ask for one at an unknown time after the text is on the screen, and a blinking cursor asks every 600 ms.
    static func quietShell(_ body: String, cols: UInt16 = 80, rows: UInt16 = 24) throws -> Pane {
        let pane = try pane(command("stty -echo; while read -r line; do \(body); done"), cols: cols, rows: rows,
                            startup: StartupSettings(cursorBlink: false))
        try #require(waitUntil { pane.readsPassword == true }, "The shell did not turn echo off")
        pane.writeOutput("READY")
        return pane
    }
}

/// The terminal settings a pane applies when it creates its terminal: the
/// theme, grapheme clustering (mode 2027) and the cursor blink (mode 12).
struct StartupSettings {
    var theme: PaneTheme? = nil
    var graphemeClustering = true
    var cursorBlink: Bool? = nil
}

/// Collects pane events on a private serial queue.
final class EventRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var _events: [PaneEvent] = []
    let queue = DispatchQueue(label: "yen-vt.test.events")
    lazy var sink = EventSink(queue: queue) { [weak self] e in self?.append(e) }

    private func append(_ e: PaneEvent) {
        lock.lock()
        _events.append(e)
        lock.unlock()
    }

    var events: [PaneEvent] {
        sink.drain()
        lock.lock()
        defer { lock.unlock() }
        return _events
    }
}

/// A clipboard held in memory. Never the system pasteboard.
final class FakeClipboard: PaneClipboard, @unchecked Sendable {
    private let lock = NSLock()
    private var stored: [ClipboardContent] = []
    private(set) var writes = 0
    private(set) var reads = 0
    let allowsWrite: Bool

    init(allowsWrite: Bool, initial: String? = nil) {
        self.allowsWrite = allowsWrite
        if let initial { stored = [ClipboardContent(mime: "text/plain", data: Array(initial.utf8))] }
    }

    var text: String? {
        lock.lock()
        defer { lock.unlock() }
        return stored.first.map { String(decoding: $0.data, as: UTF8.self) }
    }

    func write(location: Int32, contents: [ClipboardContent], granted: Bool) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        writes += 1
        guard allowsWrite else { return false }
        stored = contents
        return true
    }

    func read(location: Int32, mimes: [String], granted: Bool) -> [ClipboardContent]? {
        lock.lock()
        defer { lock.unlock() }
        reads += 1
        return stored.isEmpty ? nil : stored
    }
}

/// Poll `condition` until it holds or `timeout` passes.
@discardableResult
func waitUntil(_ timeout: TimeInterval = 10, _ condition: () throws -> Bool) rethrows -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if try condition() { return true }
        usleep(20_000)
    }
    return try condition()
}

func hex(_ s: String) -> String {
    s.utf8.map { String(format: "%02x", $0) }.joined()
}

/// A hex-echo pane whose child is ready to receive bytes.
func readyHexPane(_ query: String, identity: Identity = Fixture.identity,
                  clipboard: PaneClipboard = DenyingClipboard(),
                  startup: StartupSettings = StartupSettings()) throws -> Pane {
    let pane = try Fixture.pane(Fixture.hexEcho(query: query), identity: identity, clipboard: clipboard,
                                startup: startup)
    guard waitUntil(10, { pane.title == "ready" }) else {
        pane.close()
        throw VTError.host("hex-echo child never became ready")
    }
    return pane
}

extension Pane {
    /// One step of a mouse selection, in pixels of the grid. Answers the selected text.
    @discardableResult
    func selectionGesture(_ kind: GestureKind, x: Double, y: Double, timeNs: UInt64) throws -> String? {
        let selection = try input.gesture(kind, x: x, y: y, timeNs: timeNs, geometry: geometry)
        if selection != nil || kind == .press {
            try core.setSelection(selection)
            display.request()
        }
        return try core.selectionText()
    }

    /// The screen with soft wraps joined and all whitespace removed: the
    /// hex-echo child's output as one string.
    func hexScreen() throws -> String {
        try core.text(unwrap: true).filter { !$0.isWhitespace }
    }

    /// Type a line one key press at a time through the key encoder.
    func type(_ line: String, enter: Bool = true) throws {
        for ch in line {
            let key = usKey(ch)
            let shifted = ch.isUppercase || "~!@#$%^&*()_+{}|:\"<>?".contains(ch)
            try send(key: KeyInput(key: key, mods: shifted ? UInt16(GHOSTTY_MODS_SHIFT) : 0,
                                   consumedMods: shifted ? UInt16(GHOSTTY_MODS_SHIFT) : 0, text: String(ch),
                                   unshifted: ch.lowercased().unicodeScalars.first?.value ?? 0))
        }
        if enter { try send(key: KeyInput(key: usKey("\r"))) }
    }

    func writeOutput(_ s: String) {
        core.write(Array(s.utf8))
    }
}

/// The physical key that types `ch` on a US layout, for typing test lines.
func usKey(_ ch: Character) -> GhosttyKey {
    let letters: [Character: GhosttyKey] = [
        "a": GHOSTTY_KEY_A, "b": GHOSTTY_KEY_B, "c": GHOSTTY_KEY_C, "d": GHOSTTY_KEY_D, "e": GHOSTTY_KEY_E,
        "f": GHOSTTY_KEY_F, "g": GHOSTTY_KEY_G, "h": GHOSTTY_KEY_H, "i": GHOSTTY_KEY_I, "j": GHOSTTY_KEY_J,
        "k": GHOSTTY_KEY_K, "l": GHOSTTY_KEY_L, "m": GHOSTTY_KEY_M, "n": GHOSTTY_KEY_N, "o": GHOSTTY_KEY_O,
        "p": GHOSTTY_KEY_P, "q": GHOSTTY_KEY_Q, "r": GHOSTTY_KEY_R, "s": GHOSTTY_KEY_S, "t": GHOSTTY_KEY_T,
        "u": GHOSTTY_KEY_U, "v": GHOSTTY_KEY_V, "w": GHOSTTY_KEY_W, "x": GHOSTTY_KEY_X, "y": GHOSTTY_KEY_Y,
        "z": GHOSTTY_KEY_Z, "0": GHOSTTY_KEY_DIGIT_0, "1": GHOSTTY_KEY_DIGIT_1, "2": GHOSTTY_KEY_DIGIT_2,
        "3": GHOSTTY_KEY_DIGIT_3, "4": GHOSTTY_KEY_DIGIT_4, "5": GHOSTTY_KEY_DIGIT_5, "6": GHOSTTY_KEY_DIGIT_6,
        "7": GHOSTTY_KEY_DIGIT_7, "8": GHOSTTY_KEY_DIGIT_8, "9": GHOSTTY_KEY_DIGIT_9, " ": GHOSTTY_KEY_SPACE,
        "\r": GHOSTTY_KEY_ENTER, "-": GHOSTTY_KEY_MINUS, "=": GHOSTTY_KEY_EQUAL, "'": GHOSTTY_KEY_QUOTE,
        "\"": GHOSTTY_KEY_QUOTE, ";": GHOSTTY_KEY_SEMICOLON, ":": GHOSTTY_KEY_SEMICOLON, "/": GHOSTTY_KEY_SLASH,
        ".": GHOSTTY_KEY_PERIOD, ",": GHOSTTY_KEY_COMMA, "$": GHOSTTY_KEY_DIGIT_4, "_": GHOSTTY_KEY_MINUS,
        "|": GHOSTTY_KEY_BACKSLASH, ">": GHOSTTY_KEY_PERIOD, "<": GHOSTTY_KEY_COMMA,
    ]
    return letters[Character(ch.lowercased())] ?? GHOSTTY_KEY_UNIDENTIFIED
}
