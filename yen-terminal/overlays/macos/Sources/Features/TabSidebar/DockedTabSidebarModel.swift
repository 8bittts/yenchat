import Cocoa
import Combine
import SwiftUI

@MainActor
final class DockedTabSidebarModel: TabSidebarDataSource {
    private weak var hostWindow: NSWindow?
    private let isOnScreen: @MainActor (NSWindow) -> Bool
    private lazy var observationSession = TabSidebarObservationSession { [weak self] in
        self?.refreshTabs(rescan: false)
    }
    private var refreshTimer: Timer?
    private var railVisible = true
    private var occlusionObserver: NSObjectProtocol?
    #if DEBUG
    var testingMetadataScanCount: Int { observationSession.testingMetadataScanCount }
    #endif

    init(isOnScreen: @escaping @MainActor (NSWindow) -> Bool = { $0.occlusionState.contains(.visible) }) {
        self.isOnScreen = isOnScreen
    }

    func attach(to window: NSWindow?) {
        hostWindow = window
        observeOcclusion(of: window)
        followScreen()
        refreshTabs()
    }

    func setVisible(_ visible: Bool) {
        railVisible = visible
        followScreen()
        if visible { refreshTabs() } else { updateTabsIfNeeded([]) }
    }

    override var commandTargetWindow: NSWindow? { hostWindow }

    /// A rail is showing only while its window is on screen: a background
    /// tab, a minimized window or one on another Space is not.
    nonisolated static func isShowing(railVisible: Bool, hasWindow: Bool, windowOnScreen: Bool) -> Bool {
        railVisible && hasWindow && windowOnScreen
    }

    /// Every tab of a docked window has its own rail, so a rail follows the
    /// tabs only while it shows. A hidden one keeps its last rows, and the
    /// session reads them again when it attaches.
    private func followScreen() {
        let showing = Self.isShowing(
            railVisible: railVisible,
            hasWindow: hostWindow != nil,
            windowOnScreen: hostWindow.map(isOnScreen) ?? false
        )
        hostsSection.setShowing(showing)
        stopRefreshTimer()
        guard showing else {
            observationSession.detach()
            return
        }
        observationSession.attach(to: hostWindow)
        startRefreshTimer()
    }

    private func observeOcclusion(of window: NSWindow?) {
        if let occlusionObserver { NotificationCenter.default.removeObserver(occlusionObserver) }
        occlusionObserver = nil
        guard let window else { return }
        occlusionObserver = NotificationCenter.default.addObserver(
            forName: NSWindow.didChangeOcclusionStateNotification,
            object: window,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.followScreen() }
        }
    }

    override func newTab() {
        guard let controller = hostWindow?.windowController as? TerminalController else { return }
        controller.newTab(nil)
    }

    private func refreshTabs(rescan: Bool = true) {
        guard let hostWindow else {
            updateTabsIfNeeded([])
            return
        }
        if rescan { observationSession.rescanObservedWindows() }
        updateTabsIfNeeded(TabSidebarController.items(for: hostWindow))
    }

    private func startRefreshTimer() {
        refreshTimer = Timer.scheduledTimer(
            withTimeInterval: TabSidebarController.metadataFallbackRefreshInterval,
            repeats: true
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.refreshTabs()
            }
        }
        refreshTimer?.tolerance = TabSidebarController.metadataFallbackRefreshTolerance
    }

    private func stopRefreshTimer() {
        refreshTimer?.invalidate()
        refreshTimer = nil
    }

    deinit {
        MainActor.assumeIsolated {
            if let occlusionObserver { NotificationCenter.default.removeObserver(occlusionObserver) }
            hostsSection.setShowing(false)
            stopRefreshTimer()
            observationSession.detach()
        }
    }
}
