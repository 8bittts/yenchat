import Darwin
import Dispatch
import GhosttyVt
import Synchronization
import Testing
@testable import YenVT

struct ResizeConsistencyTests {
    private func makePane(_ switches: PaneTestSwitches) throws -> Pane {
        let script = #"""
        stty raw -echo
        printf '\033]2;ready\007'
        while read -rk1 tag; do
            size=$(stty size)
            printf '\033[18t'
            IFS= read -r -d t reply
            printf '\033]2;%s:%s:%s\007' "$tag" "$size" "${reply[5,-1]}"
        done
        """#
        let pane = try Fixture.pane(Fixture.command(script), cols: 40, rows: 8, holdTimeout: 60, switches: switches)
        guard waitUntil(10, { pane.title == "ready" }) else {
            pane.close()
            throw VTError.host("Resize fixture did not start")
        }
        return pane
    }

    private func check(_ pane: Pane, tag: String, cols: UInt16, rows: UInt16) throws {
        try pane.type(tag, enter: false)
        try #require(waitUntil { pane.title.hasPrefix(tag + ":") })
        #expect(pane.title == "\(tag):\(rows) \(cols):\(rows);\(cols)")
        #expect(pane.geometry.cols == cols)
        #expect(pane.geometry.rows == rows)
        let frame = try pane.capture()
        #expect(frame.cols == Int(cols))
        #expect(frame.rows == Int(rows))
    }

    @Test func failedIoctlPreservesHistoryHoldAndChildSize() throws {
        var switches = PaneTestSwitches()
        switches.resizeError = { $0.cols == 12 ? EIO : nil }
        let pane = try makePane(switches)
        defer { pane.close() }
        try check(pane, tag: "a", cols: 40, rows: 8)
        pane.writeOutput((0..<50).map { "line \($0) with long content" }.joined(separator: "\r\n"))
        let rows = try pane.scrollbackRows()
        try #require(rows > 30)
        let before = try pane.screenText()
        pane.writeOutput("\u{1b}[?2026h")
        try #require(pane.renderHoldActive)
        #expect(throws: VTError.host("TIOCSWINSZ failed: errno \(EIO)")) {
            try pane.resize(cols: 12, rows: 5)
        }
        #expect(pane.renderHoldActive)
        #expect(try pane.mode(2026))
        #expect(try pane.scrollbackRows() == rows)
        #expect(try pane.screenText() == before)
        try check(pane, tag: "b", cols: 40, rows: 8)
        pane.writeOutput("\u{1b}[?2026l")
        try pane.scrollToTop()
        #expect(try pane.capture().text.first == "line 0 with long content")
        try pane.scrollToBottom()
        try pane.resize(cols: 55, rows: 10)
        try check(pane, tag: "c", cols: 55, rows: 10)
    }

    @Test func invalidGridNeverReachesTheChild() throws {
        var switches = PaneTestSwitches()
        switches.resizeError = { _ in
            Issue.record("Invalid dimensions reached the PTY")
            return EIO
        }
        let pane = try makePane(switches)
        defer { pane.close() }
        let invalid = VTError.result(call: "terminal_resize", code: GHOSTTY_INVALID_VALUE.rawValue)
        #expect(throws: invalid) { try pane.resize(cols: 0, rows: 10) }
        #expect(throws: invalid) { try pane.resize(cols: 30, rows: 0) }
        try check(pane, tag: "a", cols: 40, rows: 8)
    }

    @Test func terminalRejectionRestoresPreviousPtySize() throws {
        var switches = PaneTestSwitches()
        switches.resizeTerminal = { core, size in
            var request = size
            if size.cols == 70 { request.cols = 0 }
            try core.resize(request)
        }
        let pane = try makePane(switches)
        defer { pane.close() }
        try pane.resize(cols: 52, rows: 9)
        try check(pane, tag: "a", cols: 52, rows: 9)
        let invalid = VTError.result(call: "terminal_resize", code: GHOSTTY_INVALID_VALUE.rawValue)
        #expect(throws: invalid) { try pane.resize(cols: 70, rows: 12) }
        try check(pane, tag: "b", cols: 52, rows: 9)
        try pane.resize(cols: 45, rows: 8)
        try check(pane, tag: "c", cols: 45, rows: 8)
    }

    @Test func overlappingResizesAgreeWithChildAndSizeReport() throws {
        let entered = DispatchSemaphore(value: 0)
        let queued = DispatchSemaphore(value: 0)
        let terminal = Mutex<TerminalCore?>(nil)
        var switches = PaneTestSwitches()
        switches.resizeError = { size in
            guard size.cols == 50 else { return nil }
            entered.signal()
            guard queued.wait(timeout: .now() + 10) == .success else { return ETIMEDOUT }
            guard let core = terminal.withLock({ $0 }) else { return ECANCELED }
            // Inline while the resize owns the terminal queue. Outside it, this
            // waits behind the second resize so the stale ioctl lands last.
            core.perform { _ in }
            return nil
        }
        let pane = try makePane(switches)
        defer { pane.close() }
        let errors = ErrorBox()
        let group = DispatchGroup()
        DispatchQueue.global().async(group: group) {
            do { try pane.resize(cols: 50, rows: 9) } catch { errors.add(error) }
        }
        defer { queued.signal() }
        try #require(entered.wait(timeout: .now() + 5) == .success)
        terminal.withLock { $0 = pane.core }
        pane.core.queue.async(group: group) {
            do { try pane.resize(cols: 60, rows: 10) } catch { errors.add(error) }
        }
        queued.signal()
        try #require(group.wait(timeout: .now() + 5) == .success)
        try #require(errors.all.isEmpty)
        try check(pane, tag: "a", cols: 60, rows: 10)
    }

    @Test func closingBeforeIoctlPreservesGridAndDrainsReader() throws {
        let entered = DispatchSemaphore(value: 0)
        let release = DispatchSemaphore(value: 0)
        var switches = PaneTestSwitches()
        switches.resizeError = { _ in
            entered.signal()
            return release.wait(timeout: .now() + 10) == .success ? nil : ETIMEDOUT
        }
        let script = #"trap '' HUP; stty -echo; printf ready; read -rt 15 line || exit 42; printf '\033[18tfinal'; exec /bin/sleep 15"#
        let events = EventRecorder()
        let pane = try Fixture.pane(Fixture.command(script), switches: switches, recorder: events)
        defer { release.signal(); pane.close(grace: 0) }
        try #require(try waitUntil(5) { try pane.screenText().contains("ready") })
        let initial = pane.bytesRead
        let old = pane.geometry
        let errors = ErrorBox()
        let resized = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            defer { resized.signal() }
            do {
                try pane.core.perform { _ in
                    try pane.type("")
                    try pane.resize(cols: 33, rows: 9)
                }
            } catch { errors.add(error) }
        }
        try #require(entered.wait(timeout: .now() + 5) == .success)
        try #require(waitUntil(4) { pane.bytesRead >= initial + 10 })
        let closed = DispatchSemaphore(value: 0)
        DispatchQueue.global().async { pane.close(grace: 0); closed.signal() }
        try #require(closed.wait(timeout: .now() + 4) == .success)
        let status = try #require(pane.exitStatus)
        try #require(status.signal == SIGKILL)
        var childStatus: Int32 = 0
        let waited = waitpid(pane.childPID, &childStatus, WNOHANG)
        let code = errno
        try #require(waited == -1 && code == ECHILD)
        release.signal()
        try #require(resized.wait(timeout: .now() + 5) == .success)
        try #require(pane.waitForOutputEnd(timeout: 5))
        try #require(try pane.screenText().contains("final"))
        try #require(waitUntil(3) { events.events.contains(.childExited(status)) })
        #expect(events.events.filter { $0 == .outputEnded }.count == 1)
        #expect(events.events.filter { $0 == .childExited(status) }.count == 1)
        #expect(pane.effectCounts()["size"] == 1)
        #expect(pane.effectCounts()["write_pty"] == 1)
        #expect(errors.all.count == 1)
        #expect(pane.geometry == old)
    }
}
