import AppKit
import Foundation
import YENKit
import YenVT

private func requireCheck(_ condition: Bool, _ name: String) {
    guard condition else {
        print("FAILED \(name)")
        exit(1)
    }
}

// A descriptor can outlive a reduction in the soft file limit.
private func descriptors() -> [Int32] {
    guard let entries = try? FileManager.default.contentsOfDirectory(atPath: "/dev/fd"),
          !entries.isEmpty else { fatalError("Cannot enumerate descriptors") }
    return entries.compactMap(Int32.init)
}

private func masters() -> [Int32] {
    descriptors().filter { fcntl($0, F_GETFD) >= 0 && ptsname($0) != nil }
}

private func pipes() -> Set<Int32> {
    Set(descriptors().filter { fd in
        var info = stat()
        if fstat(fd, &info) == 0 { return info.st_mode & S_IFMT == S_IFIFO }
        // The directory stream itself is closed before enumeration returns.
        requireCheck(errno == EBADF, "descriptor inspection")
        return false
    })
}

private func physicalGridChild() -> Never {
    var size = winsize()
    guard ioctl(STDIN_FILENO, TIOCGWINSZ, &size) == 0 else { _exit(41) }
    var saved = termios()
    guard tcgetattr(STDIN_FILENO, &saved) == 0 else { _exit(42) }
    var raw = saved
    cfmakeraw(&raw)
    guard tcsetattr(STDIN_FILENO, TCSANOW, &raw) == 0 else { _exit(43) }
    guard write(STDOUT_FILENO, "\u{1b}[16t", 5) == 5 else { _exit(44) }
    var reply: [UInt8] = []
    while reply.last != 0x74 {
        var byte: UInt8 = 0
        guard reply.count < 32, read(STDIN_FILENO, &byte, 1) == 1 else { _exit(45) }
        reply.append(byte)
    }
    guard tcsetattr(STDIN_FILENO, TCSANOW, &saved) == 0 else { _exit(46) }
    let fields = String(decoding: reply.dropLast(), as: UTF8.self).split(separator: ";", omittingEmptySubsequences: false)
    guard fields.count == 3, fields[0] == "\u{1b}[6",
          let height = UInt16(fields[1]), let width = UInt16(fields[2]) else { _exit(47) }
    let first = "FIRST \(size.ws_col)x\(size.ws_row) \(size.ws_xpixel)x\(size.ws_ypixel) CELL \(width)x\(height)."
    let script = #"""
    /bin/stty -echo -icanon min 1 time 0 || exit 32
    printf '%s\n' "$1"
    value=$(/bin/dd bs=1 count=4 2>/dev/null)
    [ "$value" = ping ] || exit 33
    exit 23
    """#

    // Replace the probe so the shell's PID still identifies the original PTY child.
    var argv = ["/bin/sh", "-c", script, "fixture", first].map { strdup($0) }
    guard argv.allSatisfy({ $0 != nil }) else { _exit(48) }
    argv.append(nil)
    execv("/bin/sh", &argv)
    _exit(49)
}

if CommandLine.arguments.dropFirst().elementsEqual(["--physical-grid-child"]) { physicalGridChild() }

private let initialPipes = pipes()

private func noChildren() -> Bool {
    var info = siginfo_t()
    return waitid(P_ALL, 0, &info, WEXITED | WNOHANG | WNOWAIT) == -1 && errno == ECHILD
}

@MainActor
private func waitFor(_ name: String, _ check: () -> Bool) async {
    let end = DispatchTime.now() + .seconds(8)
    while !check() {
        requireCheck(DispatchTime.now() < end, name)
        try? await Task.sleep(nanoseconds: 10_000_000)
    }
}

@MainActor
private final class Fixture: HostPaneDelegate {
    static let font: Data = {
        let path = FileManager.default.currentDirectoryPath + "/JetBrainsMono-Regular.ttf"
        guard let font = FileManager.default.contents(atPath: path), !font.isEmpty else {
            requireCheck(false, "staged font")
            return Data()
        }
        return font
    }()

    // No check here draws a character that the staged font lacks.
    static let fallbacks = FallbackFonts(nil) { _ in }

    private(set) var pane: HostPane?
    private(set) var events: [HostEvent] = []
    private(set) var asked = 0, performed: [HostAction] = []
    private(set) var closes: [Bool] = []

    init(_ command: String, _ variables: [String: String] = [:], scale: Int = 1, points: CGFloat = 13) {
        let cwd = FileManager.default.currentDirectoryPath
        var launch = HostLaunch(inherited: ["HOME": cwd, "PATH": "/usr/bin:/bin"].merging(variables) { $1 },
                                resources: cwd, version: "1.0.42", scale: scale)
        launch.command = command
        launch.workingDirectory = cwd
        pane = HostPane(launch: launch, settings: HostSettings(font: Self.font, points: points, fallbacks: Self.fallbacks), scheme: .dark) { ok in
            dispatchPrecondition(condition: .onQueue(.main))
            self.closes.append(ok)
        }
        pane?.delegate = self
    }

    func paneSent(_ event: HostEvent) { events.append(event) }
    func panePerform(_ action: HostAction) -> Bool {
        performed.append(action)
        return true
    }
    func paneAsks(_ question: HostQuestion) { asked += 1 }
    func paneReads(_ clipboard: HostClipboard, mimes: [String], list: Bool) -> (contents: [ClipboardContent], available: [String]) { ([], []) }

    var exited: Bool { events.contains { if case .childExited = $0 { true } else { false } } }
    var text: String { pane?.text(visibleOnly: false) ?? "" }
    func release() { pane = nil }

    func size(_ width: CGFloat, _ height: CGFloat, scale: Int = 1) -> String {
        let grid = pane?.resize(to: CGSize(width: width, height: height), scale: scale)
        return grid.map { "\($0.columns)x\($0.rows)" } ?? "none"
    }

    func shows(_ wanted: String) async { await waitFor(wanted) { text.contains(wanted) } }

    /// One close result, and nothing of the child is left.
    func ends(_ name: String) async {
        await waitFor("\(name) close") { closes == [true] }
        await waitFor("\(name) teardown") { masters().isEmpty && noChildren() && pipes() == initialPipes }
    }
}

@MainActor
private func roundTrip() async {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 640, height: 480), styleMask: [.titled],
                          backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false

    let invalid = Fixture("true", ["A=B": "x"])
    window.contentView?.addSubview(invalid.pane!.view)
    requireCheck(invalid.size(400, 200) == "none" && invalid.closes == [true], "invalid launch")
    requireCheck(invalid.events.contains { if case .launchFailed = $0 { true } else { false } }, "launch event")
    requireCheck(noChildren() && masters().isEmpty && pipes() == initialPipes, "invalid launch cleanup")
    print("Rejected an invalid launch without a child or PTY")

    // The staged folder holds no resource bundle, so the pane names the fallback terminal.
    let script = #"""
    [ "$ONLY" = fixture ] && [ "$TERM" = xterm-256color ] && [ "$TERM_PROGRAM_VERSION" = 1.0.42 ] || exit 31
    /bin/stty -echo -icanon min 1 time 0
    printf '\033]2;named\007\033[?1004hREADY\n'
    value=$(/bin/dd bs=1 count=7 2>/dev/null)
    [ "$value" = "$(printf '\033[Oping')" ] || exit 34
    printf 'PONG %s!\n' "$(/bin/stty size)"
    """#
    let live = Fixture(#"/bin/sh -c "$SCRIPT""#, ["ONLY": "fixture", "SCRIPT": script])
    window.contentView?.addSubview(live.pane!.view)
    requireCheck(live.size(404, 204) != "none", "first layout starts the child")
    await live.shows("READY")
    requireCheck(masters().count == 1 && !live.pane!.processExited, "one live PTY")
    await waitFor("title event") { live.events.contains(.title("named")) }
    let grid = live.size(604, 304).split(separator: "x").map(String.init)
    live.pane!.setFocused(false)
    live.pane!.paste("unsafe\n")
    requireCheck(live.asked == 1, "unsafe paste asks")
    for (key, text) in [(35, "p"), (34, "i"), (45, "n"), (5, "g")] as [(UInt32, String)] {
        requireCheck(live.pane!.send(HostKey(keyCode: key, action: .press, text: text)), "key \(text)")
    }
    await live.ends("input")
    requireCheck(live.exited && live.text.contains("PONG \(grid[1]) \(grid[0])!"), "final output")
    // A key after the end closes the pane (src/Surface.zig keyCallback).
    requireCheck(live.performed.isEmpty, "no request before the late key")
    requireCheck(live.pane!.send(HostKey(keyCode: 0, action: .press, text: "a")), "late key")
    requireCheck(live.performed == [.closePane], "late key closes")
    print("PTY input, focus, title, resize, exit and close passed")

    let dropped = Fixture(#"/bin/sh -c "printf ALIVE; read -r line""#)
    window.contentView?.addSubview(dropped.pane!.view)
    _ = dropped.size(404, 204)
    await dropped.shows("ALIVE")
    weak let view = dropped.pane?.view
    view?.removeFromSuperview()
    dropped.release()
    await dropped.ends("release")
    requireCheck(view == nil, "released view")
    print("Live child release and reaping passed")

    let stubborn = Fixture(#"/bin/sh -c "trap '' HUP; printf ARMED; exec /bin/sleep 15""#)
    window.contentView?.addSubview(stubborn.pane!.view)
    _ = stubborn.size(404, 204)
    await stubborn.shows("ARMED")
    stubborn.pane!.close()
    stubborn.pane!.close()
    var responsive = false
    DispatchQueue.main.async { responsive = stubborn.closes.isEmpty }
    await waitFor("main queue during close") { responsive }
    await stubborn.ends("forced")
    print("Forced close passed")

    // 417.75 x 209.75 usable points. The pinned 16 pt cells measure 10 x 21 and 19 x 42 pixels.
    for (scale, first) in [(1, "FIRST 41x9 410x189 CELL 10x21."), (2, "FIRST 43x9 817x378 CELL 19x42.")] {
        let sized = Fixture("'\(CommandLine.arguments[0])' --physical-grid-child", scale: scale, points: 16)
        window.contentView?.addSubview(sized.pane!.view)
        _ = sized.size(421.75, 213.75, scale: scale)
        await sized.shows(first)
        requireCheck(masters().count == 1, "one PTY \(scale)x")
        sized.pane!.send(text: "ping")
        await sized.ends("physical \(scale)x")
    }
    print("First grid 1x 41x9, 2x 43x9 passed")
}

requireCheck(noChildren() && masters().isEmpty && pipes() == initialPipes, "startup baseline")
let engine = yen_info()
guard engine.version_len > 0 else { fatalError("Debug engine check failed") }
let current = String(decoding: UnsafeRawBufferPointer(start: engine.version, count: Int(engine.version_len)), as: UTF8.self)
guard let vt = try? HostPane.verifyLibrary() else { fatalError("Debug VT check failed") }
requireCheck(noChildren() && masters().isEmpty && pipes() == initialPipes, "startup created a child or PTY")
print("YENKit \(current), VT \(vt), 80x24 write and read passed")
print("Startup verified zero children and zero PTY masters")
switch Array(CommandLine.arguments.dropFirst()) {
case []: break
case ["--pane-roundtrip"]: await roundTrip()
default: requireCheck(false, "unknown argument")
}
