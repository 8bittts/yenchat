import Testing
@testable import YenVT

struct ClipboardAskTests {
    // src/termio/stream_handler.zig deviceAttributes: feature 52 is reported
    // unless clipboard-write is deny. A program that sees no 52 never asks.
    @Test(arguments: [(DecidedClipboard.Decision.allow, ";52"), (.ask, ";52"), (.deny, "")])
    func deviceAttributesReportClipboardUnlessDenied(write: DecidedClipboard.Decision, feature: String) throws {
        let pane = try readyHexPane("\\e[c", clipboard: DecidedClipboard(read: .deny, write: write))
        defer { pane.close(grace: 0) }
        try #require(try waitUntil { try pane.hexScreen().hasSuffix(hex("c")) })
        #expect(try pane.hexScreen() == hex("\u{1b}[?62;22\(feature)c"))
    }
}
