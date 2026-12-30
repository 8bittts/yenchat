import AppKit
import Testing
@testable import YenVT

@MainActor
final class HostRecorder: HostPaneDelegate {
    var events: [HostEvent] = []
    var actions: [HostAction] = []
    var questions: [HostQuestion] = []
    var performs = true
    func paneSent(_ event: HostEvent) { events.append(event) }
    func panePerform(_ action: HostAction) -> Bool { actions.append(action); return performs }
    func paneAsks(_ question: HostQuestion) { questions.append(question) }
    var clipboard: [ClipboardContent] = []
    private(set) var clipboardsRead: [HostClipboard] = []
    private(set) var mimesRead: [[String]] = []
    func paneReads(_ place: HostClipboard, mimes: [String], list: Bool) -> (contents: [ClipboardContent], available: [String]) {
        clipboardsRead.append(place)
        mimesRead.append(mimes)
        return (clipboard.filter { mimes.contains($0.mime) }, list ? clipboard.map(\.mime) : [])
    }
}

@MainActor
final class HostFixture {
    let recorder = HostRecorder()
    let pane: HostPane
    private(set) var closed: [Bool] = []

    static func settings(_ change: (inout HostSettings.Resolved) -> Void = { _ in }) throws -> HostSettings {
        let font = Fixture.scratch.deletingLastPathComponent().appendingPathComponent("JetBrainsMono-Regular.ttf")
        var resolved = HostSettings.Resolved(face: .init(data: try Data(contentsOf: font), points: 13))
        change(&resolved)
        return HostSettings(light: resolved, dark: resolved)
    }

    /// The fixture's own shell script runs in place of the account's shell.
    init(_ script: String, settings: HostSettings? = nil, deadline: Duration = .seconds(60),
         change: (inout HostLaunch) -> Void = { _ in }) throws {
        var launch = HostLaunch(inherited: Fixture.environment(["SCRIPT": script]), resources: nil,
                                version: "2.0.0", scale: 2)
        launch.command = #"/bin/sh -c "$SCRIPT""#
        launch.workingDirectory = Fixture.home
        change(&launch)
        final class Box { var closed: (Bool) -> Void = { _ in } }
        let box = Box()
        pane = HostPane(launch: launch, settings: try settings ?? Self.settings(), scheme: .dark,
                        startDeadline: deadline) { box.closed($0) }
        pane.delegate = recorder
        box.closed = { [weak self] in self?.closed.append($0) }
    }

    /// A pane whose program prints nothing more, with `output` on an empty screen. login prints before the script runs.
    static func quiet(_ output: String, settings: HostSettings? = nil) throws -> (HostFixture, Pane) {
        let host = try HostFixture("printf READY; sleep 60", settings: settings)
        let pane = try #require(host.pane.start())
        let end = ContinuousClock.now + .seconds(20)
        while !host.pane.text(visibleOnly: false).contains("READY") {
            try #require(ContinuousClock.now < end, "The program did not start")
            usleep(2000)
        }
        pane.writeOutput("\u{1b}[H\u{1b}[2J\u{1b}[3J" + output)
        return (host, pane)
    }

    /// A program that clears what login printed, sends `query` and shows every byte it gets back, with ^[ for escape.
    /// It is not started.
    static func asking(_ query: String, _ change: (inout HostSettings.Resolved) -> Void = { _ in }) throws -> HostFixture {
        let host = try HostFixture("stty raw -echo; printf '\u{1b}[H\u{1b}[2J\(query)'; exec cat -vu", settings: settings(change))
        _ = host.pane.resize(to: CGSize(width: 1604, height: 344), scale: 2)
        return host
    }

    /// The host refuses this read in every configuration, after all earlier clipboard requests. The terminal answers
    /// a status report itself, so that can overtake them, as in the engine (src/termio/stream_handler.zig
    /// deviceStatusReport and clipboardContents).
    static let lastRequest = "\u{1b}]5522;type=read:id=last:loc=primary;\(Data("text/plain".utf8).base64EncodedString())\u{7}"

    /// All that the program got before the answer to `lastRequest`, or nil without that answer.
    func answers() async -> String? {
        func parts() -> [Substring] {
            pane.text(visibleOnly: true).split(separator: /\^\[\]5522;type=read:status=(ENOSYS|EPERM):id=last\^G/,
                                               omittingEmptySubsequences: false)
        }
        return await until { parts().count == 2 } ? String(parts()[0]) : nil
    }

    /// Where the pane and its programs stand, for the text of a failure. `login` holds the program that it starts.
    var state: String {
        let child = pane.pane?.childPID ?? 0
        return """
            closed \(closed), launched \(pane.hasStarted), child \(child), exit \(String(describing: pane.pane?.exitStatus)), \
            bytes read \(pane.pane?.bytesRead ?? 0), events \(recorder.events), \
            text \(pane.text(visibleOnly: false).trimmingCharacters(in: .whitespacesAndNewlines).debugDescription), \
            processes (pid parent group foreground-group state time name) \(Self.processes(under: child))
            """
    }

    private static func processes(under root: pid_t) -> [String] {
        // Every process of the Mac is under 0.
        guard root > 0 else { return [] }
        let ps = Process(), pipe = Pipe()
        ps.executableURL = URL(fileURLWithPath: "/bin/ps")
        ps.arguments = ["-axo", "pid=,ppid=,pgid=,tpgid=,stat=,time=,ucomm="]
        ps.standardOutput = pipe
        do { try ps.run() } catch { return ["ps failed: \(error)"] }
        let list = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        var rows: [Substring: String] = [:], children: [Substring: [Substring]] = [:]
        for fields in list.split(separator: "\n").map({ $0.split(separator: " ") }) where fields.count > 6 {
            rows[fields[0]] = fields.joined(separator: " ")
            children[fields[1], default: []].append(fields[0])
        }
        var family = [Substring("\(root)")], next = 0
        while next < family.count {
            family += children[family[next]] ?? []
            next += 1
        }
        return family.compactMap { rows[$0] }
    }

    func until(_ timeout: Duration = .seconds(10), _ condition: () -> Bool) async -> Bool {
        let end = ContinuousClock.now + timeout
        while !condition() {
            guard ContinuousClock.now < end else { return false }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return true
    }
}

@MainActor
struct HostPaneTests {
    @Test func theFirstShellReadShowsTheFittedGrid() async throws {
        let host = try HostFixture("stty size")
        defer { host.pane.close() }
        _ = host.pane.resize(to: CGSize(width: 404, height: 204), scale: 2)
        #expect(host.pane.pane == nil)
        // 400 by 200 points at 2x hold 50 by 11 cells of 16 by 34 pixels at 13 points.
        let fit = try #require(try PhysicalPaneLayout(
            data: HostFixture.settings().dark.face.data, points: 13, scale: 2, size: CGSize(width: 404, height: 204),
            insets: .init(top: 2, left: 2, bottom: 2, right: 2)))
        _ = host.pane.send(HostKey(keyCode: 0, action: .press, text: "x"))
        #expect(await host.until { host.closed == [true] })
        #expect(host.pane.text(visibleOnly: false).contains("\(fit.geometry.grid.rows) \(fit.geometry.grid.cols)"))
        // login(1) reports its own status, not the shell's.
        #expect(host.recorder.events.contains { if case .childExited(let exit, _) = $0 { exit.code == 0 } else { false } })
        #expect(host.pane.processExited)
    }

    @Test func aLaunchWaitsForAWindowAndAWholeCell() async throws {
        let host = try HostFixture("printf READY; exec sleep 60")
        defer { host.pane.close() }
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 200), styleMask: .borderless,
                              backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        let cell = CGSize(width: 8, height: 17), whole = CGSize(width: 404, height: 204)
        _ = host.pane.resize(to: whole, scale: 2)
        #expect(host.pane.pane == nil)
        _ = host.pane.resize(to: CGSize(width: cell.width - 1, height: cell.height), scale: 2)
        window.contentView?.addSubview(host.pane.view)
        #expect(host.pane.pane == nil)
        _ = host.pane.resize(to: CGSize(width: cell.width, height: cell.height - 1), scale: 2)
        #expect(host.pane.pane == nil)
        _ = host.pane.resize(to: cell, scale: 2)
        let first = try #require(host.pane.pane)
        _ = host.pane.resize(to: whole, scale: 2)
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("READY") })
        let child = first.childPID
        host.pane.view.removeFromSuperview()
        _ = host.pane.resize(to: CGSize(width: 300, height: 150), scale: 2)
        window.contentView?.addSubview(host.pane.view)
        _ = host.pane.resize(to: whole, scale: 2)
        #expect(host.pane.pane === first && first.childPID == child && !host.pane.processExited)
    }

    @Test func aPaneClosedWhileItWaitsNeverStarts() async throws {
        let host = try HostFixture("printf READY; exec sleep 60", deadline: .milliseconds(50))
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 200), styleMask: .borderless,
                              backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        host.pane.close()
        #expect(host.closed == [true])
        _ = host.pane.resize(to: CGSize(width: 404, height: 204), scale: 2)
        window.contentView?.addSubview(host.pane.view)
        host.pane.send(text: "x")
        try await Task.sleep(for: .milliseconds(200))
        #expect(host.pane.pane == nil && host.closed == [true])
    }

    @Test func aPaneWithoutLayoutStartsAtTheEngineSize() async throws {
        let host = try HostFixture("stty size", deadline: .milliseconds(20))
        defer { host.pane.close() }
        #expect(await host.until { host.closed == [true] })
        // embedded.zig gives a new surface 800 by 600 pixels.
        let grid = try #require(host.pane.pane).geometry
        #expect(grid.widthPixels <= 792 && grid.widthPixels > 792 - grid.cellWidth)
        #expect(host.pane.text(visibleOnly: false).contains("\(grid.rows) \(grid.cols)"))
    }

    /// A tab behind another one starts without focus, and its cursor must not blink.
    @Test(arguments: [true, false]) func aPaneStartsWithTheFocusOfItsView(focused: Bool) throws {
        let host = try HostFixture("sleep 60")
        defer { host.pane.close() }
        host.pane.setFocused(focused)
        #expect(host.pane.start()?.isFocused == focused)
    }

    @Test func aProgramHearsBothFocusChanges() async throws {
        let host = try HostFixture(#"stty raw -echo; printf '\033[?1004hREADY'; dd bs=1 count=6 2>/dev/null | od -An -tx1"#)
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("READY") })
        host.pane.setFocused(false)
        #expect(host.pane.pane?.isFocused == false)
        host.pane.setFocused(true)
        #expect(await host.until { host.pane.text(visibleOnly: false).filter { !$0.isWhitespace }.contains("1b5b4f1b5b49") })
    }

    @Test func terminalEventsArriveInOrder() async throws {
        let host = try HostFixture(#"printf '\033]2;one\007\007\033]9;4;1;40\007\033]2;two\007'"#)
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.closed == [true] })
        let wanted: [HostEvent] = [.title("one"), .bell, .progress(state: 1, percent: 40), .title("two")]
        #expect(host.recorder.events.filter(wanted.contains) == wanted)
    }

    @Test func anUnsafePasteWaitsForTheAnswer() async throws {
        let host = try HostFixture("printf READY; head -n 2")
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("READY") })
        host.pane.paste("denied\nx\n")
        host.pane.paste("one\ntwo\n")
        #expect(host.recorder.questions.map(\.text) == ["denied\nx\n", "one\ntwo\n"])
        host.recorder.questions[0].answer(allow: false)
        host.recorder.questions[1].answer(allow: true)
        #expect(await host.until { host.closed == [true] })
        #expect(host.pane.text(visibleOnly: false).contains("two"))
        #expect(!host.pane.text(visibleOnly: false).contains("denied"))
    }

    @Test func aReleasedPaneStillReportsItsClose() async throws {
        var host: HostFixture? = try HostFixture("sleep 60")
        final class Count { var results: [Bool] = [] }
        let count = Count()
        let settings = try HostFixture.settings()
        var pane: HostPane? = HostPane(launch: host!.pane.launch, settings: settings, scheme: .dark) {
            count.results.append($0)
        }
        host = nil
        let end = ContinuousClock.now + .seconds(10)
        pane?.start()
        while pane?.pane?.childPID == 0, ContinuousClock.now < end { try? await Task.sleep(for: .milliseconds(10)) }
        let child = try #require(pane?.pane?.childPID)
        try #require(child > 0)
        pane = nil
        while count.results.isEmpty, ContinuousClock.now < end { try? await Task.sleep(for: .milliseconds(10)) }
        #expect(count.results == [true])
        #expect(kill(child, 0) == -1)
    }

    @Test func aFailedLaunchIsAnEvent() throws {
        let host = try HostFixture("true") { $0.overrides = ["A=B": "x"] }
        #expect(host.pane.start() == nil)
        #expect(host.recorder.events.contains { if case .launchFailed = $0 { true } else { false } })
        #expect(host.closed == [true])
    }

    @Test func theDrawingViewTakesNoInput() throws {
        let host = try HostFixture("sleep 60")
        defer { host.pane.close() }
        _ = host.pane.resize(to: CGSize(width: 400, height: 200), scale: 2)
        host.pane.start()
        #expect(host.pane.view.hitTest(NSPoint(x: 10, y: 10)) == nil)
        #expect(host.pane.content?.acceptsFirstResponder == false)
    }
}
