import Foundation
import GhosttyVt
import Testing
@testable import YenVT

struct PTYLaunchTests {
    // src/pty.zig open() sets IUTF8 on the pty, so a cooked line erases a whole
    // UTF-8 character. forkpty without a termios leaves it off.
    @Test func backspaceInACookedLineErasesAWholeCharacter() throws {
        let script = "printf 'ready\\n'; IFS= read -r line; printf '%s' \"$line\" | /usr/bin/xxd -p"
        let pane = try Fixture.pane(Fixture.command(script))
        defer { pane.close(grace: 0) }
        try #require(try waitUntil { try pane.screenText().contains("ready") })
        #expect(try pane.paste("ab\u{e9}") == .pasted)
        try pane.send(key: KeyInput(key: GHOSTTY_KEY_BACKSPACE))
        try pane.send(key: KeyInput(key: GHOSTTY_KEY_ENTER))
        try #require(pane.waitForExit(timeout: 10))
        try #require(pane.waitForOutputEnd(timeout: 10))
        let lines = try pane.screenText().split(separator: "\n").map(String.init)
        #expect(lines.last == "6162")
    }
}
