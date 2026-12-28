import Testing
@testable import YenVT

/// Ghostty draws composed text in place of the cells and the cursor (renderer/generic.zig rebuildCells).
/// The expected picture is the one of a terminal that holds the same characters, underlined once.
struct ComposedTextTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen
    private let start = "\u{1b}[0m\u{1b}[H\u{1b}[2K"

    private func compose(_ text: String, over shown: String, on screen: Screen) throws -> Bitmap {
        screen.core.write(Array((start + shown).utf8))
        var frame = try screen.pipeline.capture()
        frame.preedit = text
        return try screen.readback(frame)
    }

    private func check(_ text: String, over shown: String, looksLike wanted: String) throws {
        for f in try InkFixture.cases() {
            let screen = try Screen(f.font)
            let before = try screen.readback(start + shown)
            let composed = try compose(text, over: shown, on: screen)
            let reference = try Screen(f.font).readback("\u{1b}[?25l" + start + wanted)
            #expect(composed.rgba.elementsEqual(reference.rgba), "\(text) at \(f.points) points, scale \(f.scale)")
            let after = try screen.readback("")
            #expect(after.rgba.elementsEqual(before.rgba), "The cells under the composed text did not come back")
        }
    }

    @Test func replacesTheCursorAndTheCellsUnderIt() throws {
        try check("ka", over: "abcdef\u{1b}[1;3H", looksLike: "ab\u{1b}[4mka\u{1b}[24mef")
    }

    @Test func wideCharactersCoverAndUnderlineTwoCells() throws {
        try check("a한", over: "\u{1b}[41mabcdef\u{1b}[1;2H", looksLike: "\u{1b}[41ma\u{1b}[0;4ma한\u{1b}[24m\u{1b}[41mef")
    }

    @Test func staysVisibleWhileTheProgramHidesTheCursor() throws {
        try check("k", over: "ab\u{1b}[?25l", looksLike: "ab\u{1b}[4mk")
    }

    // State.zig Preedit.range: text past the last column moves left, and its first characters are cut.
    @Test func movesLeftAtTheLastColumn() throws {
        try check("한", over: "abcdefghi\u{1b}[1;9H", looksLike: "abcdefg\u{1b}[4m한")
        try check("wxyz", over: "abcdefghi\u{1b}[1;8H", looksLike: "abcdef\u{1b}[4mxyz")
    }

    @Test func charactersWithoutAWidthAreNotComposedText() throws {
        for f in try InkFixture.cases() {
            let screen = try Screen(f.font)
            let plain = try screen.readback(start + "ab")
            #expect(try compose("\u{301}", over: "ab", on: screen).rgba.elementsEqual(plain.rgba))
        }
    }
}

@MainActor
struct HostComposedTextTests {
    @Test func composedTextOfTheAppReachesTheFrame() async throws {
        let host = try HostFixture("exec /bin/sleep 60")
        defer { host.pane.close() }
        host.pane.start()
        let pane = try #require(host.pane.pane)
        host.pane.setMarkedText("ka")
        #expect(try pane.capture().preedit == "ka")
        host.pane.setMarkedText("")
        #expect(try pane.capture().preedit == nil)
        host.pane.setMarkedText("k")
        host.pane.setMarkedText(nil)
        #expect(try pane.capture().preedit == nil)
    }
}
