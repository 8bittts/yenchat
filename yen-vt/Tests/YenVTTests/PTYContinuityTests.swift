import Darwin
import Foundation
import Testing
@testable import YenVT

struct PTYContinuityTests {
    @Test func aBlockedPasteReachesTheChildBeforeSubsequentKeys() throws {
        let root = Fixture.scratch.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        let gate = root.appendingPathComponent("release").path
        try #require(mkfifo(gate, 0o600) == 0)
        let fd = open(gate, O_RDWR | O_NONBLOCK | O_CLOEXEC)
        try #require(fd >= 0)
        defer { #expect(close(fd) == 0) }
        let child = #"""
        set -e
        stty raw -echo
        printf '\e[?2004h'
        dd bs=1 count=1 of=received 2>/dev/null
        : > blocked
        IFS= read -r < release
        IFS= read -r -d $'\r' remaining
        IFS= read -r -d $'\r' sentinel
        printf '%s\r%s\r' "$remaining" "$sentinel" >> received
        """#
        let pane = try Fixture.pane(Fixture.command(child, cwd: root.path))
        defer { #expect(pane.close() != nil) }
        try #require(waitUntil { (try? pane.mode(2004)) == true })
        let text = (0..<8192).map { String(format: "%08dabcdefghijklmnopqrstuvwx", $0) }.joined()
        try #require(text.utf8.count == 262_144)
        try #require(try pane.paste(text) == .pasted)
        let blocked = root.appendingPathComponent("blocked").path
        try #require(waitUntil { FileManager.default.fileExists(atPath: blocked) })
        let received = root.appendingPathComponent("received")
        try #require(try Data(contentsOf: received) == Data([0x1b]))
        try pane.type("xyz")
        try pane.type("end")
        var newline: UInt8 = 10
        try #require(write(fd, &newline, 1) == 1)
        try #require(pane.waitForExit(timeout: 15))
        try #require(pane.waitForOutputEnd(timeout: 5))
        #expect(pane.exitStatus?.code == 0)
        let data = try Data(contentsOf: received)
        let expected = Data("\u{1b}[200~\(text)\u{1b}[201~xyz\rend\r".utf8)
        #expect(data.count == expected.count)
        #expect(data.elementsEqual(expected))
        try FileManager.default.removeItem(at: root)
    }

    @Test func synchronizedOutputKeepsItsLastWordAroundTheReadLimit() throws {
        let block = "\u{1b}[?2026hABCDEFGHIJKLMNOP\u{1b}[?2026l"
        try #require(block.utf8.count == 32)
        for count in [2047, 2048, 2049, 4096] {
            let payload = Data(String(repeating: block, count: count).utf8) + Data("DONE".utf8)
            try verifyOutput(payload, suffix: "ABCDEFGHIJKLMNOPDONE", attempts: 2)
        }
    }

    private func verifyOutput(_ payload: Data, suffix: String, attempts: Int) throws {
        let root = Fixture.scratch.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        try payload.write(to: root.appendingPathComponent("input"), options: .withoutOverwriting)
        for _ in 0..<attempts {
            let command = "stty raw -echo && exec /bin/cat input"
            let pane = try Fixture.pane(Fixture.command(command, cwd: root.path))
            defer { #expect(pane.close() != nil) }
            try #require(pane.waitForExit(timeout: 5))
            #expect(pane.exitStatus?.code == 0)
            try #require(pane.waitForOutputEnd(timeout: 5))
            #expect(pane.bytesRead == payload.count)
            #expect(try pane.screenText().contains("DONE"))
            #expect(try !pane.mode(2026))
            #expect(!pane.renderHoldActive)
            #expect(pane.renderHoldTimeouts == 0)
            let frame = try pane.capture()
            #expect(!frame.held)
            let text = frame.lines.flatMap(\.cells).map(\.text).joined()
            #expect(text.trimmingCharacters(in: .whitespacesAndNewlines).hasSuffix(suffix))
        }
        try FileManager.default.removeItem(at: root)
    }
}
