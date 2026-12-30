import SwiftUI
import Testing
@testable import YEN

/// The key that a menu shows for a binding by the key's place on the keyboard. Command can select another table of the
/// keyboard layout. The other modifiers are in the mask of the menu item, so they must not change the character.
@MainActor
struct KeyboardShortcutTranslationTests {
    private static let modifiers: [(name: String, flags: EventModifiers)] = [
        ("super", .command), ("super+shift+alt", [.command, .shift, .option]), ("ctrl+shift", [.control, .shift]), ("alt", .option),
    ]

    private func shortcut(_ trigger: String) throws -> KeyboardShortcut? {
        try TemporaryConfig("keybind = \(trigger)=new_window").keyboardShortcut(for: "new_window")
    }

    @Test(arguments: [
        ("backquote", 0x32), ("key_a", 0x00), ("key_z", 0x06), ("digit_1", 0x12), ("minus", 0x1B),
        ("bracket_left", 0x21), ("semicolon", 0x29), ("slash", 0x2C),
    ] as [(String, UInt16)])
    func aPlaceShowsItsCharacterWithoutTheOtherModifiers(_ key: String, _ code: UInt16) throws {
        for (name, flags) in Self.modifiers {
            let character = try #require(KeyboardLayout.character(for: code, modifiers: flags.contains(.command) ? .command : []))
            #expect(try shortcut("\(name)+\(key)") == KeyboardShortcut(KeyEquivalent(character), modifiers: flags), "\(name)")
        }
    }

    @Test(arguments: [
        ("arrow_up", .upArrow), ("page_down", .pageDown), ("enter", .return), ("space", .space), ("backspace", .delete),
        ("delete", .deleteForward), ("escape", .escape),
        // No menu can show these.
        ("f5", nil), ("numpad_1", nil),
    ] as [(String, KeyEquivalent?)])
    func aKeyWithoutACharacterShowsItsSign(_ key: String, _ sign: KeyEquivalent?) throws {
        for (name, flags) in Self.modifiers {
            #expect(try shortcut("\(name)+\(key)") == sign.map { KeyboardShortcut($0, modifiers: flags) }, "\(name)")
        }
    }
}
