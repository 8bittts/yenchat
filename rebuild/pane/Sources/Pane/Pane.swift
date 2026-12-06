// One terminal pane: a libghostty-vt terminal fed by a host-owned PTY.
// first-terminal (create, write bytes), guide-effects (callbacks),
// guide-scrollback (limits, viewport) and the reference host's PTY loop.
import Foundation
import GhosttyVt
import PanePTY

struct PaneError: Error, CustomStringConvertible {
    let description: String
}

/// Fail on any result but success (first-terminal: always check GhosttyResult).
func check(_ result: GhosttyResult, _ what: String) throws {
    if result != GHOSTTY_SUCCESS {
        throw PaneError(description: "\(what) returned \(result.rawValue)")
    }
}

/// Copy a borrowed library string before the call that lent it returns.
func copyString(_ s: GhosttyString) -> String {
    guard let ptr = s.ptr, s.len > 0 else { return "" }
    return String(decoding: UnsafeBufferPointer(start: ptr, count: s.len), as: UTF8.self)
}

struct EffectEvent: Codable {
    let effect: String
    let detail: String
}

final class Pane {
    let terminal: GhosttyTerminal
    private(set) var cols: UInt16
    private(set) var rows: UInt16
    let cellWidth: UInt32
    let cellHeight: UInt32
    private(set) var ptyFD: Int32 = -1
    private(set) var childPID: pid_t = 0
    var effects: [EffectEvent] = []
    var renderHeld = false
    private(set) var bytesFromPTY = 0

    init(cols: UInt16, rows: UInt16, cellWidth: UInt32, cellHeight: UInt32) throws {
        var handle: GhosttyTerminal?
        try check(ghostty_terminal_new(nil, &handle, cols, rows), "ghostty_terminal_new")
        guard let handle else { throw PaneError(description: "no terminal") }
        terminal = handle
        self.cols = cols
        self.rows = rows
        self.cellWidth = cellWidth
        self.cellHeight = cellHeight
        try applyScrollbackLimit()
        // The terminal options carry no cell pixel size; a resize sets it.
        try check(ghostty_terminal_resize(terminal, cols, rows, cellWidth, cellHeight), "initial resize")
        try installEffects(terminal: terminal, pane: self)
    }

    deinit {
        if ptyFD >= 0 { close(ptyFD) }
        ghostty_terminal_free(terminal)
    }

    /// guide-scrollback: the default byte limit is one page, so set our own.
    func applyScrollbackLimit() throws {
        var maxBytes = 10 * 1024 * 1024
        try check(ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_BYTES, &maxBytes),
                  "scrollback max bytes")
    }

    func record(_ effect: String, _ detail: String = "") {
        effects.append(EffectEvent(effect: effect, detail: detail))
    }

    /// Start `argv[0]` on a new PTY with exactly `env` (no inherited variables).
    func spawn(argv: [String], env: [String: String]) throws {
        let envList = env.keys.sorted().map { "\($0)=\(env[$0]!)" }
        var cArgv = argv.map { strdup($0) } + [nil]
        var cEnv = envList.map { strdup($0) } + [nil]
        defer {
            cArgv.forEach { free($0) }
            cEnv.forEach { free($0) }
        }
        var fd: Int32 = -1
        let pid = pane_pty_spawn(&fd, cols, rows, UInt16(UInt32(cols) * cellWidth),
                                 UInt16(UInt32(rows) * cellHeight), argv[0], &cArgv, &cEnv)
        if pid < 0 { throw PaneError(description: "pane_pty_spawn failed: errno \(errno)") }
        ptyFD = fd
        childPID = pid
    }

    /// The last PTY output as text, for the headless script's waits only.
    private(set) var tail = ""
    private(set) var lastPumpRead = 0

    func clearTail() { tail = "" }

    /// Drain what the PTY has now into the terminal. Returns false at EOF.
    @discardableResult
    func pump() -> Bool {
        var buffer = [UInt8](repeating: 0, count: 65536)
        lastPumpRead = 0
        while true {
            let n = buffer.withUnsafeMutableBytes { read(ptyFD, $0.baseAddress, $0.count) }
            if n > 0 {
                bytesFromPTY += n
                lastPumpRead += n
                buffer.withUnsafeBufferPointer { ghostty_terminal_vt_write(terminal, $0.baseAddress, n) }
                tail += String(decoding: buffer[0..<n], as: UTF8.self)
                if tail.count > 16384 { tail = String(tail.suffix(8192)) }
                continue
            }
            if n == 0 { return false }
            if errno == EINTR { continue }
            return errno == EAGAIN
        }
    }

    /// Wait up to `timeout` for the PTY to become readable, then drain it.
    func pumpWait(timeout: TimeInterval) -> Bool {
        var pfd = pollfd(fd: ptyFD, events: Int16(POLLIN), revents: 0)
        let ready = poll(&pfd, 1, Int32(timeout * 1000))
        lastPumpRead = 0
        if ready <= 0 { return true }
        return pump()
    }

    func writePTY(_ bytes: UnsafeRawBufferPointer) {
        var offset = 0
        while offset < bytes.count {
            let n = write(ptyFD, bytes.baseAddress! + offset, bytes.count - offset)
            if n > 0 { offset += n; continue }
            if n < 0 && errno == EINTR { continue }
            if n < 0 && errno == EAGAIN { usleep(1000); continue }
            return
        }
    }

    /// Resize the terminal and the PTY together (ghostty_terminal_resize, TIOCSWINSZ).
    func resize(cols: UInt16, rows: UInt16) throws {
        try check(ghostty_terminal_resize(terminal, cols, rows, cellWidth, cellHeight), "ghostty_terminal_resize")
        self.cols = cols
        self.rows = rows
        if pane_pty_resize(ptyFD, cols, rows, UInt16(UInt32(cols) * cellWidth),
                           UInt16(UInt32(rows) * cellHeight)) != 0 {
            throw PaneError(description: "TIOCSWINSZ failed")
        }
    }

    /// guide-scrollback: move the viewport with a tagged union.
    func scroll(delta: Int) {
        var behavior = GhosttyTerminalScrollViewport()
        behavior.tag = GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA
        behavior.value.delta = delta
        ghostty_terminal_scroll_viewport(terminal, behavior)
    }

    func scrollToBottom() {
        var behavior = GhosttyTerminalScrollViewport()
        behavior.tag = GHOSTTY_TERMINAL_SCROLL_VIEWPORT_BOTTOM
        ghostty_terminal_scroll_viewport(terminal, behavior)
    }

    func scrollbar() -> GhosttyTerminalScrollbar {
        var bar = GhosttyTerminalScrollbar()
        _ = ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_SCROLLBAR, &bar)
        return bar
    }

    func title() -> String {
        var s = GhosttyString()
        _ = ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_TITLE, &s)
        return copyString(s)
    }

    func cursor() -> (x: UInt16, y: UInt16) {
        var x: UInt16 = 0
        var y: UInt16 = 0
        _ = ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_CURSOR_X, &x)
        _ = ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_CURSOR_Y, &y)
        return (x, y)
    }

    func modeEnabled(_ mode: GhosttyMode) -> Bool {
        var config = GhosttyTerminalModeConfig()
        config.mode = mode
        _ = ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_MODE, &config)
        return config.value
    }

    /// End the child: hang up the PTY, then reap only the pid we started.
    func stop() -> Int32 {
        if ptyFD >= 0 { close(ptyFD); ptyFD = -1 }
        var status: Int32 = 0
        for _ in 0..<50 {
            if waitpid(childPID, &status, WNOHANG) == childPID { return status }
            usleep(20000)
        }
        kill(childPID, SIGKILL)
        waitpid(childPID, &status, 0)
        return status
    }
}
