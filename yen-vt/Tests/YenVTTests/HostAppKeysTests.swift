import AppKit
import GhosttyVt
import Testing
@testable import YenVT

/// Keys that belong to the app and not to a pane.
@MainActor
struct HostAppKeysTests {
    private let command = UInt16(GHOSTTY_MODS_SUPER)

    private func load(_ lines: String, defaults: Bool = false) throws -> HostSettings {
        let lines = lines.split(separator: "\n").map { "keybind = \($0)" }
        return try SettingsFixture().load(((defaults ? [] : ["keybind = clear"]) + lines).joined(separator: "\n"))
    }

    /// input/Binding.zig, the tests of `Set.reverse`.
    @Test(arguments: [
        ("super+a=new_window", "a"),
        // The newest one.
        ("super+a=new_window\nsuper+b=new_window", "b"),
        ("super+a=new_window\nsuper+b=new_window\nsuper+b=unbind", "a"),
        ("super+a=new_window\nsuper+a=new_tab", nil),
        // An action with another key does not get it back from a key that changed its action.
        ("super+a=new_window\nsuper+b=new_window\nsuper+b=new_tab", nil),
        ("super+a=new_window\nperformable:super+b=new_window", "a"),
        ("super+a=new_window\nperformable:super+b=new_window\nsuper+b=unbind", "a"),
        ("performable:super+a=new_window", nil),
        ("super+a=new_window\nchain=new_tab", nil),
        ("super+a=new_window\nsuper+b=new_window\nchain=new_tab", "a"),
        ("super+a>super+b=new_window", nil),
        ("super+a=new_window\nsuper+a>super+b=new_tab", nil),
        // The first key gets its action back.
        ("super+a=new_window\nsuper+a>super+b=unbind", "a"),
        ("global:super+a=new_window", "a"),
        ("table/super+a=new_window", nil),
        // Unlike the engine, which leaves the key in the menu.
        ("super+A=new_window\nsuper+a=unbind", nil),
        ("super+a=new_window\nperformable:super+a=new_tab", nil),
        ("super+a=new_window\nperformable:super+a=new_window", "a"),
        // As the file spells it, and not as its group of equal letters does.
        ("super+Ä=new_window", "Ä"), ("super+ς=new_window", "ς"),
    ] as [(String, Unicode.Scalar?)])
    func aMenuShowsTheKeyOfItsAction(_ lines: String, _ expected: Unicode.Scalar?) throws {
        let trigger = try load(lines).shortcut(for: "new_window", .light)
        #expect(trigger == expected.map { .unicode($0.value, mods: command) })
    }

    /// Config.zig Keybinds.init: each of these is the last of its action.
    @Test(arguments: [
        ("goto_tab:1", "1", 0), ("goto_tab:+0_1", "1", 0), ("last_tab", "9", 0), ("increase_font_size:1.0", "+", 0), ("quit", "q", 0),
        ("toggle_fullscreen", "f", GHOSTTY_MODS_CTRL), ("close_tab", "w", GHOSTTY_MODS_ALT),
        ("new_split:down", "d", GHOSTTY_MODS_SHIFT),
    ] as [(String, Unicode.Scalar, Int32)])
    func theDefaultsGiveMenusTheirKeys(_ action: String, _ key: Unicode.Scalar, _ mods: Int32) throws {
        let settings = try load("", defaults: true)
        #expect(settings.shortcut(for: action, .light) == .unicode(key.value, mods: command | UInt16(mods)))
        #expect(settings.shortcut(for: "undo", .light) == nil)
        #expect(settings.shortcut(for: "scroll_to_top", .light) == .physical(keyCode: 0x73, mods: command))
        #expect(settings.shortcut(for: "no_action", .light) == nil)
    }

    /// Config.zig Keybinds.init. The last key of `end_search` is Escape, which a search field needs itself.
    @Test func aFindItemFindsItsPerformableKey() throws {
        let shift = command | UInt16(GHOSTTY_MODS_SHIFT)
        let defaults = try load("", defaults: true)
        #expect(defaults.performableShortcut(for: "navigate_search:next", .light) == .unicode(0x67, mods: command))
        #expect(defaults.performableShortcut(for: "navigate_search:previous", .light) == .unicode(0x67, mods: shift))
        #expect(defaults.performableShortcut(for: "end_search", .light) == .unicode(0x66, mods: shift))
        #expect(defaults.performableShortcut(for: "quit", .light) == nil)
        let own = try load("performable:shift+g=navigate_search:next\nperformable:ctrl+n=navigate_search:next")
        #expect(own.performableShortcut(for: "navigate_search:next", .light) == .unicode(0x6E, mods: UInt16(GHOSTTY_MODS_CTRL)))
        #expect(own.performableShortcut(for: "end_search", .light) == nil)
    }

    @Test func aKeyThatDoesMoreThanOneActionBelongsToOthers() throws {
        let settings = try load("super+a=new_window\nsuper+b=new_window\nchain=new_tab\nsuper+c>super+d=new_window\nsuper+key_g=quit")
        #expect(settings.triggers(besides: "new_window", .light) == [
            .unicode(0x62, mods: command), .unicode(0x63, mods: command), .physical(keyCode: 5, mods: command),
        ])
        #expect(settings.triggers(besides: "no_action", .light).count == 4)
    }

    private func key(_ code: UInt32, _ text: String = "", mods: UInt16? = nil, unshifted: UInt32 = 0,
                     action: KeyInput.Action = .press) -> HostKey {
        HostKey(keyCode: code, action: action, mods: mods ?? command, text: text, unshifted: unshifted)
    }

    /// src/App.zig keyEvent. The key code 0 is A.
    @Test(arguments: [
        ("super+key_a=new_window", [.newWindow], nil),
        ("global:super+key_a=new_window", [.newWindow], [.newWindow]),
        ("super+key_a=undo\nchain=redo", [.undo, .redo], nil),
        ("super+key_a=set_window_theme:dark", [.setWindowTheme(.dark)], nil),
        ("super+key_a=ignore", [], nil),
        // Work of a pane has no place without one, also in a chain.
        ("super+key_a=reset", nil, nil),
        ("super+key_a=new_window\nchain=reset", nil, nil),
        ("all:super+key_a=reset", nil, nil),
        ("global:super+key_a=reset\nchain=toggle_quick_terminal", [.everyPane("reset"), .toggleQuickTerminal],
         [.everyPane("reset"), .toggleQuickTerminal]),
        ("super+key_a>super+key_b=new_window", nil, nil),
        ("super+b=new_window", nil, nil),
        ("catch_all=quit", [.quit], nil),
    ] as [(String, [HostAction]?, [HostAction]?)])
    func aKeyThatNoPaneTakesRunsTheWorkOfTheApp(_ lines: String, _ active: [HostAction]?, _ behind: [HostAction]?) throws {
        let settings = try load(lines)
        #expect(settings.work(for: key(0), appIsActive: true, .light) == active)
        #expect(settings.work(for: key(0), appIsActive: false, .light) == behind)
        #expect(settings.work(for: key(0, action: .release), appIsActive: true, .light) == nil)
        #expect(settings.hasGlobalBindings(.light) == lines.contains("global:"))
    }

    @Test func aKeyOfTheAppIsFoundByItsTextAndIgnoresRemaps() throws {
        let settings = try load("super+ä=new_window\nsuper+y=quit")
        #expect(settings.work(for: key(0x27, "ä"), appIsActive: true, .light) == [.newWindow])
        #expect(settings.work(for: key(0x27), appIsActive: true, .light) == nil)
        #expect(settings.work(for: key(0x10, unshifted: 0x79), appIsActive: true, .light) == [.quit])
        let remapped = try SettingsFixture().load("key-remap = ctrl=super\nkeybind = super+key_a=quit")
        #expect(remapped.work(for: key(0, mods: UInt16(GHOSTTY_MODS_CTRL)), appIsActive: true, .light) == nil)
    }
}
