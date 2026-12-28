import Darwin
import Foundation
import Testing
@testable import YenVT

struct InputBacklogTests {
    /// Processor time this process spends to hand `count` bytes, at most `piece`
    /// of them queued at once, to a child that reads them all.
    private func cost(_ count: Int, piece: Int) throws -> Double {
        let root = Fixture.scratch.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let script = "stty raw -echo; : > ready; /usr/bin/head -c \(count) | /usr/bin/wc -c > total"
        let process = try PTYProcess(
            spec: Fixture.command(script, cwd: root.path), geometry: TeardownTests.geometry, label: "backlog",
            onOutput: { _ in }, onEnd: {}, onExit: { _ in })
        defer { process.terminate(grace: 0) }
        process.startReading()
        let ready = root.appendingPathComponent("ready").path
        try #require(waitUntil { FileManager.default.fileExists(atPath: ready) })
        let bytes = [UInt8](repeating: 65, count: piece)
        let start = clock_gettime_nsec_np(CLOCK_PROCESS_CPUTIME_ID)
        for _ in 0..<(count / piece) {
            process.write(bytes)
            process.drainWrites()
        }
        try #require(waitUntil(60) { process.exit != nil })
        let spent = clock_gettime_nsec_np(CLOCK_PROCESS_CPUTIME_ID) - start
        let total = try String(contentsOf: root.appendingPathComponent("total"), encoding: .utf8)
        try #require(total.trimmingCharacters(in: .whitespacesAndNewlines) == String(count))
        return Double(spent) / 1e9
    }

    // The child reads about 1 KiB at a time, so moving the whole backlog after
    // each partial write makes one large paste cost far more than the same
    // bytes in small pieces.
    @Test func aLargePasteCostsNoMoreThanTheSameBytesInPieces() throws {
        let size = 16 << 20
        let pieces = try cost(size, piece: 64 << 10)
        let whole = try cost(size, piece: size)
        print("input backlog cpu: pieces \(pieces) s, whole \(whole) s, ratio \(whole / pieces)")
        #expect(whole / pieces < 2)
    }
}
