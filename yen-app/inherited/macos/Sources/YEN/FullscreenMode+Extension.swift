#if !YEN_WITHOUT_ENGINE
import YENKit

extension FullscreenMode {
    /// Initialize from a YEN fullscreen action.
    static func from(yen: yen_action_fullscreen_e) -> Self? {
        return switch yen {
        case YEN_FULLSCREEN_NATIVE:
                .native

        case YEN_FULLSCREEN_MACOS_NON_NATIVE:
                .nonNative

        case YEN_FULLSCREEN_MACOS_NON_NATIVE_VISIBLE_MENU:
                .nonNativeVisibleMenu

        case YEN_FULLSCREEN_MACOS_NON_NATIVE_PADDED_NOTCH:
                .nonNativePaddedNotch

        default:
            nil
        }
    }
}
#endif
