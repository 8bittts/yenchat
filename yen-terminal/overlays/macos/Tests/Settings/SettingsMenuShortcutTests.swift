import AppKit
import Testing
@testable import YEN

struct SettingsMenuShortcutTests {
    @Test func commandCommaRemainsReservedForSettings() {
        #expect(AppMenuShortcutController.isReservedSettingsShortcut(keyEquivalent: ",", modifiers: [.command]))
        #expect(!AppMenuShortcutController.isReservedSettingsShortcut(keyEquivalent: ",", modifiers: [.command, .shift]))
        #expect(!AppMenuShortcutController.isReservedSettingsShortcut(keyEquivalent: ",", modifiers: [.command, .option]))
        #expect(!AppMenuShortcutController.isReservedSettingsShortcut(keyEquivalent: ".", modifiers: [.command]))
    }

    @MainActor @Test func theMainMenuHasItsImagesWhenAMenuOpens() throws {
        let mainMenu = try #require(NSApp.mainMenu)
        let secure = try #require(mainMenu.items.first?.submenu?.item(withTitle: "Secure Keyboard Entry"))
        NotificationCenter.default.post(name: NSMenu.didBeginTrackingNotification, object: mainMenu)
        defer { NotificationCenter.default.post(name: NSMenu.didEndTrackingNotification, object: mainMenu) }
        #expect(secure.image != nil)
    }

    @MainActor @Test func applicationMenuOffersTheGhosttyKeyboardAndDefaultTerminalItems() throws {
        let menu = try #require(NSApp.mainMenu?.items.first?.submenu)
        let secure = try #require(menu.item(withTitle: "Secure Keyboard Entry"))
        #expect(secure.action == #selector(AppDelegate.toggleSecureInput(_:)))

        let makeDefault = try #require(menu.item(withTitle: "Make YEN the Default Terminal"))
        #expect(makeDefault.action == #selector(AppDelegate.setAsDefaultTerminal(_:)))
        #expect(menu.index(of: makeDefault) == menu.index(of: secure) + 1)

        // The test host is never the default terminal, so the item is available.
        let delegate = try #require(makeDefault.target as? AppDelegate)
        #expect(delegate.validateMenuItem(makeDefault))
    }
}
