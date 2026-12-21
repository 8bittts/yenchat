import Sparkle
import Cocoa

extension UpdateDriver: SPUUpdaterDelegate {
    func feedURLString(for updater: SPUUpdater) -> String? {
        // YEN currently publishes a single public Sparkle feed.
        // Keep the runtime behavior explicit so `auto-update-channel`
        // doesn't imply a separate tip appcast exists when it does not.
        "https://yen.chat/stable/appcast.xml"
    }

    func updater(_ updater: SPUUpdater, shouldProceedWithUpdate item: SUAppcastItem, updateCheck: SPUUpdateCheck) throws {
        // Installing a public build into YENVerify would relaunch with the production bundle ID and restore its windows.
        if updater.hostBundle.bundleIdentifier == "com.yenchat.yenverify" {
            throw CocoaError(.featureUnsupported, userInfo: [
                NSLocalizedDescriptionKey: "An update is available. Open YEN in Applications to install it."
            ])
        }
    }

    /// Automatic checks are on by default (`SUEnableAutomaticChecks` in the plist),
    /// and the Updates switch in Settings changes them, so Sparkle never asks.
    func updaterShouldPromptForPermissionToCheck(forUpdates updater: SPUUpdater) -> Bool {
        false
    }

    /// A scheduled check reaches only this method when it finds nothing.
    func updaterDidNotFindUpdate(_ updater: SPUUpdater, error: any Error) {
        guard YENUpdateDriver.isCurrentVersionResult(error) else { return }
        (self as? YENUpdateDriver)?.reportCurrentVersion()
    }

    func updaterWillRelaunchApplication(_ updater: SPUUpdater) {
        // When the updater is relaunching the application we want to get macOS
        // to invalidate and re-encode all of our restorable state so that when
        // we relaunch it uses it.
        NSApp.invalidateRestorableState()
        for window in NSApp.windows { window.invalidateRestorableState() }
    }
}

/// YEN's user driver: the Updates section in Settings is its interface, so
/// Sparkle's own windows never open, and nothing installs before the user
/// presses Restart to Update or quits YEN after Download.
final class YENUpdateDriver: UpdateDriver {
    private var hideNotice: (() -> Void)?
    private var dismissal: DispatchWorkItem?

    /// The found item, kept for the ready state, which Sparkle reports without one.
    private(set) var foundItem: SUAppcastItem?
    /// False while the user checks from Settings, which shows the result itself.
    var announcesCurrentVersion = true
    var onCurrentVersion: () -> Void = {}
    /// Try Again after a failure; the controller starts a check from the section.
    var onRetry: (() -> Void)?

    override var hasUnobtrusiveTarget: Bool { true }

    static func isCurrentVersionResult(_ error: any Error) -> Bool {
        let reason = ((error as NSError).userInfo[SPUNoUpdateFoundReasonKey] as? NSNumber)?.int32Value
        return reason == SPUNoUpdateFoundReason.onLatestVersion.rawValue ||
            reason == SPUNoUpdateFoundReason.onNewerThanLatestVersion.rawValue
    }

    /// Sparkle offers an update it downloaded in an earlier session with a later stage;
    /// replying install to it installs at once, so it opens as ready.
    static func isAlreadyDownloaded(_ stage: SPUUserUpdateStage) -> Bool {
        stage != .notDownloaded
    }

    func rememberFoundItem(_ item: SUAppcastItem) {
        foundItem = item
    }

    override func showUpdateFound(with appcastItem: SUAppcastItem,
                                  state: SPUUserUpdateState,
                                  reply: @escaping @Sendable (SPUUserUpdateChoice) -> Void) {
        rememberFoundItem(appcastItem)
        guard Self.isAlreadyDownloaded(state.stage) else {
            super.showUpdateFound(with: appcastItem, state: state, reply: reply)
            return
        }
        viewModel.state = .installing(.init(
            appcastItem: appcastItem,
            retryTerminatingApplication: { reply(.install) }))
    }

    /// Holds Sparkle's reply: Restart to Update sends it through `confirm()`. If YEN
    /// quits first, Sparkle installs the update on its own.
    override func showReady(toInstallAndRelaunch reply: @escaping @Sendable (SPUUserUpdateChoice) -> Void) {
        viewModel.state = .installing(.init(
            appcastItem: foundItem ?? .empty(),
            retryTerminatingApplication: { reply(.install) }))
    }

    /// The relaunch is the confirmation, so no "Update Installed" alert opens.
    override func showUpdateInstalledAndRelaunched(_ relaunched: Bool, acknowledgement: @escaping () -> Void) {
        viewModel.state = .idle
        acknowledgement()
    }

    /// A failure stays in the Updates section until the user tries again or a
    /// later check answers, so Sparkle's session-end call leaves it in place.
    override func dismissUpdateInstallation() {
        foundItem = nil
        if case .error = viewModel.state { return }
        viewModel.state = .idle
    }

    /// The session ends at once, so a failure never stops the daily check; the
    /// section keeps the message and Try Again starts a new check.
    override func showUpdaterError(_ error: any Error, acknowledgement: @escaping () -> Void) {
        acknowledgement()
        showFailure(error)
    }

    override func showUpdateNotFoundWithError(_ error: Error, acknowledgement: @escaping () -> Void) {
        guard Self.isCurrentVersionResult(error) else {
            // A version this Mac cannot run is a result for the section, not a held notice.
            acknowledgement()
            showFailure(error)
            return
        }

        viewModel.state = .idle
        reportCurrentVersion()
        if announcesCurrentVersion { showCurrentNotice() }
        acknowledgement()
    }

    func reportCurrentVersion() {
        if case .error = viewModel.state { viewModel.state = .idle }
        onCurrentVersion()
    }

    private func showFailure(_ error: any Error) {
        viewModel.state = .error(.init(
            error: error,
            retry: { [weak self, weak viewModel] in
                viewModel?.state = .idle
                DispatchQueue.main.async {
                    if let retry = self?.onRetry {
                        retry()
                    } else {
                        (NSApp.delegate as? AppDelegate)?.checkForUpdates(nil)
                    }
                }
            },
            dismiss: { [weak viewModel] in viewModel?.state = .idle }))
    }

    private func showCurrentNotice() {
        dismissal?.cancel()
        hideNotice?()
        let message = "YEN is up to date"
        let frontTerminal = NSApp.orderedWindows.first {
            ($0 is TerminalWindow || $0 is QuickTerminalWindow) && $0.isVisible && !$0.isMiniaturized
        }
        if let window = frontTerminal as? TerminalWindow,
           !(window is HiddenTitlebarTerminalWindow), window.styleMask.contains(.titled),
           !window.yenIsEffectivelyFullscreen, window.terminalController?.fullscreenStyle?.isFullscreen != true {
            let accessory = NSTitlebarAccessoryViewController()
            let text = NSTextField(labelWithString: message)
            let check = NSImageView()
            check.image = NSImage(systemSymbolName: "checkmark.circle", accessibilityDescription: nil)
            let row = NSStackView(views: [check, text])
            row.spacing = 5
            row.edgeInsets = NSEdgeInsets(top: 0, left: 6, bottom: 0, right: 6)
            row.frame.size = row.fittingSize
            accessory.view = row
            accessory.layoutAttribute = .left
            window.insertTitlebarAccessoryViewController(accessory, at: 0)
            let tabs = (window as? TitlebarTabsTahoeTerminalWindow)?.workspaceTabs
                ?? (window as? TitlebarTabsVenturaTerminalWindow)?.workspaceTabs
            tabs?.place(after: row, as: .currentVersionNotice)
            hideNotice = { [weak window] in
                tabs?.place(after: nil, as: .currentVersionNotice)
                if let index = window?.titlebarAccessoryViewControllers.firstIndex(of: accessory) {
                    window?.removeTitlebarAccessoryViewController(at: index)
                }
            }
        } else if let menu = NSApp.mainMenu {
            let item = NSMenuItem(title: message, action: nil, keyEquivalent: "")
            // AppKit shows a top-level menu title only when the item owns a menu.
            item.submenu = NSMenu(title: message)
            menu.insertItem(item, at: min(1, menu.items.count))
            hideNotice = { menu.removeItem(item) }
        }
        MessageToastAccessibility.announce(message)
        let dismiss = DispatchWorkItem { [weak self] in
            self?.hideNotice?()
            self?.hideNotice = nil
        }
        dismissal = dismiss
        DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: dismiss)
    }
}
