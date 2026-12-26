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
private func roundTrip() async {
    let cwd = FileManager.default.currentDirectoryPath
    let resources = cwd
    let terminfo = ((resources as NSString).deletingLastPathComponent as NSString).appendingPathComponent("terminfo")
    let version = "1.0.42"
    let env = ["ONLY": "fixture", "VTE_VERSION": "old"]
    let bad = [
        yen_vt_make_pane_v1("cat", [], env, cwd, resources, version),
        yen_vt_make_pane_v1("/bin/cat", ["bad\0arg"], env, cwd, resources, version),
        yen_vt_make_pane_v1("/bin/cat", [], ["a=b": "x"], cwd, resources, version),
        yen_vt_make_pane_v1("/bin/cat", [], ["X": "y\0z"], cwd, resources, version),
        yen_vt_make_pane_v1("/bin/cat", [], env, "relative", resources, version),
        yen_vt_make_pane_v1("/bin/cat", [], env, cwd, "relative", version),
        yen_vt_make_pane_v1("/bin/cat", [], env, cwd, resources, "bad\u{1b}"),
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
        guard let pane = yen_vt_make_pane_v1("/bin/sh", ["-c", script, "fixture", "token", terminfo], env,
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
        guard let pane = yen_vt_make_pane_v1("/bin/sh", live, env, cwd, resources, version) else {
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
        guard let pane = yen_vt_make_pane_v1("/bin/sh", live, env, cwd, resources, version) else {
            requireCheck(false, "forced child"); return
        }
        owner = pane
        view = pane.view
        forced.watch(pane)
        await waitFor("armed") { pane.screenText?.contains("ARMED") == true }
        requireCheck(!pane.processExited && view != nil && masters().count == 1, "armed live")
        pane.closePane()
        pane.closePane()
        requireCheck(pane.view == nil && !pane.pasteText("late"), "forced detach")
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
