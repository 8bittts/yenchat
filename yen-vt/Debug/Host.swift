import AppKit
import Foundation
import YenVTDebug
import YENKit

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
    size=$(/bin/stty size) || exit 31
    /bin/stty -echo -icanon min 1 time 0 || exit 32
    printf '%s\n' "$1"
    printf 'GRID %s %s!\n' "$$" "$size"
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
private final class Receipt {
    var count = 0
    var code: Int?
    var signal: Int?

    func watch(_ pane: any YENVTDebugPaneV1) {
        pane.whenClosed { [self] success, code, signal in
            dispatchPrecondition(condition: .onQueue(.main))
            count += 1
            requireCheck(success && count == 1 && (code == nil) != (signal == nil), "one close result")
            self.code = code?.intValue
            self.signal = signal?.intValue
        }
    }
}

@MainActor
private func pointPane(_ executable: String, _ arguments: [String], _ environment: [String: String],
                       _ cwd: String, _ resources: String, _ version: String) -> (any YENVTDebugPaneV2)? {
    var needsLayout: UInt8 = .max
    let pane = yen_vt_make_pane_v2(executable, arguments, environment, cwd, resources, version, nil, &needsLayout)
    requireCheck(needsLayout == 0, "point layout flag")
    return pane
}

@MainActor
private func focusRoundTrip(_ cwd: String, _ version: String) async {
    let script = #"""
    /bin/stty raw -echo || exit 51
    printf '\033[?1004hREADY!'
    events=$(/bin/dd bs=1 count=16 2>/dev/null)
    [ "$events" = "$(printf '\033[O\033[I\033[O\033[I\033[O!')" ] || exit 52
    exit 23
    """#
    guard let pane = pointPane("/bin/sh", ["-c", script], [:], cwd, cwd, version),
          let view = pane.view else { requireCheck(false, "managed pane"); return }
    let receipt = Receipt()
    receipt.watch(pane)
    guard view is YENVTManagedKeys else {
        pane.closePane()
        requireCheck(false, "managed keys")
        return
    }
    defer { pane.closePane() }
    await waitFor("focus reporting") { pane.screenText?.contains("READY!") == true }
    pane.manageFocus { requireCheck(false, "managed focus event") }
    pane.updateFocus(true)
    requireCheck(view.becomeFirstResponder(), "initial responder")
    pane.updateFocus(true)
    pane.updateFocus(false)
    requireCheck(view.resignFirstResponder() && view.becomeFirstResponder(), "inactive responder")
    pane.updateFocus(true)
    requireCheck(view.resignFirstResponder(), "active responder")
    pane.updateFocus(false)
    requireCheck(pane.pasteText(String(repeating: "!", count: 16)), "focus sentinel")
    await waitFor("focus completion") { receipt.count == 1 }
    requireCheck(receipt.code == 23 && pane.exitCode?.intValue == 23 && pane.exitSignal == nil, "focus bytes")
    pane.closePane()
    requireCheck(!view.becomeFirstResponder(), "closed view cannot reclaim focus")
    await waitFor("focus teardown") { masters().isEmpty && noChildren() && pipes() == initialPipes }
    await commandRoundTrip(cwd, version)
    print("Hosted focus transitions and teardown passed")
}

@MainActor
private func commandRoundTrip(_ cwd: String, _ version: String) async {
    let script = #"""
    /bin/stty raw -echo || exit 51
    printf '\033[>3uREADY!'
    expected=$(printf '\033[1;9:1A\033[1;1:2A\033[1;1:3A\033[1;9:1A\033[1;9:1A!')
    events=$(/bin/dd bs=1 count="${#expected}" 2>/dev/null)
    [ "$events" = "$expected" ] || exit 52
    exit 23
    """#
    guard let pane = pointPane("/bin/sh", ["-c", script], [:], cwd, cwd, version),
          let view = pane.view, let keys = view as? YENVTManagedKeys else {
        requireCheck(false, "command pane"); return
    }
    defer { pane.closePane() }
    let receipt = Receipt()
    receipt.watch(pane)
    await waitFor("command reporting") { pane.screenText?.contains("READY!") == true }
    pane.manageFocus { requireCheck(false, "command input") }
    pane.updateFocus(true)
    requireCheck(view.becomeFirstResponder(), "command responder")
    func arrow(_ type: NSEvent.EventType, command: Bool = false, repeating: Bool = false) -> NSEvent {
        NSEvent.keyEvent(with: type, location: .zero, modifierFlags: command ? [.function, .command] : [.function],
                         timestamp: 0, windowNumber: 0, context: nil, characters: "\u{f700}",
                         charactersIgnoringModifiers: "\u{f700}", isARepeat: repeating, keyCode: 126)!
    }
    view.keyDown(with: arrow(.keyDown, command: true))
    view.keyDown(with: arrow(.keyDown, repeating: true))
    requireCheck(keys.ownsCommandKey(126), "command lifted during repeat")
    pane.updateFocus(false)
    view.keyUp(with: arrow(.keyUp))
    requireCheck(!keys.ownsCommandKey(126), "command consumed")
    view.keyUp(with: arrow(.keyUp))
    pane.updateFocus(true)
    for all in [false, true] {
        view.keyDown(with: arrow(.keyDown, command: true))
        requireCheck(keys.ownsCommandKey(126), "command press")
        if all { keys.forgetAllKeys() } else { keys.forgetKey(126) }
        requireCheck(!keys.ownsCommandKey(126), "command cancellation")
        view.keyUp(with: arrow(.keyUp))
    }
    requireCheck(pane.pasteText(String(repeating: "!", count: 41)), "command sentinel")
    await waitFor("command completion") { receipt.count == 1 }
    requireCheck(receipt.code == 23 && pane.exitCode?.intValue == 23, "command bytes")
    pane.closePane()
    await waitFor("command teardown") { masters().isEmpty && noChildren() && pipes() == initialPipes }
}

@MainActor
private func physicalRoundTrip(_ cwd: String, _ version: String) async {
    let url = URL(fileURLWithPath: cwd, isDirectory: true).appendingPathComponent("JetBrainsMono-Regular.ttf")
    guard let font = try? Data(contentsOf: url), !font.isEmpty else { requireCheck(false, "staged font"); return }
    let child = CommandLine.arguments[0]
    requireCheck(child.hasPrefix("/"), "absolute coexist path")

    func launch(_ data: Data, _ scale: UInt32, width: Double = 431.25,
                flag: UInt8 = 0) -> (any YENVTDebugPaneV1)? {
        data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
            var request = YENVTPhysicalLaunchV2(
                widthPoints: width, heightPoints: 225.25, topPoints: 4.25, leftPoints: 5.75,
                bottomPoints: 11.25, rightPoints: 7.75, fontPoints: 16, backingScale: scale,
                fontBytes: bytes.bindMemory(to: UInt8.self).baseAddress!, fontLength: bytes.count)
            var needsLayout: UInt8 = .max
            let pane = yen_vt_make_pane_v2(child, ["--physical-grid-child"], [:], cwd, cwd, version, &request, &needsLayout)
            requireCheck(needsLayout == flag, "layout flag \(scale)x width \(width) expected \(flag)")
            return pane
        }
    }

    let bad = Data([0xff, 0x00, 0x01])
    for (data, scale, width, flag): (Data, UInt32, Double, UInt8) in [
        (font, 1, 22.75, 1), (font, 2, 22.75, 1), (bad, 2, 431.25, 0),
        (font, 1, .nan, 0), (font, 2, .infinity, 0), (font, 2, -1, 0), (font, 2, 40000, 0), (font, 3, 431.25, 0), (bad, 2, 22.75, 0), (font, 3, 22.75, 0),
    ] {
        requireCheck(launch(data, scale, width: width, flag: flag) == nil, "physical rejection \(scale)x")
        requireCheck(noChildren() && masters().isEmpty && pipes() == initialPipes, "physical rejection cleanup")
    }

    // 417.75 x 209.75 usable points. The pinned 16 pt cells measure 10 x 21 and 19 x 42 pixels.
    for (scale, columns): (UInt32, UInt16) in [(1, 41), (2, 43)] {
        guard let pane = launch(font, scale) else { requireCheck(false, "physical factory \(scale)x"); return }
        let receipt = Receipt()
        receipt.watch(pane)
        guard pane.view is YENVTManagedKeys else {
            pane.closePane()
            requireCheck(false, "managed keys")
            return
        }
        defer { pane.closePane() }
        requireCheck(pane.childPID > 1 && pane.columns == columns && pane.rows == 9,
                     "physical grid \(scale)x")
        requireCheck(pane.view?.frame.size == CGSize(width: 431.25, height: 225.25), "physical frame")
        let expected = "GRID \(pane.childPID) 9 \(columns)!"
        await waitFor("first winsize \(scale)x") { pane.screenText?.contains("!") == true || pane.processExited }
        requireCheck(!pane.processExited && masters().count == 1 && pane.screenText?.contains(expected) == true,
                     "first winsize and PID \(scale)x")
        let first = scale == 1 ? "FIRST 41x9 410x189 CELL 10x21." : "FIRST 43x9 817x378 CELL 19x42."
        requireCheck(pane.screenText?.contains(first) == true, "initial PTY pixels and CSI 16t \(scale)x")
        requireCheck(!pane.resize(columns: .max, rows: 8) && pane.columns == columns && pane.rows == 9,
                     "physical overflow")
        let resized = CGSize(width: scale == 1 ? 413.5 : 393.5, height: 183.5)
        requireCheck(pane.resize(columns: 40, rows: 8) && pane.columns == 40 && pane.rows == 8 &&
                     pane.view?.frame.size == resized, "physical resize \(scale)x")
        requireCheck(pane.pasteText("ping"), "physical input")
        await waitFor("physical completion") { receipt.count == 1 }
        requireCheck(pane.processExited && receipt.code == 23 && pane.exitCode?.intValue == 23 && pane.exitSignal == nil,
                     "physical status")
        pane.closePane()
        requireCheck(pane.view == nil && !pane.pasteText("late"), "physical detach")
        await waitFor("physical teardown") { masters().isEmpty && noChildren() && pipes() == initialPipes }
    }
    print("Physical startup 1x 41x9, 2x 43x9, layout flags and teardown passed")
}

@MainActor
private func roundTrip() async {
    let cwd = FileManager.default.currentDirectoryPath
    let resources = cwd
    let terminfo = ((resources as NSString).deletingLastPathComponent as NSString).appendingPathComponent("terminfo")
    let version = "1.0.42"
    let env = ["ONLY": "fixture", "VTE_VERSION": "old"]
    let bad = [
        pointPane("cat", [], env, cwd, resources, version),
        pointPane("/bin/cat", ["bad\0arg"], env, cwd, resources, version),
        pointPane("/bin/cat", [], ["a=b": "x"], cwd, resources, version),
        pointPane("/bin/cat", [], ["X": "y\0z"], cwd, resources, version),
        pointPane("/bin/cat", [], env, "relative", resources, version),
        pointPane("/bin/cat", [], env, cwd, "relative", version),
        pointPane("/bin/cat", [], env, cwd, resources, "bad\u{1b}"),
    ]
    requireCheck(bad.allSatisfy { $0 == nil } && noChildren() && masters().isEmpty && pipes() == initialPipes, "invalid launches")
    print("Rejected \(bad.count) invalid requests without a child or PTY")
    let script = """
    set -eu
    [ "$ONLY" = fixture ] && [ "$1" = token ] && [ "$TERM" = xterm-yen ] || exit 31
    [ "$TERM_PROGRAM_VERSION" = 1.0.42 ] && [ -z "${VTE_VERSION+x}" ] || exit 32
    [ "$YEN_RESOURCES_DIR" = "$PWD" ] && [ "$TERMINFO" = "$2" ] || exit 33
    /bin/stty -echo -icanon min 1 time 0
    printf 'READY\\n'
    value=$(/bin/dd bs=1 count=4 2>/dev/null)
    [ "$value" = ping ] || exit 34
    printf 'PONG %s\\n' "$(/bin/stty size)"
    exit 23
    """
    let natural = Receipt(), late = Receipt(), implicit = Receipt(), forced = Receipt()
    weak var owner: (any YENVTDebugPaneV1)?
    weak var view: AnyObject?
    do {
        guard let pane = pointPane("/bin/sh", ["-c", script, "fixture", "token", terminfo], env,
                                   cwd, resources, version) else { requireCheck(false, "factory"); return }
        owner = pane
        view = pane.view
        natural.watch(pane)
        defer { pane.closePane() }
        requireCheck(pane.childPID > 0 && pane.columns == 80 && pane.rows == 24 && view != nil, "initial pane")
        await waitFor("ready") { pane.screenText?.contains("READY") == true || pane.processExited }
        requireCheck(!pane.processExited && masters().count == 1, "one live PTY")
        requireCheck(!pane.resize(columns: 0, rows: 20) && pane.resize(columns: 91, rows: 27), "resize")
        requireCheck(!pane.pasteText("") && !pane.pasteText("bad\0arg") && !pane.pasteText("unsafe\n"), "unsafe paste")
        requireCheck(pane.columns == 91 && pane.rows == 27 && pane.pasteText("ping"), "input")
        await waitFor("natural completion") { natural.count == 1 }
        requireCheck(pane.processExited && pane.screenText?.contains("PONG 27 91") == true, "final output")
        late.watch(pane)
        await waitFor("late completion") { late.count == 1 }
        requireCheck(natural.code == 23 && late.code == 23, "natural close status")
        requireCheck(pane.exitCode?.intValue == 23 && pane.exitSignal == nil, "exit status")
        pane.closePane()
        requireCheck(pane.view == nil && !pane.pasteText("late") && !pane.resize(columns: 10, rows: 5), "closed")
    }
    await waitFor("retained object and view released") { owner == nil && view == nil }
    await waitFor("first teardown") { masters().isEmpty && noChildren() && pipes() == initialPipes }
    print("PTY input, PONG 27 91, exit 23, close and ownership passed")
    do {
        let live = ["-c", "printf 'ALIVE\\n'; read -r line"]
        guard let pane = pointPane("/bin/sh", live, env, cwd, resources, version) else {
            requireCheck(false, "live child"); return
        }
        owner = pane
        view = pane.view
        implicit.watch(pane)
        await waitFor("implicit ready") { pane.screenText?.contains("ALIVE") == true || pane.processExited }
        requireCheck(!pane.processExited && pane.childPID > 0 && view != nil && masters().count == 1,
                     "live before release")
    }
    await waitFor("implicit release") { owner == nil && view == nil && implicit.count == 1 }
    await waitFor("implicit teardown") { masters().isEmpty && noChildren() && pipes() == initialPipes }
    print("Live child release and reaping passed")
    do {
        let live = ["-c", "trap '' HUP; printf ARMED; exec /bin/sleep 15"]
        guard let pane = pointPane("/bin/sh", live, env, cwd, resources, version) else {
            requireCheck(false, "forced child"); return
        }
        owner = pane
        view = pane.view
        forced.watch(pane)
        await waitFor("armed") { pane.screenText?.contains("ARMED") == true }
        requireCheck(!pane.processExited && view != nil && masters().count == 1, "armed live")
        guard let retained = pane.view, let client = retained as? NSTextInputClient else {
            pane.closePane()
            requireCheck(false, "text client")
            return
        }
        pane.manageFocus { requireCheck(false, "forced input") }
        pane.updateFocus(true)
        requireCheck(retained.becomeFirstResponder(), "armed responder")
        let range = NSRange(location: NSNotFound, length: 0)
        client.setMarkedText("ka", selectedRange: range, replacementRange: range)
        requireCheck(client.hasMarkedText(), "active preedit")
        pane.closePane()
        pane.closePane()
        requireCheck(pane.view == nil && !pane.pasteText("late"), "forced detach")
        requireCheck(!retained.becomeFirstResponder() && !client.hasMarkedText(), "closed responder")
        client.setMarkedText("stale", selectedRange: range, replacementRange: range)
        requireCheck(!client.hasMarkedText(), "closed preedit")
        var responsive = false
        DispatchQueue.main.async { responsive = !pane.processExited }
        await waitFor("main queue during close") { responsive || pane.processExited }
        requireCheck(responsive, "close blocked main queue")
    }
    await waitFor("forced release") { owner == nil && view == nil && forced.count == 1 }
    requireCheck(forced.signal == Int(SIGKILL), "forced status")
    await waitFor("last teardown") { masters().isEmpty && noChildren() && pipes() == initialPipes }
    requireCheck([natural, late, implicit, forced].allSatisfy { $0.count == 1 }, "close counts")
    print("Natural, late, implicit and forced close callbacks passed")
    await physicalRoundTrip(cwd, version)
    await focusRoundTrip(cwd, version)
}

requireCheck(noChildren() && masters().isEmpty && pipes() == initialPipes, "startup baseline")
let engine = yen_info()
guard engine.version_len > 0 else { fatalError("Debug engine check failed") }
let current = String(decoding: UnsafeRawBufferPointer(start: engine.version, count: Int(engine.version_len)), as: UTF8.self)
guard let vt = yen_vt_probe() else { fatalError("Debug VT check failed") }
requireCheck(noChildren() && masters().isEmpty && pipes() == initialPipes, "startup created a child or PTY")
print("YENKit \(current), VT \(String(cString: vt)), 80x24 write and read passed")
print("Startup verified zero children and zero PTY masters")
switch Array(CommandLine.arguments.dropFirst()) {
case []: break
case ["--pane-roundtrip"]: await roundTrip()
default: requireCheck(false, "unknown argument")
}
