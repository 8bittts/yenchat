// A clipboard callback runs inside the write call on the terminal queue: it
// must answer from state it already has, never wait for the host, and never
// write to its own terminal (guide-effects: The rules for callbacks).
// DecidedClipboard answers from a stored per-pane decision and sends every
// question to the host's queue; the negative controls break each rule and
// see it caught.
import Dispatch
import Foundation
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

/// What reached the host queue, and whether it ran on the terminal queue.
private final class HostLog: @unchecked Sendable {
    private let lock = NSLock()
    private var _requests: [DecidedClipboard.Request] = []
    private var _onTerminalQueue: [Bool] = []
    private var _written: [[ClipboardContent]] = []
    func request(_ r: DecidedClipboard.Request, _ onQueue: Bool) {
        lock.lock(); _requests.append(r); _onTerminalQueue.append(onQueue); lock.unlock()
    }
    func wrote(_ c: [ClipboardContent], _ onQueue: Bool) {
        lock.lock(); _written.append(c); _onTerminalQueue.append(onQueue); lock.unlock()
    }
    var requests: [DecidedClipboard.Request] { lock.lock(); defer { lock.unlock() }; return _requests }
    var written: [[ClipboardContent]] { lock.lock(); defer { lock.unlock() }; return _written }
    var onTerminalQueue: [Bool] { lock.lock(); defer { lock.unlock() }; return _onTerminalQueue }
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
    // `ask` denies now and sends the question to the host; once the host
    // stores `allow` and the contents, the next read is answered from them.
    @Test func clipboardAnswersFromTheStoredDecision() throws {
        let host = DispatchQueue(label: "yen-vt.test.host")
        let box = PaneBox()
        let log = HostLog()
        let clipboard = DecidedClipboard(
            read: .ask, write: .allow, hostQueue: host,
            onRequest: { log.request($0, box.pane?.core.isOnQueue ?? true) },
            onWrite: { log.wrote($0, box.pane?.core.isOnQueue ?? true) })
        let pane = try readyHexPane("", clipboard: clipboard)
        defer { pane.close() }
        box.pane = pane
        pane.writeOutput(osc52Read)
        host.sync {}
        #expect(log.requests.map(\.access) == [.read])
        #expect(log.requests.first?.location == 0)
        #expect(waitUntil { (try? pane.hexScreen()) == hex("\(esc)]52;c;\(esc)\\") })
        clipboard.setContents(text("yen"))
        clipboard.decide(.read, .allow)
        pane.writeOutput(osc52Read)
        #expect(waitUntil { (try? pane.hexScreen().contains(hex("\(esc)]52;c;eWVu"))) ?? false })
        #expect(log.requests.count == 1)
        // A write the decision allows is stored and handed to the host queue.
        pane.writeOutput("\(esc)]52;c;b2s=\u{07}")
        host.sync {}
        #expect(clipboard.contents == text("ok"))
        #expect(log.written == [text("ok")])
        #expect(log.onTerminalQueue == [false, false])
        #expect(pane.core.refusedNestedWrites == 0)
    }

    @Test func clipboardDeniesWhatTheDecisionDenies() throws {
        let host = DispatchQueue(label: "yen-vt.test.host")
        let clipboard = DecidedClipboard(read: .deny, write: .deny, hostQueue: host)
        clipboard.setContents(text("keep"))
        let pane = try Fixture.pane(Fixture.command("sleep 10"), clipboard: clipboard)
        defer { pane.close() }
        pane.writeOutput("\(esc)]52;c;eWVu\u{07}")
        #expect(clipboard.contents == text("keep"))
        #expect(!clipboard.allowsWrite)
        #expect(clipboard.read(location: 0, mimes: ["text/plain"], granted: false) == nil)
    }

    // With the default host queue, the question reaches the main thread,
    // where the app's UI work runs, and never the terminal queue.
    @Test func clipboardHostWorkRunsOnTheMainQueue() throws {
        let box = PaneBox()
        let seen = HostLog()
        let clipboard = DecidedClipboard(read: .ask, write: .deny, onRequest: { request in
            // Recorded as true when it ran anywhere but the main thread.
            seen.request(request, !Thread.isMainThread || (box.pane?.core.isOnQueue ?? true))
        })
        let pane = try Fixture.pane(Fixture.command("sleep 10"), clipboard: clipboard)
        defer { pane.close() }
        box.pane = pane
        pane.writeOutput(osc52Read)
        #expect(waitUntil { seen.requests.count == 1 })
        #expect(seen.onTerminalQueue == [false])
    }

    // The callback answers while the host's queue is busy (a dialog open on
    // the main actor), because it never waits for the host.
    @Test func clipboardAnswersWhileTheHostIsBusy() throws {
        let host = DispatchQueue(label: "yen-vt.test.host")
        let clipboard = DecidedClipboard(read: .allow, write: .deny, hostQueue: host)
        clipboard.setContents(text("yen"))
        let pane = try readyHexPane("", clipboard: clipboard)
        defer { pane.close() }
        #expect(try answersWhileHostBlocked(pane, host: host, output: osc52Read, seconds: 10))
        #expect(waitUntil { (try? pane.hexScreen().contains(hex("\(esc)]52;c;eWVu"))) ?? false })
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
