// Keys at the pane's app interface. Expected results come from the pinned engine:
// Surface.zig keyCallback, maybeHandleBinding, endKeySequence, keyEventIsBinding, and App.zig performAllAction.
import CoreGraphics
import GhosttyVt
import Metal
import Testing
@testable import YenVT

private let ctrl = UInt16(GHOSTTY_MODS_CTRL)
private let command = UInt16(GHOSTTY_MODS_SUPER)

@MainActor
extension HostFixture {
    static func bindings(_ lines: String) throws -> HostSettings {
        let bindings = ConfigurationBindings(ConfigurationFile(lines, source: "test"))
        #expect(bindings.diagnostics.isEmpty)
        return try settings { $0.bindings = bindings }
    }

    /// A program that shows each byte it reads.
    static func typing(_ lines: String = "", modes: String = "", performs: Bool = true) async throws -> HostFixture {
        let host = try HostFixture("stty raw -echo; printf '\(modes)READY'; exec cat -v", settings: bindings(lines))
        host.recorder.performs = performs
        host.pane.start()
        try #require(await host.until { host.pane.text(visibleOnly: false).contains("READY") })
        return host
    }

    /// What the program read, in the notation of `cat -v`.
    func received() async throws -> String {
        pane.send(text: "!")
        func shown() -> Substring { pane.text(visibleOnly: false).split(separator: "READY").last ?? "" }
        try #require(await until { shown().contains("!") })
        return String(shown().prefix { $0 != "!" })
    }
}

extension HostKey {
    static func letter(_ letter: Character, _ mods: UInt16 = 0, _ action: KeyInput.Action = .press) -> HostKey {
        let codes: [Character: UInt32] = ["a": 0x00, "b": 0x0B, "n": 0x2D, "t": 0x11, "x": 0x07]
        return HostKey(keyCode: codes[letter]!, action: action, mods: mods, text: mods == 0 ? String(letter) : "",
                       unshifted: letter.unicodeScalars.first!.value)
    }

    static let escape = HostKey(keyCode: 0x35, action: .press, unshifted: 0x1b)
}

private extension HostRecorder {
    var sequence: [HostEvent] {
        events.filter { if case .keySequence = $0 { true } else { false } }
    }

    var tables: [HostKeyTable] {
        events.compactMap { if case .keyTable(let table) = $0 { table } else { nil } }
    }
}

@MainActor
struct HostKeyTests {
    @Test func aBoundKeyRunsItsActionAndTheProgramGetsNeitherItsPressNorItsRelease() async throws {
        let host = try await HostFixture.typing("keybind=ctrl+a=new_tab", modes: "\\033[>11u")
        defer { host.pane.close() }
        #expect(host.pane.send(.letter("a", ctrl)))
        #expect(host.pane.send(.letter("a", ctrl, .release)))
        #expect(host.recorder.actions == [.newTab])
        #expect(try await host.received() == "")
    }

    @Test func theDefaultBindingsWork() throws {
        let host = try HostFixture("sleep 60")
        defer { host.pane.close() }
        #expect(host.pane.send(.letter("t", command)))
        #expect(host.recorder.actions == [.newTab])
    }

    @Test func anUnconsumedBindingAlsoSendsItsKey() async throws {
        let host = try await HostFixture.typing("keybind=unconsumed:ctrl+a=new_tab")
        defer { host.pane.close() }
        #expect(host.pane.send(.letter("a", ctrl)))
        #expect(host.recorder.actions == [.newTab])
        #expect(try await host.received() == "^A")
    }

    @Test func onlyAPerformableBindingGivesItsKeyBackWhenNothingHappened() async throws {
        let host = try await HostFixture.typing("keybind=performable:ctrl+a=new_tab\nkeybind=ctrl+b=new_tab", performs: false)
        defer { host.pane.close() }
        #expect(host.pane.send(.letter("a", ctrl)))
        #expect(host.pane.send(.letter("b", ctrl)))
        #expect(host.recorder.actions == [.newTab, .newTab])
        #expect(try await host.received() == "^A")
    }

    @Test func anIgnoredKeyIsNeitherSentNorUsed() async throws {
        let host = try await HostFixture.typing("keybind=ctrl+a=ignore")
        defer { host.pane.close() }
        #expect(!host.pane.send(.letter("a", ctrl)))
        #expect(try await host.received() == "")
    }

    // MARK: Sequences

    @Test func aFinishedSequenceKeepsItsLeadersFromTheProgram() async throws {
        let host = try await HostFixture.typing("keybind=ctrl+a>n=new_tab")
        defer { host.pane.close() }
        #expect(host.pane.send(.letter("a", ctrl)))
        #expect(host.recorder.sequence == [.keySequence(.unicode(0x61, mods: ctrl))])
        #expect(host.pane.send(.letter("n")))
        #expect(host.recorder.actions == [.newTab])
        #expect(host.recorder.sequence.last == .keySequence(nil))
        #expect(try await host.received() == "")
    }

    @Test func aFinishedSequenceAlsoConsumesTheLeaderRelease() async throws {
        let host = try await HostFixture.typing("keybind=ctrl+a>n=new_tab", modes: "\\033[>11u")
        defer { host.pane.close() }
        #expect(host.pane.send(.letter("a", ctrl)))
        #expect(host.pane.send(.letter("a", ctrl, .release)))
        #expect(host.pane.send(.letter("n")))
        #expect(host.recorder.actions == [.newTab])
        #expect(try await host.received() == "")
    }

    @Test func aLeaderReleasedAfterTheSequenceStaysConsumed() async throws {
        let host = try await HostFixture.typing("keybind=ctrl+a>n=new_tab", modes: "\\033[>11u")
        defer { host.pane.close() }
        #expect(host.pane.send(.letter("a", ctrl)))
        #expect(host.pane.send(.letter("n")))
        #expect(host.pane.send(.letter("a", 0, .release)))
        #expect(host.recorder.actions == [.newTab])
        #expect(try await host.received() == "")
    }

    @Test func aBrokenSequenceReplaysTheLeaderReleaseAfterItsPress() async throws {
        let host = try await HostFixture.typing("keybind=ctrl+a>n=new_tab", modes: "\\033[>11u")
        defer { host.pane.close() }
        for key in [HostKey.letter("a", ctrl), .letter("a", ctrl, .release), .letter("x")] {
            #expect(host.pane.send(key))
        }
        #expect(try await host.received() == "^[[97;5u^[[97;5:3u^[[120u")
    }

    @Test func losingFocusReleasesAReplayedLeaderStillHeld() async throws {
        let host = try await HostFixture.typing("keybind=ctrl+a>n=new_tab", modes: "\\033[>11u\\033[?1004h")
        defer { host.pane.close() }
        #expect(host.pane.send(.letter("a", ctrl)))
        #expect(host.pane.send(.letter("x")))
        host.pane.setFocused(false)
        #expect(try await host.received() == "^[[97;5u^[[120u^[[97;1:3u^[[120;1:3u^[[O")
    }

    @Test func aBrokenSequenceSendsItsLeadersThenTheKey() async throws {
        let host = try await HostFixture.typing("keybind=ctrl+a>ctrl+b>n=new_tab")
        defer { host.pane.close() }
        for key in [HostKey.letter("a", ctrl), .letter("b", ctrl), .letter("x")] { #expect(host.pane.send(key)) }
        #expect(host.recorder.actions.isEmpty)
        #expect(host.recorder.sequence.last == .keySequence(nil))
        #expect(try await host.received() == "^A^Bx")
    }

    @Test func anUnavailableSequenceSendsItsLeadersThenTheKey() async throws {
        let host = try await HostFixture.typing("keybind=performable:ctrl+a>n=new_tab", performs: false)
        defer { host.pane.close() }
        for key in [HostKey.letter("a", ctrl), .letter("n")] { #expect(host.pane.send(key)) }
        #expect(try await host.received() == "^An")
    }

    @Test func endKeySequenceSendsTheLeadersAndNotItsOwnKey() async throws {
        let host = try await HostFixture.typing("keybind=ctrl+a>escape=end_key_sequence")
        defer { host.pane.close() }
        for key in [HostKey.letter("a", ctrl), .escape] { #expect(host.pane.send(key)) }
        #expect(try await host.received() == "^A")
    }

    @Test func aReloadDropsAPendingSequence() async throws {
        let host = try await HostFixture.typing("keybind=ctrl+a>n=new_tab")
        defer { host.pane.close() }
        #expect(host.pane.send(.letter("a", ctrl)))
        host.pane.applyInput(try HostFixture.bindings("keybind=ctrl+b=new_window").dark)
        #expect(host.recorder.sequence.last == .keySequence(nil))
        #expect(host.pane.send(.letter("n")))
        #expect(host.pane.send(.letter("b", ctrl)))
        #expect(host.recorder.actions == [.newWindow])
        #expect(try await host.received() == "n")
    }

    // MARK: Tables

    /// Surface.zig updateConfig ends every table and tells the app, but only when there is one.
    @Test func aReloadEndsTheKeyTablesAndTellsTheApp() async throws {
        let host = try await HostFixture.typing("keybind=ctrl+a=activate_key_table:nav\nkeybind=nav/n=new_tab")
        defer { host.pane.close() }
        let tables = try HostFixture.bindings("keybind=ctrl+a=activate_key_table:nav\nkeybind=nav/n=new_tab").dark
        host.pane.applyInput(tables)
        #expect(host.recorder.tables == [])
        #expect(host.pane.send(.letter("a", ctrl)))
        host.pane.applyInput(tables)
        #expect(host.recorder.tables == [.activate("nav"), .deactivateAll])
        #expect(host.pane.send(.letter("n")))
        #expect(try await host.received() == "n")
    }

    @Test func aKeyTableAppliesUntilItIsLeft() async throws {
        let host = try await HostFixture.typing("""
        keybind=ctrl+a=activate_key_table:nav
        keybind=nav/n=new_tab
        keybind=nav/escape=deactivate_key_table
        """)
        defer { host.pane.close() }
        for key in [HostKey.letter("a", ctrl), .letter("n"), .escape, .letter("n")] { #expect(host.pane.send(key)) }
        #expect(host.recorder.actions == [.newTab])
        #expect(host.recorder.tables == [.activate("nav"), .deactivate])
        #expect(try await host.received() == "n")
    }

    @Test func aOneShotTableIsLeftBeforeItsActionRuns() async throws {
        let host = try await HostFixture.typing("""
        keybind=ctrl+a=activate_key_table_once:nav
        keybind=ctrl+b=deactivate_all_key_tables
        keybind=nav/n=activate_key_table:more
        keybind=more/x=new_tab
        """)
        defer { host.pane.close() }
        for key in [HostKey.letter("a", ctrl), .letter("n"), .letter("x"), .letter("b", ctrl)] {
            #expect(host.pane.send(key))
        }
        #expect(host.recorder.actions == [.newTab])
        #expect(host.recorder.tables == [.activate("nav"), .deactivate, .activate("more"), .deactivateAll])
    }

    @Test func anActionThatFindsNoTableToChangeIsNotPerformed() async throws {
        let host = try await HostFixture.typing("""
        keybind=performable:ctrl+a=deactivate_key_table
        keybind=performable:ctrl+b=activate_key_table:missing
        keybind=performable:ctrl+n=deactivate_all_key_tables
        """)
        defer { host.pane.close() }
        for letter in "abn" { #expect(host.pane.send(.letter(letter, ctrl))) }
        #expect(host.recorder.tables.isEmpty)
        #expect(try await host.received() == "^A^B^N")
    }

    @Test func anActionThatChangesTheTablesFromTheAppKeepsTheChange() async throws {
        final class App: HostPaneDelegate {
            weak var pane: HostPane?
            var actions: [HostAction] = []
            func paneSent(_ event: HostEvent) {}
            func paneAsks(_ question: HostQuestion) {}
            func paneReads(_ clipboard: HostClipboard, mimes: [String], list: Bool) -> (contents: [ClipboardContent], available: [String]) { ([], []) }
            func panePerform(_ action: HostAction) -> Bool {
                actions.append(action)
                return action == .newTab ? pane?.perform(action: "activate_key_table:nav") == true : true
            }
        }
        let host = try await HostFixture.typing("keybind=ctrl+a=new_tab\nkeybind=nav/n=new_window")
        defer { host.pane.close() }
        let app = App()
        app.pane = host.pane
        host.pane.delegate = app
        #expect(host.pane.send(.letter("a", ctrl)))
        #expect(host.pane.send(.letter("n")))
        #expect(app.actions == [.newTab, .newWindow])
    }

    // MARK: Every pane

    @Test func anAllBindingRunsAppWorkOnceAndPaneWorkInEveryPane() async throws {
        let host = try await HostFixture.typing("keybind=all:ctrl+a=reset\nkeybind=global:unconsumed:ctrl+b=quit",
                                                performs: false)
        defer { host.pane.close() }
        #expect(host.pane.send(.letter("a", ctrl)))
        #expect(host.pane.send(.letter("b", ctrl)))
        #expect(host.recorder.actions == [.everyPane("reset"), .quit])
        #expect(try await host.received() == "")
    }

    // MARK: Work for the app

    /// Surface.zig performBindingAction; the app answers for its own work.
    @Test func eachWindowActionReachesTheAppAndReturnsItsAnswer() throws {
        let host = try HostFixture("sleep 60")
        defer { host.pane.close() }
        _ = host.pane.resize(to: CGSize(width: 400, height: 200), scale: 2)
        let wanted: [(String, HostAction)] = [
            ("new_tab", .newTab), ("close_tab", .closeTab(.this)), ("close_tab:other", .closeTab(.other)),
            ("close_tab:right", .closeTab(.right)), ("close_window", .closeWindow),
            ("previous_tab", .selectTab(.previous)), ("next_tab", .selectTab(.next)), ("last_tab", .selectTab(.last)),
            ("goto_tab:1_2", .selectTab(.number(12))), ("move_tab:-1", .moveTab(-1)),
            ("move_tab_to_new_window", .moveTabToNewWindow), ("new_split:left", .newSplit(.left)),
            ("new_split", .newSplit(.right)), ("goto_split:previous", .focusSplit(.previous)),
            ("goto_split:next", .focusSplit(.next)), ("goto_split:top", .focusSplit(.toward(.up))),
            ("goto_split:bottom", .focusSplit(.toward(.down))), ("goto_split:left", .focusSplit(.toward(.left))),
            ("goto_window:next", .focusWindow(next: true)), ("goto_window:previous", .focusWindow(next: false)),
            ("resize_split:up,10", .resizeSplit(.up, 10)), ("equalize_splits", .equalizeSplits),
            ("toggle_split_zoom", .toggleSplitZoom), ("toggle_fullscreen", .toggleFullscreen),
            ("toggle_maximize", .toggleMaximize), ("toggle_window_float_on_top", .toggleFloating),
            ("reset_window_size", .resetWindowSize), ("toggle_command_palette", .toggleCommandPalette),
            ("toggle_background_opacity", .toggleBackgroundOpacity), ("toggle_secure_input", .toggleSecureInput),
            ("prompt_surface_title", .promptPaneTitle), ("prompt_window_title", .promptPaneTitle),
            ("prompt_tab_title", .promptTabTitle), ("set_surface_title:a:b", .setPaneTitle("a:b")),
            ("set_tab_title:", .setTabTitle("")), ("copy_title_to_clipboard", .copyTitle),
            ("inspector:toggle", .inspector(.toggle)), ("inspector:hide", .inspector(.hide)),
            ("undo", .undo), ("redo", .redo),
        ]
        for performs in [true, false] {
            host.recorder.performs = performs
            for (name, action) in wanted {
                host.recorder.actions = []
                #expect(host.pane.perform(action: name) == performs, "\(name)")
                #expect(host.recorder.actions == [action], "\(name)")
            }
        }
        // A number past the range of the app's own arithmetic stops at its end.
        for (name, action) in [("move_tab:-9223372036854775808", HostAction.moveTab(Int(Int32.min))),
                               ("move_tab:9223372036854775807", .moveTab(Int(Int32.max)))] {
            _ = host.pane.perform(action: name)
            #expect(host.recorder.actions.last == action, "\(name)")
        }
        _ = host.pane.resize(to: CGSize(width: 200, height: 400), scale: 2)
        _ = host.pane.perform(action: "new_split:auto")
        #expect(host.recorder.actions.last == .newSplit(.down))
    }

    /// The engine reports these as done whatever the app answers.
    @Test func appAndCloseActionsAlwaysCountAsPerformed() throws {
        let host = try HostFixture("sleep 60")
        defer { host.pane.close() }
        host.recorder.performs = false
        let wanted: [(String, HostAction)] = [
            ("new_window", .newWindow), ("close_surface", .closePane), ("close_all_windows", .closeAllWindows),
            ("toggle_quick_terminal", .toggleQuickTerminal), ("toggle_visibility", .toggleVisibility),
            ("check_for_updates", .checkForUpdates), ("reload_config", .reloadConfig), ("open_config", .openConfig),
            ("set_window_theme:dark", .setWindowTheme(.dark)), ("quit", .quit),
        ]
        for (name, action) in wanted {
            #expect(host.pane.perform(action: name), "\(name)")
            #expect(host.recorder.actions.last == action, "\(name)")
        }
        #expect(host.pane.perform(action: "ignore"))
    }

    /// The macOS app has no case for these (Ghostty.App.swift action switch).
    @Test func actionsOfOtherSystemsAndBadActionsDoNothing() throws {
        let host = try HostFixture("sleep 60")
        defer { host.pane.close() }
        for name in ["toggle_tab_overview", "set_window_title:x", "show_on_screen_keyboard", "toggle_window_decorations",
                     "", "nonsense", "new_tab:1", "goto_tab", "goto_tab:x", "resize_split:up"] {
            #expect(!host.pane.perform(action: name), "\(name)")
        }
        #expect(host.recorder.actions.isEmpty)
    }

    // MARK: Lookup

    @Test func aLookupAnswersTheFlagsAndRunsNothing() throws {
        let settings = try HostFixture.bindings("""
        keybind=ctrl+a>n=new_tab
        keybind=performable:unconsumed:ctrl+b=new_tab
        keybind=global:ctrl+n=new_tab
        """)
        let host = try HostFixture("sleep 60", settings: settings)
        defer { host.pane.close() }
        func flags(_ key: HostKey) -> HostBinding? { host.pane.binding(for: key) }
        #expect(flags(.letter("a", ctrl)) == HostBinding(consumed: true, all: false, global: false, performable: false))
        #expect(flags(.letter("b", ctrl)) == HostBinding(consumed: false, all: false, global: false, performable: true))
        #expect(flags(.letter("n", ctrl)) == HostBinding(consumed: true, all: false, global: true, performable: false))
        #expect(flags(.letter("n")) == nil)
        #expect(flags(.letter("a", ctrl, .release)) == nil)
        #expect(host.recorder.actions.isEmpty)
        #expect(host.recorder.sequence.isEmpty)
    }

    @Test func aRemappedModifierIsUsedForTheBindingAndForTheProgram() async throws {
        let host = try await HostFixture.typing("key-remap=ctrl=super\nkey-remap=super=ctrl\nkeybind=super+a=new_tab")
        defer { host.pane.close() }
        #expect(host.pane.send(.letter("a", ctrl)))
        #expect(host.recorder.actions == [.newTab])
        #expect(host.pane.send(.letter("n", command)))
        #expect(try await host.received() == "^N")
    }

    @Test func optionAsAltTakesOptionFromTheLayoutOnItsSideOnly() throws {
        let host = try HostFixture("sleep 60", settings: HostFixture.settings { $0.optionAsAlt = .left })
        defer { host.pane.close() }
        let option = UInt16(GHOSTTY_MODS_ALT), right = UInt16(GHOSTTY_MODS_ALT_SIDE), shift = UInt16(GHOSTTY_MODS_SHIFT)
        #expect(host.pane.translationMods(option | shift) == shift)
        #expect(host.pane.translationMods(option | right | shift) == option | right | shift)
    }

    // MARK: Other keys

    /// Surface.zig keyCallback: a program can lock the keyboard (mode 2) when the setting allows it. Bindings still run.
    @Test func aProgramLocksTheKeyboardOnlyWhenAllowed() async throws {
        for allowed in [false, true] {
            let host = try await HostFixture.typing("keybind=ctrl+a=new_tab", modes: #"\033[2h"#)
            defer { host.pane.close() }
            host.pane.pane?.inputSettings.allowsKeyboardLock = allowed
            #expect(host.pane.send(.letter("n")))
            #expect(host.pane.send(.letter("n", 0, .release)) == allowed)
            #expect(host.pane.send(.letter("a", ctrl)))
            #expect(host.recorder.actions == [.newTab])
            #expect(try await host.received() == (allowed ? "" : "n"))
        }
    }

    @Test func aProgramThatEndedNoLongerLocksTheKeyboard() async throws {
        let host = try HostFixture(#"printf '\033[2h'"#, settings: HostFixture.settings { $0.input.allowsKeyboardLock = true })
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.pane.processExited })
        #expect(host.pane.send(.letter("n")))
        #expect(host.recorder.actions == [.closePane])
    }

    @Test func aKeyClosesAPaneWhoseProgramEnded() async throws {
        let host = try HostFixture("true")
        host.pane.start()
        #expect(await host.until { host.closed == [true] })
        let shift = HostKey(keyCode: 0x38, action: .press, mods: UInt16(GHOSTTY_MODS_SHIFT))
        #expect(!host.pane.send(shift))
        #expect(host.recorder.actions.isEmpty)
        #expect(host.pane.send(.letter("x")))
        #expect(host.recorder.actions == [.closePane])
    }

    @Test func markedTextIsHeldUntilItIsEmpty() throws {
        let host = try HostFixture("sleep 60")
        defer { host.pane.close() }
        let pane = try #require(host.pane.start())
        host.pane.setMarkedText("か")
        #expect(pane.markedText == "か")
        host.pane.setMarkedText("")
        #expect(pane.markedText == nil)
    }

    /// The window moves to a display of another scale while Command is down.
    @Test(arguments: [false, true])
    func aChangeOfTheScaleKeepsAHeldCommandKey(_ lostFocus: Bool) async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let host = try await HostFixture.typing(modes: "\\033[>10u")
        defer { host.pane.close() }
        _ = host.pane.send(HostKey(keyCode: 0x37, action: .press, mods: command))
        for (scale, width) in [(1, UInt32(8)), (2, 16)] {
            try #require(host.pane.content).showSurface(device: device, scale: scale) { _ in { { _, _ in } } }
            #expect(try #require(host.pane.pane).geometry.cellWidth == width)
        }
        if lostFocus {
            // Focus loss knows the modifier mask but not the side.
            host.pane.setFocused(false)
            #expect(try await host.received() == "^[[57444;9u^[[57450;1:3u^[[57444;1:3u")
        } else {
            _ = host.pane.send(HostKey(keyCode: 0x37, action: .release))
            let sent = "^[[57444;9u^[[57444;1:3u"
            try #require(await host.until { host.pane.text(visibleOnly: false).contains(sent) })
            host.pane.setFocused(false)
            #expect(try await host.received() == sent)
        }
    }
}
