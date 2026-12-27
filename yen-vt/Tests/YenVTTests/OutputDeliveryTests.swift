import Dispatch
import Foundation
import Synchronization
import Testing
@testable import YenVT

struct OutputDeliveryTests {
    @Test func naturalExitDrainsMultipleFullWindowsAndTheLastShortWriteInOrder() throws {
        var content = Data()
        for line in 0..<8192 {
            content.append(contentsOf: "\(line) abcdefghijklmnopqrstuvwxyz0123456789".utf8)
        }
        content.append(contentsOf: "done".utf8)
        try #require(content.count > 4 * PTYProcess.chunkSize)
        let file = Fixture.scratch.appendingPathComponent("finite-\(UUID().uuidString)")
        try content.write(to: file, options: .withoutOverwriting)
        defer { try? FileManager.default.removeItem(at: file) }
        let received = Mutex(Data())
        let ended = DispatchSemaphore(value: 0)
        let exited = DispatchSemaphore(value: 0)
        let resume = DispatchGroup()
        let process = try PTYProcess(
            spec: LaunchSpec(executable: "/bin/cat", arguments: [file.path], environment: Fixture.environment(),
                             workingDirectory: Fixture.home),
            geometry: Geometry(cols: 80, rows: 24, cellWidth: 8, cellHeight: 16), label: "natural-drain",
            onOutput: { bytes in
                if resume.wait(timeout: .now() + 15) != .success { Issue.record("Parser gate expired") }
                received.withLock { $0.append(contentsOf: bytes) }
            },
            onEnd: { ended.signal() },
            onExit: { _ in exited.signal() })
        defer { process.terminate() }
        resume.enter()
        process.startReading()
        let filled = waitUntil(5) { process.totalBytesRead >= PTYProcess.chunkSize }
        let held = process.totalBytesRead
        resume.leave()
        try #require(filled)
        #expect(held == PTYProcess.chunkSize)
        try #require(exited.wait(timeout: .now() + 10) == .success)
        try #require(ended.wait(timeout: .now() + 10) == .success)
        #expect(process.exit?.code == 0)
        #expect(process.totalBytesRead == content.count)
        let actual = received.withLock { $0 }
        #expect(actual.count == content.count)
        #expect(actual == content)
    }

    // The kernel hands over about 1 KiB at a time. What arrives while the parser
    // works must reach it as one batch, as the reference gathers it (src/termio/Exec.zig).
    @Test func outputThatWaitsForTheParserArrivesAsOneBatch() throws {
        let sizes = Mutex<[Int]>([])
        let ended = DispatchSemaphore(value: 0)
        let resume = DispatchGroup()
        let process = try PTYProcess(
            spec: Fixture.command("stty raw; /usr/bin/head -c 32768 /dev/zero"), geometry: TeardownTests.geometry,
            label: "batch",
            onOutput: { bytes in
                sizes.withLock { $0.append(bytes.count) }
                if resume.wait(timeout: .now() + 15) != .success { Issue.record("Parser gate expired") }
            },
            onEnd: { ended.signal() }, onExit: { _ in })
        defer { process.terminate(grace: 0) }
        resume.enter()
        process.startReading()
        let filled = waitUntil { process.totalBytesRead == 32_768 }
        resume.leave()
        try #require(filled)
        try #require(ended.wait(timeout: .now() + 10) == .success)
        let batches = sizes.withLock { $0 }
        #expect(batches.count == 2 && batches.reduce(0, +) == 32_768, "\(batches)")
    }
}
