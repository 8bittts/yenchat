import Cocoa
import SwiftUI
import Combine

/// A base class for windows that can contain YEN windows. This base class implements
/// the bare minimum functionality that every terminal window in YEN should implement.
///
/// Usage: Specify this as the base class of your window controller for the window that contains
/// a terminal. The window controller must also be the window delegate OR the window delegate
/// functions on this base class must be called by your own custom delegate. For the terminal
/// view the TerminalView SwiftUI view must be used and this class is the view model and
/// delegate.
///
/// Special considerations to implement:
///
///   - Fullscreen: you must manually listen for the right notification and implement the
///   callback that calls toggleFullscreen on this base class.
///
/// Notably, things this class does NOT implement (not exhaustive):
///
///   - Tabbing, because there are many ways to get tabbed behavior in macOS and we
///   don't want to be opinionated about it.
///   - Window restoration or save state
///   - Window visual styles (such as titlebar colors)
///
/// The primary idea of all the behaviors we don't implement here are that subclasses may not
/// want these behaviors.
class BaseTerminalController: NSWindowController,
                              NSWindowDelegate,
                              TerminalViewDelegate,
                              TerminalViewModel,
                              ClipboardConfirmationViewDelegate,
                              FullscreenDelegate {
    /// Weak surface-to-controller ownership independent of AppKit's transient
    /// view and window attachment state.
    private static let surfaceControllers =
        NSMapTable<YEN.SurfaceView, BaseTerminalController>.weakToWeakObjects()

    /// The app instance that this terminal view will represent.
    let yen: YEN.App

    /// The currently focused surface.
    var focusedSurface: YEN.SurfaceView? {
        didSet { syncFocusToSurfaceTree() }
    }

    /// The tree of splits within this terminal window.
    @Published var surfaceTree: SplitTree<YEN.SurfaceView> = .init() {
        didSet {
            Self.updateSurfaceControllers(self, from: oldValue, to: surfaceTree)
            surfaceTreeDidChange(from: oldValue, to: surfaceTree)
        }
    }

    /// This can be set to show/hide the command palette.
    @Published var commandPaletteIsShowing: Bool = false

    /// True when any surface in this controller currently has an active bell.
    @Published private(set) var bell: Bool = false

    /// Whether the terminal surface should focus when the mouse is over it.
    var focusFollowsMouse: Bool {
        self.derivedConfig.focusFollowsMouse
    }

    /// Non-nil when an alert is active so we don't overlap multiple.
    private var alert: NSAlert?

    /// The clipboard confirmation window, if shown.
    private var clipboardConfirmation: ClipboardConfirmationController?

    /// Fullscreen state management.
    private(set) var fullscreenStyle: FullscreenStyle?

    /// Event monitor (see individual events for why)
    private var eventMonitor: Any?

    /// Cache previously applied appearance to avoid unnecessary updates
    private var appliedDarkMode: Bool?

    /// The configuration derived from the YEN config so we don't need to rely on references.
    private var derivedConfig: DerivedConfig

    /// Track whether background is forced opaque (true) or using config transparency (false)
    var isBackgroundOpaque: Bool = false

    /// The cancellables related to our focused surface.
    private var focusedSurfaceCancellables: Set<AnyCancellable> = []

    /// Cancellable for aggregating bell state across all surfaces in this controller.
    private var bellStateCancellable: AnyCancellable?

    /// Cancellable for clipboard confirmation requests from surfaces in this controller.
    private var clipboardConfirmationCancellable: AnyCancellable?

    /// An override title for the tab/window set by the user via prompt_tab_title.
    /// When set, this takes precedence over the computed title from the terminal.
    var titleOverride: String? {
        didSet {
            applyTitleToWindow()
            NSApp.invalidateRestorableState()
            window?.invalidateRestorableState()
        }
    }

    /// The last computed title from the focused surface (without the override).
    private var lastComputedTitle: String = "YEN"

    /// The time that undo/redo operations that contain running ptys are valid for.
    var undoExpiration: Duration {
        yen.config.undoTimeout
    }

    /// The undo manager for this controller is the undo manager of the window,
    /// which we set via the delegate method.
    override var undoManager: ExpiringUndoManager? {
        // This should be set via the delegate method windowWillReturnUndoManager
        if let result = window?.undoManager as? ExpiringUndoManager {
            return result
        }

        // If the window one isn't set, we fallback to our global one.
        if let appDelegate = NSApplication.shared.delegate as? AppDelegate {
            return appDelegate.undoManager
        }

        return nil
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported for this view")
    }

    init(_ yen: YEN.App,
         baseConfig base: YEN.SurfaceConfiguration? = nil,
         surfaceTree tree: SplitTree<YEN.SurfaceView>? = nil
    ) {
        self.yen = yen
        self.derivedConfig = DerivedConfig(yen.config)

        super.init(window: nil)

        // Initialize our initial surface.
        guard let factory = yen.paneFactory else { preconditionFailure("app must be loaded") }
        self.surfaceTree = tree ?? .init(view: factory.make(base))
        Self.updateSurfaceControllers(self, from: .init(), to: surfaceTree)

        // Setup our bell state for the window
        setupBellNotificationPublisher()
        setupClipboardConfirmationPublisher()

        // Setup our notifications for behaviors
        let center = NotificationCenter.default
        center.addObserver(
            self,
            selector: #selector(didChangeScreenParametersNotification),
            name: NSApplication.didChangeScreenParametersNotification,
            object: nil)
        center.addObserver(
            self,
            selector: #selector(yenConfigDidChangeBase(_:)),
            name: .yenConfigDidChange,
            object: nil)
        center.addObserver(
            self,
            selector: #selector(yenCommandPaletteDidToggle(_:)),
            name: .yenCommandPaletteDidToggle,
            object: nil)
        center.addObserver(
            self,
            selector: #selector(yenMaximizeDidToggle(_:)),
            name: .yenMaximizeDidToggle,
            object: nil)

        // Splits
        center.addObserver(
            self,
            selector: #selector(yenDidCloseSurface(_:)),
            name: YEN.Notification.yenCloseSurface,
            object: nil)
        center.addObserver(
            self,
            selector: #selector(yenDidNewSplit(_:)),
            name: YEN.Notification.yenNewSplit,
            object: nil)
        center.addObserver(
            self,
            selector: #selector(yenDidEqualizeSplits(_:)),
            name: YEN.Notification.didEqualizeSplits,
            object: nil)
        center.addObserver(
            self,
            selector: #selector(yenDidFocusSplit(_:)),
            name: YEN.Notification.yenFocusSplit,
            object: nil)
        center.addObserver(
            self,
            selector: #selector(yenDidToggleSplitZoom(_:)),
            name: YEN.Notification.didToggleSplitZoom,
            object: nil)
        center.addObserver(
            self,
            selector: #selector(yenDidResizeSplit(_:)),
            name: YEN.Notification.didResizeSplit,
            object: nil)
        center.addObserver(
            self,
            selector: #selector(yenDidPresentTerminal(_:)),
            name: YEN.Notification.yenPresentTerminal,
            object: nil)
        center.addObserver(
            self,
            selector: #selector(yenSurfaceDragEndedNoTarget(_:)),
            name: .yenSurfaceDragEndedNoTarget,
            object: nil)

        // Listen for local events that we need to know of outside of
        // single surface handlers.
        self.eventMonitor = NSEvent.addLocalMonitorForEvents(
            matching: [.flagsChanged]
        ) { [weak self] event in self?.localEventHandler(event) }
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        undoManager?.removeAllActions(withTarget: self)
        if let eventMonitor {
            NSEvent.removeMonitor(eventMonitor)
        }
    }

    // MARK: Methods

    /// Finds the controller whose split tree owns the given surface.
    ///
    /// A surface's `window` can briefly be nil or point at its previous window
    /// while AppKit is attaching or moving a native tab. Callers performing
    /// lifecycle operations must use tree ownership rather than that transient
    /// view relationship.
    static func controller(owning surface: YEN.SurfaceView) -> BaseTerminalController? {
        if let controller = surfaceControllers.object(forKey: surface),
           controller.surfaceTree.contains(surface) {
            return controller
        }

        if let controller = surface.window?.windowController as? BaseTerminalController,
           controller.surfaceTree.contains(surface) {
            return controller
        }

        return NSApp.windows
            .compactMap { $0.windowController as? BaseTerminalController }
            .first { $0.surfaceTree.contains(surface) }
    }

    private static func updateSurfaceControllers(
        _ controller: BaseTerminalController,
        from oldTree: SplitTree<YEN.SurfaceView>,
        to newTree: SplitTree<YEN.SurfaceView>
    ) {
        for surface in oldTree where !newTree.contains(surface) {
            #if DEBUG && YEN_VT_DEBUG
            surface.detachDirect(from: controller)
            #endif
            if surfaceControllers.object(forKey: surface) === controller {
                surfaceControllers.removeObject(forKey: surface)
            }
        }

        for surface in newTree {
            surfaceControllers.setObject(controller, forKey: surface)
            #if DEBUG && YEN_VT_DEBUG
            if surface.isDeveloperSplit, !oldTree.contains(surface) {
                surface.mountDirect(in: controller)
            }
            #endif
        }
    }

    /// Create a new split.
    @discardableResult
    func newSplit(
        at oldView: YEN.SurfaceView,
        direction: SplitTree<YEN.SurfaceView>.NewDirection,
        baseConfig config: YEN.SurfaceConfiguration? = nil
    ) -> YEN.SurfaceView? {
        guard let factory = yen.paneFactory else { return nil }
        #if DEBUG && YEN_VT_DEBUG
        guard !oldView.isDeveloperSplit else { return nil }
        #endif
        return insertSplit(at: oldView, direction: direction) { factory.make(config) }
    }

    func insertSplit(
        at oldView: YEN.SurfaceView,
        direction: SplitTree<YEN.SurfaceView>.NewDirection,
        make: () throws -> YEN.SurfaceView
    ) rethrows -> YEN.SurfaceView? {
        guard surfaceTree.root?.node(view: oldView) != nil else { return nil }
        let newView = try make()
        #if DEBUG && YEN_VT_DEBUG
        if newView.isDeveloperSplit {
            guard case .right = direction,
                  let app = NSApp.delegate as? AppDelegate,
                  let (owner, anchor) = app.directSplitTarget,
                  owner === self, anchor === oldView else {
                newView.cancelDirect()
                return nil
            }
        }
        #endif

        // Do the split
        let newTree: SplitTree<YEN.SurfaceView>
        do {
            newTree = try surfaceTree.inserting(
                view: newView,
                at: oldView,
                direction: direction)
        } catch {
            // If splitting fails for any reason (it should not), then we just log
            // and return. The new view we created will be deinitialized, which
            // does not end its session.
            YEN.logger.warning("failed to insert split: \(error, privacy: .public)")
            #if DEBUG && YEN_VT_DEBUG
            if newView.isDeveloperSplit {
                newView.cancelDirect()
                return nil
            }
            #endif
            PersistentSessions.paneLeftTree(newView.id, undoExpiration: .zero)
            return nil
        }

        replaceSurfaceTree(
            newTree,
            moveFocusTo: newView,
            moveFocusFrom: oldView,
            undoAction: "New Pane")

        return newView
    }

    /// Move focus to a surface view.
    func focusSurface(_ view: YEN.SurfaceView) {
        // Check if target surface is in our tree
        guard surfaceTree.contains(view) else { return }

        // Move focus to the target surface and activate the window/app
        DispatchQueue.main.async {
            YEN.moveFocus(to: view)
            view.window?.makeKeyAndOrderFront(nil)
            if !NSApp.isActive {
                NSApp.activate(ignoringOtherApps: true)
            }
        }
    }

    /// Called when the surfaceTree variable changed.
    ///
    /// Subclasses should call super first.
    func surfaceTreeDidChange(from: SplitTree<YEN.SurfaceView>, to: SplitTree<YEN.SurfaceView>) {
        for surfaceView in from where !to.contains(surfaceView) {
            cancelPendingClipboardConfirmation(for: surfaceView)
            #if DEBUG && YEN_VT_DEBUG
            if surfaceView.isDeveloperSplit { continue }
            #endif
            PersistentSessions.paneLeftTree(surfaceView.id, clientEnded: surfaceView.processExited, undoExpiration: undoExpiration)

            // Focus syncs only over the tree, so a closed pane would keep its
            // secure input. The engine can be inside a key callback of this
            // pane now, and it closes an exited pane again on a key release.
            DispatchQueue.main.async {
                guard Self.surfaceControllers.object(forKey: surfaceView) == nil,
                      !surfaceView.processExited else { return }
                surfaceView.focusDidChange(false)
            }
        }

        // If our surface tree becomes empty then we have no focused surface.
        if to.isEmpty {
            focusedSurface = nil
        } else if let focusedSurface, !to.contains(focusedSurface) {
            // SwiftUI reports a new focus late, and never for a hidden window.
            // Until then this reference would keep the closed pane's terminal
            // open and the next close would send focus back to it.
            focusedSurfaceDidChange(to: Self.heir(of: focusedSurface, from: from, to: to))
        }
        syncSurfaceTreeOcclusionState()
        window?.invalidateRestorableState()
    }

    /// The pane that takes over from one that left the tree: the closest
    /// earlier pane that stays, or else the closest later one, as in
    /// `findNextFocusTargetAfterClosing(node:)`.
    private static func heir(
        of surface: YEN.SurfaceView,
        from: SplitTree<YEN.SurfaceView>,
        to: SplitTree<YEN.SurfaceView>
    ) -> YEN.SurfaceView? {
        let panes = Array(from)
        let index = panes.firstIndex { $0 === surface } ?? panes.endIndex
        return panes[..<index].last { to.contains($0) }
            ?? panes[index...].first { to.contains($0) }
            ?? to.first
    }

    /// Update all surfaces with the focus state. This ensures that libyen has an accurate view about
    /// what surface is focused. This must be called whenever a surface OR window changes focus.
    func syncFocusToSurfaceTree() {
        var newlyFocused: YEN.SurfaceView?
        for surfaceView in surfaceTree {
            // Our focus state requires that this window is key and our currently
            // focused surface is the surface in this view.
            #if DEBUG && YEN_VT_DEBUG
            if surfaceView.isDeveloperSplit {
                surfaceView.focusDidChange(window?.isKeyWindow == true &&
                    surfaceView === focusedSurface && surfaceView.developerHasFocus)
                continue
            }
            #endif
            let focused: Bool = (window?.isKeyWindow ?? false) &&
                surfaceView == focusedSurface &&
                surfaceView.isFirstResponder
            surfaceView.focusDidChange(focused)
            if focused { newlyFocused = surfaceView }
        }

        if let newlyFocused {
            presentPendingClipboardConfirmation(for: newlyFocused)
        }
    }

    func confirmCloseAsync(
        messageText: String,
        informativeText: String,
        confirmButtonTitle: String = "Close",
    ) async -> NSApplication.ModalResponse? {
        // If we already have an alert, we need to wait for that one.
        guard alert == nil else { return nil }

        // If there is no window to attach the modal then we assume success
        // since we'll never be able to show the modal.
        guard let window else {
            return .OK
        }

        // If we need confirmation by any, show one confirmation for all windows
        // in the tab group.
        let alert = NSAlert()
        alert.messageText = messageText
        alert.informativeText = informativeText
        alert.addButton(withTitle: confirmButtonTitle)
        alert.addButton(withTitle: "Cancel")
        alert.alertStyle = .warning
        // Store our alert so we only ever show one.
        self.alert = alert
        defer {
            // This is important so that we avoid losing focus when Stage
            // Manager is used (#8336)
            alert.window.orderOut(nil)
            self.alert = nil
        }
        return await alert.beginSheetModal(for: window)
    }

    func confirmClose(
        messageText: String,
        informativeText: String,
        confirmButtonTitle: String = "Close",
        completion: @escaping () -> Void
    ) {
        Task {
            guard let response = await confirmCloseAsync(messageText: messageText, informativeText: informativeText, confirmButtonTitle: confirmButtonTitle) else {
                // The question is already open, and only its answer may close.
                return
            }
            if [.alertFirstButtonReturn, .OK].contains(response) {
                completion()
            }
        }
    }

    /// Prompt the user to change the tab/window title.
    func promptTabTitle() {
        guard let window else { return }

        let alert = NSAlert()
        alert.messageText = "Rename Tab"
        alert.informativeText = "Leave blank to restore the default."
        alert.alertStyle = .informational

        let textField = NSTextField(frame: NSRect(x: 0, y: 0, width: 250, height: 24))
        textField.stringValue = titleOverride ?? window.title
        alert.accessoryView = textField

        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")

        alert.window.initialFirstResponder = textField

        alert.beginSheetModal(for: window) { [weak self] response in
            guard let self else { return }
            guard response == .alertFirstButtonReturn else { return }

            let newTitle = textField.stringValue
            if newTitle.isEmpty {
                self.titleOverride = nil
            } else {
                self.titleOverride = newTitle
            }
        }
    }

    /// Close a surface from a view.
    func closeSurface(
        _ view: YEN.SurfaceView,
        withConfirmation: Bool = true
    ) {
        guard let node = surfaceTree.root?.node(view: view) else { return }
        closeSurface(node, withConfirmation: withConfirmation)
    }

    /// Close a surface node (which may contain splits), requesting confirmation if necessary.
    ///
    /// This will also insert the proper undo stack information in.
    func closeSurface(
        _ node: SplitTree<YEN.SurfaceView>.Node,
        withConfirmation: Bool = true
    ) {
        // This node must be part of our tree
        guard surfaceTree.contains(node) else { return }

        // If the child process is not alive, then we exit immediately
        guard withConfirmation else {
            removeSurfaceNode(node)
            return
        }

        // Confirm close. We use an NSAlert instead of a SwiftUI confirmationDialog
        // due to SwiftUI bugs (see YEN #560). To repeat from #560, the bug is that
        // confirmationDialog allows the user to Cmd-W close the alert, but when doing
        // so SwiftUI does not update any of the bindings to note that window is no longer
        // being shown, and provides no callback to detect this.
        confirmClose(
            messageText: "Close Terminal?",
            informativeText: "The terminal still has a running process. If you close the terminal the process will be killed."
        ) { [weak self] in
            if let self {
                self.removeSurfaceNode(node)
            }
        }
    }

    // MARK: Split Tree Management

    /// Find the next surface to focus when a node is being closed.
    /// Goes to previous split unless we're the leftmost leaf, then goes to next.
    private func findNextFocusTargetAfterClosing(node: SplitTree<YEN.SurfaceView>.Node) -> YEN.SurfaceView? {
        guard let root = surfaceTree.root else { return nil }

        // If we're the leftmost, then we move to the next surface after closing.
        // Otherwise, we move to the previous.
        if root.leftmostLeaf() == node.leftmostLeaf() {
            return surfaceTree.focusTarget(for: .next, from: node)
        } else {
            return surfaceTree.focusTarget(for: .previous, from: node)
        }
    }

    /// Remove a node from the surface tree and move focus appropriately.
    ///
    /// This also updates the undo manager to support restoring this node.
    ///
    /// This does no confirmation and assumes confirmation is already done.
    private func removeSurfaceNode(_ node: SplitTree<YEN.SurfaceView>.Node) {
        // Move focus if the closed surface was focused and we have a next target
        let nextFocus: YEN.SurfaceView? = if node.contains(
            where: { $0 == focusedSurface }
        ) {
            findNextFocusTargetAfterClosing(node: node)
        } else {
            nil
        }

        replaceSurfaceTree(
            surfaceTree.removing(node),
            // When a non-focused surface is removed and this window stays as the key window,
            // we should refocus the `focusedSurface` to make sure the window's firstResponder remains as it is.
            //
            // This is a weird workaround, since `resignFirstResponder` wasn't called on `focusedSurface` after drag,
            // but the first responder became the window itself.
            moveFocusTo: nextFocus ?? focusedSurface,
            undoAction: "Close Terminal"
        )
    }

    func replaceSurfaceTree(
        _ newTree: SplitTree<YEN.SurfaceView>,
        moveFocusTo newView: YEN.SurfaceView? = nil,
        moveFocusFrom oldView: YEN.SurfaceView? = nil,
        undoAction: String? = nil
    ) {
        // Setup our new split tree
        let oldTree = surfaceTree
        surfaceTree = newTree
        if let newView {
            DispatchQueue.main.async {
                YEN.moveFocus(to: newView, from: oldView)
            }
        }

        // Setup our undo
        guard let undoManager else { return }
        if let undoAction {
            undoManager.setActionName(undoAction)
        }

        undoManager.registerUndo(
            withTarget: self,
            expiresAfter: undoExpiration
        ) { target in
            target.surfaceTree = oldTree
            if let oldView {
                DispatchQueue.main.async {
                    YEN.moveFocus(to: oldView, from: target.focusedSurface)
                }
            }

            undoManager.registerUndo(
                withTarget: target,
                expiresAfter: target.undoExpiration
            ) { target in
                target.replaceSurfaceTree(
                    newTree,
                    moveFocusTo: newView,
                    moveFocusFrom: target.focusedSurface,
                    undoAction: undoAction)
            }
        }
    }

    // MARK: Notifications

    /// A display came, went or changed its size.
    @objc func didChangeScreenParametersNotification(_ notification: Notification) {
        guard let window, window.isVisible else { return }

        // We ignore fullscreen windows because macOS automatically resizes
        // those back to the fullscreen bounds.
        guard !window.yenIsEffectivelyFullscreen else { return }

        if let style = fullscreenStyle as? NonNativeFullscreen, style.isFullscreen {
            style.refill()
            return
        }

        let frame = YENGeometryClamp.reachable(window.frame)
        if frame != window.frame { window.setFrame(frame, display: true) }
    }

    @objc private func yenConfigDidChangeBase(_ notification: Notification) {
        // We only care if the configuration is a global configuration, not a
        // surface-specific one.
        guard notification.object == nil else { return }

        // Get our managed configuration object out
        guard let config = notification.userInfo?[
            Notification.Name.YENConfigChangeKey
        ] as? YEN.Config else { return }

        // Update our derived config
        self.derivedConfig = DerivedConfig(config)
    }

    @objc private func yenCommandPaletteDidToggle(_ notification: Notification) {
        guard let surfaceView = notification.object as? YEN.SurfaceView else { return }
        guard surfaceTree.contains(surfaceView) else { return }
        toggleCommandPalette(nil)
    }

    @objc private func yenMaximizeDidToggle(_ notification: Notification) {
        guard let window else { return }
        guard let surfaceView = notification.object as? YEN.SurfaceView else { return }
        guard surfaceTree.contains(surfaceView) else { return }
        window.zoom(nil)
    }

    @objc private func yenDidCloseSurface(_ notification: Notification) {
        guard let target = notification.object as? YEN.SurfaceView else { return }
        guard let node = surfaceTree.root?.node(view: target) else { return }
        closeSurface(
            node,
            withConfirmation: RemotePanes.closeNeedsConfirmation(paneID: target.id, engineNeedsConfirm: (notification.userInfo?["process_alive"] as? Bool) ?? false))
    }

    @objc private func yenDidNewSplit(_ notification: Notification) {
        // The target must be within our tree
        guard let oldView = notification.object as? YEN.SurfaceView else { return }
        guard surfaceTree.root?.node(view: oldView) != nil else { return }

        // Notification must contain our base config
        let configAny = notification.userInfo?[YEN.Notification.NewSurfaceConfigKey]
        let config = configAny as? YEN.SurfaceConfiguration

        guard let direction = notification.userInfo?["direction"] as? TerminalCommand.Direction else { return }
        let splitDirection: SplitTree<YEN.SurfaceView>.NewDirection
        switch direction {
        case .right: splitDirection = .right
        case .left: splitDirection = .left
        case .down: splitDirection = .down
        case .up: splitDirection = .up
        }

        newSplit(at: oldView, direction: splitDirection, baseConfig: config)
    }

    @objc private func yenDidEqualizeSplits(_ notification: Notification) {
        guard let target = notification.object as? YEN.SurfaceView else { return }

        // Check if target surface is in current controller's tree
        guard surfaceTree.contains(target) else { return }

        // Equalize the splits
        surfaceTree = surfaceTree.equalized()
    }

    @objc private func yenDidFocusSplit(_ notification: Notification) {
        // The target must be within our tree
        guard let target = notification.object as? YEN.SurfaceView else { return }
        guard surfaceTree.root?.node(view: target) != nil else { return }

        // Get the direction from the notification
        guard let directionAny = notification.userInfo?[YEN.Notification.SplitDirectionKey] else { return }
        guard let direction = directionAny as? YEN.SplitFocusDirection else { return }

        // Find the node for the target surface
        guard let targetNode = surfaceTree.root?.node(view: target) else { return }

        // Find the next surface to focus
        guard let nextSurface = surfaceTree.focusTarget(for: direction.toSplitTreeFocusDirection(), from: targetNode) else {
            return
        }

        if surfaceTree.zoomed != nil {
            if derivedConfig.splitPreserveZoom.contains(.navigation) {
                surfaceTree = SplitTree(
                    root: surfaceTree.root,
                    zoomed: surfaceTree.root?.node(view: nextSurface))
            } else {
                surfaceTree = SplitTree(root: surfaceTree.root, zoomed: nil)
            }
        }

        // Move focus to the next surface
        DispatchQueue.main.async {
            YEN.moveFocus(to: nextSurface, from: target)
        }
    }

    @objc private func yenDidToggleSplitZoom(_ notification: Notification) {
        // The target must be within our tree
        guard let target = notification.object as? YEN.SurfaceView else { return }
        guard let targetNode = surfaceTree.root?.node(view: target) else { return }

        // Toggle the zoomed state
        if surfaceTree.zoomed == targetNode {
            // Already zoomed, unzoom it
            surfaceTree = SplitTree(root: surfaceTree.root, zoomed: nil)
        } else {
            // We require that the split tree have splits
            guard surfaceTree.isSplit else { return }

            // Not zoomed or different node zoomed, zoom this node
            surfaceTree = SplitTree(root: surfaceTree.root, zoomed: targetNode)
        }

        // Move focus to our window. Importantly this ensures that if we click the
        // reset zoom button in a tab bar of an unfocused tab that we become focused.
        window?.makeKeyAndOrderFront(nil)

        // Ensure focus stays on the target surface. We lose focus when we do
        // this so we need to grab it again.
        DispatchQueue.main.async {
            YEN.moveFocus(to: target)
        }
    }

    @objc private func yenDidResizeSplit(_ notification: Notification) {
        // The target must be within our tree
        guard let target = notification.object as? YEN.SurfaceView else { return }
        guard let targetNode = surfaceTree.root?.node(view: target) else { return }

        // Extract direction and amount from notification
        guard let directionAny = notification.userInfo?[YEN.Notification.ResizeSplitDirectionKey] else { return }
        guard let direction = directionAny as? YEN.SplitResizeDirection else { return }

        guard let amountAny = notification.userInfo?[YEN.Notification.ResizeSplitAmountKey] else { return }
        guard let amount = amountAny as? UInt16 else { return }

        // Convert YEN.SplitResizeDirection to SplitTree.Spatial.Direction
        let spatialDirection: SplitTree<YEN.SurfaceView>.Spatial.Direction
        switch direction {
        case .up: spatialDirection = .up
        case .down: spatialDirection = .down
        case .left: spatialDirection = .left
        case .right: spatialDirection = .right
        }

        // Use viewBounds for the spatial calculation bounds
        let bounds = CGRect(origin: .zero, size: surfaceTree.viewBounds())

        // Perform the resize using the new SplitTree resize method
        do {
            surfaceTree = try surfaceTree.resizing(node: targetNode, by: amount, in: spatialDirection, with: bounds)
        } catch {
            YEN.logger.warning("failed to resize split: \(error, privacy: .public)")
        }
    }

    @objc private func yenDidPresentTerminal(_ notification: Notification) {
        guard let target = notification.object as? YEN.SurfaceView else { return }
        guard surfaceTree.contains(target) else { return }

        // Bring the window to front and focus the surface.
        window?.makeKeyAndOrderFront(nil)

        // We use a small delay to ensure this runs after any UI cleanup
        // (e.g., command palette restoring focus to its original surface).
        YEN.moveFocus(to: target)
        YEN.moveFocus(to: target, delay: 0.1)

        // Show a brief highlight to help the user locate the presented terminal.
        target.highlight()
    }

    @objc private func yenSurfaceDragEndedNoTarget(_ notification: Notification) {
        guard let target = notification.object as? YEN.SurfaceView else { return }
        guard let targetNode = surfaceTree.root?.node(view: target) else { return }
        #if DEBUG && YEN_VT_DEBUG
        if target.isDeveloperSplit {
            NSSound.beep()
            return
        }
        #endif

        // If our tree isn't split, then we never create a new window, because
        // it is already a single split.
        guard surfaceTree.isSplit else { return }

        // If we are removing our focused surface then we move it. We need to
        // keep track of our old one so undo sends focus back to the right place.
        let oldFocusedSurface = focusedSurface
        if focusedSurface == target {
            focusedSurface = findNextFocusTargetAfterClosing(node: targetNode)
        }

        // Remove the surface from our tree
        let removedTree = surfaceTree.removing(targetNode)

        // Create a new tree with the dragged surface and open a new window
        let newTree = SplitTree<YEN.SurfaceView>(view: target)

        // Treat our undo below as a full group.
        undoManager?.beginUndoGrouping()
        undoManager?.setActionName("Move Pane")
        defer {
            undoManager?.endUndoGrouping()
        }

        replaceSurfaceTree(removedTree, moveFocusFrom: oldFocusedSurface)
        _ = TerminalController.newWindow(
            yen,
            tree: newTree,
            position: notification.userInfo?[Notification.Name.yenSurfaceDragEndedNoTargetPointKey] as? NSPoint,
            confirmUndo: false,
            inheritBackgroundOpacity: isBackgroundOpaque)
    }

    // MARK: Local Events

    private func localEventHandler(_ event: NSEvent) -> NSEvent? {
        return switch event.type {
        case .flagsChanged:
            localEventFlagsChanged(event)

        default:
            event
        }
    }

    private func localEventFlagsChanged(_ event: NSEvent) -> NSEvent? {
        var surfaces: [YEN.SurfaceView] = surfaceTree.map { $0 }

        // If we're the main window receiving key input, then we want to avoid
        // calling this on our focused surface because that'll trigger a double
        // flagsChanged call.
        if NSApp.mainWindow == window {
            surfaces = surfaces.filter { $0 != focusedSurface }
        }

        for surface in surfaces {
            surface.flagsChanged(with: event)
        }

        return event
    }

    // MARK: TerminalViewDelegate

    func focusedSurfaceDidChange(to: YEN.SurfaceView?) {
        let lastFocusedSurface = focusedSurface
        focusedSurface = to

        // Important to cancel any prior subscriptions
        focusedSurfaceCancellables = []

        // Setup our title listener. If we have a focused surface we always use that.
        // Otherwise, we try to use our last focused surface. In either case, we only
        // want to care if the surface is in the tree so we don't listen to titles of
        // closed surfaces.
        if let titleSurface = focusedSurface ?? lastFocusedSurface,
           surfaceTree.contains(titleSurface) {
            // If we have a surface, we want to listen for title changes.
            titleSurface.$title
                .combineLatest(titleSurface.$bell)
                .map { [weak self, weak titleSurface] in guard let self else { return "" }; return self.computeTitle(title: RemotePanes.tabTitle($0, for: titleSurface, in: self), bell: $1) }
                .sink { [weak self] in self?.titleDidChange(to: $0) }
                .store(in: &focusedSurfaceCancellables)
        } else {
            // There is no surface to listen to titles for.
            titleDidChange(to: "YEN")
        }

        // When our focus changes, we update our window appearance based on the
        // currently focused surface.
        guard let focusedSurface else { return }
        syncAppearance()

        // We also want to get notified of certain changes to update our appearance.
        focusedSurface.$derivedConfig
            .dropFirst()
            .sink { [weak self, weak focusedSurface] _ in self?.syncAppearanceOnPropertyChange(focusedSurface) }
            .store(in: &focusedSurfaceCancellables)
        focusedSurface.$backgroundColor
            .dropFirst()
            .sink { [weak self, weak focusedSurface] _ in self?.syncAppearanceOnPropertyChange(focusedSurface) }
            .store(in: &focusedSurfaceCancellables)
    }

    private func syncAppearanceOnPropertyChange(_ surface: YEN.SurfaceView?) {
        guard let surface else { return }
        DispatchQueue.main.async { [weak self, weak surface] in
            guard let surface else { return }
            guard let self else { return }
            guard self.focusedSurface == surface else { return }
            self.syncAppearance()
        }
    }

    private func computeTitle(title: String, bell: Bool) -> String {
        var result = title
        if bell && yen.config.bellFeatures.contains(.title) {
            result = "🔔 \(result)"
        }

        return result
    }

    private func titleDidChange(to: String) {
        lastComputedTitle = to
        applyTitleToWindow()
    }

    private func applyTitleToWindow() {
        guard let window else { return }

        if let titleOverride {
            window.title = computeTitle(
                title: RemotePanes.tabTitle(titleOverride, in: self),
                bell: focusedSurface?.bell ?? false)
            return
        }

        window.title = lastComputedTitle
    }

    func pwdDidChange(to: URL?) {
        guard let window else { return }

        if derivedConfig.macosTitlebarProxyIcon == .visible {
            // Use the 'to' URL directly
            window.representedURL = to
        } else {
            window.representedURL = nil
        }
    }

    func cellSizeDidChange(to: NSSize) {
        guard derivedConfig.windowStepResize else { return }
        // Stage manager can sometimes present windows in such a way that the
        // cell size is temporarily zero due to the window being tiny. We can't
        // set content resize increments to this value, so avoid an assertion failure.
        guard to.width > 0 && to.height > 0 else { return }
        self.window?.contentResizeIncrements = to
    }

    func performSplitAction(_ action: TerminalSplitOperation) {
        switch action {
        case .resize(let resize):
            splitDidResize(node: resize.node, to: resize.ratio)
        case .drop(let drop):
            splitDidDrop(source: drop.payload, destination: drop.destination, zone: drop.zone)
        }
    }

    private func splitDidResize(node: SplitTree<YEN.SurfaceView>.Node, to newRatio: Double) {
        let resizedNode = node.resizing(to: newRatio)
        do {
            surfaceTree = try surfaceTree.replacing(node: node, with: resizedNode)
        } catch {
            YEN.logger.warning("failed to replace node during split resize: \(error, privacy: .public)")
        }
    }

    private func splitDidDrop(
        source: YEN.SurfaceView,
        destination: YEN.SurfaceView,
        zone: TerminalSplitDropZone
    ) {
        #if DEBUG && YEN_VT_DEBUG
        if source.isDeveloperSplit || destination.isDeveloperSplit {
            NSSound.beep()
            return
        }
        #endif
        // Map drop zone to split direction
        let direction: SplitTree<YEN.SurfaceView>.NewDirection = switch zone {
        case .top: .up
        case .bottom: .down
        case .left: .left
        case .right: .right
        }

        // Check if source is in our tree
        if let sourceNode = surfaceTree.root?.node(view: source) {
            // Source is in our tree - same window move
            let treeWithoutSource = surfaceTree.removing(sourceNode)
            let newTree: SplitTree<YEN.SurfaceView>
            do {
                newTree = try treeWithoutSource.inserting(view: source, at: destination, direction: direction)
            } catch {
                YEN.logger.warning("failed to insert surface during drop: \(error, privacy: .public)")
                return
            }

            replaceSurfaceTree(
                newTree,
                moveFocusTo: source,
                moveFocusFrom: focusedSurface,
                undoAction: "Move Pane")
            return
        }

        // Source is not in our tree - search other windows
        var sourceController: BaseTerminalController?
        var sourceNode: SplitTree<YEN.SurfaceView>.Node?
        for window in NSApp.windows {
            guard let controller = window.windowController as? BaseTerminalController else { continue }
            guard controller !== self else { continue }
            if let node = controller.surfaceTree.root?.node(view: source) {
                sourceController = controller
                sourceNode = node
                break
            }
        }

        guard let sourceController, let sourceNode else {
            YEN.logger.warning("source surface not found in any window during drop")
            return
        }

        // Remove from source controller's tree and add it to our tree.
        // We do this first because if there is an error then we can
        // abort.
        let newTree: SplitTree<YEN.SurfaceView>
        do {
            newTree = try surfaceTree.inserting(view: source, at: destination, direction: direction)
        } catch {
            YEN.logger.warning("failed to insert surface during cross-window drop: \(error, privacy: .public)")
            return
        }

        // Treat our undo below as a full group.
        undoManager?.beginUndoGrouping()
        undoManager?.setActionName("Move Pane")
        defer {
            undoManager?.endUndoGrouping()
        }

        // Remove the node from the source.
        sourceController.removeSurfaceNode(sourceNode)

        // Add in the surface to our tree
        replaceSurfaceTree(
            newTree,
            moveFocusTo: source,
            moveFocusFrom: focusedSurface)
    }

    func performAction(_ action: String, on surfaceView: YEN.SurfaceView) {
        _ = surfaceView.surfaceModel?.perform(action: action)
    }

    // MARK: Appearance

    /// Toggle the background opacity between transparent and opaque states.
    /// Do nothing if the configured background-opacity is >= 1 (already opaque).
    /// Subclasses should override this to add platform-specific checks and sync appearance.
    func toggleBackgroundOpacity() {
        // Do nothing if config is already fully opaque
        guard yen.config.backgroundOpacity < 1 else { return }

        // Do nothing if in fullscreen (transparency doesn't apply in fullscreen)
        guard let window, !window.yenIsEffectivelyFullscreen else { return }

        let newValue = !isBackgroundOpaque
        let controllers = NSApplication.shared.windows.compactMap {
            $0.windowController as? BaseTerminalController
        }

        for controller in controllers {
            controller.isBackgroundOpaque = newValue
            controller.syncAppearance()
        }
    }

    /// Override this to resync any appearance related properties. This will be called automatically
    /// when certain window properties change that affect appearance. The list below should be updated
    /// as we add new things:
    ///
    ///  - ``toggleBackgroundOpacity``
    ///  - ``focusedSurfaceDidChange(to:)``
    func syncAppearance() {
        // Purposely a no-op. This lets subclasses override this and we can call
        // it virtually from here.
    }

    /// The background color of the surface tree for the window around it, or nil without a surface.
    ///
    /// This background color will include alpha transparency if set. If the caller doesn't want that,
    /// change the alpha channel again manually.
    var preferredBackgroundColor: NSColor? {
        guard let treeRoot = surfaceTree.root else { return nil }

        // If our focused surface borders the top then we prefer its background color.
        // If it doesn't border the top, we use the top-left leaf.
        let surface: YEN.SurfaceView = if let focusedSurface,
            let focusedNode = treeRoot.node(view: focusedSurface),
            treeRoot.spatial().doesBorder(side: .up, from: focusedNode) {
            focusedSurface
        } else {
            treeRoot.leftmostLeaf()
        }

        let backgroundColor = surface.backgroundColor ?? surface.derivedConfig.backgroundColor
        let alpha = surface.derivedConfig.backgroundOpacity.clamped(to: 0.001...1)
        return NSColor(backgroundColor).withAlphaComponent(alpha)
    }

    // MARK: Fullscreen

    /// Toggle fullscreen for the given mode.
    func toggleFullscreen(mode: FullscreenMode) {
        // We need a window to fullscreen
        guard let window = self.window else { return }

        logFullscreenToggleRequest(mode: mode, window: window)
        if shouldIgnoreFullscreenToggleRequest(mode: mode, window: window) {
            return
        }

        // If we have a previous fullscreen style initialized, we want to check if
        // our mode changed. If it changed and we're in fullscreen, we exit so we can
        // toggle it next time. If it changed and we're not in fullscreen we can just
        // switch the handler.
        var newStyle = mode.style(for: window)
        newStyle?.delegate = self
        old: if let oldStyle = self.fullscreenStyle {
            // If we're not fullscreen, we can nil it out so we get the new style
            if !oldStyle.isFullscreen {
                self.fullscreenStyle = newStyle
                break old
            }

            assert(oldStyle.isFullscreen)

            // We consider our mode changed if the types change (obvious) but
            // also if its nil (not obvious) because nil means that the style has
            // likely changed but we don't support it.
            if newStyle == nil || type(of: newStyle!) != type(of: oldStyle) {
                // Our mode changed. Exit fullscreen (since we're toggling anyways)
                // and then set the new style for future use
                oldStyle.exit()
                self.fullscreenStyle = newStyle

                // We're done
                return
            }

            // Style is the same.
        } else {
            // We have no previous style
            self.fullscreenStyle = newStyle
        }
        guard let fullscreenStyle else { return }

        if fullscreenStyle.isFullscreen {
            fullscreenStyle.exit()
        } else {
            fullscreenStyle.enter()
        }
    }

    func fullscreenDidChange() {
        guard fullscreenStyle != nil else { return }

        // The view draws from the window's style mask, which non-native
        // fullscreen changes with no window event.
        objectWillChange.send()
        syncAppearance()
    }

    // MARK: NSWindowController

    override func windowDidLoad() {
        super.windowDidLoad()

        // Setup our undo manager.

        // Everything beyond here is setting up the window
        guard let window else { return }

        // We always initialize our fullscreen style to native if we can because
        // initialization sets up some state (i.e. observers). If its set already
        // somehow we don't do this.
        if fullscreenStyle == nil {
            fullscreenStyle = NativeFullscreen(window)
            fullscreenStyle?.delegate = self
        }
    }

    // MARK: NSWindowDelegate

    /// Check whether window should be closed without showing an alert
    func windowCanBeClosedWithoutConfirmation() -> Bool {
        // We must have a window. Is it even possible not to?
        guard window != nil else { return true }

        // If we have no surfaces, close.
        if surfaceTree.isEmpty { return true }

        // If we already have an alert, continue with it
        guard alert == nil else { return false }

        // If our surfaces don't require confirmation, close.
        if !surfaceTree.contains(where: { $0.needsConfirmQuit }) { return true }

        return false
    }

    // This is called when performClose is called on a window (NOT when close()
    // is called directly). performClose is called primarily when UI elements such
    // as the "red X" are pressed.
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard !windowCanBeClosedWithoutConfirmation() else {
            return true
        }
        // We require confirmation, so show an alert as long as we aren't already.
        confirmClose(
            messageText: "Close Terminal?",
            informativeText: "The terminal still has a running process. If you close the terminal the process will be killed."
        ) { [weak self] in
            self?.window?.close()
        }

        return false
    }

    func windowWillClose(_ notification: Notification) {
        guard let window else { return }

        for surfaceView in surfaceTree {
            cancelPendingClipboardConfirmation(for: surfaceView)
        }
        #if DEBUG && YEN_VT_DEBUG
        // Window undo retains the tree without going through surfaceTreeDidChange.
        for pane in surfaceTree where pane.isDeveloperSplit { pane.detachDirect(from: self) }
        let sessionPanes = surfaceTree.filter { !$0.isDeveloperSplit }
        PersistentSessions.panesLeftClosingWindow(sessionPanes.map { ($0.id, $0.processExited) }, undoExpiration: undoExpiration)
        #else
        PersistentSessions.panesLeftClosingWindow(surfaceTree.map { ($0.id, $0.processExited) }, undoExpiration: undoExpiration)
        #endif

        // Emit a final bell-state transition so any observers can clear state
        // without separately tracking NSWindow lifecycle events.
        if bell {
            bell = false
            NotificationCenter.default.post(
                name: .terminalWindowBellDidChangeNotification,
                object: self,
                userInfo: [Notification.Name.terminalWindowHasBellKey: false]
            )
        }

        // I don't know if this is required anymore. We previously had a ref cycle between
        // the view and the window so we had to nil this out to break it but I think this
        // may now be resolved. We should verify that no memory leaks and we can remove this.
        window.contentView = nil

        // Make sure we clean up all our undos
        // Removal inside this event's open undo group leaves canUndo true
        // after the group ends. Remove on the next turn, once the group has closed.
        let closingUndo = window.undoManager
        DispatchQueue.main.async {
            closingUndo?.removeAllActions(withTarget: self)
        }
    }

    func windowDidBecomeKey(_ notification: Notification) {
        // If when we become key our first responder is the window itself, then we
        // want to move focus to our focused terminal surface. This works around
        // various weirdness with moving surfaces around.
        if let window, window.firstResponder == window, let focusedSurface {
            DispatchQueue.main.async {
                YEN.moveFocus(to: focusedSurface)
            }
        }

        // Becoming key can race with responder updates when activating a window.
        // Sync on the next runloop so split focus has settled first.
        DispatchQueue.main.async {
            self.syncFocusToSurfaceTree()
        }
    }

    func windowDidResignKey(_ notification: Notification) {
        // Becoming/losing key means we have to notify our surface(s) that we have focus
        // so things like cursors blink, pty events are sent, etc.
        self.syncFocusToSurfaceTree()
    }

    func windowDidChangeOcclusionState(_ notification: Notification) {
        syncSurfaceTreeOcclusionState()
    }

    private func syncSurfaceTreeOcclusionState() {
        let visible = self.window?.occlusionState.contains(.visible) ?? false
        for view in surfaceTree {
            if let surface = view.surfaceModel, view.isWindowVisible != visible {
                surface.setVisible(visible)
                view.isWindowVisible = visible
            }
        }
    }

    func windowWillResize(_ sender: NSWindow, to frameSize: NSSize) -> NSSize {
        guard !sender.yenIsEffectivelyFullscreen else { return frameSize }
        guard let screen = sender.screen ?? NSScreen.main else { return frameSize }
        return YENGeometryClamp.sanitize(
            size: frameSize,
            visibleSize: screen.visibleFrame.size
        )
    }

    func windowDidResize(_ notification: Notification) {}

    func windowDidMove(_ notification: Notification) {}

    func windowWillReturnUndoManager(_ window: NSWindow) -> UndoManager? {
        guard let appDelegate = NSApplication.shared.delegate as? AppDelegate else { return nil }
        return appDelegate.undoManager
    }

    // MARK: First Responder

    @IBAction func close(_ sender: Any) {
        #if DEBUG && YEN_VT_DEBUG
        if let wrapper = window?.firstResponder as? YEN.SurfaceView,
           wrapper.isDeveloperSplit, wrapper.window === window,
           Self.controller(owning: wrapper) === self, surfaceTree.contains(wrapper) {
            wrapper.closeSurface(sender)
            return
        }
        if let direct = surfaceTree.first(where: { $0.developerHasFocus }) {
            direct.closeSurface(sender)
            return
        }
        // The wrapper can be first responder before its deferred handoff updates focusedSurface.
        if focusedSurface?.isDeveloperSplit == true ||
            (window?.firstResponder as? YEN.SurfaceView)?.isDeveloperSplit == true {
            NSSound.beep()
            return
        }
        #endif
        focusedSurface?.surfaceModel?.send(.requestClose)
    }

    @IBAction func closeWindow(_ sender: Any) {
        guard let window = window else { return }
        window.performClose(sender)
    }

    @IBAction func changeTabTitle(_ sender: Any) {
        if let targetWindow = window {
            let inlineHostWindow =
                targetWindow.tabbedWindows?
                    .first(where: { $0.tabBarView != nil }) as? TerminalWindow
                ?? (targetWindow as? TerminalWindow)

            if let inlineHostWindow, inlineHostWindow.beginInlineTabTitleEdit(for: targetWindow) {
                return
            }
        }

        promptTabTitle()
    }

    @IBAction func splitRight(_ sender: Any) {
        focusedSurface?.surfaceModel?.send(.split(.right))
    }

    @IBAction func splitLeft(_ sender: Any) {
        focusedSurface?.surfaceModel?.send(.split(.left))
    }

    @IBAction func splitDown(_ sender: Any) {
        focusedSurface?.surfaceModel?.send(.split(.down))
    }

    @IBAction func splitUp(_ sender: Any) {
        focusedSurface?.surfaceModel?.send(.split(.up))
    }

    @IBAction func splitZoom(_ sender: Any) {
        focusedSurface?.surfaceModel?.send(.toggleSplitZoom)
    }

    @IBAction func splitMoveFocusPrevious(_ sender: Any) {
        splitMoveFocus(direction: .previous)
    }

    @IBAction func splitMoveFocusNext(_ sender: Any) {
        splitMoveFocus(direction: .next)
    }

    @IBAction func splitMoveFocusAbove(_ sender: Any) {
        splitMoveFocus(direction: .up)
    }

    @IBAction func splitMoveFocusBelow(_ sender: Any) {
        splitMoveFocus(direction: .down)
    }

    @IBAction func splitMoveFocusLeft(_ sender: Any) {
        splitMoveFocus(direction: .left)
    }

    @IBAction func splitMoveFocusRight(_ sender: Any) {
        splitMoveFocus(direction: .right)
    }

    @IBAction func equalizeSplits(_ sender: Any) {
        focusedSurface?.surfaceModel?.send(.equalize)
    }

    @IBAction func moveSplitDividerUp(_ sender: Any) {
        focusedSurface?.surfaceModel?.send(.resize(.up, 10))
    }

    @IBAction func moveSplitDividerDown(_ sender: Any) {
        focusedSurface?.surfaceModel?.send(.resize(.down, 10))
    }

    @IBAction func moveSplitDividerLeft(_ sender: Any) {
        focusedSurface?.surfaceModel?.send(.resize(.left, 10))
    }

    @IBAction func moveSplitDividerRight(_ sender: Any) {
        focusedSurface?.surfaceModel?.send(.resize(.right, 10))
    }

    private func splitMoveFocus(direction: YEN.SplitFocusDirection) {
        focusedSurface?.surfaceModel?.send(.focus(direction))
    }

    @IBAction func increaseFontSize(_ sender: Any) {
        focusedSurface?.surfaceModel?.send(.increaseFontSize(1))
    }

    @IBAction func decreaseFontSize(_ sender: Any) {
        focusedSurface?.surfaceModel?.send(.decreaseFontSize(1))
    }

    @IBAction func resetFontSize(_ sender: Any) {
        focusedSurface?.surfaceModel?.send(.resetFontSize)
    }

    @IBAction func toggleCommandPalette(_ sender: Any?) {
        commandPaletteIsShowing.toggle()
        if commandPaletteIsShowing {
            // Fix the incorrect focus when toggling from InlineTitleEditor
            // When toggling the command palette from the inline title editor,
            // the first responder state of the surface is changed quickly from true to false.

            // `makeFirstResponder:` is called by the title editor when finishing,
            // but it happens **after** the command palette is shown,
            // so the `focused` is set to `true` while the command palette is shown.
            // (Could be an AppKit issue as well, since the resign is not called after but the command palette is receiving `keyDown`).

            // Since `performKeyEquivalent(with:)` is called on all of the subviews
            // until one of the return `true` so the paste action is consumed by the surface
            // instead of the first responder (command palette).
            _ = focusedSurface?.resignFirstResponder()
        }
    }

    @IBAction func find(_ sender: Any) {
        focusedSurface?.find(sender)
    }

    @IBAction func selectionForFind(_ sender: Any) {
        focusedSurface?.selectionForFind(sender)
    }

    @IBAction func scrollToSelection(_ sender: Any) {
        focusedSurface?.scrollToSelection(sender)
    }

    @IBAction func findNext(_ sender: Any) {
        focusedSurface?.findNext(sender)
    }

    @IBAction func findPrevious(_ sender: Any) {
        focusedSurface?.findPrevious(sender)
    }

    @IBAction func findHide(_ sender: Any) {
        focusedSurface?.findHide(sender)
    }

    @objc func resetTerminal(_ sender: Any) {
        focusedSurface?.surfaceModel?.send(.resetTerminal)
    }

    private struct DerivedConfig {
        let macosTitlebarProxyIcon: YEN.MacOSTitlebarProxyIcon
        let windowStepResize: Bool
        let focusFollowsMouse: Bool
        let splitPreserveZoom: YEN.Config.SplitPreserveZoom

        init() {
            self.macosTitlebarProxyIcon = .visible
            self.windowStepResize = false
            self.focusFollowsMouse = false
            self.splitPreserveZoom = .init()
        }

        init(_ config: YEN.Config) {
            self.macosTitlebarProxyIcon = config.macosTitlebarProxyIcon
            self.windowStepResize = config.windowStepResize
            self.focusFollowsMouse = config.focusFollowsMouse
            self.splitPreserveZoom = config.splitPreserveZoom
        }
    }
}

extension BaseTerminalController: NSMenuItemValidation {
    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        #if DEBUG && YEN_VT_DEBUG
        if focusedSurface?.isDeveloperSplit == true {
            switch item.action {
            case #selector(splitRight(_:)), #selector(splitLeft(_:)), #selector(splitUp(_:)),
                 #selector(splitDown(_:)), #selector(splitZoom(_:)), #selector(equalizeSplits(_:)),
                 #selector(splitMoveFocusPrevious(_:)), #selector(splitMoveFocusNext(_:)),
                 #selector(splitMoveFocusAbove(_:)), #selector(splitMoveFocusBelow(_:)),
                 #selector(splitMoveFocusLeft(_:)), #selector(splitMoveFocusRight(_:)),
                 #selector(moveSplitDividerUp(_:)), #selector(moveSplitDividerDown(_:)),
                 #selector(moveSplitDividerLeft(_:)), #selector(moveSplitDividerRight(_:)),
                 #selector(increaseFontSize(_:)), #selector(decreaseFontSize(_:)), #selector(resetFontSize(_:)),
                 #selector(find(_:)), #selector(findNext(_:)), #selector(findPrevious(_:)),
                 #selector(scrollToSelection(_:)), #selector(selectionForFind(_:)), #selector(resetTerminal(_:)):
                return false
            default:
                break
            }
        }
        #endif
        switch item.action {
        case #selector(findHide):
            return focusedSurface?.searchState != nil

        default:
            return true
        }
    }

    // MARK: - Surface Color Scheme

    /// Update the surface tree's color scheme only when it actually changes.
    ///
    func updateColorSchemeForSurfaceTree() {
        /// Derive the target scheme from `window-theme` or system appearance.
        /// We set the scheme on surfaces so they pick the correct theme
        /// and let ``syncAppearance(_:)`` update the window accordingly.
        ///
        /// Using App's effectiveAppearance here to prevent incorrect updates.
        let dark = NSApplication.shared.effectiveAppearance.isDark
        guard dark != appliedDarkMode else { return }
        for surfaceView in surfaceTree {
            surfaceView.surfaceModel?.setDarkMode(dark)
        }
        appliedDarkMode = dark
    }
}

// MARK: Clipboard Confirmation

extension BaseTerminalController {
    /// Presents clipboard confirmations published by surfaces in this controller.
    private func setupClipboardConfirmationPublisher() {
        clipboardConfirmationCancellable = $surfaceTree
            // Rebuild the merged publisher whenever the split tree changes.
            .map { tree in
                Publishers.MergeMany(tree.map { surface in
                    // Carry the stable value-type ID rather than capturing the
                    // surface in the operator chain. The subscription therefore
                    // cannot extend the SurfaceView's lifetime.
                    let id = surface.id
                    return surface.$pendingClipboardConfirmation
                        .map { (id, $0) }
                        .eraseToAnyPublisher()
                })
                .eraseToAnyPublisher()
            }
            // Cancelling the old MergeMany releases every subscription for
            // surfaces removed from the current tree.
            .switchToLatest()
            // Published emits synchronously from the libyen callback. Hop
            // to the main queue both for AppKit and so completing a request
            // cannot invalidate callback state while that callback is active.
            .receive(on: DispatchQueue.main)
            // The cancellable is controller-owned, so capture it weakly here to
            // avoid controller -> cancellable -> sink -> controller.
            .sink { [weak self] id, request in
                guard let self,
                      let surface = surfaceTree.first(where: { $0.id == id }) else { return }
                onConfirmClipboardRequest(request, for: surface)
            }
    }

    private func onConfirmClipboardRequest(
        _ request: YEN.ClipboardConfirmationRequest?,
        for target: YEN.SurfaceView
    ) {
        guard let request else {
            guard target.pendingClipboardConfirmation == nil,
                  let confirmation = clipboardConfirmation,
                  confirmation.confirmation.surface === target else { return }
            dismissClipboardConfirmation(confirmation)
            return
        }

        // Ignore values queued before a newer request replaced them.
        guard target.pendingClipboardConfirmation === request else { return }

        // SurfaceView.didSet has already cancelled the request that this one
        // replaced. If that request owns the visible sheet, update the sheet
        // in place. Dismissing it would briefly return focus to the terminal,
        // which can produce another request and repeat the cycle. Requests
        // from other surfaces cannot replace a window-modal sheet.
        if let confirmation = clipboardConfirmation {
            if confirmation.confirmation === request { return }
            guard confirmation.confirmation.surface === target else {
                target.pendingClipboardConfirmation = nil
                return
            }
            confirmation.replaceConfirmation(with: request)
            return
        }

        // A clipboard confirmation can originate from a surface that isn't
        // focused. Presenting its sheet immediately would bring that surface's
        // window or tab forward and steal focus. Signal that it needs attention,
        // retain the request on the surface, and present it only after the
        // surface gains focus.
        if !target.focused {
            if !target.bell {
                NotificationCenter.default.post(
                    name: .yenBellDidRing,
                    object: target)
            }
            return
        }

        // Preserve the prior behavior for confirmation types other than an
        // OSC 52 read: only the controller's selected surface may present it.
        guard target == focusedSurface else {
            target.pendingClipboardConfirmation = nil
            return
        }
        _ = presentClipboardConfirmation(request)
    }

    private func presentClipboardConfirmation(
        _ request: YEN.ClipboardConfirmationRequest
    ) -> Bool {
        guard clipboardConfirmation == nil, let window else { return false }

        clipboardConfirmation = ClipboardConfirmationController(
            confirmation: request,
            delegate: self
        )
        window.beginSheet(clipboardConfirmation!.window!)
        return true
    }

    private func dismissClipboardConfirmation(
        _ confirmation: ClipboardConfirmationController
    ) {
        guard clipboardConfirmation === confirmation else { return }
        clipboardConfirmation = nil
        if let confirmationWindow = confirmation.window {
            window?.endSheet(confirmationWindow)
        }
    }

    private func presentPendingClipboardConfirmation(for target: YEN.SurfaceView) {
        guard target.focused,
              target == focusedSurface,
              let request = target.pendingClipboardConfirmation else { return }
        onConfirmClipboardRequest(request, for: target)
    }

    private func cancelPendingClipboardConfirmation(for target: YEN.SurfaceView) {
        if let confirmation = clipboardConfirmation,
           confirmation.confirmation.surface === target {
            dismissClipboardConfirmation(confirmation)
        }
        target.pendingClipboardConfirmation = nil
    }

    func clipboardConfirmationComplete(_ action: ClipboardConfirmationView.Action, remember: Bool) {
        // End our clipboard confirmation no matter what
        guard let cc = self.clipboardConfirmation else { return }
        dismissClipboardConfirmation(cc)

        switch action {
        case .cancel:
            cc.confirmation.cancel()
        case .confirm:
            cc.confirmation.complete(remember: remember)
        }

        // Clear only if this is still the surface's current request. Completing
        // the request may synchronously cause a newer request to replace it.
        if let target = cc.confirmation.surface,
           target.pendingClipboardConfirmation === cc.confirmation {
            target.pendingClipboardConfirmation = nil
        }
    }
}

// MARK: Combine Methods

extension BaseTerminalController {
    /// Publishes an app-wide notification whenever this terminal window's aggregate
    /// bell state changes.
    private func setupBellNotificationPublisher() {
        bellStateCancellable = surfaceValuesPublisher(valueKeyPath: \.bell, publisherKeyPath: \.$bell)
            .map { $0.values.contains(true) }
            .removeDuplicates()
            .receive(on: DispatchQueue.main)
            .sink { [weak self] hasBell in
                guard let self else { return }
                bell = hasBell
                NotificationCenter.default.post(
                    name: .terminalWindowBellDidChangeNotification,
                    object: self,
                    userInfo: [Notification.Name.terminalWindowHasBellKey: hasBell]
                )
            }
    }

    /// Creates a publisher for values on all surfaces in this controller's tree.
    ///
    /// The publisher emits a dictionary of surface IDs to values whenever the tree changes
    /// or any surface publishes a new value for the key path.
    func surfaceValuesPublisher<Value>(
        valueKeyPath: KeyPath<YEN.SurfaceView, Value>,
        publisherKeyPath: KeyPath<YEN.SurfaceView, Published<Value>.Publisher>
    ) -> AnyPublisher<[YEN.SurfaceView.ID: Value], Never> {
        // `surfaceTree` can be replaced entirely when splits are added/removed/closed.
        // For each tree snapshot we build a fresh publisher that watches all surfaces
        // in that snapshot.
        $surfaceTree
            .map { tree in
                tree.valuesPublisher(
                    valueKeyPath: valueKeyPath,
                    publisherKeyPath: publisherKeyPath
                )
            }
            // Keep only the latest tree publisher active. This automatically cancels
            // subscriptions for old/removed surfaces when the tree changes.
            .switchToLatest()
            .eraseToAnyPublisher()
    }
}

// MARK: Notifications

extension Notification.Name {
    /// Terminal window aggregate bell state changed.
    static let terminalWindowBellDidChangeNotification = Notification.Name("com.yenchat.yen.terminalWindowBellDidChange")
    static let terminalWindowHasBellKey = terminalWindowBellDidChangeNotification.rawValue + ".hasBell"
}
