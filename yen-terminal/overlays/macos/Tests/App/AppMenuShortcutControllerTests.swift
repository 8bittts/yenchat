import AppKit
import Testing
@testable import YEN

@MainActor
struct AppMenuShortcutControllerTests {
    /// macOS runs a built-in item before YEN sees the key, so the binding must take it.
    /// A capital letter as a key equivalent means Shift.
    @Test func aBoundKeyIsTakenFromTheBuiltInItemThatHasIt() throws {
        let originalMainMenu = NSApp.mainMenu
        defer { NSApp.mainMenu = originalMainMenu }
        let builtIn = NSMenu(title: "YEN")
        for key in ["h", "K", "k"] {
            builtIn.addItem(NSMenuItem(title: key, action: #selector(NSApplication.hide(_:)), keyEquivalent: key))
        }
        let root = NSMenuItem(title: "YEN", action: nil, keyEquivalent: "")
        root.submenu = builtIn
        let mainMenu = NSMenu(title: "Main")
        mainMenu.addItem(root)
        NSApp.mainMenu = mainMenu

        let left = NSMenuItem(title: "Select Split Left", action: nil, keyEquivalent: "")
        let right = NSMenuItem(title: "Select Split Right", action: nil, keyEquivalent: "")
        AppMenuShortcutController().sync(
            config: try TemporaryConfig("""
            keybind=super+h=goto_split:left
            keybind=super+shift+k=goto_split:right
            """),
            items: ["goto_split:left": left, "goto_split:right": right],
            settingsItem: nil
        )

        #expect(left.keyEquivalent == "h")
        #expect(left.keyEquivalentModifierMask == .command)
        #expect(right.keyEquivalentModifierMask == [.command, .shift])
        #expect(builtIn.items.map(\.keyEquivalent) == ["", "", "k"])
        #expect(builtIn.items[0].keyEquivalentModifierMask.isEmpty)
    }

    /// The engine binds a sign such as "+" without Shift, and a US keyboard types it with Shift.
    @Test func aKeyPressFindsTheItemOfItsBinding() throws {
        let menu = NSMenu(title: "View")
        menu.autoenablesItems = false
        func item(_ title: String) -> NSMenuItem {
            menu.addItem(withTitle: title, action: #selector(NSResponder.keyDown(with:)), keyEquivalent: "")
        }
        let left = item("Select Split Left"), right = item("Select Split Right")
        let bigger = item("Increase Font Size"), next = item("Next Tab")
        let controller = AppMenuShortcutController()
        let presses: [(key: String, flags: NSEvent.ModifierFlags, item: NSMenuItem?)] = [
            ("h", .command, left), ("h", [.command, .capsLock], left),
            ("h", [], nil), ("H", .shift, nil), ("H", [.command, .shift], nil), ("h", [.command, .option], nil),
            ("K", [.command, .shift], right), ("k", .command, nil),
            ("+", [.control, .command], bigger), ("+", [.control, .command, .shift], bigger), ("+", .command, nil),
            ("\u{F729}", .function, next), ("\u{F729}", [.function, .shift], nil), ("\u{F729}", [.function, .command], nil),
        ]
        let originalMainMenu = NSApp.mainMenu
        NSApp.mainMenu = nil
        defer { NSApp.mainMenu = originalMainMenu }
        for (key, flags, _) in presses {
            #expect(controller.matchedYENMenuItem(for: try press(key, flags)) == nil)
        }

        controller.sync(
            config: try TemporaryConfig("""
            keybind=super+h=goto_split:left
            keybind=super+shift+k=goto_split:right
            keybind=ctrl+super+plus=increase_font_size:1
            keybind=home=next_tab
            """),
            items: [
                "goto_split:left": left, "goto_split:right": right,
                "increase_font_size:1": bigger, "next_tab": next,
            ],
            settingsItem: nil
        )

        for (key, flags, item) in presses {
            #expect(controller.matchedYENMenuItem(for: try press(key, flags)) === item, "\(key) \(flags.rawValue)")
        }
        left.isEnabled = false
        #expect(controller.matchedYENMenuItem(for: try press("h", .command)) == nil)
    }

    private func press(_ key: String, _ flags: NSEvent.ModifierFlags) throws -> NSEvent {
        try #require(NSEvent.keyEvent(
            with: .keyDown,
            location: .zero,
            modifierFlags: flags,
            timestamp: 0,
            windowNumber: 0,
            context: nil,
            characters: key,
            charactersIgnoringModifiers: key,
            isARepeat: false,
            keyCode: 0
        ))
    }
}
