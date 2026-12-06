import Sparkle
import Cocoa
import SwiftUI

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
    private var currentNotice: NSPanel?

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
        if let currentNotice { dismiss(currentNotice) }
        let message = "YEN is up to date"
        let label = NSHostingView(rootView:
            Label(message, systemImage: "checkmark.circle")
                .font(YENTypography.body.weight(.medium))
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .glassEffect(.regular, in: Capsule())
                .fixedSize()
        )
        let panel = NSPanel(contentRect: NSRect(origin: .zero, size: label.fittingSize),
                            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.title = message
        panel.contentView = label
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.ignoresMouseEvents = true
        panel.isExcludedFromWindowsMenu = true
        let host = NSApp.orderedWindows.first {
            ($0 is TerminalWindow || $0 is QuickTerminalWindow) && $0.isVisible && !$0.isMiniaturized
        }
        guard let bounds = host.map({ $0.convertToScreen($0.contentLayoutRect) }) ?? NSScreen.main?.visibleFrame else { return }
        panel.setFrameTopLeftPoint(NSPoint(x: bounds.minX + 12, y: bounds.maxY - 12))
        if let host {
            host.addChildWindow(panel, ordered: .above)
        } else {
            panel.level = .floating
            panel.orderFrontRegardless()
        }
        currentNotice = panel
        MessageToastAccessibility.announce(message)
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self, weak panel] in
            guard let self, let panel, self.currentNotice === panel else { return }
            self.dismiss(panel)
        }
    }

    private func dismiss(_ panel: NSPanel) {
        panel.parent?.removeChildWindow(panel)
        panel.orderOut(nil)
        currentNotice = nil
    }
}
