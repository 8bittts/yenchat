// Probes for the runtime runner (scripts/rebuild/83-app-runtime.ts).
// It reads window bounds and process facts only, never titles or pixels, and
// sends only the AppleScript text 83-app-runtime.ts builds and lints for
// the recorded copy (`_docs/16-rebuild.md` → Run guards). It posts no key or
// mouse event to the desktop.
//
// window <app path> <timeout ms>
//   Polls the on-screen window list every 2 ms until a layer-0 window of at
//   least 200 by 100 points belongs to a process whose executable lies inside
//   the app path. Prints: pid=<n> window_us=<t> start_us=<t> w=<n> h=<n>
//   (wall-clock microseconds; start_us is the kernel's process start time).
// keys <script text> <count> <interval ms>
//   Compiles the script text once (83 passes `tell application "<copy>" to if
//   it is running then send key "a" to terminal 1 of window 1`, which passed
//   the run-guard lint) and runs it count times. Prints one line per key:
//   <index> <send_us> <reply_us> <ok|error>
// usage <pid>...
//   Prints one line per process: pid=<n> cpu_us=<n> wakeups=<n>, the CPU time
//   and the interrupt wakeups (a timer or an event) the kernel charged to it
//   since it started. The package-idle count stays 0 on a Mac with other work,
//   so it is not used. Fails when one process gives no reading.
// watch <pid>
//   Prints front=1 twice a second while the frontmost app and the topmost
//   layer-0 window both belong to the process and the screen is unlocked, else
//   front=0 and what was in front instead, until it is stopped.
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

func startMicros(_ pid: pid_t) -> Int64 {
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    guard sysctl(&mib, 4, &info, &size, nil, 0) == 0 else { return -1 }
    let tv = info.kp_proc.p_un.__p_starttime
    return Int64(tv.tv_sec) * 1_000_000 + Int64(tv.tv_usec)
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
                print("pid=\(pid) window_us=\(seen) start_us=\(startMicros(pid)) w=\(Int(width)) h=\(Int(height))")
                return 0
            }
        }
        usleep(2000)
    }
    print("timeout")
    return 1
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

/// What is in front of the process: nil when nothing is.
func inFrontOf(_ pid: pid_t) -> String? {
    let session = CGSessionCopyCurrentDictionary() as? [String: Any]
    guard session != nil, session?["CGSSessionScreenIsLocked"] as? Bool != true else { return "a locked screen" }
    let app = NSWorkspace.shared.frontmostApplication
    guard app?.processIdentifier == pid else { return "the app \(app?.localizedName ?? "none")" }
    let windows = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? []
    let top = windows.first { ($0[kCGWindowLayer as String] as? Int) == 0 }
    guard top?[kCGWindowOwnerPID as String] as? pid_t != pid else { return nil }
    return "a window of \(top?[kCGWindowOwnerName as String] as? String ?? "none")"
}

func watch(_ pid: pid_t) -> Never {
    while true {
        if let other = inFrontOf(pid) { print("front=0 \(other)") } else { print("front=1") }
        fflush(stdout)
        // The run loop brings the change of the frontmost app to NSWorkspace.
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.5))
    }
}

let args = CommandLine.arguments
switch args.count > 1 ? args[1] : "" {
case "window" where args.count == 4:
    exit(waitWindow(app: args[2], timeoutMs: Int(args[3]) ?? 30000))
case "keys" where args.count == 5:
    exit(sendKeys(source: args[2], count: Int(args[3]) ?? 0, intervalMs: Int(args[4]) ?? 100))
case "usage" where args.count >= 3:
    exit(usage(args[2...].map { pid_t($0) ?? 0 }))
case "watch" where args.count == 3:
    watch(pid_t(args[2]) ?? 0)
default:
    FileHandle.standardError.write("usage: runtime-probe window <app> <timeout ms> | keys <script text> <count> <interval ms> | usage <pid>... | watch <pid>\n".data(using: .utf8)!)
    exit(2)
}
