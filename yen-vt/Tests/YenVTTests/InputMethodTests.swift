// Text that an input method composes stays in the pane, and only committed text reaches the program.
import GhosttyVt
import Testing
@testable import YenVT

struct InputMethodTests {
    @Test func associatedTextCanOutgrowBothTheInputAndTheKeyBuffer() throws {
        let pane = try readyHexPane("\\e[>31u")
        defer { pane.close() }
        let text = String(repeating: "a", count: 48)
        let values = Array(repeating: "97", count: 48).joined(separator: ":")
        let expected = hex("\u{1B}[97;;\(values)u")
        try pane.send(key: KeyInput(key: usKey("a"), text: text, unshifted: 97))
        #expect(waitUntil { (try? pane.hexScreen()) == expected })
    }

    @Test func longCommitsReachTheProgramIntactAndComposedTextNever() throws {
        let pane = try readyHexPane("")
        defer { pane.close() }
        let short = String(repeating: "家", count: 42)
        var committed = ""
        for text in [short, short + "ab", short + "家", String(repeating: "漢字", count: 50), "z"] {
            try pane.setMarkedText("ka")
            #expect(try pane.capture().preedit == "ka")
            try pane.setMarkedText(nil)
            try pane.send(key: KeyInput(key: GHOSTTY_KEY_UNIDENTIFIED, text: text))
            committed += text
            let expected = hex(committed)
            try #require(waitUntil { (try? pane.hexScreen()) == expected }, "Commit of \(text.utf8.count) bytes")
        }
    }
}
