import Sparkle
import Cocoa
import Combine
import SwiftUI

/// Standard controller for managing Sparkle updates in YEN.
///
/// This controller wraps SPUStandardUpdaterController to provide a simpler interface
/// for managing updates with YEN's custom driver and delegate. It handles
/// initialization, starting the updater, and provides the check for updates action.
class UpdateController {
    private(set) var updater: SPUUpdater
    private let userDriver: UpdateDriver
    private var sessionObservation: AnyCancellable?
    private var stateObservation: AnyCancellable?
    private var updateWindow: NSWindow?
    private var awaitingManualResult = false

    var viewModel: UpdateViewModel {
        userDriver.viewModel
    }

    /// True if we're installing an update triggered manually.
    var shouldTerminateWithoutWarning: Bool {
        viewModel.state.shouldTerminateWithoutWarning
    }

    /// Initialize a new update controller.
    init() {
        let hostBundle = Bundle.main
        self.userDriver = YENUpdateDriver(
            viewModel: .init(),
            hostBundle: hostBundle)
        self.updater = SPUUpdater(
            hostBundle: hostBundle,
            applicationBundle: hostBundle,
            userDriver: userDriver,
            delegate: userDriver
        )
        stateObservation = viewModel.$state.dropFirst().sink { [weak self] state in
            guard let self else { return }
            if state == .idle {
                self.awaitingManualResult = false
                if self.sessionObservation == nil { self.dismissUpdateWindow() }
            } else {
                self.sessionObservation = nil
                if self.awaitingManualResult {
                    if case .checking = state { return }
                    self.awaitingManualResult = false
                    if self.userDriver.hasUnobtrusiveTarget { self.presentUpdateWindow() }
                }
            }
            if case let .installing(installing) = state, installing.appcastItem == nil {
                self.quitForManualInstall(installing)
            }
        }
    }

    /// Start the updater.
    ///
    /// This must be called before the updater can check for updates. If starting fails,
    /// the error will be shown to the user.
    func startUpdater() {
        do {
            try updater.start()
        } catch {
            userDriver.viewModel.state = .error(.init(
                error: error,
                retry: { [weak self] in
                    self?.userDriver.viewModel.state = .idle
                    self?.startUpdater()
                },
                dismiss: { [weak self] in
                    self?.userDriver.viewModel.state = .idle
                }
            ))
        }
    }

    /// Check for updates.
    ///
    /// This is typically connected to a menu item action.
    func checkForUpdates() {
        if case let .installing(installing) = viewModel.state {
            // If the update is already installed, we can't actually
            // cancel it, and SPUUpdater.checkForUpdates will simply fail,
            // so we just show an alert to remind the user to restart.
            let alert = NSAlert()
            alert.alertStyle = .informational
            let accessoryView = NSHostingView(
                rootView: InstallingAccessoryView(installing: installing)
                    .frame(width: 228, alignment: .leading)
            )
            accessoryView.frame = .init(origin: .zero, size: accessoryView.fittingSize)
            alert.accessoryView = accessoryView
            alert.addButton(withTitle: "Restart Now")
            alert.addButton(withTitle: "Restart Later")
                .keyEquivalent = .init([KeyboardShortcut(.escape).key.character])
            switch alert.runModal() {
            case .alertFirstButtonReturn:
                viewModel.state.confirm()
            default:
                break
            }
            return
        }

        if viewModel.state != .idle {
            if userDriver.hasUnobtrusiveTarget {
                if case .checking = viewModel.state { return }
                presentUpdateWindow()
            } else {
                userDriver.standard.showUpdateInFocus()
            }
            return
        }
        if updater.sessionInProgress {
            // Sparkle may still be acknowledging an error or finishing a background check.
            guard sessionObservation == nil else { return }
            sessionObservation = updater.publisher(for: \.sessionInProgress)
                .filter { !$0 }.first().receive(on: DispatchQueue.main)
                .sink { [weak self] _ in
                    guard let self else { return }
                    self.sessionObservation = nil
                    if self.viewModel.state == .idle { self.checkForUpdates() }
                }
        } else {
            awaitingManualResult = userDriver.hasUnobtrusiveTarget
            updater.checkForUpdates()
        }
    }

    /// Shows an actionable update result on the front terminal window.
    /// A standalone window is used only when no terminal window can host it.
    private func presentUpdateWindow() {
        presentUpdateWindow(on: Self.sheetHost())
    }

    /// Shows the update window as a sheet on `host`, or alone when there is no host.
    func presentUpdateWindow(on host: NSWindow?) {
        let window = updateWindow ?? makeUpdateWindow()
        updateWindow = window
        NSApp.activate()
        if let parent = window.sheetParent {
            parent.makeKeyAndOrderFront(nil)
            return
        }
        if let parent = host {
            window.orderOut(nil)
            parent.makeKeyAndOrderFront(nil)
            parent.beginSheet(window)
        } else {
            window.center()
            window.makeKeyAndOrderFront(nil)
        }
    }

    /// Sparkle asks the app to quit right after it reports a manual install, but AppKit refuses
    /// `NSApp.terminate` while a sheet is attached ("App termination blocked by modal sheet"),
    /// so the update sheet stayed on "Installing…" and the installer waited. End the sheet,
    /// then ask Sparkle to quit again; if its first request went through, the app is already gone.
    /// Sparkle's retry is only for a quit that was held up, so it runs only when this sheet held
    /// it up. A silent install waits for the user's own quit, so it never gets here.
    private func quitForManualInstall(_ installing: UpdateState.Installing) {
        let sheetBlockedQuit = updateWindow?.sheetParent != nil
        dismissUpdateWindow()
        guard sheetBlockedQuit else { return }
        DispatchQueue.main.async { installing.retryTerminatingApplication() }
    }

    private func dismissUpdateWindow() {
        guard let window = updateWindow else { return }
        if let parent = window.sheetParent {
            parent.endSheet(window)
        } else {
            window.orderOut(nil)
        }
    }

    private func makeUpdateWindow() -> NSWindow {
        let view = ManualUpdateView(model: viewModel) { [weak self] in
            self?.dismissUpdateWindow()
        }
        let window = NSWindow(contentViewController: NSHostingController(rootView: view))
        window.title = "Software Update"
        window.styleMask = [.titled, .closable]
        window.isReleasedWhenClosed = false
        return window
    }

    /// The visible terminal window that should carry the sheet: the key or main
    /// window when it is one, otherwise the frontmost visible terminal window.
    private static func sheetHost() -> NSWindow? {
        let candidates = [NSApp.keyWindow, NSApp.mainWindow] + NSApp.orderedWindows.map(Optional.some)
        return candidates.lazy.compactMap { $0 }.first { window in
            window is TerminalWindow && window.isVisible && window.attachedSheet == nil
        }
    }
}

private struct ManualUpdateView: View {
    @ObservedObject var model: UpdateViewModel
    let close: () -> Void

    var body: some View {
        Group {
            switch model.state {
            case .idle, .installing, .extracting:
                // These states have no button of their own, and a sheet has no
                // close button, so give the user a way out.
                VStack(alignment: .leading, spacing: 16) {
                    Text(model.state == .idle ? "Checking for updates…" : model.text)
                    HStack {
                        Spacer()
                        Button("Close", action: close)
                            .keyboardShortcut(.cancelAction)
                    }
                }
                .padding(16).frame(width: 300)
            default:
                UpdatePopoverView(model: model)
            }
        }.fixedSize()
    }
}

private struct InstallingAccessoryView: View {
    let installing: UpdateState.Installing

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 8) {
                Text("Restart Required")
                    .font(YENTypography.headline)

                Text("The update is ready. Please restart the application to complete the installation.")
                    .font(YENTypography.secondary)
                    .foregroundColor(.secondary)
                    .fixedSize(horizontal: false, vertical: true)

                if let item = installing.appcastItem, let releaseNotesURL = installing.releaseNotes?.url {
                    VStack(alignment: .leading, spacing: 4) {
                        Link(destination: releaseNotesURL) {
                            HStack(spacing: 6) {
                                Text("Version:")
                                    .foregroundColor(.secondary)
                                    .frame(width: 60, alignment: .trailing)
                                Text(item.displayVersionString)
                            }
                            .font(YENTypography.secondary)
                        }

                        if let date = item.date {
                            HStack(spacing: 6) {
                                Text("Released:")
                                    .foregroundColor(.secondary)
                                    .frame(width: 60, alignment: .trailing)
                                Text(date.formatted(date: .abbreviated, time: .omitted))
                            }
                            .font(YENTypography.secondary)
                        }
                    }
                    .textSelection(.enabled)
                }
            }
        }
    }
}
