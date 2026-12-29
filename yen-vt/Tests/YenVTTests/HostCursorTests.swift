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
        host.pane.setMarkedText("漢a")
        #expect(host.pane.cursorRect?.width == 48)
        host.pane.pane?.core.write(Array("cdefgh".utf8))
        #expect(host.pane.cursorRect?.width == 16)
    }

    /// src/Surface.zig imePointScaled limits the width to the area without its padding. That area also holds the pixels
    /// that fill no cell: here 7 of 167, and 1 of the 15 that src/renderer/size.zig balancePadding splits.
    @Test(arguments: [(ConfigurationValues.WindowPaddingBalance.false, 7.0), (.true, 1), (.equal, 1)])
    func theWidthReachesThePixelsAfterTheLastCell(_ balance: ConfigurationValues.WindowPaddingBalance, _ rest: CGFloat) async throws {
        let host = try HostFixture(#"printf '\033]2;ready\007'; exec sleep 60"#,
                                   settings: HostFixture.settings { $0.values.windowPaddingBalance = balance })
        defer { host.pane.close() }
        _ = host.pane.resize(to: CGSize(width: 87.5, height: 72), scale: 2)
        let pane = try #require(host.pane.start())
        try #require(await host.until { host.recorder.events.contains(.title("ready")) } && pane.geometry.cols == 10)
        pane.writeOutput("\u{1B}c\u{1B}[8G")
        host.pane.setMarkedText("漢a")
        #expect(host.pane.cursorRect?.width == 32 + rest)
        pane.writeOutput("\u{1B}[10G")
        #expect(host.pane.cursorRect?.width == rest)
    }
}
