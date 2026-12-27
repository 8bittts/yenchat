import Dispatch
import Foundation
import Testing
@testable import YenVT

struct LiveCloseTests {
    // Under login the terminal stays open, so the reference loses nothing when a
    // program closes it during a stall. A direct child must not lose anything either,
    // and its output still ends while it runs.
    @Test(arguments: [65_536, 66_304, 131_073, 131_076, 200_000])
    func outputSurvivesALiveChildThatClosesItsTerminal(count: Int) throws {
        let root = Fixture.scratch.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        try Data(repeating: 65, count: count).write(to: root.appendingPathComponent("input"))
        let script = "stty raw -echo; /bin/cat input; : > written; exec <&- >&- 2>&-; exec /bin/sleep 30"
        let resume = DispatchGroup()
        let ended = DispatchSemaphore(value: 0)
        let process = try PTYProcess(
            spec: Fixture.command(script, cwd: root.path), geometry: TeardownTests.geometry, label: "live-close",
            onOutput: { _ in
                if resume.wait(timeout: .now() + 20) != .success { Issue.record("Parser gate expired") }
            },
            onEnd: { ended.signal() }, onExit: { _ in })
        defer { process.terminate(grace: 0) }
        resume.enter()
        do {
            defer { resume.leave() }
            process.startReading()
            let written = root.appendingPathComponent("written").path
            _ = waitUntil(3) { FileManager.default.fileExists(atPath: written) }
            // Darwin discards what the last close leaves unread after a short wait.
            Thread.sleep(forTimeInterval: 2)
            #expect(process.exit == nil)
        }
        try #require(ended.wait(timeout: .now() + 10) == .success)
        #expect(process.totalBytesRead == count)
        #expect(process.exit == nil)
    }
}
