// Sample the windows of every app whose bundle lies under a path prefix,
// about twice a second, until a stop file appears (scripts/rebuild/50-native-lanes.ts).
// Each sample writes one line per window and one `frontmost_is_host=` line.
// It reads window bounds and layers only, never titles or pixels.
// Usage: host-windows <path prefix> <stop file> <out file>
import AppKit
import CoreGraphics
let prefix = CommandLine.arguments[1], stop = CommandLine.arguments[2], outPath = CommandLine.arguments[3]
FileManager.default.createFile(atPath: outPath, contents: nil)
let out = FileHandle(forWritingAtPath: outPath)!
let start = Date()
while !FileManager.default.fileExists(atPath: stop) {
    let infos = (CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]]) ?? []
    var lines: [String] = []
    for w in infos {
        guard let pid = w[kCGWindowOwnerPID as String] as? pid_t,
              let url = NSRunningApplication(processIdentifier: pid)?.bundleURL,
              url.path.hasPrefix(prefix) else { continue }
        let onscreen = (w[kCGWindowIsOnscreen as String] as? Bool) ?? false
        let layer = (w[kCGWindowLayer as String] as? Int) ?? 0
        let b = (w[kCGWindowBounds as String] as? [String: Any]) ?? [:]
        lines.append("\(String(format: "%.1f", Date().timeIntervalSince(start))) pid=\(pid) id=\(w[kCGWindowNumber as String] ?? 0) layer=\(layer) onscreen=\(onscreen) w=\(b["Width"] ?? 0) h=\(b["Height"] ?? 0)")
    }
    let front = NSWorkspace.shared.frontmostApplication?.bundleURL?.path.hasPrefix(prefix) ?? false
    lines.append("\(String(format: "%.1f", Date().timeIntervalSince(start))) frontmost_is_host=\(front)")
    out.write((lines.joined(separator: "\n") + "\n").data(using: .utf8)!)
    Thread.sleep(forTimeInterval: 0.5)
}
