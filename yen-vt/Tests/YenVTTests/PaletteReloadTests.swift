import GhosttyVt
import Testing
@testable import YenVT

struct PaletteReloadTests {
    private let esc = "\u{1b}"
    private let base = RGB(204, 102, 102)
    private let gray = RGB(238, 238, 238)

    private func theme(_ text: String) throws -> PaneTheme {
        let file = ConfigurationFile(text, source: "palette")
        try #require(file.errors.isEmpty)
        return file.colors.paneTheme
    }

    @Test func replacementAndResetRepaintExistingIndexedCells() throws {
        let contents = "\\e[?25l\\e[41m \\e[48;5;255m \\e[0m"
        let pane = try readyHexPane(contents)
        defer { #expect(pane.close() != nil) }
        func check(_ first: RGB, _ last: RGB) throws {
            let frame = try pane.capture()
            let bitmap = try pane.draw(frame)
            #expect(frame.lines[0].cells[0].background == first)
            #expect(frame.lines[0].cells[1].background == last)
            #expect(bitmap.pixel(x: 0, y: 0) == first)
            #expect(bitmap.pixel(x: frame.cellWidth, y: 0) == last)
        }
        try check(base, gray)
        try pane.core.applyTheme(theme("palette=1=#010203"))
        try check(RGB(1, 2, 3), gray)
        try pane.core.applyTheme(theme("palette=255=#112233"))
        try check(base, RGB(17, 34, 51))
        try pane.core.applyTheme(theme("palette=255=#445566\npalette="))
        try check(base, gray)
    }

    @Test func oscOverrideOutlivesReloadAndResetRevealsTheNewDefault() throws {
        let first = try theme("palette=1=#010203")
        let pane = try readyHexPane("\\e]4;1;#070809\\e\\\\", startup: StartupSettings(theme: first))
        defer { #expect(pane.close() != nil) }
        func defaultRed() throws -> RGB {
            try pane.core.perform { t in
                var palette = [GhosttyColorRgb](repeating: GhosttyColorRgb(), count: 256)
                try palette.withUnsafeMutableBufferPointer { buf in
                    try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_COLOR_PALETTE_DEFAULT, buf.baseAddress),
                           "read default palette")
                }
                return RGB(palette[1].r, palette[1].g, palette[1].b)
            }
        }
        let reply = "\(esc)[?62;22c"
        let query = "\(esc)]4;1;?\(esc)\\\(esc)[c"
        func check(_ input: String, _ expected: String) throws {
            let previous = try pane.hexScreen()
            pane.writeOutput(input + query)
            try #require(try waitUntil {
                let next = try pane.hexScreen()
                return next.count > previous.count && next.hasSuffix(hex(reply))
            })
            #expect(try pane.hexScreen() == previous + hex("\(esc)]4;1;rgb:\(expected)\(esc)\\" + reply))
        }
        try #require(try defaultRed() == RGB(1, 2, 3))
        try pane.core.applyTheme(theme("palette=255=#112233"))
        #expect(try defaultRed() == base)
        try check("", "0707/0808/0909")
        try check("\(esc)]104;1\(esc)\\", "cccc/6666/6666")
        pane.writeOutput("\(esc)]4;1;#070809\(esc)\\")
        try pane.core.applyTheme(theme("palette=1=#040506"))
        #expect(try defaultRed() == RGB(4, 5, 6))
        try check("", "0707/0808/0909")
        try check("\(esc)]104;1\(esc)\\", "0404/0505/0606")
        pane.writeOutput("\(esc)]4;1;#070809\(esc)\\")
        try pane.core.applyTheme(theme("palette="))
        #expect(try defaultRed() == base)
        try check("", "0707/0808/0909")
        try check("\(esc)]104\(esc)\\", "cccc/6666/6666")
    }

    @Test func aHeldFrameKeepsItsPaletteUntilRelease() throws {
        let first = try theme("palette=255=#010203")
        let output = "\\e[?25l\\e[48;5;255m \\e[0m"
        let config = PaneConfiguration(launch: Fixture.hexEcho(query: output), cols: 9, rows: 3,
                                       identity: Fixture.identity, renderHoldTimeout: 60, theme: first)
        let pane = try Pane(configuration: config, sink: EventRecorder().sink)
        defer { #expect(pane.close() != nil) }
        try #require(waitUntil { pane.title == "ready" })
        func check(_ held: Bool, _ expected: RGB) throws {
            let frame = try pane.capture()
            try #require(frame.held == held)
            #expect(frame.lines[0].cells[0].background == expected)
            #expect(try pane.draw(frame).pixel(x: 0, y: 0) == expected)
        }
        try check(false, RGB(1, 2, 3))
        pane.writeOutput("\(esc)[?2026h\(esc)]4;255;#070809\(esc)\\")
        try #require(pane.renderHoldActive)
        try pane.core.applyTheme(theme("palette=255=#112233"))
        try check(true, RGB(1, 2, 3))
        pane.writeOutput("\(esc)[?2026l")
        try check(false, RGB(7, 8, 9))
        pane.writeOutput("\(esc)]104;255\(esc)\\")
        try check(false, RGB(17, 34, 51))
        try pane.core.applyTheme(theme(""))
        try check(false, gray)
        #expect(pane.renderHoldTimeouts == 0)
    }
}
