import Cocoa
import Combine

protocol TerminalRestorable: Codable {
    static var selfKey: String { get }
    static var versionKey: String { get }
    static var version: Int { get }
    init(copy other: Self)

    /// Returns a base configuration to use when restoring terminal surfaces.
    /// Override this to provide custom environment variables or other configuration.
    var baseConfig: YEN.SurfaceConfiguration? { get }
}

extension TerminalRestorable {
    static var selfKey: String { "state" }
    static var versionKey: String { "version" }

    /// Default implementation returns nil (no custom base config).
    var baseConfig: YEN.SurfaceConfiguration? { nil }

    static func supportsCodedVersion(_ codedVersion: Int) -> Bool {
        codedVersion > 0 && codedVersion <= Self.version
    }

    init?(coder aDecoder: NSCoder) {
        let codedVersion = aDecoder.decodeInteger(forKey: Self.versionKey)
        guard Self.supportsCodedVersion(codedVersion) else {
            return nil
        }

        guard let v = aDecoder.decodeObject(of: CodableBridge<Self>.self, forKey: Self.selfKey) else {
            return nil
        }

        self.init(copy: v.value)
    }

    func encode(with coder: NSCoder) {
        coder.encode(Self.version, forKey: Self.versionKey)
        coder.encode(CodableBridge(self), forKey: Self.selfKey)
    }
}

/// The state stored for terminal window restoration.
class TerminalRestorableState: TerminalRestorable {
    class var version: Int { 9 }

    let focusedSurface: String?
    let surfaceTree: SplitTree<YEN.SurfaceView>
    let effectiveFullscreenMode: FullscreenMode?
    let tabColor: TerminalTabColor
    let titleOverride: String?
    let splitPaneLabels: [String: String]?
    /// Remote panes by UUID; restore reattaches each to its session.
    let remotePanes: RemotePanes.SavedIdentities?
    /// The part of the frame macOS restores that is room for the docked sidebar.
    let dockedSidebarExpansion: DockedSidebarWindowExpansion?
    /// macOS saves the group and the place of a tab, but not which one is selected.
    let isSelectedTab: Bool?

    enum CodingKeys: String, CodingKey {
        case focusedSurface
        case surfaceTree
        case effectiveFullscreenMode
        case tabColor
        case titleOverride
        case splitPaneLabels
        case remotePanes
        case dockedSidebarExpansion
        case isSelectedTab
    }

    init(from controller: TerminalController) {
        #if DEBUG && YEN_VT_DEBUG
        var tree = controller.surfaceTree
        var focus = controller.focusedSurface
        for pane in controller.surfaceTree where pane.isDeveloperSplit {
            tree = tree.removing(.leaf(view: pane))
        }
        if focus?.isDeveloperSplit == true { focus = tree.first }
        #else
        let tree = controller.surfaceTree
        let focus = controller.focusedSurface
        #endif
        self.focusedSurface = focus?.id.uuidString
        self.surfaceTree = tree
        self.effectiveFullscreenMode = controller.fullscreenStyle?.fullscreenMode
        self.tabColor = (controller.window as? TerminalWindow)?.tabColor ?? .none
        self.titleOverride = controller.titleOverride
        let labels = SplitPaneLabelPersistence.snapshot(for: tree)
        self.splitPaneLabels = labels.isEmpty ? nil : labels
        self.remotePanes = RemotePanes.snapshot(for: tree).map(RemotePanes.SavedIdentities.init)
        self.dockedSidebarExpansion = controller.terminalViewContainer?.dockedSidebarWindowExpansion
        self.isSelectedTab = controller.window.flatMap { window in
            window.tabGroup.map { $0.selectedWindow === window }
        }
    }

    required init(copy other: TerminalRestorableState) {
        self.surfaceTree = other.surfaceTree
        self.focusedSurface = other.focusedSurface
        self.effectiveFullscreenMode = other.effectiveFullscreenMode
        self.tabColor = other.tabColor
        self.titleOverride = other.titleOverride
        self.splitPaneLabels = other.splitPaneLabels
        self.remotePanes = other.remotePanes
        self.dockedSidebarExpansion = other.dockedSidebarExpansion
        self.isSelectedTab = other.isSelectedTab
    }

    required init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.focusedSurface = try container.decodeIfPresent(String.self, forKey: .focusedSurface)
        // Read before the tree: decoding the tree creates each pane's surface,
        // and a remote pane must get its attach command at creation.
        let remotePanes = try? container.decodeIfPresent(RemotePanes.SavedIdentities.self, forKey: .remotePanes)
        self.remotePanes = remotePanes
        self.surfaceTree = try RemotePanes.decodingTree(restoring: remotePanes?.entries) {
            try container.decode(SplitTree<YEN.SurfaceView>.self, forKey: .surfaceTree)
        }
        self.effectiveFullscreenMode = try container.decodeIfPresent(FullscreenMode.self, forKey: .effectiveFullscreenMode)
        self.tabColor = try container.decode(TerminalTabColor.self, forKey: .tabColor)
        self.titleOverride = try container.decodeIfPresent(String.self, forKey: .titleOverride)
        self.splitPaneLabels = try container.decodeIfPresent([String: String].self, forKey: .splitPaneLabels)
        self.dockedSidebarExpansion = try container.decodeIfPresent(
            DockedSidebarWindowExpansion.self, forKey: .dockedSidebarExpansion)
        self.isSelectedTab = try container.decodeIfPresent(Bool.self, forKey: .isSelectedTab)
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(focusedSurface, forKey: .focusedSurface)
        try container.encode(surfaceTree, forKey: .surfaceTree)
        try container.encodeIfPresent(effectiveFullscreenMode, forKey: .effectiveFullscreenMode)
        try container.encode(tabColor, forKey: .tabColor)
        try container.encodeIfPresent(titleOverride, forKey: .titleOverride)
        try container.encodeIfPresent(splitPaneLabels, forKey: .splitPaneLabels)
        try container.encodeIfPresent(remotePanes, forKey: .remotePanes)
        try container.encodeIfPresent(dockedSidebarExpansion, forKey: .dockedSidebarExpansion)
        try container.encodeIfPresent(isSelectedTab, forKey: .isSelectedTab)
    }
}

enum TerminalRestoreError: Error {
    case delegateInvalid
    case identifierUnknown
    case stateDecodeFailed
    case windowDidNotLoad
}

/// The NSWindowRestoration implementation that is called when a terminal window needs to be restored.
/// The encoding of a terminal window is handled elsewhere (usually NSWindowDelegate).
class TerminalWindowRestoration: NSObject, NSWindowRestoration {
    #if DEBUG && YEN_VT_DEBUG
    static let directOnlyKey = "YENDeveloperWindowWithoutRestorablePanes"
    #endif
    static func restoreWindow(
        withIdentifier identifier: NSUserInterfaceItemIdentifier,
        state: NSCoder,
        completionHandler: @escaping (NSWindow?, Error?) -> Void
    ) {
        // Verify the identifier is what we expect
        guard identifier == .init(String(describing: Self.self)) else {
            completionHandler(nil, TerminalRestoreError.identifierUnknown)
            return
        }

        // The app delegate is definitely setup by now. If it isn't our AppDelegate
        // then something is royally fucked up but protect against it anyhow.
        guard let appDelegate = NSApplication.shared.delegate as? AppDelegate else {
            completionHandler(nil, TerminalRestoreError.delegateInvalid)
            return
        }

        // If our configuration is "never" then we never restore the state
        // no matter what. Note its safe to use "yen.config" directly here
        // because window restoration is only ever invoked on app start so we
        // don't have to deal with config reloads.
        if appDelegate.yen.config.windowSaveState == "never" {
            completionHandler(nil, nil)
            return
        }

        #if DEBUG && YEN_VT_DEBUG
        if state.containsValue(forKey: directOnlyKey), state.decodeBool(forKey: directOnlyKey) {
            completionHandler(nil, nil)
            return
        }
        #endif

        // Decode the state. If we can't decode the state, then we can't restore.
        guard let state = TerminalRestorableState(coder: state) else {
            completionHandler(nil, TerminalRestoreError.stateDecodeFailed)
            return
        }

        // The window creation has to go through our terminalManager so that it
        // can be found for events from libyen. This uses the low-level
        // createWindow so that AppKit can place the window wherever it should
        // be.
        let c = TerminalController.init(
            appDelegate.yen,
            withSurfaceTree: state.surfaceTree)
        guard let window = c.window else {
            completionHandler(nil, TerminalRestoreError.windowDidNotLoad)
            return
        }

        // Restore our tab color
        (window as? TerminalWindow)?.tabColor = state.tabColor

        // Restore the tab title override
        c.titleOverride = state.titleOverride

        c.terminalViewContainer?.dockedSidebarWindowExpansion = state.dockedSidebarExpansion

        SplitPaneLabelPersistence.restore(state.splitPaneLabels ?? [:], to: c.surfaceTree)

        // Setup our restored state on the controller
        // Find the focused surface in surfaceTree
        if let focusedStr = state.focusedSurface {
            var foundView: YEN.SurfaceView?
            for view in c.surfaceTree where view.id.uuidString == focusedStr {
                foundView = view
                break
            }

            if let view = foundView {
                c.focusedSurface = view
                restoreFocus(to: view, inWindow: window)
            }
        }

        willRestore(window, isSelectedTab: state.isSelectedTab == true)
        completionHandler(window, nil)
        guard let mode = state.effectiveFullscreenMode, mode != .native else {
            // We let AppKit handle native fullscreen
            return
        }
        // Give the window to AppKit first, then adjust its frame and style
        // to minimise any visible frame changes.
        c.toggleFullscreen(mode: mode)
    }

    private static var restoredTabs: [(window: NSWindow, isSelected: Bool)] = []
    private static var restoreEnd: AnyCancellable?

    /// Selects the saved tab when macOS has put every window and its tabs back.
    static func willRestore(_ window: NSWindow, isSelectedTab: Bool) {
        restoredTabs.append((window, isSelectedTab))
        guard restoreEnd == nil else { return }
        restoreEnd = NotificationCenter.default
            .publisher(for: NSApplication.didFinishRestoringWindowsNotification)
            .sink { _ in selectSavedTabs() }
    }

    private static func selectSavedTabs() {
        for tab in restoredTabs where tab.isSelected {
            // A tab that was opened during the restore stays in front.
            guard let group = tab.window.tabGroup,
                  restoredTabs.contains(where: { $0.window === group.selectedWindow }) else { continue }
            group.selectedWindow = tab.window
        }
        restoredTabs = []
        restoreEnd = nil
    }

    /// This restores the focus state of the surfaceview within the given window. When restoring,
    /// the view isn't immediately attached to the window since we have to wait for SwiftUI to
    /// catch up. Therefore, we sit in an async loop waiting for the attachment to happen.
    private static func restoreFocus(to: YEN.SurfaceView, inWindow: NSWindow, attempts: Int = 0) {
        // For the first attempt, we schedule it immediately. Subsequent events wait a bit
        // so we don't just spin the CPU at 100%. Give up after some period of time.
        let after: DispatchTime
        if attempts == 0 {
            after = .now()
        } else if attempts > 40 {
            // 2 seconds, give up
            return
        } else {
            after = .now() + .milliseconds(50)
        }

        DispatchQueue.main.asyncAfter(deadline: after) {
            // If the view is not attached to a window yet then we repeat.
            guard let viewWindow = to.window else {
                restoreFocus(to: to, inWindow: inWindow, attempts: attempts + 1)
                return
            }

            // If the view is attached to some other window, we give up
            guard viewWindow == inWindow else { return }

            inWindow.makeFirstResponder(to)

            // If the window is main, then we also make sure it comes forward. This
            // prevents a bug found in #1177 where sometimes on restore the windows
            // would be behind other applications.
            if viewWindow.isMainWindow {
                viewWindow.orderFront(nil)
            }
        }
    }
}
