// The fixed headless script: start a shell, type commands, print 10,000
// lines, scroll, resize, select and search, then write PNG frames and a JSON
// report. Any failed expectation makes the exit status non-zero.
import Foundation
import GhosttyVt

/// Escape sequences that trigger each effect; the replies are read back by the
/// shell so they never reach its line editor as typed input.
/// OSC 133 comes before the reset on purpose: a reset followed by OSC 133
/// breaks the later resize (see `stepFindings`).
let probeScript = #"""
printf '\033]133;A\007'
printf '\033c'
printf '\033]7;file:///pane/probe\007'
printf '\033]9;4;1;40\007'
printf '\033]777;notify;pane;probe-body\007'
printf '\033]52;c;cGFuZQ==\007'
printf '\033]52;c;?\007'; read -rs -t 2 -d $'\a' cb
printf '\033_pane-apc\033\\'
printf '\033[8;30;100t'
printf '\033[?2026h'; printf 'held-frame\r\n'; printf '\033[?2026l'
printf '\033[6n'; read -rs -t 2 -d R cpr
printf '\033[c'; read -rs -t 2 -d c da
printf '\033[>q'; read -rs -t 2 -d '\' xv
printf '\033[18t'; read -rs -t 2 -d t sz
printf '\033[?996n'; read -rs -t 2 -d n cs
printf '\005'; read -rs -t 2 -k 8 enq
echo "cpr=${(V)cpr} da=${(V)da} xv=${(V)xv} sz=${(V)sz} cs=${(V)cs} enq=$enq cb=${(V)cb}"
"""#

final class Headless {
    let pane: Pane
    let renderer: Renderer
    let keys: KeyInput
    let outDir: URL
    var checks: [[String: Any]] = []
    var frames: [[String: Any]] = []
    var measurements: [String: Any] = [:]
    private var marker = 0

    init(home: URL, outDir: URL) throws {
        renderer = try Renderer(fontName: "Menlo", size: 13)
        let m = renderer.metrics
        pane = try Pane(cols: 80, rows: 24, cellWidth: UInt32(m.width), cellHeight: UInt32(m.height))
        keys = try KeyInput()
        self.outDir = outDir
        try probeScript.write(to: home.appendingPathComponent("probe.zsh"), atomically: true, encoding: .utf8)
        // An empty environment, a scratch HOME and ZDOTDIR, no startup files
        // (-f) and no history file, so nothing of the operator's is read.
        try pane.spawn(argv: ["/bin/zsh", "-f"], env: [
            "HOME": home.path, "ZDOTDIR": home.path, "PS1": "pane$ ", "TERM": "xterm-256color",
            "LANG": "en_US.UTF-8", "PATH": "/usr/bin:/bin", "HISTFILE": "/dev/null",
        ])
    }

    func expect(_ name: String, _ ok: Bool, _ detail: String) {
        checks.append(["name": name, "ok": ok, "detail": detail])
    }

    /// Pump the PTY until `done` holds or the deadline passes, then until quiet.
    @discardableResult
    func pumpUntil(timeout: TimeInterval, _ done: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        var met = done()
        while !met && Date() < deadline {
            if !pane.pumpWait(timeout: 0.05) { break }
            met = done()
        }
        while pane.pumpWait(timeout: 0.15) && pane.lastPumpRead > 0 {}
        return met
    }

    /// Type a command ending in a marker echo, and wait for the marker's output.
    @discardableResult
    func run(_ command: String, timeout: TimeInterval = 10) throws -> Bool {
        marker += 1
        let tag = "__done_\(marker)__"
        let quoted = "__do''ne_\(marker)__"
        pane.clearTail()
        try keys.type("\(command); echo \(quoted)", into: pane)
        return pumpUntil(timeout: timeout) { pane.tail.contains(tag) }
    }

    func frame(_ name: String, highlights: [Span] = []) throws -> Frame {
        try renderer.update(from: pane)
        let f = try renderer.draw(highlights: highlights)
        try writePNG(f.image, to: outDir.appendingPathComponent("\(name).png"))
        frames.append([
            "name": "\(name).png", "cols": Int(pane.cols), "rows": Int(pane.rows), "dirty": f.dirty,
            "selected_rows": f.selectedRows, "lines": f.lines,
        ])
        return f
    }
}
