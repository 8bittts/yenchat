import Foundation
import GhosttyVt
import Testing
@testable import YenVT

/// What the terminal inspector shows of the terminal and its screen. The rows are those of the engine's
/// src/inspector/widgets/terminal.zig and screen.zig.
struct InspectorSnapshotTests {
    private func core(cols: UInt16 = 80, rows: UInt16 = 24) throws -> TerminalCore {
        try TerminalCore(geometry: Geometry(cols: cols, rows: rows, cellWidth: 8, cellHeight: 16),
                         scrollback: .reference, label: "inspector")
    }

    private func snapshot(_ output: String, cols: UInt16 = 80, rows: UInt16 = 24) throws -> InspectorSnapshot {
        let core = try core(cols: cols, rows: rows)
        core.write(Array(output.utf8))
        return try core.inspect()
    }

    @Test func aNewTerminalShowsItsDefaults() throws {
        let new = try snapshot("")
        #expect(new.workingDirectory == "")
        #expect(new.columns == 80 && new.rows == 24)
        #expect(new.width == 640 && new.height == 384)
        #expect(new.margins == InspectorSnapshot.Margins(top: 0, bottom: 23, left: 0, right: 79))
        #expect(new.mouse == InspectorSnapshot.Mouse(event: "none", format: "x10", shape: "text", shiftCapture: nil))
        #expect(new.screen == "primary")
        #expect(new.cursor == InspectorSnapshot.Cursor(x: 0, y: 0, style: InspectorSnapshot.Style(), link: nil, pendingWrap: false, protected: false))
        #expect(new.keyboard == InspectorSnapshot.Keyboard(kittyFlags: [], modifyOtherKeys: false))
        #expect(new.prompt == InspectorSnapshot.Prompt(seen: false, click: nil))
        #expect(new.images.placed == 0 && new.images.placements == 0)
    }

    @Test func marginsCountFromZero() throws {
        #expect(try snapshot("\u{1b}[3;20r").margins == InspectorSnapshot.Margins(top: 2, bottom: 19, left: 0, right: 79))
        // Left and right margins need mode 69 (DECLRMM).
        let sides = "\u{1b}[?69h\u{1b}[5;60s"
        #expect(try snapshot(sides).margins == InspectorSnapshot.Margins(top: 0, bottom: 23, left: 4, right: 59))
        // The first cell's own text and link come first in the formatter's output.
        let text = "\u{1b}]8;;https://one.example\u{1b}\\a\u{1b}]8;;\u{1b}\\"
        #expect(try snapshot(text + sides + "\u{1b}[3;20r").margins == InspectorSnapshot.Margins(top: 2, bottom: 19, left: 4, right: 59))
    }

    @Test(arguments: [("\u{1b}[?9h", "x10"), ("\u{1b}[?1000h", "normal"), ("\u{1b}[?1002h", "button"),
                      ("\u{1b}[?1003h", "any"), ("\u{1b}[?1003h\u{1b}[?1000h", "normal")])
    func theMouseEventsThatTheProgramAskedFor(_ output: String, _ event: String) throws {
        #expect(try snapshot(output).mouse.event == event)
    }

    @Test(arguments: [(1005, "utf8"), (1006, "sgr"), (1015, "urxvt"), (1016, "sgr_pixels")])
    func theFormatOfTheMouseReports(_ mode: Int, _ format: String) throws {
        #expect(try snapshot("\u{1b}[?1000h\u{1b}[?\(mode)h").mouse.format == format)
        // The engine shows the format also while no event is on.
        #expect(try snapshot("\u{1b}[?\(mode)h").mouse.format == format)
    }

    @Test func pointerShapeAndShiftCapture() throws {
        let mouse = try snapshot("\u{1b}]22;crosshair\u{1b}\\\u{1b}[>1s").mouse
        #expect(mouse.shape == "crosshair")
        #expect(mouse.shiftCapture == true)
        #expect(try snapshot("\u{1b}[>0s").mouse.shiftCapture == false)
    }

    @Test func colorsShowTheProgramsValueBesideTheConfiguredOne() throws {
        let core = try core()
        try core.perform { t in
            var color = GhosttyColorRgb(r: 1, g: 2, b: 3)
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_COLOR_BACKGROUND, &color), "set")
        }
        #expect(try core.inspect().background == InspectorSnapshot.Replaceable(program: nil, configured: RGB(1, 2, 3)))
        #expect(try core.inspect().foreground == InspectorSnapshot.Replaceable(program: nil, configured: nil))
        core.write(Array("\u{1b}]11;#0a0b0c\u{1b}\\\u{1b}]12;#0d0e0f\u{1b}\\\u{1b}]4;5;#102030\u{1b}\\".utf8))
        let changed = try core.inspect()
        #expect(changed.background == InspectorSnapshot.Replaceable(program: RGB(10, 11, 12), configured: RGB(1, 2, 3)))
        #expect(changed.cursorColor == InspectorSnapshot.Replaceable(program: RGB(13, 14, 15), configured: nil))
        try #require(changed.palette.count == 256)
        #expect(changed.palette[5] == RGB(16, 32, 48))
    }

    @Test func everyModeIsListedWithItsValue() throws {
        // terminal/modes.zig entries: 4 ANSI modes and the DEC ones, in this order.
        let modes = try snapshot("\u{1b}[4h\u{1b}[?2004h\u{1b}[?7l").modes
        #expect(modes.prefix(5).map(\.label) == ["2", "4", "12", "20", "?1"])
        #expect(Set(modes.map(\.label)).count == modes.count)
        func isOn(_ label: String) -> Bool? { modes.first { $0.label == label }?.isOn }
        #expect(isOn("4") == true)
        #expect(isOn("?4") == false)
        #expect(isOn("?2004") == true)
        #expect(isOn("?7") == false)
        #expect(isOn("?25") == true)
        #expect(modes.first { $0.label == "?2004" }?.name == "bracketed_paste")
    }

    @Test func theCursorCarriesItsStyleLinkAndProtection() throws {
        let cursor = try snapshot("\u{1b}[1;4:3;38;5;9;48;2;1;2;3m\u{1b}[1\"q\u{1b}]8;id=x;https://a.example/;b\u{1b}\\\u{1b}[4;7H").cursor
        #expect(cursor.x == 6 && cursor.y == 3)
        #expect(cursor.style == InspectorSnapshot.Style(foreground: .palette(9), background: .rgb(RGB(1, 2, 3)), underlineColor: .none,
                                      underline: "curly", attributes: ["bold"]))
        #expect(cursor.link == "https://a.example/;b")
        #expect(cursor.protected)
        #expect(!cursor.pendingWrap)
        #expect(try snapshot("abc", cols: 3).cursor.pendingWrap)
    }

    @Test func keyboardProtocolsAndTheActiveScreen() throws {
        let state = try snapshot("\u{1b}[?1049h\u{1b}[>5u\u{1b}[>4;2m")
        #expect(state.screen == "alternate")
        #expect(state.keyboard == InspectorSnapshot.Keyboard(kittyFlags: ["disambiguate", "report_alternates"], modifyOtherKeys: true))
        let back = try snapshot("\u{1b}[?1049h\u{1b}[?1049l")
        #expect(back.screen == "primary")
    }

    @Test(arguments: [("", nil), (";click_events=1", "click_events=absolute"), (";click_events=2", "click_events=relative"),
                      (";cl=line", "arrow keys")])
    func aPromptMarkIsSeenWithItsClickHandling(_ options: String, _ click: String?) throws {
        let core = try core()
        // A pane hears of the start through the library's callback (Effects.swift), which a bare core lacks.
        core.prompts.saw(GHOSTTY_SEMANTIC_PROMPT_PROMPT_START)
        core.write(Array("\u{1b}]133;A\(options)\u{7}$ ".utf8))
        #expect(try core.inspect().prompt == InspectorSnapshot.Prompt(seen: true, click: click))
    }

    @Test func imagesAndTheirPlacementsAreCounted() throws {
        let core = try core()
        try core.perform { t in
            var limit: UInt64 = 1_000_000
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_KITTY_IMAGE_STORAGE_LIMIT, &limit), "set")
        }
        // Image 7 of 1x2 RGB pixels, placed twice; image 8 has no placement.
        core.write(Array(("\u{1b}_Ga=t,f=24,s=1,v=2,i=7,q=2;AAAAAAAA\u{1b}\\\u{1b}_Ga=p,i=7,p=1,q=2\u{1b}\\"
            + "\u{1b}_Ga=p,i=7,p=2,q=2\u{1b}\\\u{1b}_Ga=t,f=24,s=1,v=1,i=8,q=2;AAAA\u{1b}\\").utf8))
        let images = try core.inspect().images
        #expect(images == InspectorSnapshot.Images(placed: 1, placements: 2, limit: 1_000_000))
    }

    @Test func readingTheStateChangesNothing() throws {
        let core = try core()
        core.write(Array("\u{1b}[?1003h\u{1b}[3;9r\u{1b}[5;5Hhalf \u{1b}[3".utf8))
        let first = try core.inspect()
        #expect(try core.inspect() == first)
        // The sequence that was half parsed ends as the program meant it.
        core.write(Array("1mred".utf8))
        #expect(try core.inspect().cursor.style.foreground == .palette(1))
        #expect(try core.inspect().margins == first.margins)
    }
}
