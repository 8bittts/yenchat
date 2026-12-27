import Foundation
import GhosttyVt
import Testing
@testable import YenVT

/// Expected words follow src/terminal/Screen.zig selectWord and embedded.zig yen_surface_quicklook_word.
@MainActor
struct HostWordTests {
    private func center(_ x: Int, _ y: Int) -> CGPoint { CGPoint(x: 2 + 8 * x + 4, y: 2 + 17 * y + 8) }

    @Test func theWordUnderAPointHasItsTextAndBaseline() async throws {
        let host = try await HostFixture.showing("foo ba.r:x")
        defer { host.pane.close() }
        let word = try #require(host.pane.word(at: center(5, 0)))
        #expect(word.text == "ba.r")
        #expect(word.origin == CGPoint(x: 34, y: 15))
        #expect(host.pane.word(at: center(5, 1)) == nil)
        #expect(host.pane.selection == nil)
    }

    @Test func aWordCrossesASoftWrap() async throws {
        let host = try await HostFixture.showing("aaaa bbbbbcccc\r\ndd")
        defer { host.pane.close() }
        let word = try #require(host.pane.word(at: center(1, 1)))
        #expect(word.text == "bbbbbcccc")
        #expect(word.origin == CGPoint(x: 42, y: 15))
    }

    @Test func aWordHoldsWideAndCombiningCharacters() async throws {
        let host = try await HostFixture.showing("漢字 e\u{301}te\u{301}")
        defer { host.pane.close() }
        // The second cell of a wide character holds no text of its own.
        #expect(host.pane.word(at: center(1, 0))?.text == "漢字")
        #expect(host.pane.word(at: center(6, 0))?.text == "e\u{301}te\u{301}")
    }

    @Test func aPointReadsTheScrolledViewport() async throws {
        let host = try await HostFixture.showing(HostFixture.lines(8))
        defer { host.pane.close() }
        #expect(host.pane.word(at: center(0, 1))?.text == "L6")
        try host.pane.pane?.scrollToTop()
        #expect(host.pane.word(at: center(0, 1))?.text == "L2")
    }

    /// src/apprt/embedded.zig Surface.init starts the pointer at (-1, -1), and the app sends that when it leaves.
    @Test func quickLookReadsTheWordUnderThePointer() async throws {
        let host = try await HostFixture.showing("first last")
        defer { host.pane.close() }
        #expect(host.pane.wordAtPointer?.text == "first")
        host.pane.movePointer(to: center(7, 0), mods: 0)
        #expect(host.pane.wordAtPointer?.text == "last")
        host.pane.movePointer(to: CGPoint(x: -1, y: -1), mods: 0)
        #expect(host.pane.wordAtPointer?.text == "first")
    }

    @Test func aPointOutsideTheGridReadsTheNearestCell() async throws {
        let host = try await HostFixture.showing("first\r\n\r\n\r\n      last")
        defer { host.pane.close() }
        #expect(host.pane.word(at: CGPoint(x: -1, y: -1))?.text == "first")
        #expect(host.pane.word(at: CGPoint(x: 5000, y: 5000))?.text == "last")
        #expect(host.pane.word(at: CGPoint(x: CGFloat.nan, y: 0)) == nil)
    }

    @Test func theConfiguredWordCharactersEndAWord() async throws {
        let host = try await HostFixture.showing("six-ten")
        defer { host.pane.close() }
        #expect(host.pane.word(at: center(5, 0))?.text == "six-ten")
        host.pane.pane?.inputSettings.wordBoundaries = [0x20, 0x2D]
        #expect(host.pane.word(at: center(5, 0))?.text == "ten")
    }
}
