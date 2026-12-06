// pane --headless --home <scratch home> --out <dir>
// Runs the fixed script and writes report.json and PNG frames to --out.
import Foundation
import GhosttyVt

func argument(_ name: String) -> String? {
    let args = CommandLine.arguments
    guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
    return args[i + 1]
}

func runHeadless(home: URL, out: URL) throws -> Bool {
    let started = Date()
    let h = try Headless(home: home, outDir: out)
    let steps: [(String, () throws -> Void)] = [
        ("start", h.stepStart), ("effects", h.stepEffects), ("title", h.stepTitle),
        ("throughput", h.stepThroughput), ("scroll", h.stepScroll), ("resize", h.stepResize),
        ("selection-search", h.stepSelectionAndSearch), ("encoders", h.stepEncoders),
        ("paste", h.stepPaste), ("findings", h.stepFindings),
    ]
    for (name, step) in steps {
        do { try step() } catch { h.expect("step-\(name)", false, "\(error)") }
    }
    let cursor = h.pane.cursor()
    let screen = (h.frames.last?["lines"] as? [String]) ?? []
    let title = h.pane.title()
    let status = h.stepExit()
    h.expect("child-exit", status == 0, "wait status \(status)")
    h.measurements["wall_seconds"] = Date().timeIntervalSince(started)
    let failed = h.checks.filter { ($0["ok"] as? Bool) != true }.count
    let report: [String: Any] = [
        "build_info": buildInfo(),
        "cell_px": [Int(h.pane.cellWidth), Int(h.pane.cellHeight)],
        "checks": h.checks,
        "checks_failed": failed,
        "cursor": ["x": Int(cursor.x), "y": Int(cursor.y)],
        "effects": h.pane.effects.map { ["effect": $0.effect, "detail": $0.detail] },
        "frames": h.frames,
        "key_events": h.keys.keyEvents,
        "measurements": h.measurements,
        "screen_text": screen,
        "title": title,
    ]
    let data = try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys])
    try data.write(to: out.appendingPathComponent("report.json"))
    print("PANE|checks=\(h.checks.count) failed=\(failed)")
    return failed == 0
}

guard CommandLine.arguments.contains("--headless"), let home = argument("--home"), let out = argument("--out") else {
    FileHandle.standardError.write("usage: pane --headless --home <dir> --out <dir>\n".data(using: .utf8)!)
    exit(2)
}
do {
    let ok = try runHeadless(home: URL(fileURLWithPath: home), out: URL(fileURLWithPath: out))
    exit(ok ? 0 : 1)
} catch {
    FileHandle.standardError.write("pane: \(error)\n".data(using: .utf8)!)
    exit(1)
}
