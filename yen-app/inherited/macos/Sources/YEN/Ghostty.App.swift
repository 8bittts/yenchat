import SwiftUI
import UniformTypeIdentifiers
import UserNotifications
import AppKit
#if !YEN_WITHOUT_ENGINE
import YENKit
#endif
#if YEN_VT_DEBUG
import YenVT
#endif

protocol YENAppDelegate: AnyObject {
    /// Called when a callback needs access to a specific surface. This should return nil
    /// when the surface is no longer valid.
    func findSurface(forUUID uuid: UUID) -> YEN.SurfaceView?
}

extension YEN {
    class App: ObservableObject {
        enum Readiness: String {
            case loading, error, ready
        }

        /// Optional delegate
        weak var delegate: YENAppDelegate?

        /// The readiness value of the state.
        @Published var readiness: Readiness = .loading

        /// The global app configuration. This defines the app level configuration plus any behavior
        /// for new windows, tabs, etc. Note that when creating a new window, it may inherit some
        /// configuration (i.e. font size) from the previously focused window. This would override this.
        @Published private(set) var config: Config

        #if YEN_VT_DEBUG && !YEN_WITHOUT_ENGINE
        /// The files of a reload, until the engine reports the change.
        var reloading: Config?
        #endif

        /// Preferred config file than the default ones
        let configPath: String?

        #if !YEN_WITHOUT_ENGINE
        /// The yen app instance. We only have one of these for the entire app, although I guess
        /// in theory you can have multiple... I don't know why you would...
        /// A build with direct panes as the default makes it for the first engine pane.
        @Published var app: yen_app_t? {
            didSet {
                guard let old = oldValue else { return }
                yen_app_free(old)
            }
        }
        #endif

        /// True if we need to confirm before quitting.
        var needsConfirmQuit: Bool {
            #if YEN_VT_DEBUG
            if MainActor.assumeIsolated({ DirectSurface.needsConfirmQuit }) { return true }
            #endif
            #if YEN_WITHOUT_ENGINE
            return false
            #else
            guard let app = app else { return false }
            return yen_app_needs_confirm_quit(app)
            #endif
        }

        init(configPath: String? = nil) {
            self.configPath = configPath
            // Initialize the global configuration.
            self.config = Config(at: configPath)
            #if YEN_DIRECT_PANES
            let ready = config.loaded
            #else
            let ready = startEngine() != nil
            #endif
            readiness = ready ? .ready : .error
        }

        #if !YEN_WITHOUT_ENGINE
        deinit {
            // This will force the didSet callbacks to run which free.
            self.app = nil
            NotificationCenter.default.removeObserver(self)
        }
        #endif

        // MARK: App Operations

        func openConfig() {
            #if YEN_VT_DEBUG
            let str = Config.fileToOpen(at: configPath)
            #else
            let str = configPath ?? YEN.AllocatedString(yen_config_open_path()).string
            #endif
            guard !str.isEmpty else { return }
            let fileURL = URL(fileURLWithPath: str).absoluteString
            _ = App.openURL(.init(kind: .text, url: fileURL))
        }

        /// Reload the configuration.
        func reloadConfig(soft: Bool = false) {
            #if !YEN_WITHOUT_ENGINE
            if let app { return updateEngine(app, soft: soft) }
            #endif
            #if YEN_DIRECT_PANES
            let next = soft ? config : Config(at: configPath)
            configDidChange(Config(next, scheme: Self.scheme))
            #endif
        }

        #if YEN_VT_DEBUG
        static var scheme: YenVT.ColorScheme { NSApplication.shared.effectiveAppearance.isDark ? .dark : .light }
        #endif

        /// Tell everything that shows the app's settings about new ones.
        func configDidChange(_ config: Config) {
            #if YEN_TYPED_CONFIG
            // What hears of the change reads this too, such as the tap for `global:` keys.
            self.config = config
            #endif
            NotificationCenter.default.post(
                name: .yenConfigDidChange,
                object: nil,
                userInfo: [
                    SwiftUI.Notification.Name.YENConfigChangeKey: config,
                ]
            )

            #if YEN_TYPED_CONFIG
            // A listener made newer settings. The ones after it have heard those first and the older ones last.
            if self.config !== config { return configDidChange(self.config) }
            #else
            // We also REPLACE our app-level config when this happens. This lets
            // all the various things that depend on this but are still theme specific
            // such as split border color work.
            self.config = config
            #endif
            #if YEN_VT_DEBUG
            MainActor.assumeIsolated { DirectSurface.applyEverywhere(self.config) }
            #endif
        }

        // MARK: What a pane asks of the app

        /// Determine if a given notification should be presented to the user when YEN is running in the foreground.
        func shouldPresentNotification(notification: UNNotification) -> Bool {
            let userInfo = notification.request.content.userInfo

            // We always require the notification to be attached to a surface.
            guard let uuidString = userInfo["surface"] as? String,
                  let uuid = UUID(uuidString: uuidString),
                  let surface = delegate?.findSurface(forUUID: uuid),
                  let window = surface.window else { return false }

            // If we don't require focus then we're good!
            let requireFocus = userInfo["requireFocus"] as? Bool ?? true
            if !requireFocus { return true }

            return !window.isKeyWindow || !surface.focused
        }

        static func openURL(_ action: YEN.Action.OpenURL) -> Bool {
            // OSC 8 targets are producer-controlled terminal output. Keep them
            // out of the unrestricted generic opener so unsafe local files and
            // deceptive targets cannot reach Launch Services directly.
            if action.kind == .osc8 {
                return openUntrustedURL(action.url)
            }

            // If the URL doesn't have a valid scheme we assume its a file path. The URL
            // initializer will gladly take invalid URLs (e.g. plain file paths) and turn
            // them into schema-less URLs, but these won't open properly in text editors.
            // See: https://github.com/yen-org/yen/issues/8763
            let url: URL
            if let candidate = URL(string: action.url), candidate.scheme != nil {
                url = candidate
            } else {
                // Expand ~ to the user's home directory so that file paths
                // like ~/Documents/file.txt resolve correctly.
                let expandedPath = NSString(string: action.url).standardizingPath
                url = URL(filePath: expandedPath)
            }

            // Unknown URLs are as untrusted as OSC 8 but may be plain paths,
            // which UntrustedURL rejects, so check the file URL built above.
            // Values with unsafe characters are passed unchanged so they are
            // rejected before percent-encoding hides them.
            if action.kind == .unknown {
                let hasScheme = URL(string: action.url)?.scheme != nil
                let target = hasScheme || UntrustedURL.containsUnsafeCharacters(action.url)
                    ? action.url
                    : url.absoluteString
                return openUntrustedURL(target)
            }

            switch action.kind {
            case .text:
                // Open with the default editor for `*.yen` file or just system text editor
                let editor = NSWorkspace.shared.defaultApplicationURL(forExtension: url.pathExtension) ?? NSWorkspace.shared.defaultTextEditor
                if let textEditor = editor {
                    NSWorkspace.shared.open([url], withApplicationAt: textEditor, configuration: NSWorkspace.OpenConfiguration())
                    return true
                }

            case .html:
                // The extension will be HTML and we do the right thing automatically.
                break

            case .osc8, .unknown:
                assertionFailure("Untrusted URLs must use the safe-opening policy")
                return true
            }

            // Open with the default application for the URL
            NSWorkspace.shared.open(url)
            return true
        }

        private static func openUntrustedURL(_ value: String) -> Bool {
            let target = UntrustedURL(value)
            switch target.decision {
            case .allow(let url):
                _ = NSWorkspace.shared.open(url)

            case .confirm(let url):
                UntrustedURLAlert.presentConfirmation(
                    for: url,
                    displayString: target.displayString
                )

            case .deny(let reason):
                UntrustedURLAlert.presentBlock(
                    reason: reason,
                    displayString: target.displayString
                )
            }

            // Always report OSC 8 actions as handled. Returning false would
            // cause the core to retry with the unrestricted fallback opener.
            return true
        }

        static func gotoWindow(next: Bool) -> Bool {
            // Collect candidate windows: visible terminal windows that are either
            // standalone or the currently selected tab in their tab group. This
            // treats each native tab group as a single "window" for navigation
            // purposes, since goto_tab handles per-tab navigation.
            let candidates: [NSWindow] = NSApplication.shared.windows.filter { window in
                guard window.windowController is BaseTerminalController else { return false }
                guard window.isVisible, !window.isMiniaturized else { return false }
                // For native tabs, only include the selected tab in each group
                if let group = window.tabGroup, group.selectedWindow !== window {
                    return false
                }
                return true
            }

            // Need at least two windows to navigate between
            guard candidates.count > 1 else { return false }

            // Find starting index from the current key/main window
            let startIndex = candidates.firstIndex(where: { $0.isKeyWindow })
                ?? candidates.firstIndex(where: { $0.isMainWindow })
                ?? 0

            let step = next ? 1 : -1

            // Iterate with wrap-around until we find a valid window or return to start
            let count = candidates.count
            var index = (startIndex + step + count) % count

            while index != startIndex {
                let candidate = candidates[index]
                if candidate.isVisible, !candidate.isMiniaturized {
                    candidate.makeKeyAndOrderFront(nil)
                    // Also focus the terminal surface within the window
                    if let controller = candidate.windowController as? BaseTerminalController,
                       let surface = controller.focusedSurface {
                        YEN.moveFocus(to: surface)
                    }
                    return true
                }
                index = (index + step + count) % count
            }

            return false
        }

        static func showDesktopNotification(
            _ surfaceView: SurfaceView,
            title: String,
            body: String,
            requireFocus: Bool = true) {
            // The pane removes its recorded notifications when it gains focus or closes.
            let identifier = AppDelegate.makeNotificationRequestIdentifier(service: .general)
            surfaceView.notificationIdentifiers.insert(identifier)

            guard !isRunningUnderXCTest() else { return }
            AppDelegate.deliverManagedSurfaceNotification(
                surfaceView: surfaceView,
                title: title,
                subtitle: surfaceView.title,
                body: body,
                requireFocus: requireFocus,
                identifier: identifier
            )
        }

        // MARK: User Notifications

        /// Handle a received user notification. This is called when a user notification is clicked or dismissed by the user
        func handleUserNotification(response: UNNotificationResponse) {
            let userInfo = response.notification.request.content.userInfo
            guard let uuidString = userInfo["surface"] as? String,
                  let uuid = UUID(uuidString: uuidString),
                  let surface = delegate?.findSurface(forUUID: uuid) else { return }

            switch response.actionIdentifier {
            case UNNotificationDefaultActionIdentifier, YEN.userNotificationActionShow:
                // The user clicked on a notification
                surface.handleUserNotification(notification: response.notification, focus: true)
            case UNNotificationDismissActionIdentifier:
                // The user dismissed the notification
                surface.handleUserNotification(notification: response.notification, focus: false)
            default:
                break
            }
        }
    }
}
