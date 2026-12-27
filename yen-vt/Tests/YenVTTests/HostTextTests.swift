import Foundation
import GhosttyVt
import Testing
@testable import YenVT

extension HostFixture {
    /// A running pane that shows exactly `text`. JetBrains Mono at 13 points and 2x has cells of 8 by 17 points.
    static func showing(_ text: String, columns: Int = 10, rows: Int = 4) async throws -> HostFixture {
        let host = try HostFixture(#"printf '\033]2;ready\007'; exec sleep 60"#)
        _ = host.pane.resize(to: CGSize(width: columns * 8 + 4, height: rows * 17 + 4), scale: 2)
        let pane = try #require(host.pane.start())
        try #require(await host.until { host.recorder.events.contains(.title("ready")) })
        try #require(pane.geometry.cols == columns && pane.geometry.rows == rows)
        // login(1) can print the last login first.
        pane.core.write(Array(("\u{1B}c" + text).utf8))
        return host
    }

    static func lines(_ count: Int) -> String { (1...count).map { "L\($0)" }.joined(separator: "\r\n") }
}

/// Expected text follows src/Surface.zig dumpTextLocked: plain, unwrapped, and not trimmed.
@MainActor
struct HostTextTests {
    @Test func wrappedLinesJoinAndWrittenSpacesStay() async throws {
        let host = try await HostFixture.showing("abcdefghijklm\r\nx  \r\n\r\ny", rows: 6)
        defer { host.pane.close() }
        #expect(host.pane.text(visibleOnly: false) == "abcdefghijklm\nx  \n\ny")
        #expect(host.pane.text(visibleOnly: true) == "abcdefghijklm\nx  \n\ny")
    }

    @Test func wideAndCombiningCharactersKeepTheirScalars() async throws {
        let written = "abcdefghi漢字\r\ne\u{301}e"
        let host = try await HostFixture.showing(written)
        defer { host.pane.close() }
        let wanted = "abcdefghi漢字\ne\u{301}e"
        #expect(Array(host.pane.text(visibleOnly: false).unicodeScalars) == Array(wanted.unicodeScalars))
    }

    @Test func theViewportFollowsTheScrollPosition() async throws {
        let host = try await HostFixture.showing(HostFixture.lines(8))
        defer { host.pane.close() }
        let all = "L1\nL2\nL3\nL4\nL5\nL6\nL7\nL8"
        #expect(host.pane.text(visibleOnly: true) == "L5\nL6\nL7\nL8")
        #expect(host.pane.text(visibleOnly: false) == all)
        try host.pane.pane?.scrollToTop()
        #expect(host.pane.text(visibleOnly: true) == "L1\nL2\nL3\nL4")
        #expect(host.pane.text(visibleOnly: false) == all)
    }

    @Test func aLineCutByTheViewportStartsInTheMiddle() async throws {
        let host = try await HostFixture.showing("abcdefghijklm\r\n1\r\n2\r\n3")
        defer { host.pane.close() }
        #expect(host.pane.text(visibleOnly: true) == "klm\n1\n2\n3")
        #expect(host.pane.text(visibleOnly: false) == "abcdefghijklm\n1\n2\n3")
    }

    @Test func theAlternateScreenHidesTheMainText() async throws {
        let host = try await HostFixture.showing(HostFixture.lines(8) + "\u{1B}[?1049h\u{1B}[Halt ")
        defer { host.pane.close() }
        #expect(host.pane.text(visibleOnly: false) == "alt ")
    }
}
