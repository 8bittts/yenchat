import Darwin
import Dispatch
import Foundation
import Synchronization
import Testing
@testable import YenVT

struct ExitTailTests {
    @Test func realPaneKeepsTheLastWriteWhileTheParserIsBlocked() throws {
        let root = Fixture.scratch.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let gate = root.appendingPathComponent("release").path
        try #require(mkfifo(gate, 0o600) == 0)
        let fd = open(gate, O_RDWR | O_NONBLOCK | O_CLOEXEC)
        try #require(fd >= 0)
        defer { close(fd) }
        let limit = 65_536
        let data = Data(repeating: 65, count: limit) + Data("DONE".utf8)
        try data.write(to: root.appendingPathComponent("input"), options: .withoutOverwriting)
        let child = "stty raw -echo && IFS= read -r < release && exec /bin/cat input"
        let pane = try Fixture.pane(Fixture.command(child, cwd: root.path))
        defer { pane.close(grace: 0) }
        let ready = DispatchSemaphore(value: 0)
        let resume = DispatchGroup()
        resume.enter()
        pane.core.queue.async {
            ready.signal()
            if resume.wait(timeout: .now() + 20) != .success { Issue.record("Parser gate expired") }
        }
        do {
            defer { resume.leave() }
            try #require(ready.wait(timeout: .now() + 5) == .success)
            var newline: UInt8 = 10
            try #require(write(fd, &newline, 1) == 1)
            try #require(waitUntil(5) { pane.bytesRead >= limit })
            // The kernel keeps the unread tail, and the child with it.
            #expect(!pane.waitForExit(timeout: 2))
            #expect(pane.bytesRead == limit)
        }
        try #require(pane.waitForExit(timeout: 5))
        #expect(pane.exitStatus?.code == 0)
        try #require(pane.waitForOutputEnd(timeout: 5))
        #expect(pane.bytesRead == data.count)
        let screen = try pane.screenText()
        #expect(screen.contains("AAAAADONE"))
        #expect(screen.filter { !$0.isWhitespace }.dropLast(4).allSatisfy { $0 == "A" })
    }

    @Test func oneByteOfCreditCannotReorderOrDropTheExitTail() throws {
        try checkTail(cancel: false)
    }

    @Test func closingWhileTheTailIsUnreadDeliversWhatWasReadInOrder() throws {
        try checkTail(cancel: true)
    }

    private func checkTail(cancel: Bool) throws {
        let root = Fixture.scratch.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let body = Data(repeating: 65, count: 65_535)
        let tail = Data((0..<768).map { UInt8(truncatingIfNeeded: $0) })
        try body.write(to: root.appendingPathComponent("body"))
        try tail.write(to: root.appendingPathComponent("tail"))
        let script = """
        set -e
        stty raw -echo
        printf X
        IFS= read -r
        /bin/cat body
        IFS= read -r
        /bin/cat tail
        : > waiting
        IFS= read -r
        """
        let resume = DispatchGroup()
        let ended = DispatchSemaphore(value: 0)
        let exited = DispatchSemaphore(value: 0)
        let output = Mutex(Data())
        let process = try PTYProcess(
            spec: Fixture.command(script, cwd: root.path), geometry: TeardownTests.geometry, label: "exit-tail",
            onOutput: { bytes in
                if resume.wait(timeout: .now() + 15) != .success { Issue.record("Parser gate expired") }
                output.withLock { $0.append(contentsOf: bytes) }
            },
            onEnd: { ended.signal() },
            onExit: { _ in exited.signal() })
        defer { process.terminate(grace: 0) }
        resume.enter()
        do {
            defer { resume.leave() }
            process.startReading()
            try #require(waitUntil { process.totalBytesRead == 1 })
            process.write([10])
            try #require(waitUntil(5) { process.totalBytesRead >= 65_536 })
            #expect(process.totalBytesRead == 65_536)
            #expect(process.exit == nil)
            process.write([10])
            let waiting = root.appendingPathComponent("waiting").path
            try #require(waitUntil { FileManager.default.fileExists(atPath: waiting) })
            #expect(!waitUntil(0.25) { process.totalBytesRead > 65_536 })
            #expect(process.exit == nil)
            process.write([10])
            #expect(exited.wait(timeout: .now() + 2) == .timedOut)
            #expect(process.totalBytesRead == 65_536)
            if cancel { process.terminate(grace: 5) }
            #expect(process.descriptorIsOpen)
            #expect(output.withLock { $0.isEmpty })
        }
        try #require(ended.wait(timeout: .now() + 5) == .success)
        if !cancel { try #require(exited.wait(timeout: .now() + 5) == .success) }
        #expect(process.exit?.code == 0)
        let actual = output.withLock { $0 }
        let expected = Data([88]) + body + (cancel ? Data() : tail)
        #expect(process.totalBytesRead == expected.count)
        #expect(actual.count == expected.count)
        #expect(actual.elementsEqual(expected))
        process.terminate(grace: 0)
        #expect(waitUntil { !process.descriptorIsOpen })
    }
}
