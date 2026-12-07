import os
import SwiftUI
import YENKit

// MARK: C Extensions

extension YEN {
    // The user notification category identifier
    static let userNotificationCategory = "com.yenchat.yen.userNotification"

    // The user notification "Show" action
    static let userNotificationActionShow = "com.yenchat.yen.userNotification.Show"
}

// MARK: Build Info

extension YEN {
    struct Info {
        var mode: yen_build_mode_e
        var version: String
    }

    static var info: Info {
        let raw = yen_info()
        let version = NSString(
            bytes: raw.version,
            length: Int(raw.version_len),
            encoding: NSUTF8StringEncoding
        ) ?? "unknown"

        return Info(mode: raw.build_mode, version: String(version))
    }
}

// MARK: General Helpers

extension YEN {
    enum LaunchSource: String {
        case cli
        case app
        case zig_run
    }

    /// Returns the mechanism that launched the app. This is based on an env var so
    /// its up to the env var being set in the correct circumstance.
    static var launchSource: LaunchSource {
        guard let envValue = ProcessInfo.processInfo.environment["YEN_MAC_LAUNCH_SOURCE"] else {
            // We default to the CLI because the app bundle always sets the
            // source. If its unset we assume we're in a CLI environment.
            return .cli
        }

        // If the env var is set but its unknown then we default back to the app.
        return LaunchSource(rawValue: envValue) ?? .app
    }
}

// MARK: Swift Types for C Types

extension YEN {
    class AllocatedString {
        private let cString: yen_string_s

        init(_ c: yen_string_s) {
            self.cString = c
        }

        var string: String {
            guard let ptr = cString.ptr else { return "" }
            let data = Data(bytes: ptr, count: Int(cString.len))
            return String(data: data, encoding: .utf8) ?? ""
        }

        deinit {
            yen_string_free(cString)
        }
    }
}

extension YEN {
    enum SetFloatWIndow {
        case on
        case off
        case toggle

        static func from(_ c: yen_action_float_window_e) -> Self? {
            switch c {
            case YEN_FLOAT_WINDOW_ON:
                return .on

            case YEN_FLOAT_WINDOW_OFF:
                return .off

            case YEN_FLOAT_WINDOW_TOGGLE:
                return .toggle

            default:
                return nil
            }
        }
    }

    enum SetSecureInput {
        case on
        case off
        case toggle

        static func from(_ c: yen_action_secure_input_e) -> Self? {
            switch c {
            case YEN_SECURE_INPUT_ON:
                return .on

            case YEN_SECURE_INPUT_OFF:
                return .off

            case YEN_SECURE_INPUT_TOGGLE:
                return .toggle

            default:
                return nil
            }
        }
    }

    /// An enum that is used for the directions that a split focus event can change.
    enum SplitFocusDirection {
        case previous, next, up, down, left, right

        /// Initialize from a YEN API enum.
        static func from(direction: yen_action_goto_split_e) -> Self? {
            switch direction {
            case YEN_GOTO_SPLIT_PREVIOUS:
                return .previous

            case YEN_GOTO_SPLIT_NEXT:
                return .next

            case YEN_GOTO_SPLIT_UP:
                return .up

            case YEN_GOTO_SPLIT_DOWN:
                return .down

            case YEN_GOTO_SPLIT_LEFT:
                return .left

            case YEN_GOTO_SPLIT_RIGHT:
                return .right

            default:
                return nil
            }
        }

        func toNative() -> yen_action_goto_split_e {
            switch self {
            case .previous:
                return YEN_GOTO_SPLIT_PREVIOUS

            case .next:
                return YEN_GOTO_SPLIT_NEXT

            case .up:
                return YEN_GOTO_SPLIT_UP

            case .down:
                return YEN_GOTO_SPLIT_DOWN

            case .left:
                return YEN_GOTO_SPLIT_LEFT

            case .right:
                return YEN_GOTO_SPLIT_RIGHT
            }
        }
    }

    /// Enum used for resizing splits. This is the direction the split divider will move.
    enum SplitResizeDirection {
        case up, down, left, right

        static func from(direction: yen_action_resize_split_direction_e) -> Self? {
            switch direction {
            case YEN_RESIZE_SPLIT_UP:
                return .up
            case YEN_RESIZE_SPLIT_DOWN:
                return .down
            case YEN_RESIZE_SPLIT_LEFT:
                return .left
            case YEN_RESIZE_SPLIT_RIGHT:
                return .right
            default:
                return nil
            }
        }

        func toNative() -> yen_action_resize_split_direction_e {
            switch self {
            case .up:
                return YEN_RESIZE_SPLIT_UP
            case .down:
                return YEN_RESIZE_SPLIT_DOWN
            case .left:
                return YEN_RESIZE_SPLIT_LEFT
            case .right:
                return YEN_RESIZE_SPLIT_RIGHT
            }
        }
    }
}

// MARK: SplitFocusDirection Extensions

extension YEN.SplitFocusDirection {
    /// Convert to a SplitTree.FocusDirection for the given ViewType.
    func toSplitTreeFocusDirection<ViewType>() -> SplitTree<ViewType>.FocusDirection {
        switch self {
        case .previous:
            return .previous

        case .next:
            return .next

        case .up:
            return .spatial(.up)

        case .down:
            return .spatial(.down)

        case .left:
            return .spatial(.left)

        case .right:
            return .spatial(.right)
        }
    }
}

extension YEN {
    /// One representation of clipboard contents. The data is binary-safe;
    /// textual consumers use `string`.
    struct ClipboardContent {
        let mime: String
        let data: Data

        /// The data as text, if it is valid UTF-8.
        var string: String? { String(data: data, encoding: .utf8) }

        static func from(content: yen_clipboard_content_s) -> ClipboardContent {
            ClipboardContent(
                mime: String(cString: content.mime),
                data: Data(bytes: content.data, count: content.len)
            )
        }
    }

    /// Enum for the macos-window-buttons config option
    enum MacOSWindowButtons: String {
        case visible
        case hidden
    }

    /// Enum for the macos-titlebar-proxy-icon config option
    enum MacOSTitlebarProxyIcon: String {
        case visible
        case hidden
    }

    /// Enum for auto-update-channel config option
    enum AutoUpdateChannel: String {
        case tip
        case stable
    }
}

// MARK: Surface Notification

extension Notification.Name {
    /// Configuration change. If the object is nil then it is app-wide. Otherwise its surface-specific.
    static let yenConfigDidChange = Notification.Name("com.yenchat.yen.configDidChange")
    static let YENConfigChangeKey = yenConfigDidChange.rawValue

    /// Color change. Object is the surface changing.
    static let yenColorDidChange = Notification.Name("com.yenchat.yen.yenColorDidChange")
    static let YENColorChangeKey = yenColorDidChange.rawValue

    /// Goto tab. Has tab index in the userinfo.
    static let yenMoveTab = Notification.Name("com.yenchat.yen.moveTab")
    static let YENMoveTabKey = yenMoveTab.rawValue

    /// Close tab
    static let yenCloseTab = Notification.Name("com.yenchat.yen.closeTab")

    /// Close other tabs
    static let yenCloseOtherTabs = Notification.Name("com.yenchat.yen.closeOtherTabs")

    /// Close tabs to the right of the focused tab
    static let yenCloseTabsOnTheRight = Notification.Name("com.yenchat.yen.closeTabsOnTheRight")

    /// Close window
    static let yenCloseWindow = Notification.Name("com.yenchat.yen.closeWindow")

    /// Resize the window to a default size.
    static let yenResetWindowSize = Notification.Name("com.yenchat.yen.resetWindowSize")

    /// Ring the bell
    static let yenBellDidRing = Notification.Name("com.yenchat.yen.yenBellDidRing")

    /// The active selection changed
    static let yenSelectionDidChange = Notification.Name("com.yenchat.yen.yenSelectionDidChange")

    /// Readonly mode changed
    static let yenDidChangeReadonly = Notification.Name("com.yenchat.yen.didChangeReadonly")
    static let ReadonlyKey = yenDidChangeReadonly.rawValue + ".readonly"
    static let yenCommandPaletteDidToggle = Notification.Name("com.yenchat.yen.commandPaletteDidToggle")

    /// Toggle maximize of current window
    static let yenMaximizeDidToggle = Notification.Name("com.yenchat.yen.maximizeDidToggle")

    /// Notification sent when scrollbar updates
    static let yenDidUpdateScrollbar = Notification.Name("com.yenchat.yen.didUpdateScrollbar")
    static let ScrollbarKey = yenDidUpdateScrollbar.rawValue + ".scrollbar"

    /// Focus the search field
    static let yenSearchFocus = Notification.Name("com.yenchat.yen.searchFocus")
}

// NOTE: I am moving all of these to Notification.Name extensions over time. This
// namespace was the old namespace.
extension YEN.Notification {
    /// Used to pass a configuration along when creating a new tab/window/split.
    static let NewSurfaceConfigKey = "com.yenchat.yen.newSurfaceConfig"

    /// Posted when a new split is requested. The sending object will be the surface that had focus. The
    /// userdata has one key "direction" with the direction to split to.
    static let yenNewSplit = Notification.Name("com.yenchat.yen.newSplit")

    /// Close the calling surface.
    static let yenCloseSurface = Notification.Name("com.yenchat.yen.closeSurface")

    /// Focus previous/next split. Has a SplitFocusDirection in the userinfo.
    static let yenFocusSplit = Notification.Name("com.yenchat.yen.focusSplit")
    static let SplitDirectionKey = yenFocusSplit.rawValue

    /// Goto tab. Has tab index in the userinfo.
    static let yenGotoTab = Notification.Name("com.yenchat.yen.gotoTab")
    static let GotoTabKey = yenGotoTab.rawValue

    /// New tab. Has base surface config requested in userinfo.
    static let yenNewTab = Notification.Name("com.yenchat.yen.newTab")

    /// New window. Has base surface config requested in userinfo.
    static let yenNewWindow = Notification.Name("com.yenchat.yen.newWindow")

    /// Present terminal. Bring the surface's window to focus without activating the app.
    static let yenPresentTerminal = Notification.Name("com.yenchat.yen.presentTerminal")

    /// Toggle fullscreen of current window
    static let yenToggleFullscreen = Notification.Name("com.yenchat.yen.toggleFullscreen")
    static let FullscreenModeKey = yenToggleFullscreen.rawValue

    /// Notification sent to toggle split maximize/unmaximize.
    static let didToggleSplitZoom = Notification.Name("com.yenchat.yen.didToggleSplitZoom")

    /// Notification
    static let didReceiveInitialWindowFrame = Notification.Name("com.yenchat.yen.didReceiveInitialWindowFrame")
    static let FrameKey = "com.yenchat.yen.frame"

    /// Notification to render the inspector for a surface
    static let inspectorNeedsDisplay = Notification.Name("com.yenchat.yen.inspectorNeedsDisplay")

    /// Notification to show/hide the inspector
    static let didControlInspector = Notification.Name("com.yenchat.yen.didControlInspector")

    /// Notification sent to the active split view to resize the split.
    static let didResizeSplit = Notification.Name("com.yenchat.yen.didResizeSplit")
    static let ResizeSplitDirectionKey = didResizeSplit.rawValue + ".direction"
    static let ResizeSplitAmountKey = didResizeSplit.rawValue + ".amount"

    /// Notification sent to the split root to equalize split sizes
    static let didEqualizeSplits = Notification.Name("com.yenchat.yen.didEqualizeSplits")

    /// Notification that renderer health changed
    static let didUpdateRendererHealth = Notification.Name("com.yenchat.yen.didUpdateRendererHealth")

    /// Notifications related to key sequences
    static let didContinueKeySequence = Notification.Name("com.yenchat.yen.didContinueKeySequence")
    static let didEndKeySequence = Notification.Name("com.yenchat.yen.didEndKeySequence")
    static let KeySequenceKey = didContinueKeySequence.rawValue + ".key"

    /// Notifications related to key tables
    static let didChangeKeyTable = Notification.Name("com.yenchat.yen.didChangeKeyTable")
    static let KeyTableKey = didChangeKeyTable.rawValue + ".action"
}

// Make the input enum hashable.
extension yen_input_key_e: @retroactive Hashable {}
