// A clipboard callback runs inside the write call on the terminal queue: it
// must answer from state it already has, never wait for the host, and never
// write to its own terminal (guide-effects: The rules for callbacks).
// HostClipboardTests covers the answers; the negative controls here break each
// rule and see it caught.
import Dispatch
import Foundation
import Synchronization
import Testing
@testable import YenVT

private let esc = "\u{1b}"
private let osc52Read = "\(esc)]52;c;?\(esc)\\"

/// Lets a callback reach a pane created after its clipboard.
private final class PaneBox: @unchecked Sendable {
    private let lock = NSLock()
    private weak var _pane: Pane?
    var pane: Pane? {
        get { lock.lock(); defer { lock.unlock() }; return _pane }
        set { lock.lock(); _pane = newValue; lock.unlock() }
    }
}

private func text(_ s: String) -> [ClipboardContent] {
    [ClipboardContent(mime: "text/plain", data: Array(s.utf8))]
}

/// Write `output` from another thread and report whether the write returned
/// within `seconds` while `host` stays blocked; then unblock and finish.
private func answersWhileHostBlocked(_ pane: Pane, host: DispatchQueue, output: String, seconds: Double) throws -> Bool {
    let hold = DispatchSemaphore(value: 0)
    let blocked = DispatchSemaphore(value: 0)
    host.async {
        blocked.signal()
        hold.wait()
    }
    guard blocked.wait(timeout: .now() + 10) == .success else {
        hold.signal()
        throw VTError.host("clipboard host did not start")
    }
    // Queue admission under load is independent of the clipboard callback.
    let started = DispatchSemaphore(value: 0)
    let done = DispatchSemaphore(value: 0)
    Thread.detachNewThread {
        started.signal()
        pane.writeOutput(output)
        done.signal()
    }
    guard started.wait(timeout: .now() + 10) == .success else {
        hold.signal()
        throw VTError.host("clipboard writer did not start")
    }
    let answered = done.wait(timeout: .now() + seconds) == .success
    hold.signal()
    if !answered && done.wait(timeout: .now() + 10) != .success {
        throw VTError.host("clipboard writer remained blocked")
    }
    return answered
}

/// A clipboard that asks the host and waits for the answer: the wrong design.
private final class HostWaitingClipboard: PaneClipboard, @unchecked Sendable {
    let host: DispatchQueue
    init(host: DispatchQueue) { self.host = host }
    var allowsWrite: Bool { false }
    func write(location: Int32, contents: [ClipboardContent], granted: Bool) -> Bool { false }
    func read(location: Int32, mimes: [String], granted: Bool) -> [ClipboardContent]? {
        host.sync { text("asked") }
    }
}

/// A clipboard that writes to its own terminal from the callback.
private final class SelfWritingClipboard: PaneClipboard, @unchecked Sendable {
    let box: PaneBox
    init(box: PaneBox) { self.box = box }
    var allowsWrite: Bool { false }
    func write(location: Int32, contents: [ClipboardContent], granted: Bool) -> Bool { false }
    func read(location: Int32, mimes: [String], granted: Bool) -> [ClipboardContent]? {
        box.pane?.writeOutput("nested")
        return nil
    }
}

@Suite("Clipboard callbacks")
struct ClipboardTests {
    // The callback returns while the host's queue is busy, because the request only waits there.
    @Test func aRequestDoesNotWaitForTheHost() throws {
        let host = DispatchQueue(label: "yen-vt.test.host")
        let asked = Mutex(0)
        let sink = EventSink(queue: host) { if case .clipboard = $0 { asked.withLock { $0 += 1 } } }
        let configuration = PaneConfiguration(launch: Fixture.command("sleep 10"), identity: Fixture.identity)
        let pane = try Pane(configuration: configuration, clipboard: nil, sink: sink, testSwitches: PaneTestSwitches())
        defer { pane.close() }
        #expect(try answersWhileHostBlocked(pane, host: host, output: osc52Read, seconds: 10))
        #expect(waitUntil { asked.withLock { $0 } == 1 })
    }

    // Negative control: a clipboard that waits for the host is caught.
    @Test func negativeControlClipboardWaitingForTheHostIsCaught() throws {
        let host = DispatchQueue(label: "yen-vt.test.host")
        let pane = try Fixture.pane(Fixture.command("sleep 10"), clipboard: HostWaitingClipboard(host: host))
        defer { pane.close() }
        #expect(try !answersWhileHostBlocked(pane, host: host, output: osc52Read, seconds: 1))
    }

    // Negative control: a callback that writes to its own terminal is
    // refused and counted, and its bytes never reach the screen.
    @Test func negativeControlCallbackWritingToItsTerminalIsCaught() throws {
        let box = PaneBox()
        let pane = try Fixture.pane(Fixture.command("sleep 10"), clipboard: SelfWritingClipboard(box: box))
        defer { pane.close() }
        box.pane = pane
        pane.writeOutput(osc52Read + "after")
        #expect(pane.core.refusedNestedWrites == 1)
        let screen = try pane.screenText()
        #expect(screen.contains("after"))
        #expect(!screen.contains("nested"))
    }
}
