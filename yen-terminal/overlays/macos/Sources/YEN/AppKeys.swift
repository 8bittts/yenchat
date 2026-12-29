#if YEN_VT_DEBUG && YEN_TYPED_CONFIG
import AppKit
import SwiftUI
import YenVT

extension YEN.Config {
    /// The key that menus, the palette and tabs show for an action, as `keybind` names it.
    @MainActor func keyboardShortcut(for action: String) -> KeyboardShortcut? {
        settings.shortcut(for: action, scheme).flatMap { YEN.keyboardShortcut(for: $0.engine) }
    }
}

/// Keys that no pane takes: `global:` ones, and the ones pressed while no window has the keys.
extension YEN.App {
    var hasGlobalKeybinds: Bool { config.settings.hasGlobalBindings(config.scheme) }

    /// Only the first of two looks knows the text of the key, so a menu comes before a key that a layout moved.
    func handleKeyPress(_ event: NSEvent, bindingsOnly: Bool) -> Bool {
        // AppKit and the event tap both call this on the main thread.
        MainActor.assumeIsolated {
            let key = YEN.Input.RawKey(event, action: .press, text: bindingsOnly ? event.characters : nil)
            guard let work = config.settings.work(for: key.host, appIsActive: NSApp.isActive, config.scheme) else { return false }
            work.forEach { YEN.DirectSurface.application($0) }
            return true
        }
    }
}
#endif
