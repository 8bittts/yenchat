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

#if YEN_VT_DEBUG
import YenVT

extension HostTrigger {
    var engine: yen_input_trigger_s {
        var trigger = yen_input_trigger_s()
        switch self {
        case .physical(let keyCode, let mods):
            trigger.tag = YEN_TRIGGER_PHYSICAL
            trigger.key.physical = YEN.Input.Key(keyCode: keyCode)?.cKey ?? YEN_KEY_UNIDENTIFIED
            trigger.mods = yen_input_mods_e(UInt32(mods))
        case .unicode(let scalar, let mods):
            trigger.tag = YEN_TRIGGER_UNICODE
            trigger.key.unicode = scalar
            trigger.mods = yen_input_mods_e(UInt32(mods))
        case .catchAll(let mods):
            trigger.tag = YEN_TRIGGER_CATCH_ALL
            trigger.mods = yen_input_mods_e(UInt32(mods))
        }
        return trigger
    }
}
#endif
