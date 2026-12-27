import AppKit
import YENKit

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

        @MainActor
        init(_ event: NSEvent, action: Action, translationMods: NSEvent.ModifierFlags? = nil,
             text: String? = nil, composing: Bool = false) {
            let native = event.yenKeyEvent(action.cAction, translationMods: translationMods)
            self.action = action
            keyCode = native.keycode
            mods = Mods(cMods: native.mods)
            consumedMods = Mods(cMods: native.consumed_mods)
            unshiftedCodepoint = native.unshifted_codepoint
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

        /// The engine borrows the text only for the call.
        func withCValue<T>(_ body: (yen_input_key_s) -> T) -> T {
            var key = yen_input_key_s()
            key.action = action.cAction
            key.keycode = keyCode
            key.mods = mods.cMods
            key.consumed_mods = consumedMods.cMods
            key.unshifted_codepoint = unshiftedCodepoint
            key.composing = composing
            guard let text else { return body(key) }
            return text.withCString {
                key.text = $0
                return body(key)
            }
        }
    }
}
