import CoreGraphics
import GhosttyVt
import Testing
@testable import YenVT

struct CursorColorTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen
    private let esc = "\u{1b}"
    private let red = RGB(255, 0, 0), blue = RGB(0, 0, 255), green = RGB(0, 255, 0)
    private let yellow = RGB(255, 255, 0)
    private let primary = "\u{1b}[38;2;255;0;0;48;2;0;0;255m"
    private let alternate = "\u{1b}[38;2;0;255;0;48;2;255;255;0m"
    private let relative = "cursor-color=cell-foreground\ncursor-text=cell-background"

    private func theme(_ input: String) throws -> PaneTheme {
        let file = ConfigurationFile("foreground=#c8dcf0\nbackground=#102030\n" + input, source: "cursor")
        try #require(file.errors.isEmpty)
        return file.colors.paneTheme
    }

    private func crop(_ image: Bitmap, _ f: InkFixture, _ column: Int) -> [RGB] {
        (0..<(f.w * f.h)).map { i in image.pixel(x: column * f.w + i % f.w, y: i / f.w) }
    }

    @Test func blockUsesTheInverseCellBeneathASelection() throws {
        let f = try #require(try InkFixture.cases().first)
        let font = try #require(FontSpec(face: f.data, size: CGFloat(f.points * f.scale)))
        let colors = try theme(relative + "\nselection-foreground=#00ff00\nselection-background=#ffff00")
        let output = primary + "\(esc)[7mX\(esc)[27mX" + alternate + "X\(esc)[0m\(esc)[H\(esc)[2 q"
        var config = PaneConfiguration(launch: Fixture.hexEcho(query: output), cols: 9, rows: 3,
                                       font: font, identity: Fixture.identity, theme: colors)
        config.initialCellPixels = (UInt32(f.w), UInt32(f.h))
        let pane = try Pane(configuration: config, sink: EventRecorder().sink)
        defer { #expect(pane.close() != nil) }
        try #require(waitUntil { pane.title == "ready" })
        _ = try pane.selectionGesture(.press, x: 0, y: 1, timeNs: 1)
        _ = try pane.selectionGesture(.drag, x: Double(f.w) - 0.5, y: 1, timeNs: 2)
        let text = try pane.selectionGesture(.release, x: Double(f.w) - 0.5, y: 1, timeNs: 3)
        try #require(text == "X")
        let target = try Screen(f.font)
        func check(_ visible: Bool) throws {
            let frame = try pane.capture()
            try #require(frame.cursor?.x == 0 && frame.cursor?.visible == visible)
            try #require(frame.lines[0].selection == 0...0)
            let images = [try pane.draw(frame), try target.readback(frame)]
            for image in images {
                let base = crop(image, f, 1)
                let selection = crop(image, f, 2)
                try #require(base.first == blue && selection.first == yellow)
                try #require(base.contains { $0.r > 0 && $0.b < 255 })
                try #require(selection.contains { $0.r < 255 && $0.g == 255 })
                let expected = visible ? base : selection
                #expect(crop(image, f, 0).elementsEqual(expected))
            }
        }
        try check(true)
        pane.writeOutput("\(esc)]12;#070809\(esc)\\")
        try pane.core.applyTheme(colors)
        let overridden = try pane.capture()
        for image in [try pane.draw(overridden), try target.readback(overridden)] {
            #expect(image.pixel(x: 0, y: 0) == RGB(7, 8, 9))
        }
        pane.writeOutput("\(esc)]112\(esc)\\")
        try check(true)
        pane.writeOutput("\(esc)[?25l")
        try check(false)
        pane.writeOutput("\(esc)[?25h")
        try check(true)
    }

    @Test func overrideSurvivesAReloadButResetForgetsTheOldDefault() throws {
        let first = try theme("cursor-color=#ff5100")
        let pane = try readyHexPane("\\e]12;#070809\\e\\\\", startup: StartupSettings(theme: first))
        defer { #expect(pane.close() != nil) }
        func fixedDefault() throws -> RGB? {
            try pane.core.perform { t in
                var value = GhosttyColorRgb()
                let result = ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_COLOR_CURSOR_DEFAULT, &value)
                guard try vtValue(result, "read default cursor") else { return nil }
                return RGB(value.r, value.g, value.b)
            }
        }
        try #require(try pane.capture().cursorColor == RGB(7, 8, 9))
        try #require(try fixedDefault() == RGB(255, 81, 0))
        try pane.core.applyTheme(theme(relative))
        #expect(try fixedDefault() == nil)
        #expect(try pane.capture().cursorColor == RGB(7, 8, 9))
        let query = "\(esc)]12;?\(esc)\\\(esc)[c"
        let end = "\(esc)[?62;22c"
        pane.writeOutput(query)
        try #require(try waitUntil { try pane.hexScreen().hasSuffix(hex(end)) })
        let firstReply = try pane.hexScreen()
        #expect(firstReply == hex("\(esc)]12;rgb:0707/0808/0909\(esc)\\" + end))
        pane.writeOutput("\(esc)]112\(esc)\\" + query)
        try #require(try waitUntil {
            let bytes = try pane.hexScreen()
            return bytes.count > firstReply.count && bytes.hasSuffix(hex(end))
        })
        #expect(try pane.capture().cursorColor == nil)
        #expect(try pane.hexScreen() == firstReply + hex("\(esc)]12;rgb:c8c8/dcdc/f0f0\(esc)\\" + end))
    }

    @Test func wideBlockUsesTheStyleAtTheActualCursorColumn() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try Screen(f.font)
        try screen.core.applyTheme(theme(relative))
        let pair = primary + "#" + alternate + "\u{FE0F}"
        screen.core.write(Array(("\(esc)[?2027h" + pair + "\(esc)[0m\(esc)[2 q").utf8))
        for x in [1, 0, 1] {
            screen.core.write(Array("\(esc)[1;\(x + 1)H".utf8))
            let frame = try screen.pipeline.capture()
            let cells = frame.lines[0].cells
            try #require(frame.cursor?.x == x && cells[0].wide == 1 && cells[1].wide == 2)
            try #require(cells[0].foreground == red && cells[1].foreground == green)
            let image = try screen.readback(frame)
            let fill = x == 0 ? red : green
            #expect(image.pixel(x: 0, y: 0) == fill)
            #expect(image.pixel(x: 2 * f.w - 1, y: 0) == fill)
            #expect(image.pixel(x: 2 * f.w, y: 0) == RGB(16, 32, 48))
        }
    }

    @Test func heldCursorRetainsTheColorsFromTheStartOfTheHold() throws {
        let f = try #require(try InkFixture.cases().first)
        let output = primary + "\(esc)[7mX\(esc)[27mX" + alternate + "X\(esc)[0m\(esc)[H\(esc)[2 q"
        let font = try #require(FontSpec(face: f.data, size: CGFloat(f.points * f.scale)))
        var config = PaneConfiguration(launch: Fixture.hexEcho(query: output), cols: 9, rows: 3,
                                       font: font, identity: Fixture.identity, renderHoldTimeout: 60, theme: try theme(""))
        config.initialCellPixels = (UInt32(f.w), UInt32(f.h))
        let pane = try Pane(configuration: config, sink: EventRecorder().sink)
        defer { #expect(pane.close() != nil) }
        try #require(waitUntil { pane.title == "ready" })
        let target = try Screen(f.font)
        let frame = try pane.capture()
        let before = try pane.draw(frame)
        let original = try target.readback(frame)
        try #require(crop(before, f, 0).first == RGB(200, 220, 240))
        let first = try theme(relative)
        let second = try theme("cursor-color=#ffff00\ncursor-text=#00ff00")
        try pane.core.applyTheme(first)
        pane.writeOutput("\(esc)[?2026h")
        try pane.core.applyTheme(second)
        func check(_ held: Bool, _ reference: Int) throws {
            let frame = try pane.capture()
            try #require(frame.held == held)
            let image = try pane.draw(frame)
            #expect(crop(image, f, 0).elementsEqual(crop(before, f, reference)))
            if !held {
                let released = try target.readback(frame)
                #expect(crop(released, f, 0).elementsEqual(crop(original, f, reference)))
            }
        }
        try check(true, 1)
        pane.writeOutput("\(esc)[?2026l")
        try check(false, 2)
        #expect(pane.renderHoldTimeouts == 0)
    }

    @Test func blockTextOverridesFaintAndAnExplicitUnderlineColor() throws {
        let f = try #require(try InkFixture.cases().first)
        let font = try #require(FontSpec(face: f.data, size: CGFloat(f.points * f.scale)))
        let colors = try theme("cursor-color=#0000ff\ncursor-text=#00ff00")
        let output = "\(esc)[2;4;58:2::255:0:0mX\(esc)[0;4;38;2;0;255;0;48;2;0;0;255mX\(esc)[0m\(esc)[H\(esc)[2 q"
        var config = PaneConfiguration(launch: Fixture.hexEcho(query: output), cols: 9, rows: 3,
                                       font: font, identity: Fixture.identity, theme: colors)
        config.initialCellPixels = (UInt32(f.w), UInt32(f.h))
        let pane = try Pane(configuration: config, sink: EventRecorder().sink)
        defer { #expect(pane.close() != nil) }
        try #require(waitUntil { pane.title == "ready" })
        let target = try Screen(f.font)
        let frame = try pane.capture()
        let images = [try pane.draw(frame), try target.readback(frame)]
        for (renderer, image) in zip(["CoreGraphics", "Metal"], images) {
            let reference = crop(image, f, 1)
            try #require(reference.first == blue)
            try #require(reference.contains(green))
            #expect(crop(image, f, 0).elementsEqual(reference), "\(renderer) block")
        }
    }

    @Test func textOnlyChangeRepaintsTheCursorRowWithoutShaping() throws {
        for f in try InkFixture.cases() {
            let screen = try Screen(f.font)
            try screen.core.applyTheme(theme("cursor-color=#00ff00\ncursor-text=#ffffff"))
            let reference = "\(esc)[38;2;255;0;0;48;2;0;255;0mX"
            screen.core.write(Array(("X" + reference + "\(esc)[0m\(esc)[H\(esc)[2 q").utf8))
            _ = try screen.pipeline.capture()
            var frame = try screen.pipeline.capture()
            try #require(frame.dirty == "clean" && frame.cursor?.x == 0)
            let original = try screen.readback(frame)
            let expected = crop(original, f, 1)
            try #require(expected.first == green && expected.contains { $0.r > 0 && $0.g < 255 })
            try #require(!crop(original, f, 0).elementsEqual(expected))
            frame.cursorColors.text = .rgb(RGBColor(red: 255, green: 0, blue: 0))
            let changed = try screen.readback(frame)
            #expect(crop(changed, f, 0).elementsEqual(expected))
            #expect(crop(changed, f, 1).elementsEqual(expected))
            #expect(screen.previous?.layout.rows == [0])
            #expect(screen.previous?.layout.shapedRows == 0)
            let full = try Screen(f.font).readback(frame)
            #expect(changed.rgba.elementsEqual(full.rgba))
            let idle = try screen.readback(frame)
            #expect(screen.previous?.layout.rows == [])
            #expect(idle.rgba.elementsEqual(changed.rgba))
        }
    }
}
