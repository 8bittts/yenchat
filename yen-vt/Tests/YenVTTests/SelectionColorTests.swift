import CoreGraphics
import Testing
@testable import YenVT

struct SelectionColorTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen
    private let red = RGB(255, 0, 0), blue = RGB(0, 0, 255)
    private let paper = RGB(16, 32, 48), ink = RGB(200, 220, 240)
    private let start = "\u{1b}[?25l\u{1b}[38;2;255;0;0;48;2;0;0;255m"

    private func theme(_ input: String) throws -> PaneTheme {
        let file = ConfigurationFile("foreground=#c8dcf0\nbackground=#102030\n" + input, source: "selection")
        try #require(file.errors.isEmpty)
        return file.colors.paneTheme
    }

    private func crop(_ bitmap: Bitmap, _ f: InkFixture, column: Int) -> [RGB] {
        (0..<(f.w * f.h)).map { i in bitmap.pixel(x: column * f.w + i % f.w, y: i / f.w) }
    }

    @Test func selectionInARealPaneMatchesTheUnselectedReferenceCell() throws {
        let f = try #require(try InkFixture.cases().first)
        let font = try #require(FontSpec(face: f.data, size: CGFloat(f.points * f.scale)))
        let colors = try theme("selection-foreground=cell-background\nselection-background=cell-foreground")
        let output = start + "\u{1b}[7mX\u{1b}[27mX"
        var config = PaneConfiguration(launch: Fixture.hexEcho(query: output), cols: 9, rows: 3,
                                       font: font, identity: Fixture.identity, theme: colors)
        config.initialCellPixels = (UInt32(f.w), UInt32(f.h))
        let pane = try Pane(configuration: config, sink: EventRecorder().sink)
        defer { #expect(pane.close() != nil) }
        try #require(waitUntil { pane.title == "ready" })
        let target = try Screen(f.font)
        let before = try pane.capture()
        try #require(before.lines[0].selection == nil)
        let images = [try pane.draw(before), try target.readback(before)]
        for image in images {
            try #require(crop(image, f, column: 0) != crop(image, f, column: 1))
            try #require(image.pixel(x: f.w, y: 0) == blue)
            let inkPixels = crop(image, f, column: 1).filter { $0.r > 0 && $0.b < 255 }
            try #require(!inkPixels.isEmpty)
        }
        _ = try pane.selectionGesture(.press, x: 0, y: 1, timeNs: 1)
        _ = try pane.selectionGesture(.drag, x: Double(f.w) - 0.5, y: 1, timeNs: 2)
        let text = try pane.selectionGesture(.release, x: Double(f.w) - 0.5, y: 1, timeNs: 3)
        try #require(text == "X")
        let selected = try pane.capture()
        try #require(selected.lines[0].selection == 0...0)
        let draws = [try pane.draw(selected), try target.readback(selected)]
        for (prior, current) in zip(images, draws) {
            let expected = crop(prior, f, column: 1)
            #expect(crop(current, f, column: 0).elementsEqual(expected))
            #expect(crop(current, f, column: 1).elementsEqual(expected))
        }
    }

    @Test func eachSelectionRoleFollowsInverseOrItsOwnDefault() throws {
        let f = try #require(try InkFixture.cases().first)
        let s = try Screen(f.font)
        s.core.write(Array((start + "X\u{1b}[7mX\u{1b}[0mX").utf8))
        let fg = RGB(17, 34, 51), bg = RGB(68, 85, 102)
        let cases: [(String, [RGB], [RGB])] = [
            ("selection-foreground=#112233", [fg, fg, fg], [ink, ink, ink]),
            ("selection-background=#445566", [paper, paper, paper], [bg, bg, bg]),
            ("selection-foreground=cell-foreground", [red, blue, ink], [ink, ink, ink]),
            ("selection-background=cell-background", [paper, paper, paper], [blue, red, paper]),
            ("selection-invert-fg-bg", [blue, red, paper], [red, blue, ink]),
            ("selection-foreground=#112233\nselection-background=#445566", [fg, fg, fg], [bg, bg, bg]),
            ("selection-invert-fg-bg\nselection-foreground=\nselection-background=", [paper, paper, paper], [ink, ink, ink]),
        ]
        for (settings, foreground, background) in cases {
            try s.core.applyTheme(theme(settings))
            let frame = try s.pipeline.capture()
            for x in 0..<3 {
                let cell = frame.lines[0].cells[x]
                try #require(cell.text == "X")
                let selected = cell.colors(in: frame, selected: true)
                #expect(selected.foreground == foreground[x], "\(settings) at \(x)")
                #expect(selected.background == background[x], "\(settings) at \(x)")
                let plain = cell.colors(in: frame, selected: false)
                #expect(plain.foreground == [red, blue, ink][x])
                #expect(plain.background == [blue, red, paper][x])
            }
        }
    }

    @Test func heldSelectionKeepsItsOriginalColorsUntilTheProgramReleasesIt() throws {
        let first = try theme("selection-foreground=#112233\nselection-background=#445566")
        let next = try theme("selection-foreground=#7799bb\nselection-background=#ccddff")
        var config = PaneConfiguration(launch: Fixture.hexEcho(query: "X"), identity: Fixture.identity,
                                       renderHoldTimeout: 60, theme: try theme("selection-invert-fg-bg"))
        config.initialCellPixels = (10, 20)
        let pane = try Pane(configuration: config, sink: EventRecorder().sink)
        defer { #expect(pane.close() != nil) }
        try #require(waitUntil { pane.title == "ready" })
        _ = try pane.selectionGesture(.press, x: 0, y: 1, timeNs: 1)
        _ = try pane.selectionGesture(.drag, x: 9.5, y: 1, timeNs: 2)
        let text = try pane.selectionGesture(.release, x: 9.5, y: 1, timeNs: 3)
        try #require(text == "X")
        func check(_ held: Bool, _ ink: RGB, _ paper: RGB) throws {
            let frame = try pane.capture()
            try #require(frame.held == held)
            try #require(frame.lines[0].selection == 0...0)
            let cell = frame.lines[0].cells[0]
            try #require(cell.text == "X")
            let pair = cell.colors(in: frame, selected: true)
            #expect(pair.foreground == ink)
            #expect(pair.background == paper)
        }
        try check(false, paper, ink)
        try pane.core.applyTheme(first)
        pane.writeOutput("\u{1b}[?2026h")
        try #require(pane.renderHoldActive)
        try pane.core.applyTheme(next)
        try check(true, RGB(17, 34, 51), RGB(68, 85, 102))
        pane.writeOutput("\u{1b}[?2026l")
        try check(false, RGB(119, 153, 187), RGB(204, 221, 255))
        #expect(pane.renderHoldTimeouts == 0)
    }

    @Test func selectionColorsDoNotReplaceTerminalColorReplies() throws {
        let defaults = "palette=1=#010203\n"
        let opt = "selection-foreground=#aa4422\nselection-background=#34d07c"
        let esc = "\u{1b}"
        func response(_ input: String) throws -> String {
            let query = ["10", "11", "12", "4;1", "17", "19"].map { "\\e]\($0);?\\e\\\\" }.joined() + "\\e[c"
            let pane = try readyHexPane(query, startup: StartupSettings(theme: theme(input)))
            defer { #expect(pane.close() != nil) }
            try #require(try waitUntil { try pane.hexScreen().hasSuffix(hex("\(esc)[?62;22c")) })
            return try pane.hexScreen()
        }
        for cursor in ["", "cursor-color=#ff5100\n"] {
            let configured = try response(defaults + cursor + opt)
            let plain = try response(defaults + cursor)
            var replies = ["10;rgb:c8c8/dcdc/f0f0", "11;rgb:1010/2020/3030"]
            replies.append(cursor.isEmpty ? "12;rgb:c8c8/dcdc/f0f0" : "12;rgb:ffff/5151/0000")
            replies.append("4;1;rgb:0101/0202/0303")
            let expected = replies.map { "\(esc)]\($0)\(esc)\\" }.joined() + "\(esc)[?62;22c"
            #expect(plain == hex(expected))
            #expect(configured == plain)
        }
    }

    @Test func selectionOnlyChangesRepaintTheSelectedRowAndThenGoIdle() throws {
        for f in try InkFixture.cases() {
            let s = try Screen(f.font)
            s.core.write(Array((start + "X\r\nX\r\nX").utf8))
            _ = try s.pipeline.capture()
            var frame = try s.pipeline.capture()
            try #require(frame.dirty == "clean")
            frame.lines[1].selection = 0...0
            let original = try s.readback(frame)
            var last = original
            let colors = [
                "selection-foreground=#22dd33",
                "selection-foreground=#22dd33\nselection-background=#110055",
                "",
            ]
            for settings in colors {
                frame.selectionColors = try theme(settings).selectionColors
                let drawn = try s.readback(frame)
                let prior = try #require(s.previous)
                #expect(prior.layout.rows == [1])
                #expect(prior.layout.shapedRows == 1)
                #expect(!drawn.rgba.elementsEqual(last.rgba))
                let reference = try Screen(f.font).readback(frame)
                #expect(reference.rgba.elementsEqual(drawn.rgba))
                let idle = try s.readback(frame)
                #expect(s.previous?.layout.rows == [])
                #expect(s.previous?.layout.shapedRows == 0)
                #expect(idle.rgba.elementsEqual(drawn.rgba))
                last = drawn
            }
            #expect(last.rgba.elementsEqual(original.rgba))
        }
    }
}
