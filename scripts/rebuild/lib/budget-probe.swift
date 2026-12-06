// Probes for the runtime budgets (scripts/rebuild/83-budget-runtime.ts).
// It reads window bounds and process facts only, never titles or pixels, and
// sends Apple Events only to the app at the given path. It posts no key or
// mouse event to the desktop.
//
// window <app path> <timeout ms>
//   Polls the on-screen window list every 2 ms until a layer-0 window of at
//   least 200 by 100 points belongs to a process whose executable lies inside
//   the app path. Prints: pid=<n> window_us=<t> start_us=<t> w=<n> h=<n>
//   (wall-clock microseconds; start_us is the kernel's process start time).
// keys <app path> <count> <interval ms>
//   Sends `send key "a"` to terminal 1 of window 1 with one compiled
//   NSAppleScript, count times. Prints one line per key:
//   <index> <send_us> <reply_us> <ok|error>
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

func sendKeys(app: String, count: Int, intervalMs: Int) -> Int32 {
    let escaped = app.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
    let source = "tell application \"\(escaped)\" to send key \"a\" to terminal 1 of window 1"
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

let args = CommandLine.arguments
switch args.count > 1 ? args[1] : "" {
case "window" where args.count == 4:
    exit(waitWindow(app: args[2], timeoutMs: Int(args[3]) ?? 30000))
case "keys" where args.count == 5:
    exit(sendKeys(app: args[2], count: Int(args[3]) ?? 0, intervalMs: Int(args[4]) ?? 100))
default:
    FileHandle.standardError.write("usage: budget-probe window <app> <timeout ms> | keys <app> <count> <interval ms>\n".data(using: .utf8)!)
    exit(2)
}
