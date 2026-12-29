import AppKit
import Synchronization
import Testing
@testable import YenVT

/// Stands in for a slow `input` file, or for a terminal that the kernel gives late.
final class SlowStart: Sendable {
    enum Place: CaseIterable { case reading, spawning }

    private let gate = DispatchSemaphore(value: 0)
    private let reached = Mutex(false)
    private let place: Place
    private let error: VTError?

    init(_ place: Place, error: VTError? = nil) { (self.place, self.error) = (place, error) }

    var isWaiting: Bool { reached.withLock { $0 } }
    func finish() { gate.signal() }

    func hold(_ switches: inout PaneTestSwitches) {
        let wait: @Sendable () throws -> Void = { [self] in
            reached.withLock { $0 = true }
            _ = gate.wait(timeout: .now() + 20)
            if let error { throw error }
        }
        switch place {
        case .reading: switches.beforeStart = wait
        case .spawning: switches.beforeSpawn = wait
        }
    }

    @MainActor func hold(_ host: HostFixture) { hold(&host.pane.testSwitches) }
}

@MainActor
struct HostStartTests {
    private func elapsed(_ body: () throws -> Void) rethrows -> Duration { try ContinuousClock().measure(body) }

    private func failures(_ host: HostFixture) -> [String] {
        host.recorder.events.compactMap { if case .launchFailed(let text) = $0 { text } else { nil } }
    }

    /// A pane whose program leaves a file, and that file.
    private func marked(_ change: (inout HostLaunch) -> Void = { _ in }) throws -> (HostFixture, String) {
        let file = Fixture.scratch.appendingPathComponent(UUID().uuidString).path
        return (try HostFixture("echo $$ > '\(file)'; exec sleep 60", change: change), file)
    }

    private func ran(_ file: String) -> Bool { access(file, F_OK) == 0 }

    @Test(arguments: SlowStart.Place.allCases)
    func aSlowStartHoldsNeitherTheAppNorAnotherPane(_ place: SlowStart.Place) async throws {
        let slow = SlowStart(place)
        let host = try HostFixture("read -r first; read -r line; stty size; echo \"got $first $line\"") {
            $0.initialInput = "configured\n"
        }
        defer { slow.finish(); host.pane.close() }
        slow.hold(host)
        _ = host.pane.resize(to: CGSize(width: 404, height: 204), scale: 2)
        #expect(elapsed { host.pane.start() } < .seconds(3))
        try #require(await host.until { slow.isWaiting })

        let other = try HostFixture("printf OTHER; sleep 60")
        defer { other.pane.close() }
        other.pane.start()
        #expect(await other.until { other.pane.text(visibleOnly: false).contains("OTHER") })

        // What the person does before the child exists still reaches it.
        let early = elapsed {
            _ = host.pane.resize(to: CGSize(width: 804, height: 404), scale: 2)
            host.pane.setFocused(false)
            host.pane.setFocused(true)
            for character in "early\r" { host.pane.pane?.write(Array(String(character).utf8)) }
        }
        #expect(early < .seconds(3))
        #expect(!host.pane.hasStarted && !host.pane.processExited && !host.pane.needsConfirmQuit)
        #expect(host.pane.foregroundPID == nil && host.pane.ttyName == nil)
        let grid = try #require(host.pane.pane).geometry
        slow.finish()
        #expect(await host.until { host.closed == [true] })
        #expect(host.pane.hasStarted)
        let text = host.pane.text(visibleOnly: false)
        #expect(text.contains("got configured early"))
        #expect(text.contains("\(grid.rows) \(grid.cols)"))
    }

    /// The read may never return, so nothing waits for it.
    @Test func aPaneThatClosesDuringAFileReadEndsAtOnceAndNeverStarts() async throws {
        let slow = SlowStart(.reading), (host, file) = try marked()
        defer { slow.finish() }
        slow.hold(host)
        host.pane.start()
        try #require(await host.until { slow.isWaiting })
        let pane = try #require(host.pane.pane)
        #expect(elapsed { host.pane.close() } < .seconds(3))
        #expect(host.pane.view.subviews.isEmpty)
        #expect(await host.until { host.closed == [true] })
        slow.finish()
        try await Task.sleep(for: .milliseconds(500))
        #expect(!ran(file) && pane.childPID == 0 && !pane.hasLaunched)
        #expect(host.closed == [true] && failures(host).isEmpty)
    }

    /// A close asks the reader to stop.
    @Test func aCloseReachesTheReader() async throws {
        let reading = Mutex(false), stopped = Mutex(false)
        let sink = EventSink(queue: .global()) { _ in }
        let configuration = PaneConfiguration(launch: Fixture.command("true"), identity: Fixture.identity)
        let end = ContinuousClock.now + .seconds(10)
        let pane = try Pane(configuration: configuration, sink: sink, prepare: { isCancelled in
            reading.withLock { $0 = true }
            while !isCancelled(), ContinuousClock.now < end { usleep(1000) }
            stopped.withLock { $0 = isCancelled() }
            throw CancellationError()
        }, testSwitches: PaneTestSwitches()) { _ in }
        while !reading.withLock({ $0 }), ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(5)) }
        #expect(pane.close() == nil)
        while !stopped.withLock({ $0 }), ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(5)) }
        #expect(stopped.withLock { $0 })
    }

    @Test func aCancelledReadStopsAtTheNextPart() throws {
        let file = Fixture.scratch.appendingPathComponent(UUID().uuidString)
        try Data(repeating: 42, count: 1 << 20).write(to: file)
        var asked = 0
        let cancelled = try ConfigurationInput.contents(Array(file.path.utf8), limit: 2 << 20) {
            asked += 1
            return asked == 4
        }
        #expect(cancelled == nil && asked == 4)
        #expect(try ConfigurationInput.contents(Array(file.path.utf8), limit: 2 << 20)?.count == 1 << 20)
    }

    /// The kernel may already have made the child, so the close waits for it, but not for ever.
    @Test(arguments: [true, false]) func aPaneThatClosesDuringItsSpawnNeverRunsItsProgram(arrives: Bool) async throws {
        let slow = SlowStart(.spawning), (host, file) = try marked()
        defer { slow.finish() }
        slow.hold(host)
        host.pane.start()
        try #require(await host.until { slow.isWaiting })
        let pane = try #require(host.pane.pane)
        #expect(elapsed { host.pane.close() } < .seconds(1))
        if arrives { slow.finish() }
        #expect(await host.until { !host.closed.isEmpty })
        // Without a child there is no status to report.
        #expect(host.closed == [arrives])
        slow.finish()
        #expect(await host.until { pane.childPID > 0 && pane.exitStatus != nil })
        #expect(kill(pane.childPID, 0) == -1 && errno == ESRCH)
        #expect(!ran(file) && !pane.hasLaunched)
        try await Task.sleep(for: .milliseconds(200))
        #expect(host.closed == [arrives] && failures(host).isEmpty)
    }

    /// The fork is over when a close can still arrive, and the program must not run then.
    @Test(arguments: [true, false]) func aForkedChildAsksBeforeItBecomesItsProgram(allowed: Bool) async throws {
        let file = Fixture.scratch.appendingPathComponent(UUID().uuidString).path, exited = DispatchSemaphore(value: 0)
        let process = try PTYProcess(
            spec: Fixture.command("echo ran > '\(file)'"), geometry: TeardownTests.geometry, label: "asks",
            mayLaunch: { allowed }, onOutput: { _ in }, onEnd: {}, onExit: { _ in exited.signal() })
        defer { process.terminate(grace: 0) }
        process.startReading()
        try #require(await returns { _ = exited.wait(timeout: .now() + 4) })
        #expect(process.exit?.code == (allowed ? 0 : 126))
        #expect(ran(file) == allowed)
    }

    @Test(arguments: SlowStart.Place.allCases)
    func aStartThatFailsLateIsReportedOnce(_ place: SlowStart.Place) async throws {
        let slow = SlowStart(place, error: .host("no terminal"))
        let host = try HostFixture("true")
        slow.hold(host)
        HostPane.isFirst = true
        #expect(host.pane.start() != nil)
        #expect(!HostPane.isFirst)
        slow.finish()
        #expect(await host.until { host.closed == [true] })
        // src/Surface.zig init clears `app.first` before the child starts, and no later error sets it again.
        // Another pane can already be open, so a pane after that must not run `initial-command`.
        #expect(!HostPane.isFirst)
        #expect(failures(host).count == 1 && failures(host)[0].contains("no terminal"))
        #expect(host.pane.pane == nil && host.pane.view.subviews.isEmpty && !host.pane.hasStarted)
        host.pane.close()
        #expect(host.pane.start() == nil)
        #expect(host.closed == [true])
    }

    @Test(arguments: SlowStart.Place.allCases)
    func aClosedPaneWhoseStartFailsReportsItsClose(_ place: SlowStart.Place) async throws {
        let slow = SlowStart(place, error: .host("no terminal"))
        let host = try HostFixture("true")
        slow.hold(host)
        host.pane.start()
        try #require(await host.until { slow.isWaiting })
        host.pane.close()
        slow.finish()
        #expect(await host.until { host.closed == [true] })
        try await Task.sleep(for: .milliseconds(200))
        #expect(host.closed == [true] && failures(host).isEmpty)
    }

    /// The engine counts from the end of the start (src/termio/Exec.zig threadEnter).
    @Test func theRunTimeLeavesOutASlowStart() async throws {
        let slow = SlowStart(.spawning)
        let host = try HostFixture("true")
        defer { slow.finish(); host.pane.close() }
        slow.hold(host)
        let start = ContinuousClock.now
        host.pane.start()
        try? await Task.sleep(for: .seconds(2))
        let waited = ContinuousClock.now - start
        slow.finish()
        #expect(await host.until { host.closed == [true] })
        let total = ContinuousClock.now - start
        let runtime = host.recorder.events.compactMap { if case .childExited(_, let time) = $0 { time } else { nil } }
        #expect(runtime.count == 1 && .milliseconds(runtime.first ?? .max) <= total - waited)
    }

    /// Runs `body` on a thread of its own, because it could wait for ever.
    private func returns(_ body: @escaping @Sendable () -> Void) async -> Bool {
        let done = Mutex(false)
        Thread.detachNewThread {
            body()
            done.withLock { $0 = true }
        }
        let end = ContinuousClock.now + .seconds(5)
        while !done.withLock({ $0 }), ContinuousClock.now < end { try? await Task.sleep(for: .milliseconds(10)) }
        return done.withLock { $0 }
    }

    /// Each step of the setup that can refuse a pane, with a value that it refuses.
    enum Refused: CaseIterable { case launch, program, effects, images }

    @Test(arguments: Refused.allCases) func aPaneThatCannotStartThrows(_ step: Refused) async {
        var launch = Fixture.command("true"), identity = Fixture.identity
        if step == .launch { launch.arguments.append("\0") }
        // The library keeps the name in a small buffer.
        if step == .effects { identity.terminfoName = String(repeating: "x", count: 5000) }
        var configuration = PaneConfiguration(launch: launch, identity: identity)
        // XTCHECKSUM has 5 bits.
        if step == .program { configuration.program.checksum = 255 }
        if step == .images { configuration.kittyTempDirectory = "/" + String(repeating: "x", count: 5000) }
        let error = Mutex<String?>(nil)
        let returned = await returns { [configuration] in
            do {
                _ = try Pane(configuration: configuration, sink: EventSink(queue: .global()) { _ in },
                             testSwitches: PaneTestSwitches(), started: { _ in Issue.record("The start began") })
            } catch let refusal { error.withLock { $0 = String(describing: refusal) } }
        }
        #expect(returned)
        let word = switch step {
        case .launch: "argument"
        case .program: "terminal_set(46)"
        case .effects: "TERMINFO_NAME"
        case .images: "TEMP_FILE"
        }
        #expect(error.withLock { $0 }?.contains(word) == true, "\(error.withLock { $0 } ?? "no error")")
    }

    /// The start needs the terminal queue too, so a release that waited there would never end.
    @Test(arguments: [true, false]) func aPaneThatGoesDuringItsStartHoldsNobodyAndLeavesNoChild(onTerminalQueue: Bool) async throws {
        let slow = SlowStart(.spawning)
        let started = Mutex(false)
        let ends = Mutex<[ProcessExit]>([])
        defer { slow.finish() }
        let returned = await returns {
            var switches = PaneTestSwitches()
            slow.hold(&switches)
            let sink = EventSink(queue: .global()) { event in
                if case .childExited(let exit) = event { ends.withLock { $0.append(exit) } }
            }
            var pane = try? Pane(configuration: PaneConfiguration(launch: Fixture.command("sleep 60"), identity: Fixture.identity),
                                 sink: sink, testSwitches: switches) { _ in started.withLock { $0 = true } }
            while !slow.isWaiting { usleep(1000) }
            guard onTerminalQueue, let core = pane?.core else { return }
            core.perform { _ in pane = nil }
        }
        #expect(returned)
        #expect(!started.withLock { $0 })
        slow.finish()
        let end = ContinuousClock.now + .seconds(10)
        while ends.withLock({ $0.isEmpty }), ContinuousClock.now < end { try? await Task.sleep(for: .milliseconds(10)) }
        #expect(ends.withLock { $0.count } == 1)
    }

    /// All panes fork at the same moment, and half of them close then. The panes load their fonts before that,
    /// because the thread sanitizer can stall when a fork meets a font load.
    @Test func manyPanesStartAndCloseAtOnce() async throws {
        let hosts = try (0..<24).map { try HostFixture($0 % 3 == 0 ? "true" : "printf READY; sleep 60") }
        let starts = hosts.map { _ in SlowStart(.reading) }
        for (host, slow) in zip(hosts, starts) {
            slow.hold(host)
            host.pane.start()
        }
        for (host, slow) in zip(hosts, starts) { try #require(await host.until(.seconds(40)) { slow.isWaiting }) }
        let panes = hosts.compactMap { $0.pane.pane }
        #expect(panes.count == 24)
        for slow in starts { slow.finish() }
        for (n, host) in hosts.enumerated() where n % 2 == 0 { host.pane.close() }
        for (n, host) in hosts.enumerated() where n % 2 == 1 && n % 3 != 0 {
            #expect(await host.until(.seconds(40)) { host.pane.text(visibleOnly: false).contains("READY") })
        }
        for host in hosts { host.pane.close() }
        for host in hosts { #expect(await host.until(.seconds(40)) { host.closed == [true] }) }
        for pane in panes where pane.childPID > 0 {
            #expect(kill(pane.childPID, 0) == -1 && errno == ESRCH)
        }
        #expect(hosts.flatMap(failures) == [])
    }
}
