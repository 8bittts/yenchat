#if !YEN_WITHOUT_ENGINE
import SwiftUI
import YENKit

extension YEN {
    /// The menu key of the engine's trigger. It goes with the engine.
    @MainActor static func keyboardShortcut(for trigger: yen_input_trigger_s) -> KeyboardShortcut? {
        let mods = Input.Mods(cMods: trigger.mods)
        return switch trigger.tag {
        case YEN_TRIGGER_PHYSICAL: Input.Key(cKey: trigger.key.physical).flatMap { keyboardShortcut(for: $0, mods: mods) }
        case YEN_TRIGGER_UNICODE: UnicodeScalar(trigger.key.unicode).flatMap { keyboardShortcut(for: $0, mods: mods) }
        default: nil
        }
    }
}
#endif
