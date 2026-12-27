import Darwin
import Dispatch
import Synchronization
import Testing
@testable import YenVT

private final class Observation: Sendable {
    let events = Mutex<[PaneEvent]>([])
    let completions = Mutex<[ProcessExit?]>([])
    let exited = DispatchSemaphore(value: 0)
    let ended = DispatchSemaphore(value: 0)
    let done = DispatchSemaphore(value: 0)
    let host = DispatchQueue(label: "test.host")
    let worker = DispatchQueue(label: "test.close")

    func open(_ config: PaneConfiguration) throws -> (PaneLifetime, Pane) {
        try PaneLifetime.open(config, host: host, worker: worker, observe: { [self] event in
            events.withLock { $0.append(event) }
            if case .childExited = event { exited.signal() }
            if event == .outputEnded { ended.signal() }
        }, finish: { [self] status in
            completions.withLock { $0.append(status) }
            done.signal()
        })
    }

    func verify(_ pane: Pane) throws {
        try #require(done.wait(timeout: .now() + 8) == .success)
        let status = try #require(pane.exitStatus)
        try #require(completions.withLock { $0 } == [status])
        let events = self.events.withLock { $0 }
        try #require(events.count == 2 && events.contains(.childExited(status)) && events.contains(.outputEnded))
        var raw: Int32 = 0
        let child = waitpid(pane.childPID, &raw, WNOHANG)
        let code = errno
        try #require(child == -1 && code == ECHILD)
    }
}

struct HostLifecycleTests {
    @Test func exitBeforeFinalOutput() throws {
        let o = Observation()
        let command = Fixture.command("print ready; read -rt 15 line || exit 42; print final; exit 23")
        let (session, pane) = try o.open(.init(launch: command, identity: Fixture.identity))
        defer { withExtendedLifetime(session) {} }
        defer { pane.close(grace: 0) }
        try #require(try waitUntil(6) { try pane.screenText().contains("ready") })
        try pane.core.perform { _ in
            try pane.type("")
            try #require(o.exited.wait(timeout: .now() + 6) == .success)
            try #require(pane.exitStatus?.code == 23)
            try #require(o.events.withLock { $0.count } == 1)
            let settled = DispatchSemaphore(value: 0)
            o.host.async { o.worker.async { o.host.async { settled.signal() } } }
            try #require(settled.wait(timeout: .now() + 6) == .success)
            try #require(o.completions.withLock { $0.isEmpty })
        }
        try o.verify(pane)
        try #require(try pane.screenText().contains("final"))
    }

    // login keeps the terminal open in the reference, so a program that closes its
    // own descriptors does not end the output. Only its exit or the close does.
    @Test func aChildThatClosesItsTerminalKeepsItsPane() throws {
        let o = Observation()
        let command = Fixture.command("trap '' HUP; print ready; exec /bin/sleep 15 </dev/null >/dev/null 2>&1")
        let (session, pane) = try o.open(.init(launch: command, identity: Fixture.identity))
        defer { withExtendedLifetime(session) {} }
        defer { pane.close(grace: 0) }
        try #require(try waitUntil { try pane.screenText().contains("ready") })
        #expect(o.ended.wait(timeout: .now() + 1) == .timedOut)
        try #require(pane.exitStatus == nil)
        let release = DispatchSemaphore(value: 0)
        let responded = DispatchSemaphore(value: 0)
        defer { release.signal() }
        o.worker.async {
            if release.wait(timeout: .now() + 8) != .success { Issue.record("close gate expired") }
        }
        session.requestClose()
        session.requestClose()
        o.host.async { responded.signal() }
        try #require(responded.wait(timeout: .now() + 4) == .success)
        try #require(pane.exitStatus == nil)
        release.signal()
        try o.verify(pane)
        try #require(pane.exitStatus?.signal == SIGKILL)
    }
}

extension HostLifecycleTests {
    @Test func endCallbackIsNotADescriptorCloseBarrier() throws {
        let entered = DispatchSemaphore(value: 0)
        let release = DispatchSemaphore(value: 0)
        let exited = DispatchSemaphore(value: 0)
        let process = try PTYProcess(
            spec: Fixture.command("printf done; exit 23"), geometry: TeardownTests.geometry,
            label: "end-order", onOutput: { _ in },
            onEnd: {
                entered.signal()
                if release.wait(timeout: .now() + 12) != .success { Issue.record("end gate expired") }
            }, onExit: { _ in exited.signal() })
        defer {
            release.signal()
            process.terminate(grace: 0)
        }
        let deadline = DispatchTime.now() + 8
        process.startReading()
        try #require(exited.wait(timeout: deadline) == .success)
        try #require(entered.wait(timeout: deadline) == .success)
        let status = process.terminate(grace: 0)
        try #require(status?.code == 23)
        try #require(process.descriptorIsOpen)
        release.signal()
        try #require(waitUntil(5) { !process.descriptorIsOpen })
    }
}

extension HostLifecycleTests {
    @Test func manualCloseWithQueuedOutput() throws {
        let o = Observation()
        let command = Fixture.command("""
            stty -echo || exit 41
            trap '' HUP
            print ready
            read -rt 15 line || exit 42
            print queued
            exec /bin/sleep 15
            """)
        let (session, pane) = try o.open(.init(launch: command, identity: Fixture.identity))
        defer { withExtendedLifetime(session) {} }
        defer { pane.close(grace: 0) }
        try #require(try waitUntil(6) { try pane.screenText().contains("ready") })
        try pane.core.perform { _ in
            let initial = pane.bytesRead
            try pane.type("")
            try #require(waitUntil(5) { pane.bytesRead >= initial + "queued".utf8.count })
            session.requestClose()
            try #require(o.exited.wait(timeout: .now() + 6) == .success)
            try #require(pane.exitStatus?.signal == SIGKILL)
            let settled = DispatchSemaphore(value: 0)
            o.host.async { o.worker.async { o.host.async { settled.signal() } } }
            try #require(settled.wait(timeout: .now() + 6) == .success)
            try #require(o.completions.withLock { $0.isEmpty })
        }
        try o.verify(pane)
        try #require(try pane.screenText().contains("queued"))
    }
}

extension HostLifecycleTests {
    @Test func naturalExitMustAlsoWaitForCloseWorker() throws {
        let o = Observation()
        let release = DispatchSemaphore(value: 0)
        defer { release.signal() }
        o.worker.async {
            if release.wait(timeout: .now() + 12) != .success { Issue.record("worker gate expired") }
        }
        let (_, pane) = try o.open(.init(launch: Fixture.command("print final; exit 23"), identity: Fixture.identity))
        defer { pane.close(grace: 0) }
        let deadline = DispatchTime.now() + 8
        try #require(o.exited.wait(timeout: deadline) == .success)
        try #require(o.ended.wait(timeout: deadline) == .success)
        let barrier = DispatchSemaphore(value: 0)
        o.host.async { barrier.signal() }
        try #require(barrier.wait(timeout: deadline) == .success)
        try #require(o.completions.withLock { $0.isEmpty })
        release.signal()
        try o.verify(pane)
        try #require(pane.exitStatus?.code == 23)
        try #require(try pane.screenText().contains("final"))
    }

    @Test func forcedShutdownWithFullParserWindow() throws {
        let o = Observation()
        let command = Fixture.command("""
            stty -echo || exit 40
            trap '' HUP
            print ready
            read -rt 12 line || exit 41
            block=${(l:1024::x:)line}
            repeat 256 print -rn -- "$block"
            exec /bin/sleep 10
            """)
        let (session, pane) = try o.open(.init(launch: command, identity: Fixture.identity))
        defer { session.requestClose() }
        try #require(try waitUntil(5) { try pane.screenText().contains("ready") })
        try pane.core.perform { _ in
            let initial = pane.bytesRead
            try pane.type("")
            try #require(waitUntil(5) { pane.bytesRead - initial >= PTYProcess.chunkSize })
            session.requestClose()
            session.requestClose()
            let responsive = DispatchSemaphore(value: 0)
            o.host.async { responsive.signal() }
            try #require(responsive.wait(timeout: .now() + 5) == .success)
            try #require(o.completions.withLock { $0.isEmpty })
        }
        try o.verify(pane)
        #expect(pane.exitStatus?.signal == SIGKILL)
    }
}
