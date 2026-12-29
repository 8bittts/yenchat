import AppKit

extension YEN.Input {
    /// A key event with the system's key code, which `KeyEvent` can name only for keys in its table.
    struct RawKey {
        var action: Action
        var keyCode: UInt32 = 0
        var mods: Mods = []
        var consumedMods: Mods = []
        var text: String?
        var unshiftedCodepoint: UInt32 = 0
        var composing = false

        /// Text an input method committed without a key.
        init(committed text: String, action: Action) {
            self.action = action
            self.text = text
        }

        init(_ event: NSEvent, action: Action, translationMods: NSEvent.ModifierFlags? = nil,
             text: String? = nil, composing: Bool = false) {
            self.action = action
            keyCode = UInt32(event.keyCode)
            mods = Mods(nsFlags: event.modifierFlags)
            // macOS does not say which modifiers made the text. Control and command never do, so all others did.
            consumedMods = Mods(nsFlags: (translationMods ?? event.modifierFlags).subtracting([.control, .command]))
            // `charactersIgnoringModifiers` changes with control, so ask for the character without modifiers.
            if event.type == .keyDown || event.type == .keyUp,
               let scalar = event.characters(byApplyingModifiers: [])?.unicodeScalars.first {
                unshiftedCodepoint = scalar.value
            }
            self.text = text
            self.composing = composing
        }

        init(_ event: KeyEvent) {
            action = event.action
            keyCode = UInt32(event.key.keyCode ?? 0)
            mods = event.mods
            consumedMods = event.consumedMods
            text = event.text
            unshiftedCodepoint = event.unshiftedCodepoint
            composing = event.composing
        }
    }
}
