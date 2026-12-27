import Foundation
import Testing
@testable import YenVT

/// Expected values follow src/Surface.zig imePoint: the middle of the cursor cell and its bottom edge,
/// in points, and a width that the engine leaves in pixels.
@MainActor
struct HostCursorTests {
    @Test func theInputMethodPointIsBelowTheCursorCell() async throws {
        let host = try await HostFixture.showing("ab漢")
        defer { host.pane.close() }
        #expect(host.pane.cursorRect == CGRect(x: 38, y: 19, width: 0, height: 17))
    }

    @Test func aHiddenCursorStillHasAPlace() async throws {
        let host = try await HostFixture.showing("abc\u{1B}[?25l")
        defer { host.pane.close() }
        #expect(host.pane.cursorRect == CGRect(x: 30, y: 19, width: 0, height: 17))
    }

    @Test func scrollingBackDoesNotMoveThePlace() async throws {
        let host = try await HostFixture.showing(HostFixture.lines(8))
        defer { host.pane.close() }
        let wanted = CGRect(x: 22, y: 70, width: 0, height: 17)
        #expect(host.pane.cursorRect == wanted)
        try host.pane.pane?.scrollToTop()
        #expect(host.pane.cursorRect == wanted)
    }

    @Test func markedTextSetsTheWidthUpToTheGridEdge() async throws {
        let host = try await HostFixture.showing("ab")
        defer { host.pane.close() }
        host.pane.content?.markedText = "漢a"
        #expect(host.pane.cursorRect?.width == 48)
        host.pane.pane?.core.write(Array("cdefgh".utf8))
        #expect(host.pane.cursorRect?.width == 16)
    }
}
