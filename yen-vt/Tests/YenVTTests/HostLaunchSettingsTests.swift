import Foundation
import Synchronization
import Testing
@testable import YenVT

/// What the configuration says about a new pane, seen by the child it starts.
/// Expected values: src/Surface.zig init, src/apprt/embedded.zig Surface.init, src/termio/Exec.zig and Termio.zig.
@MainActor
struct HostLaunchSettingsTests {
    private let files: SettingsFixture

    init() throws { files = try SettingsFixture() }

    /// A pane that runs what the files say; the account's shell never starts.
    private func host(_ text: String, script: String = "", change: (inout HostLaunch) -> Void = { _ in }) throws -> HostFixture {
        try files.write("script", script)
        return try HostFixture("", settings: files.load(text)) {
            $0.command = nil
            $0.workingDirectory = nil
            change(&$0)
        }
    }

    private func output(_ host: HostFixture) async -> String {
        host.pane.start()
        let hasClosed = await host.until { host.closed == [true] }
        #expect(hasClosed, "\(host.state)")
        return host.pane.text(visibleOnly: false)
    }

    /// A pane that neither closes nor shows text says whether its program ran, and which process holds it.
    @Test func theStateOfAPaneNamesTheProgramThatHoldsIt() async throws {
        let held = try host("command = /bin/sleep 60\n")
        defer { held.pane.close() }
        held.pane.start()
        #expect(await held.until { held.state.contains(" sleep\"") })
        let child = try #require(held.pane.pane?.childPID)
        #expect(held.state.contains("closed [], launched true, child \(child), exit nil"))
        #expect(held.state.contains(/"\d+ \d+ \d+ \d+ \S+ \S+ login"/))

        let slow = SlowStart(.spawning), unborn = try host("command = /bin/echo ran\n")
        defer { slow.finish(); unborn.pane.close() }
        slow.hold(unborn)
        unborn.pane.start()
        try #require(await unborn.until { slow.isWaiting })
        #expect(unborn.state.contains("launched false, child 0, exit nil, bytes read 0"))
        #expect(unborn.state.hasSuffix("name) []"))
    }

    @Test func aNewPaneStartsAsConfigured() async throws {
        // Without a bundle the engine ignores `term` and uses xterm-256color.
        let bundle = try HostBundle()
        try FileManager.default.createDirectory(at: files.root.appendingPathComponent("folder"), withIntermediateDirectories: true)
        try files.write("typed", "second\n")
        let host = try host("""
            command = /bin/sh \(files.root.path)/script
            term = vt220
            env = GREETING=hello
            env = OWNER=file
            working-directory = \(files.root.path)/folder
            input = raw:first\\n
            input = path:\(files.root.path)/typed
            """, script: """
            printf '[%s][%s][%s][%s]' "$TERM" "$GREETING" "$OWNER" "${PWD##*/}"
            read a; read b; printf '[%s-%s]' "$a" "$b"
            """) {
            $0.resources = bundle.resources
            $0.overrides = ["OWNER": "app"]
        }
        defer { host.pane.close() }
        let text = await output(host).filter { !$0.isNewline }
        #expect(text.contains("[vt220][hello][app][folder]"))
        #expect(text.contains("[first-second]"))
    }

    @Test func aShellCommandExpandsWordsAndADirectOneDoesNot() async throws {
        for (form, expected) in [("shell", "<file>"), ("direct", "<$OWNER>")] {
            // Quotes would keep the shell from reading `<` as a redirection; a direct word has none to remove.
            let word = form == "shell" ? "'<'$OWNER'>'" : "<$OWNER>"
            let host = try host("command = \(form):/bin/echo \(word)\nenv = OWNER=file\n")
            defer { host.pane.close() }
            #expect(await output(host).contains(expected))
        }
    }

    @Test func theInitialCommandRunsInTheFirstPaneOnly() async throws {
        let before = HostPane.isFirst
        defer { HostPane.isFirst = before }
        HostPane.isFirst = true
        let text = "command = /bin/echo later\ninitial-command = /bin/echo opening\n"
        for expected in ["opening", "later"] {
            let host = try host(text)
            defer { host.pane.close() }
            #expect(await output(host).contains(expected))
        }
    }

    @Test func whatTheAppAsksForThisPaneWins() async throws {
        let host = try host("""
            command = /bin/echo file
            working-directory = /usr
            input = raw:file\\n
            """) {
            $0.command = #"/bin/sh -c 'read a; echo "[$PWD-$a]"'"#
            $0.workingDirectory = "/private"
            $0.initialInput = "app\n"
        }
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("[/private-app]") })
    }

    @Test func aMissingFolderDoesNotStopThePaneButAMissingInputDoes() async throws {
        let folder = try host("command = /bin/echo ran\nworking-directory = \(files.root.path)/none\n")
        defer { folder.pane.close() }
        #expect(await output(folder).contains("ran"))
        let input = try host("command = /bin/echo ran\ninput = path:none\n")
        defer { input.pane.close() }
        try await expectNoStart(input, because: "input")
    }

    /// A folder on a dead network volume never answers, so only the start queue may look at it. What the child
    /// gets therefore depends on the folder at that moment, not on the folder when the app asked for the pane.
    @Test(arguments: [true, false], [true, false])
    func theStartLooksAtTheFolder(fromApp: Bool, appears: Bool) async throws {
        let folder = files.root.appendingPathComponent(UUID().uuidString)
        if !appears { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
        let host = try host("command = /bin/sh -c 'echo \"[$PWD]\"'\n"
            + (fromApp ? "working-directory = \(Fixture.home)\n" : "working-directory = \(folder.path)\n")) {
            if fromApp { $0.workingDirectory = folder.path }
        }
        let slow = SlowStart(.reading)
        defer { slow.finish(); host.pane.close() }
        slow.hold(host)
        host.pane.start()
        try #require(await host.until { slow.isWaiting })
        if appears {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        } else {
            try FileManager.default.removeItem(at: folder)
        }
        slow.finish()
        #expect(await host.until { host.closed == [true] })
        let text = host.pane.text(visibleOnly: false).filter { !$0.isNewline }
        #expect(text.contains(folder.lastPathComponent) == appears, "\(text)")
        if fromApp, !appears { #expect(text.contains("[\(Fixture.home)]")) }
        // The app hears of the folder that the child got, and of none when the child got none.
        let used = appears ? folder.path : fromApp ? Fixture.home : nil
        #expect(host.recorder.events.compactMap { if case .workingDirectory(let path) = $0 { path } else { nil } } == (used.map { [$0] } ?? []))
    }

    @Test func equivalentVariableNamesReportALaunchError() throws {
        let pane = try host("env = \u{e9}=first\nenv = e\u{301}=second\n") {
            $0.overrides = ["\u{e9}": "app"]
        }
        defer { pane.pane.close() }
        #expect(pane.pane.start() == nil)
        #expect(pane.recorder.events.contains {
            if case .launchFailed(let text) = $0 { text.contains("env") } else { false }
        })
    }

    /// The start reads the file on its own queue, so the error arrives later, and no child came before it.
    private func expectNoStart(_ host: HostFixture, because word: String) async throws {
        host.pane.start()
        #expect(await host.until { host.closed == [true] })
        #expect(host.recorder.events.contains { if case .launchFailed(let text) = $0 { text.contains(word) } else { false } })
        #expect(host.pane.pane == nil && !host.pane.hasStarted)
    }

    @Test func inputRejectsAPipeBeforeStartingTheChild() async throws {
        let path = files.root.appendingPathComponent("pipe").path
        try #require(mkfifo(path, 0o600) == 0)
        // A writer lets a regressed blocking open finish instead of hanging the suite.
        let writer = open(path, O_RDWR | O_NONBLOCK | O_CLOEXEC)
        try #require(writer >= 0)
        defer { close(writer) }
        try #require(write(writer, "x", 1) == 1)
        let pane = try host("command = /bin/echo ran\ninput = path:\(path)\n")
        defer { pane.pane.close() }
        try await expectNoStart(pane, because: "input")
    }

    @Test func inputRejectsAPipeWithoutWaitingForAWriter() throws {
        let path = files.root.appendingPathComponent("unwritten").path
        try #require(mkfifo(path, 0o600) == 0)
        let launch = HostLaunch(inherited: [:], resources: nil, version: "2", scale: 1)
        let settings = try files.load("input = path:\(path)\n").dark.values
        let started = DispatchSemaphore(value: 0), finished = DispatchSemaphore(value: 0)
        let outcome = Mutex<Result<[UInt8], Error>?>(nil)
        Thread.detachNewThread {
            started.signal()
            let result = Result { try launch.input(settings) }
            outcome.withLock { $0 = result }
            finished.signal()
        }
        let ready = started.wait(timeout: .now() + 30) == .success
        guard ready, finished.wait(timeout: .now() + 30) == .success else {
            if ready { Issue.record("The input reader waited for a FIFO writer") }
            else { Issue.record("The input reader did not start") }
            // Release a blocked open and prevent a late reader from opening the pipe after the writer closes.
            let writer = open(path, O_RDWR | O_NONBLOCK | O_CLOEXEC)
            try #require(writer >= 0)
            let removed = unlink(path)
            close(writer)
            try #require(removed == 0)
            try #require(finished.wait(timeout: .now() + 10) == .success)
            return
        }
        let result = try #require(outcome.withLock { $0 })
        #expect(throws: VTError.self) { try result.get() }
    }

    @Test func inputAcceptsTheFileLimitAndRejectsOneMoreByte() throws {
        let path = files.root.appendingPathComponent("large")
        let launch = HostLaunch(inherited: [:], resources: nil, version: "2", scale: 1)
        let settings = try files.load("input = path:\(path.path)\n").dark.values
        let limit = 10 << 20
        try Data(repeating: 42, count: limit).write(to: path)
        #expect(try launch.input(settings).count == limit)
        try Data(repeating: 42, count: limit + 1).write(to: path)
        #expect(throws: VTError.self) { try launch.input(settings) }
    }

    @Test func aReloadChangesTheAnswerThatAProgramShows() async throws {
        let text = "command = /bin/sh \(files.root.path)/script\n"
        let host = try host(text + "enquiry-response = one\n", script: #"stty -echo raw; printf '\005'; cat -v"#)
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("one") })
        host.pane.apply(try files.load(text + "enquiry-response = two\n"))
        host.pane.pane?.writeOutput("\u{5}")
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("onetwo") })
    }
}
