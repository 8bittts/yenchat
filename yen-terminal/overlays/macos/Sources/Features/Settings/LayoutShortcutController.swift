import Cocoa

/// Registers Cmd+Option+1-0 keyboard shortcuts for split layout presets.
/// Mirrors the TabSidebarController setup pattern — singleton, programmatic NSMenuItem, explicit target.
@MainActor
final class LayoutShortcutController: NSObject, NSMenuItemValidation {
    static let shared = LayoutShortcutController()
    private var hasSetup = false
    private var localKeyMonitor: Any?

    private override init() { super.init() }

    func setup() {
        guard !hasSetup else { return }

        // Insert layout items in File menu after the last split item (Split Up)
        guard let fileMenu = NSApp.mainMenu?.item(withTitle: "File")?.submenu else { return }

        // Find insertion point: after the last "Split" item
        let splitUpIndex = fileMenu.items.lastIndex { $0.title.hasPrefix("Split") }
        let insertIndex = (splitUpIndex ?? fileMenu.items.count - 1) + 1

        fileMenu.insertItem(NSMenuItem.separator(), at: insertIndex)

        for (offset, layout) in LayoutTemplate.allCases.enumerated() {
            let item = NSMenuItem(
                title: layout.displayName,
                action: #selector(applyLayoutAction(_:)),
                keyEquivalent: "\((offset + 1) % 10)"
            )
            item.keyEquivalentModifierMask = [.command, .option]
            item.tag = offset
            item.target = self
            // Same glyph the command palette shows for this layout, so the two
            // surfaces cannot drift apart.
            item.setImageIfDesired(systemSymbolName: layout.commandPaletteIconName)
            fileMenu.insertItem(item, at: insertIndex + 1 + offset)
        }

        localKeyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let self else { return event }
            return self.handleLocalKeyDown(event)
        }
        hasSetup = true
    }

    @objc private func applyLayoutAction(_ sender: NSMenuItem) {
        guard let controller = layoutTarget(forHotkey: false) else { return }
        SettingsController.shared.applyLayout(LayoutTemplate.allCases[sender.tag], controller: controller)
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        layoutTarget(forHotkey: false) != nil
    }

    /// The foreground terminal, when it can take a layout now.
    private func layoutTarget(forHotkey isHotkey: Bool) -> BaseTerminalController? {
        let keyController = NSApp.keyWindow?.windowController as? BaseTerminalController
        let mainController = NSApp.mainWindow?.windowController as? BaseTerminalController
        guard let controller = keyController ?? mainController,
              let focusedSurface = controller.focusedSurface,
              controller.surfaceTree.root != nil,
              controller.yen.app != nil,
              Self.shouldRouteShortcutToTerminal(
                  hasKeyWindow: NSApp.keyWindow != nil,
                  keyWindowIsTerminal: keyController != nil,
                  mainWindowIsTerminal: mainController != nil,
                  hasModalWindow: NSApp.modalWindow != nil,
                  keyWindowHasAttachedSheet: NSApp.keyWindow?.attachedSheet != nil,
                  mainWindowHasAttachedSheet: NSApp.mainWindow?.attachedSheet != nil,
                  // A menu item works while a field such as the search bar has focus.
                  keyWindowOwnsFocusedTerminalResponder: !isHotkey
                      || NSApp.keyWindow?.firstResponder === focusedSurface
              ) else { return nil }
        return controller
    }

    /// Pure routing rule for tests: utility key windows and modal UI must block
    /// layout actions from retargeting a background terminal.
    static func shouldRouteLayoutActionToTerminal(
        hasKeyWindow: Bool,
        keyWindowIsTerminal: Bool,
        mainWindowIsTerminal: Bool,
        hasModalWindow: Bool,
        keyWindowHasAttachedSheet: Bool,
        mainWindowHasAttachedSheet: Bool
    ) -> Bool {
        guard !hasModalWindow else { return false }
        if hasKeyWindow {
            guard keyWindowIsTerminal else { return false }
            return !keyWindowHasAttachedSheet
        }
        guard mainWindowIsTerminal else { return false }
        return !mainWindowHasAttachedSheet
    }

    /// Pure routing rule for tests: utility key windows, modal UI, and non-terminal
    /// first responders must block hotkey routing into the terminal.
    static func shouldRouteShortcutToTerminal(
        hasKeyWindow: Bool,
        keyWindowIsTerminal: Bool,
        mainWindowIsTerminal: Bool,
        hasModalWindow: Bool,
        keyWindowHasAttachedSheet: Bool,
        mainWindowHasAttachedSheet: Bool,
        keyWindowOwnsFocusedTerminalResponder: Bool
    ) -> Bool {
        guard shouldRouteLayoutActionToTerminal(
            hasKeyWindow: hasKeyWindow,
            keyWindowIsTerminal: keyWindowIsTerminal,
            mainWindowIsTerminal: mainWindowIsTerminal,
            hasModalWindow: hasModalWindow,
            keyWindowHasAttachedSheet: keyWindowHasAttachedSheet,
            mainWindowHasAttachedSheet: mainWindowHasAttachedSheet
        ) else {
            return false
        }
        return !hasKeyWindow || keyWindowOwnsFocusedTerminalResponder
    }

    private func handleLocalKeyDown(_ event: NSEvent) -> NSEvent? {
        let flags = event.modifierFlags
            .intersection(.deviceIndependentFlagsMask)
            .subtracting([.capsLock, .numericPad, .function])
        guard flags == [.command, .option],
              let index = PhysicalDigitRowKeyCodes.layoutIndex(forKeyCode: event.keyCode) else { return event }

        // Prevent accidental repeat-application when the key is held.
        guard !event.isARepeat else { return nil }
        guard let controller = layoutTarget(forHotkey: true) else { return event }

        SettingsController.shared.applyLayout(LayoutTemplate.allCases[index], controller: controller)
        return nil
    }
}
