// The pointer at the app's interface. Expected results come from the pinned engine: Surface.zig
// mouseButtonCallback, scrollCallback, mousePressureCallback, cursorPosCallback and keyCallback;
// surface_mouse.zig keyToMouseShape; renderer/generic.zig for the scroll bar.
import CoreGraphics
import GhosttyVt
import Testing
@testable import YenVT

private let esc = "\u{1b}"
private let shift = UInt16(GHOSTTY_MODS_SHIFT)
private let alt = UInt16(GHOSTTY_MODS_ALT)

@MainActor
struct HostPointerTests {
    private func quiet(_ output: String = "", _ change: (inout InputSettings) -> Void = { _ in }) throws -> (HostFixture, Pane) {
        try HostFixture.quiet(output, settings: HostFixture.settings { change(&$0.input) })
    }

    private func rows(_ count: Int) -> String { (0..<count).map { "row \($0)" }.joined(separator: "\r\n") }

    /// Cells; 0.5 is the middle of the first one. The padding is 2 points.
    private func move(_ host: HostFixture, _ column: Double, _ row: Double, mods: UInt16 = 0) throws {
        let grid = try #require(host.pane.pane).geometry
        host.pane.movePointer(to: CGPoint(x: 2 + column * Double(grid.cellWidth) / 2,
                                          y: 2 + row * Double(grid.cellHeight) / 2), mods: mods)
    }

    private func click(_ host: HostFixture, _ column: Double, _ row: Double, times: Int = 1) throws {
        try move(host, column, row)
        for _ in 0..<times {
            #expect(!host.pane.press(.left, down: true, mods: 0))
            #expect(!host.pane.press(.left, down: false, mods: 0))
        }
    }

    private func first(_ pane: Pane) throws -> String { try pane.capture().text[0] }

    // MARK: Buttons

    @Test func aProgramGetsTheButtonsAndTheCellUnderThePointer() async throws {
        let host = try await HostFixture.typing(modes: #"\033[?1000h\033[?1006h"#)
        defer { host.pane.close() }
        #expect(host.pane.mouseCaptured)
        try move(host, 2.5, 1.5)
        for button in [HostButton.left, .right, .middle] {
            #expect(host.pane.press(button, down: true, mods: 0))
            #expect(host.pane.press(button, down: false, mods: 0))
        }
        #expect(host.recorder.actions.isEmpty)
        #expect(try await host.received().filter { !$0.isNewline }
            == "^[[<0;3;2M^[[<0;3;2m^[[<2;3;2M^[[<2;3;2m^[[<1;3;2M^[[<1;3;2m")
    }

    /// The padding is 2 points and the scale is 2.
    @Test func aProgramThatAsksForPixelsGetsThem() async throws {
        let host = try await HostFixture.typing(modes: #"\033[?1002h\033[?1016h"#)
        defer { host.pane.close() }
        host.pane.movePointer(to: CGPoint(x: 12.5, y: 7.5), mods: 0)
        #expect(host.pane.press(.left, down: true, mods: 0))
        #expect(try await host.received().filter { !$0.isNewline } == "^[[<0;21;11M")
    }

    /// Surface.zig mouseSelection: a cell counts from 60% of its width, here 25.6 of the pixels 16 to 32.
    @Test func aDragTakesACellFromThePointThatTheEngineTakesIt() throws {
        let (host, pane) = try quiet("abcde")
        defer { host.pane.close() }
        try #require(pane.geometry.cellWidth == 16)
        host.pane.movePointer(to: CGPoint(x: 2.25, y: 4), mods: 0)
        #expect(!host.pane.press(.left, down: true, mods: 0))
        for (x, text) in [(14.5, "a"), (15, "ab")] {
            host.pane.movePointer(to: CGPoint(x: x, y: 4), mods: 0)
            #expect(try pane.selectionText() == text)
        }
    }

    @Test func thePaneSaysThatTheProgramTracksTheMouse() throws {
        let (host, pane) = try quiet { $0.reportsMouse = false }
        defer { host.pane.close() }
        #expect(!host.pane.mouseCaptured)
        pane.writeOutput("\(esc)[?1002h")
        #expect(host.pane.mouseCaptured)
        pane.writeOutput("\(esc)[?1003h\(esc)[?1003l")
        #expect(!host.pane.mouseCaptured)
    }

    @Test func theMiddleButtonPastesFromItsClipboard() throws {
        let cases: [(InputSettings.MiddleClick?, [HostAction])] = [
            (nil, [.paste(.selection)]), (.clipboard, [.paste(.standard)]), (.ignore, []),
        ]
        for (setting, actions) in cases {
            let (host, _) = try quiet { if let setting { $0.middleClick = setting } }
            defer { host.pane.close() }
            #expect(!host.pane.press(.middle, down: true, mods: 0))
            #expect(!host.pane.press(.middle, down: false, mods: 0))
            #expect(host.recorder.actions == actions)
        }
    }

    /// Surface.zig mouseButtonCallback copies when the left button goes up, and not at each step of a drag.
    @Test func aFinishedSelectionIsCopied() throws {
        let cases: [(InputSettings.CopyOnSelect, Set<HostClipboard>)] = [
            (.none, []), (.primary, [.selection]), (.clipboard, [.standard]), (.both, [.standard, .selection]),
        ]
        for (setting, clipboards) in cases { try copiesAFinishedSelection(setting, clipboards) }
    }

    private func copiesAFinishedSelection(_ setting: InputSettings.CopyOnSelect, _ clipboards: Set<HostClipboard>) throws {
        let (host, _) = try quiet("alpha bravo") { $0.copyOnSelect = setting }
        defer { host.pane.close() }
        func copied() -> [HostClipboard: String] {
            defer { host.recorder.actions = [] }
            return Dictionary(uniqueKeysWithValues: host.recorder.actions.compactMap {
                if case .copy(let contents, let place) = $0 { (place, String(decoding: contents[0].data, as: UTF8.self)) } else { nil }
            })
        }
        func expected(_ text: String) -> [HostClipboard: String] { Dictionary(uniqueKeysWithValues: clipboards.map { ($0, text) }) }
        try click(host, 1.5, 0.5)
        #expect(copied().isEmpty)
        try move(host, 0.2, 0.5)
        #expect(!host.pane.press(.left, down: true, mods: 0))
        try move(host, 4.8, 0.5)
        #expect(copied().isEmpty)
        #expect(!host.pane.press(.left, down: false, mods: 0))
        #expect(copied() == expected("alpha"))
        try click(host, 7.5, 0.5, times: 2)
        #expect(copied() == expected("bravo"))
    }

    @Test func theRightButtonLeavesTheMenuToTheAppUnlessSetOtherwise() throws {
        func press(_ setting: InputSettings.RightClick?, selected: Bool) throws -> (used: Bool, left: String?, actions: [String]) {
            let (host, pane) = try quiet("alpha bravo") {
                if let setting { $0.rightClick = setting }
                $0.copyOnSelect = .none
            }
            defer { host.pane.close() }
            if selected { try click(host, 7.5, 0.5, times: 2) }
            let used = host.pane.press(.right, down: true, mods: 0)
            return (used, try pane.selectionText(), host.recorder.actions.map {
                switch $0 {
                case .copy(let contents, .standard): "copy " + String(decoding: contents[0].data, as: UTF8.self)
                case .paste(.standard): "paste"
                default: "other"
                }
            })
        }
        #expect(try press(nil, selected: true) == (false, "bravo", []))
        #expect(try press(.ignore, selected: true) == (true, "bravo", []))
        #expect(try press(.copy, selected: true) == (true, nil, ["copy bravo"]))
        #expect(try press(.copy, selected: false) == (true, nil, []))
        #expect(try press(.paste, selected: true) == (true, nil, ["paste"]))
        #expect(try press(.copyOrPaste, selected: true) == (true, nil, ["copy bravo"]))
        #expect(try press(.copyOrPaste, selected: false) == (true, nil, ["paste"]))
    }

    @Test func aForcePressSelectsTheWordAndEndsTheDrag() throws {
        let (host, pane) = try quiet("alpha bravo")
        defer { host.pane.close() }
        try move(host, 1.5, 0.5)
        host.pane.setPressure(stage: 2)
        #expect(try pane.selectionText() == nil)
        host.pane.setPressure(stage: 0)
        _ = host.pane.press(.left, down: true, mods: 0)
        host.pane.setPressure(stage: 1)
        #expect(try pane.selectionText() == nil)
        host.pane.setPressure(stage: 2)
        #expect(try pane.selectionText() == "alpha")
        try move(host, 9.5, 0.5)
        #expect(try pane.selectionText() == "alpha")
    }

    // MARK: Scroll

    @Test func theWheelMovesTheHistory() throws {
        let (host, pane) = try quiet(rows(200))
        defer { host.pane.close() }
        let cell = Double(pane.geometry.cellHeight)
        try pane.scroll(toRow: 100)
        // A slow tick of 0.1 counts as one, and one is 3 rows.
        host.pane.scroll(x: 0, y: 0.1, precise: false, momentum: 0)
        #expect(try first(pane) == "row 97")
        host.pane.scroll(x: 0, y: -2, precise: false, momentum: 0)
        #expect(try first(pane) == "row 103")
        host.pane.scroll(x: 0, y: cell / 2, precise: true, momentum: 0)
        #expect(try first(pane) == "row 103")
        host.pane.scroll(x: 0, y: cell / 2, precise: true, momentum: 0)
        #expect(try first(pane) == "row 102")
        // The rest after whole rows is dropped.
        host.pane.scroll(x: 0, y: cell * 1.75, precise: true, momentum: 0)
        host.pane.scroll(x: 0, y: cell / 2, precise: true, momentum: 0)
        #expect(try first(pane) == "row 101")
    }

    /// A script gives the pointer and the wheel any number (Ghostty.Input.swift MouseScrollEvent).
    @Test(arguments: [1e300, -1e300, .infinity, -.infinity, .nan])
    func anAbsurdDistanceOrPositionDoesNotEndTheApp(_ value: Double) throws {
        for modes in ["", "\(esc)[?1003h\(esc)[?1006h", "\(esc)[?1003h\(esc)[?1016h", "\(esc)[?1049h"] {
            let (host, pane) = try quiet(rows(200) + modes)
            defer { host.pane.close() }
            for precise in [true, false] { host.pane.scroll(x: value, y: value, precise: precise, momentum: 0) }
            try move(host, 1.5, 1.5)
            _ = host.pane.press(.left, down: true, mods: 0)
            host.pane.movePointer(to: CGPoint(x: value, y: value), mods: 0)
            _ = host.pane.press(.left, down: false, mods: 0)
            _ = host.pane.wordAtPointer
            guard modes.isEmpty else { continue }
            // The next event is not lost in what the absurd one left.
            try pane.scroll(toRow: 100)
            host.pane.scroll(x: 0, y: Double(pane.geometry.cellHeight), precise: true, momentum: 0)
            #expect(try first(pane) == "row 99")
        }
    }

    @Test func theWheelFollowsItsMultipliers() throws {
        let (host, pane) = try quiet(rows(200)) { $0.scrollMultiplier = .init(precise: 2, discrete: 5) }
        defer { host.pane.close() }
        try pane.scroll(toRow: 100)
        host.pane.scroll(x: 0, y: 1, precise: false, momentum: 0)
        #expect(try first(pane) == "row 95")
        host.pane.scroll(x: 0, y: Double(pane.geometry.cellHeight), precise: true, momentum: 0)
        #expect(try first(pane) == "row 93")
    }

    @Test func aProgramThatTracksTheMouseGetsTheWheel() async throws {
        let host = try await HostFixture.typing(modes: #"\033[?1000h\033[?1006h"#)
        defer { host.pane.close() }
        let grid = try #require(host.pane.pane).geometry
        try move(host, 0.5, 0.5)
        host.pane.scroll(x: 0, y: Double(grid.cellHeight) * 2, precise: true, momentum: 0)
        host.pane.scroll(x: 0, y: -Double(grid.cellHeight), precise: true, momentum: 0)
        host.pane.scroll(x: Double(grid.cellWidth), y: 0, precise: true, momentum: 0)
        host.pane.scroll(x: -1.2, y: 0, precise: false, momentum: 0)
        #expect(try await host.received().filter { !$0.isNewline }
            == "^[[<64;1;1M^[[<64;1;1M^[[<65;1;1M^[[<66;1;1M^[[<67;1;1M")
    }

    @Test func theWheelMovesTheCursorOfAFullScreenProgram() async throws {
        for (modes, keys) in [(#"\033[?1049h"#, "^[[A^[[A^[[A^[[B^[[B^[[B"), (#"\033[?1049h\033[?1h"#, "^[OA^[OA^[OA^[OB^[OB^[OB"),
                              (#"\033[?1049h\033[?1000h\033[?1002h\033[?1002l"#, "^[[A^[[A^[[A^[[B^[[B^[[B"),
                              (#"\033[?1049h\033[?1007l"#, "")] {
            let host = try await HostFixture.typing(modes: modes)
            defer { host.pane.close() }
            host.pane.scroll(x: 0, y: 1, precise: false, momentum: 0)
            host.pane.scroll(x: 0, y: -1, precise: false, momentum: 0)
            #expect(try await host.received() == keys, "\(modes)")
        }
    }

    // MARK: Events

    @Test func theScrollBarIsReportedWhenItChanges() async throws {
        let (host, pane) = try quiet(rows(200))
        defer { host.pane.close() }
        let shown = UInt64(pane.geometry.rows)
        func bars() -> [HostEvent] { host.recorder.events.filter { if case .scrollbar = $0 { true } else { false } } }
        _ = try pane.capture()
        #expect(await host.until { bars() == [.scrollbar(total: 200, offset: 200 - shown, visible: shown)] })
        _ = try pane.capture()
        try pane.scrollToTop()
        _ = try pane.capture()
        #expect(await host.until { bars().count == 2 })
        #expect(bars().last == .scrollbar(total: 200, offset: 0, visible: shown))
    }

    @Test func theSelectionIsReportedOnlyWhenItChanges() async throws {
        let (host, pane) = try quiet("alpha bravo")
        defer { host.pane.close() }
        func changes() -> Int { host.recorder.events.filter { $0 == .selectionChanged }.count }
        #expect(host.pane.perform(action: "select_all"))
        #expect(host.pane.perform(action: "select_all"))
        try pane.clearSelection()
        try pane.clearSelection()
        pane.writeOutput("\u{7}")
        #expect(await host.until { host.recorder.events.contains(.bell) })
        #expect(changes() == 2)
    }

    @Test func theProgramChoosesThePointerShape() async throws {
        let (host, pane) = try quiet()
        defer { host.pane.close() }
        _ = try pane.capture()
        pane.writeOutput("\(esc)]22;pointer\(esc)\\")
        _ = try pane.capture()
        _ = try pane.capture()
        pane.writeOutput("\(esc)]22;ns-resize\(esc)\\\u{7}")
        _ = try pane.capture()
        #expect(await host.until { shapes(host).count == 2 })
        #expect(shapes(host) == ["pointer", "ns-resize"])
    }

    private func shapes(_ host: HostFixture) -> [String] {
        host.recorder.events.compactMap { if case .mouseShape(let name) = $0 { name } else { nil } }
    }

    @Test func modifierKeysShowWhatADragWillDo() throws {
        let (host, pane) = try quiet("\(esc)]22;pointer\(esc)\\")
        defer { host.pane.close() }
        func shape(_ code: UInt32, _ mods: UInt16, _ action: KeyInput.Action = .press) -> [String] {
            host.recorder.events = []
            _ = host.pane.send(HostKey(keyCode: code, action: action, mods: mods))
            return shapes(host)
        }
        // Option selects a rectangle, and Shift selects text.
        #expect(shape(0x3A, alt) == ["crosshair"])
        #expect(shape(0x3A, 0, .release) == ["pointer"])
        #expect(shape(0x38, shift) == ["text"])
        #expect(shape(0x00, shift) == [])
        pane.writeOutput("\(esc)[?1000h")
        #expect(shape(0x3A, alt) == ["pointer"])
        #expect(shape(0x38, shift | alt) == ["crosshair"])
        #expect(shape(0x38, shift) == ["text"])
    }

    @Test func typingHidesThePointerWhenSet() throws {
        for hides in [true, false] {
            let (host, _) = try quiet { $0.hidesPointerWhileTyping = hides }
            defer { host.pane.close() }
            func visibility() -> [HostEvent] {
                defer { host.recorder.events = [] }
                return host.recorder.events.filter { if case .mouseVisible = $0 { true } else { false } }
            }
            _ = host.pane.send(HostKey(keyCode: 0x38, action: .press, mods: shift))
            _ = host.pane.send(.letter("a", 0, .release))
            #expect(visibility() == [])
            _ = host.pane.send(.letter("a"))
            _ = host.pane.send(.letter("b"))
            #expect(visibility() == (hides ? [.mouseVisible(false)] : []))
            let shows: [() throws -> Void] = [
                { try move(host, 1, 1) }, { _ = host.pane.press(.left, down: true, mods: 0) },
                { host.pane.scroll(x: 0, y: 0, precise: true, momentum: 0) }, { host.pane.setFocused(false) },
            ]
            try move(host, 0, 0)
            #expect(visibility() == (hides ? [.mouseVisible(true)] : []))
            for show in shows {
                _ = host.pane.send(.letter("a"))
                try show()
                #expect(visibility() == (hides ? [.mouseVisible(false), .mouseVisible(true)] : []))
            }
        }
    }
}
