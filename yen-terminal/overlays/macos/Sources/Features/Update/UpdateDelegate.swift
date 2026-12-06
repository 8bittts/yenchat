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

    /// Called when an update is scheduled to install silently,
    /// which occurs when `auto-update = download`.
    ///
    /// When `auto-update = check`, Sparkle will call the corresponding
    /// delegate method on the responsible driver instead.
    func updater(_ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem, immediateInstallationBlock immediateInstallHandler: @escaping () -> Void) -> Bool {
        viewModel.state = .installing(.init(
            appcastItem: item,
            retryTerminatingApplication: immediateInstallHandler
        ))
        AppDelegate.logger.info("Version: \(item.displayVersionString) installed silently, waiting for relaunch...")
        // Even when hasUnobtrusiveTarget is false, we don't show the alert immediately.
        // We wait until the user manually checks for updates or relaunches.
        return true
    }

    func updaterWillRelaunchApplication(_ updater: SPUUpdater) {
        // When the updater is relaunching the application we want to get macOS
        // to invalidate and re-encode all of our restorable state so that when
        // we relaunch it uses it.
        NSApp.invalidateRestorableState()
        for window in NSApp.windows { window.invalidateRestorableState() }
    }
}

/// Sparkle calls this user-driver method for the result of an explicit check.
final class YENUpdateDriver: UpdateDriver {
    private var hideNotice: (() -> Void)?
    private var dismissal: DispatchWorkItem?

    override func showUpdateNotFoundWithError(_ error: Error, acknowledgement: @escaping () -> Void) {
        let reason = (error as NSError).userInfo[SPUNoUpdateFoundReasonKey] as? Int32
        guard reason == SPUNoUpdateFoundReason.onLatestVersion.rawValue ||
              reason == SPUNoUpdateFoundReason.onNewerThanLatestVersion.rawValue else {
            super.showUpdateNotFoundWithError(error, acknowledgement: acknowledgement)
            return
        }

        // The standard driver shows checking progress when there is no terminal.
        standard.dismissUpdateInstallation()
        viewModel.state = .idle
        showCurrentNotice()
        acknowledgement()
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
