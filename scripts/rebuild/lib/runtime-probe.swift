// Probes for the runtime runner (scripts/rebuild/83-app-runtime.ts).
// It reads window bounds and process facts only, never titles or pixels, and
// sends only the AppleScript text 83-app-runtime.ts builds and lints for
// the recorded copy (`_docs/16-rebuild.md` → Run guards). It posts no key or
// mouse event to the desktop.
//
// window <app path> <timeout ms>
//   Polls the on-screen window list every 2 ms until a layer-0 window of at
//   least 200 by 100 points belongs to a process whose executable lies inside
//   the app path. Prints: pid=<n> id=<window number> window_us=<t>
//   start_us=<t> w=<n> h=<n>
//   (wall-clock microseconds; start_us is the kernel's process start time).
// permission <pid> <limit ms>
//   Prints permission=<status>: whether the process may be sent any Apple
//   event, from AEDeterminePermissionToAutomateTarget. It never raises the
//   system's question. Exits 3 when the answer takes longer than the limit.
// ask <pid> <limit ms>
//   As permission, but macOS asks the person at the Mac when nobody answered yet.
// keys <script text> <count> <interval ms> <limit ms>
//   Compiles the script text once (83 passes `tell application "<copy>" to if
//   it is running then send key "a" to terminal 1 of window 1`, which passed
//   the run-guard lint) and runs it count times. Prints one line per key:
//   <index> <send_us> <reply_us> <ok|error>
//   Exits 3 when all of it takes longer than the limit: an event waits as long
//   as a permission dialog is open.
// usage <pid>...
//   Prints one line per process: pid=<n> cpu_us=<n> wakeups=<n>, the CPU time
//   and the interrupt wakeups (a timer or an event) the kernel charged to it
//   since it started. The package-idle count stays 0 on a Mac with other work,
//   so it is not used. Fails when one process gives no reading.
// births <app pid> <shell pid>...
//   For splits without sessions, prints <shell pid> <login_us> <shell_us>
//   in argument order only if every shell descends from the app through login.
// watch
//   Prints one JSON line twice a second until it is stopped: whether the screen
//   is locked, the frontmost app, and the windows on screen from front to back.
//   `frontSamples` in `runtime-workload.ts` judges it.
import AppKit
import CoreGraphics
import Darwin

func nowMicros() -> Int64 {
    var tv = timeval()
    gettimeofday(&tv, nil)
    return Int64(tv.tv_sec) * 1_000_000 + Int64(tv.tv_usec)
}

func executablePath(_ pid: pid_t) -> String? {
    var buf = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
    let n = proc_pidpath(pid, &buf, UInt32(buf.count))
    return n > 0 ? String(cString: buf) : nil
}

func processInfo(_ pid: pid_t) -> kinfo_proc? {
    guard pid > 1 else { return nil }
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    guard sysctl(&mib, 4, &info, &size, nil, 0) == 0,
          size == MemoryLayout<kinfo_proc>.stride, info.kp_proc.p_pid == pid else { return nil }
    return info
}

func startMicros(_ info: kinfo_proc) -> Int64 {
    let tv = info.kp_proc.p_un.__p_starttime
    return Int64(tv.tv_sec) * 1_000_000 + Int64(tv.tv_usec)
}

func births(_ arguments: ArraySlice<String>) -> Int32 {
    let pids = arguments.compactMap { pid_t($0) }
    guard pids.count >= 2, pids.map({ String($0) }).elementsEqual(arguments),
          Set(pids).count == pids.count,
          let app = processInfo(pids[0]), app.kp_eproc.e_ucred.cr_uid == getuid() else { return 1 }
    let appStart = startMicros(app)
    var rows: [String] = []
    for pid in pids.dropFirst() {
        // The fixture can replace the shell with sleep after writing its prompt marker.
        guard let shell = processInfo(pid), shell.kp_eproc.e_ucred.cr_uid == getuid(),
              let login = processInfo(shell.kp_eproc.e_ppid), login.kp_eproc.e_ppid == app.kp_proc.p_pid,
              login.kp_eproc.e_ucred.cr_uid == 0,
              withUnsafeBytes(of: login.kp_proc.p_comm, { $0.starts(with: "login\0".utf8) }) else { return 1 }
        let loginStart = startMicros(login), shellStart = startMicros(shell)
        guard appStart > 0, appStart <= loginStart, loginStart <= shellStart else { return 1 }
        rows.append("\(pid) \(loginStart) \(shellStart)")
    }
    print(rows.joined(separator: "\n"))
    return 0
}

func waitWindow(app: String, timeoutMs: Int) -> Int32 {
    let prefix = app.hasSuffix("/") ? app : app + "/"
    var owners: [pid_t: Bool] = [:]
    let deadline = nowMicros() + Int64(timeoutMs) * 1000
    print("ready"); fflush(stdout)
    while nowMicros() < deadline {
        let infos = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? []
        let seen = nowMicros()
        for w in infos {
            guard let pid = w[kCGWindowOwnerPID as String] as? pid_t else { continue }
            if owners[pid] == nil { owners[pid] = executablePath(pid)?.hasPrefix(prefix) ?? false }
            guard owners[pid] == true else { continue }
            let layer = (w[kCGWindowLayer as String] as? Int) ?? -1
            let b = (w[kCGWindowBounds as String] as? [String: Any]) ?? [:]
            let width = (b["Width"] as? Double) ?? 0, height = (b["Height"] as? Double) ?? 0
            if layer == 0 && width >= 200 && height >= 100 {
                let start = processInfo(pid).map(startMicros) ?? -1
                print("pid=\(pid) id=\(w[kCGWindowNumber as String] as? Int ?? 0) window_us=\(seen) start_us=\(start) w=\(Int(width)) h=\(Int(height))")
                return 0
            }
        }
        usleep(2000)
    }
    print("timeout")
    return 1
}

/// End the probe when it still runs after the limit. The main thread may be
/// blocked in the system, so another one ends it.
func limit(_ ms: Int) {
    DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(ms)) {
        FileHandle.standardError.write(Data("no answer in \(ms) ms\n".utf8))
        _exit(3)
    }
}

func permission(_ pid: pid_t, ask: Bool) -> Int32 {
    let target = NSAppleEventDescriptor(processIdentifier: pid)
    guard let address = target.aeDesc else { print("no address"); return 1 }
    let status = AEDeterminePermissionToAutomateTarget(address, typeWildCard, typeWildCard, ask)
    print("permission=\(status)")
    return 0
}

func sendKeys(source: String, count: Int, intervalMs: Int) -> Int32 {
    guard let script = NSAppleScript(source: source) else { print("compile-failed"); return 1 }
    var error: NSDictionary?
    guard script.compileAndReturnError(&error) else { print("compile-failed \(error ?? [:])"); return 1 }
    var failures = 0
    for i in 0..<count {
        error = nil
        let sent = nowMicros()
        script.executeAndReturnError(&error)
        let replied = nowMicros()
        if error != nil { failures += 1 }
        print("\(i) \(sent) \(replied) \(error == nil ? "ok" : "error")"); fflush(stdout)
        usleep(useconds_t(intervalMs * 1000))
    }
    return failures == 0 ? 0 : 1
}

func usage(_ pids: [pid_t]) -> Int32 {
    var timebase = mach_timebase_info_data_t()
    mach_timebase_info(&timebase)
    for pid in pids {
        var info = rusage_info_current()
        let status = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_CURRENT, $0) }
        }
        guard status == 0 else { print("no usage for pid \(pid)"); return 1 }
        let ticks = info.ri_user_time + info.ri_system_time
        let micros = ticks * UInt64(timebase.numer) / UInt64(timebase.denom) / 1000
        print("pid=\(pid) cpu_us=\(micros) wakeups=\(info.ri_interrupt_wkups)")
    }
    return pids.isEmpty ? 1 : 0
}

/// What the window server shows now. With no session, nobody sees a window.
func screen() -> [String: Any] {
    let session = CGSessionCopyCurrentDictionary() as? [String: Any]
    let app = NSWorkspace.shared.frontmostApplication
    let windows = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? []
    return [
        "locked": session == nil || session?["CGSSessionScreenIsLocked"] as? Bool == true,
        "app": ["pid": Int(app?.processIdentifier ?? 0), "name": app?.localizedName ?? "none"] as [String: Any],
        "windows": windows.map { w in
            [
                "id": w[kCGWindowNumber as String] as? Int ?? 0,
                "pid": w[kCGWindowOwnerPID as String] as? Int ?? 0,
                "owner": w[kCGWindowOwnerName as String] as? String ?? "none",
                "layer": w[kCGWindowLayer as String] as? Int ?? 0,
                "alpha": w[kCGWindowAlpha as String] as? Double ?? 1,
            ] as [String: Any]
        },
    ]
}

func watch() -> Never {
    while true {
        guard var line = try? JSONSerialization.data(withJSONObject: screen()) else { exit(1) }
        line.append(0x0A)
        FileHandle.standardOutput.write(line)
        // The run loop brings the change of the frontmost app to NSWorkspace.
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.5))
    }
}

let args = CommandLine.arguments
switch args.count > 1 ? args[1] : "" {
case "window" where args.count == 4:
    exit(waitWindow(app: args[2], timeoutMs: Int(args[3]) ?? 30000))
case "permission" where args.count == 4, "ask" where args.count == 4:
    limit(Int(args[3]) ?? 30000)
    exit(permission(pid_t(args[2]) ?? 0, ask: args[1] == "ask"))
case "keys" where args.count == 6:
    limit(Int(args[5]) ?? 30000)
    exit(sendKeys(source: args[2], count: Int(args[3]) ?? 0, intervalMs: Int(args[4]) ?? 100))
case "usage" where args.count >= 3:
    exit(usage(args[2...].map { pid_t($0) ?? 0 }))
case "births":
    exit(births(args[2...]))
case "watch" where args.count == 2:
    watch()
default:
    FileHandle.standardError.write("usage: runtime-probe window <app> <timeout ms> | permission <pid> <limit ms> | ask <pid> <limit ms> | keys <script text> <count> <interval ms> <limit ms> | usage <pid>... | births <app pid> <shell pid>... | watch\n".data(using: .utf8)!)
    exit(2)
}
