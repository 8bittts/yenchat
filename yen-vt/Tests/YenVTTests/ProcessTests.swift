// The child process on the pane's pty: launch, environment, working folder,
// window size, signals, exit status, teardown and backpressure.
import Darwin
import Foundation
import GhosttyVt
import Synchronization
import Testing
@testable import YenVT

@Suite("PTY and child process")
struct ProcessTests {
    @Test func environmentIsExactlyWhatThePaneGives() throws {
        let spec = LaunchSpec(executable: "/usr/bin/env", arguments: [], environment: ["ONLY": "this"],
                              workingDirectory: Fixture.home)
        let pane = try Fixture.pane(spec)
        defer { pane.close() }
        #expect(pane.waitForExit(timeout: 10))
        #expect(pane.waitForOutputEnd(timeout: 10))
        let lines = Set(try pane.screenText().split(separator: "\n").map(String.init))
        #expect(lines == ["COLORTERM=truecolor", "ONLY=this", "TERM=xterm-yen", "TERM_PROGRAM=yen"])
    }

    @Test func workingDirectory() throws {
        let dir = Fixture.scratch.appendingPathComponent("cwd-check")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let pane = try Fixture.pane(Fixture.command("pwd -P; sleep 5", cwd: dir.path))
        defer { pane.close() }
        let want = try #require(realpath(dir.path, nil).map { p in defer { free(p) }; return String(cString: p) })
        let text = { (try? pane.core.text(unwrap: true)) ?? "" }
        #expect(waitUntil { text().contains("cwd-check") })
        #expect(text().trimmingCharacters(in: .whitespacesAndNewlines) == want)
    }

    @Test func exitStatusIsReported() throws {
        let recorder = EventRecorder()
        let pane = try Fixture.pane(Fixture.command("exit 3"), recorder: recorder)
        try #require(waitUntil { pane.exitStatus != nil })
        #expect(pane.waitForExit(timeout: 10))
        #expect(pane.exitStatus?.code == 3)
        #expect(recorder.events.contains { if case .childExited = $0 { true } else { false } })
        #expect(pane.waitForExit(timeout: 0))
        let exits = recorder.events.compactMap { event -> ProcessExit? in
            guard case .childExited(let status) = event else { return nil }
            return status
        }
        #expect(exits.map(\.code) == [3])
        pane.close()
    }

    @Test func signalReachesOnlyTheRecordedChild() throws {
        let pane = try Fixture.pane(Fixture.command("exec sleep 30"))
        #expect(pane.childPID > 0)
        try pane.signal(SIGTERM)
        #expect(pane.waitForExit(timeout: 10))
        #expect(pane.exitStatus?.signal == SIGTERM)
        pane.close()
    }

    @Test func interruptFromTheKeyboardReachesTheForegroundJob() throws {
        let pane = try Fixture.pane(Fixture.shell())
        defer { pane.close() }
        waitUntil { (try? pane.screenText().contains("$")) ?? false }
        try pane.type("sleep 30; echo after-$((1+1))")
        usleep(300_000)
        try pane.send(key: KeyInput(key: usKey("c"), mods: UInt16(GHOSTTY_MODS_CTRL), unshifted: 0x63))
        // Ctrl-C stops the whole list, so the echo never runs.
        try pane.type("echo next-$((2+2))")
        #expect(waitUntil { (try? pane.screenText().contains("next-4")) ?? false })
        #expect(!(try pane.screenText().contains("after-2")))
    }

    @Test func resizeReachesTheChild() throws {
        let pane = try Fixture.pane(Fixture.shell(), cols: 80, rows: 24)
        defer { pane.close() }
        waitUntil { (try? pane.screenText().contains("$")) ?? false }
        try pane.resize(cols: 100, rows: 30)
        try pane.type("stty size")
        #expect(waitUntil { (try? pane.screenText().contains("30 100")) ?? false })
        #expect(try pane.capture().cols == 100)
        #expect(pane.geometry.rows == 30)
    }

    @Test func teardownReapsTheChild() throws {
        let pane = try Fixture.pane(Fixture.shell())
        waitUntil { (try? pane.screenText().contains("$")) ?? false }
        let pid = pane.childPID
        let status = pane.close(grace: 2)
        #expect(status != nil)
        // The pid is reaped: signal 0 finds no process.
        #expect(kill(pid, 0) == -1 && errno == ESRCH)
    }

    // A child that ignores the hangup is killed after the grace period.
    @Test func teardownKillsAChildThatIgnoresHangup() throws {
        let pane = try Fixture.pane(Fixture.command("trap '' HUP; print ready; exec sleep 30"))
        defer { pane.close() }
        try #require(waitUntil { (try? pane.screenText().contains("ready")) == true })
        let pid = pane.childPID
        let status = pane.close(grace: 0.3)
        #expect(status?.signal == SIGKILL)
        #expect(kill(pid, 0) == -1 && errno == ESRCH)
    }

    @Test func readerStopsWhileTheTerminalIsBusy() throws {
        let pane = try Fixture.pane(Fixture.command("exec /usr/bin/yes yen"), cols: 40, rows: 10)
        defer { pane.close() }
        #expect(waitUntil { pane.bytesRead > 0 })
        let release = DispatchSemaphore(value: 0)
        let busy = DispatchSemaphore(value: 0)
        pane.core.queue.async {
            busy.signal()
            release.wait()
        }
        busy.wait()
        usleep(200_000)
        let start = pane.bytesRead
        usleep(500_000)
        let held = pane.bytesRead - start
        release.signal()
        #expect(held <= PTYProcess.chunkSize)
        #expect(waitUntil { pane.bytesRead > start + PTYProcess.chunkSize })
    }

    @Test func exitArrivesWhileOutputIsBackpressured() throws {
        let reading = DispatchSemaphore(value: 0)
        let resume = DispatchGroup()
        resume.enter()
        let output = Mutex<[UInt8]>([])
        let exited = DispatchSemaphore(value: 0)
        let ended = DispatchSemaphore(value: 0)
        let process = try PTYProcess(
            spec: Fixture.command("print ready; read -r line; print final; exit 23"),
            geometry: Geometry(cols: 80, rows: 24, cellWidth: 8, cellHeight: 16), label: "exit",
            onOutput: { bytes in
                output.withLock { $0.append(contentsOf: bytes) }
                reading.signal()
                _ = resume.wait(timeout: .now() + 15)
            },
            onEnd: { ended.signal() },
            onExit: { _ in exited.signal() })
        defer { process.terminate() }
        process.startReading()
        try #require(reading.wait(timeout: .now() + 10) == .success)
        process.write([13])
        #expect(exited.wait(timeout: .now() + 10) == .success)
        #expect(process.exit?.code == 23)
        resume.leave()
        #expect(ended.wait(timeout: .now() + 10) == .success)
        #expect(output.withLock { String(decoding: $0, as: UTF8.self) }.contains("final"))
    }


    @Test func shortChildrenReportExitAndDrainOutput() throws {
        for _ in 0..<20 {
            var panes: [Pane] = []
            defer { for pane in panes { pane.close() } }
            for index in 0..<6 {
                let spec = LaunchSpec(executable: "/usr/bin/env", arguments: [],
                                      environment: ["ONLY": "child-\(index)"], workingDirectory: Fixture.home)
                panes.append(try Fixture.pane(spec))
            }
            for (index, pane) in panes.enumerated() {
                try #require(pane.waitForExit(timeout: 10))
                try #require(pane.waitForOutputEnd(timeout: 10))
                #expect(pane.exitStatus?.code == 0)
                #expect(try pane.screenText().contains("ONLY=child-\(index)"))
            }
        }
    }

    @Test func shortChildKeepsOutputUntilReaderStarts() throws {
        let output = Mutex<[UInt8]>([])
        let ended = DispatchSemaphore(value: 0)
        let exited = DispatchSemaphore(value: 0)
        let process = try PTYProcess(
            spec: Fixture.command("print early"),
            geometry: Geometry(cols: 80, rows: 24, cellWidth: 8, cellHeight: 16), label: "late-reader",
            onOutput: { bytes in output.withLock { $0.append(contentsOf: bytes) } },
            onEnd: { ended.signal() },
            onExit: { _ in exited.signal() })
        defer { process.terminate() }
        #expect(exited.wait(timeout: .now() + 10) == .success)
        process.startReading()
        try #require(ended.wait(timeout: .now() + 10) == .success)
        #expect(output.withLock { String(decoding: $0, as: UTF8.self) }.contains("early"))
    }

    @Test func terminateBeforeDeliveryReportsExitOnce() throws {
        let statuses = Mutex<[ProcessExit]>([])
        let process = try PTYProcess(
            spec: Fixture.command("exec sleep 60"),
            geometry: Geometry(cols: 80, rows: 24, cellWidth: 8, cellHeight: 16), label: "cancel",
            onOutput: { _ in }, onEnd: {},
            onExit: { status in statuses.withLock { $0.append(status) } })
        let other = try PTYProcess(
            spec: Fixture.command("exec sleep 60"),
            geometry: Geometry(cols: 80, rows: 24, cellWidth: 8, cellHeight: 16), label: "other",
            onOutput: { _ in }, onEnd: {}, onExit: { _ in })
        defer { other.terminate(grace: 0) }
        let result = try #require(process.terminate(grace: 0))
        #expect(process.terminate(grace: 0) == result)
        try #require(waitUntil { !process.descriptorIsOpen && statuses.withLock { !$0.isEmpty } })
        #expect(statuses.withLock { $0 } == [result])
    }

    @Test func outputEndsAfterExit() throws {
        let pane = try Fixture.pane(Fixture.command("print last-line"))
        #expect(pane.waitForExit(timeout: 10))
        #expect(pane.waitForOutputEnd(timeout: 10))
        #expect(try pane.screenText().contains("last-line"))
        pane.close()
    }
}
