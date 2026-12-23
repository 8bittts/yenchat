import Combine
import SwiftUI

/// The engine's resolved terminal background, republished for chrome that sits
/// beside the terminal, such as the Tab Sidebar rail.
///
/// Chrome must read this value and never re-derive it from the theme catalog.
/// The engine loads the theme and then replays every loaded config file over
/// it, and it accepts references the catalog cannot match by name: an absolute
/// path, a `light:,dark:` pair, or no theme at all. Only the finalized config
/// holds the color the terminal draws.
@MainActor
final class TerminalChromeAppearance: ObservableObject {
    static let shared = TerminalChromeAppearance(config: AppDelegate.shared?.yen.config)

    @Published private(set) var backgroundColor: Color

    private var cancellables: Set<AnyCancellable> = []

    init(config: YEN.Config?, notificationCenter: NotificationCenter = .default) {
        self.backgroundColor = Self.resolvedBackgroundColor(for: config)

        notificationCenter.publisher(for: .yenConfigDidChange)
            .sink { [weak self] notification in
                // A surface-level change carries that surface as its object. Chrome
                // follows the app-level config, which is posted with a nil object.
                guard notification.object == nil,
                      let config = notification.userInfo?[
                          Notification.Name.YENConfigChangeKey
                      ] as? YEN.Config else { return }
                self?.apply(config)
            }
            .store(in: &cancellables)
    }

    private func apply(_ config: YEN.Config) {
        let updatedColor = Self.resolvedBackgroundColor(for: config)
        guard updatedColor != backgroundColor else { return }
        backgroundColor = updatedColor
    }

    private static func resolvedBackgroundColor(for config: YEN.Config?) -> Color {
        config?.backgroundColor ?? Color(NSColor.windowBackgroundColor)
    }
}

extension ColorScheme {
    /// The scheme whose text reads on `background`. Chrome that draws the terminal's
    /// background uses it, because its window can have the other appearance.
    init(on background: Color) {
        self = NSColor(background).isLightColor ? .light : .dark
    }
}

/// AppKit owns the tab buttons, overflow menu and drag behavior. Give their host
/// a preferred width, while its required trailing edge keeps narrow windows usable.
@MainActor
final class WorkspaceTabStrip {
    static let trackHeight: CGFloat = 30
    /// The space between a titlebar neighbor and the tabs.
    static let neighborGap: CGFloat = 6
    /// The least room the tabs need after a neighbor. AppKit's selected tab is never
    /// narrower than 120 pt and moves over what stands before it when room is short.
    /// The new-tab button and its margins take up to 44 pt, and 36 pt keep the end of
    /// the tab beside the selected one in sight.
    static let minimumWidth: CGFloat = 200
    private static let preferredTabWidth: CGFloat = 240

    private weak var host: NSView?
    private weak var group: NSWindowTabGroup?
    private var preferredWidth: NSLayoutConstraint?
    private var observation: NSKeyValueObservation?
    private var focusObservation: AnyCancellable?
    private var clearances: [Neighbor: Clearance] = [:]

    /// A titlebar control the tabs must start after.
    enum Neighbor: CaseIterable {
        /// The sidebar and exit buttons shown beside the full-screen controls.
        case fullscreenControls
        /// The update status that leads the titlebar.
        case update
        case currentVersionNotice
    }

    private final class Clearance {
        weak var view: NSView?
        var gap: NSLayoutConstraint?
    }

    init() {
        // AppKit can keep the accessory when a tab moves to another window.
        // Reconcile its width even when the tab bar needs no other setup.
        focusObservation = NotificationCenter.default.publisher(for: NSWindow.didBecomeMainNotification)
            .sink { [weak self] notification in
                guard let self, let host = self.host,
                      let window = notification.object as? NSWindow, host.window === window else { return }
                self.fit(host, to: window.tabGroup)
            }
    }

    static func start(_ view: NSView, at anchor: NSLayoutXAxisAnchor, inset: CGFloat = 0) -> NSLayoutConstraint {
        let start = view.leftAnchor.constraint(greaterThanOrEqualTo: anchor, constant: inset)
        start.priority = .defaultHigh
        return start
    }

    static func end(_ view: NSView, at anchor: NSLayoutXAxisAnchor) -> NSLayoutConstraint {
        // AppKit already insets the visible new-tab button inside this accessory.
        view.rightAnchor.constraint(equalTo: anchor)
    }

    func place(after controls: NSView?) {
        place(after: controls, as: .fullscreenControls)
    }

    /// Starts the tabs after `view`. The view must not sit inside a toolbar
    /// item: AppKit asserts in `NSToolbarItemViewer` when a constraint from
    /// the tab bar crosses into one.
    func place(after view: NSView?, as neighbor: Neighbor) {
        let clearance = clearances[neighbor] ?? Clearance()
        clearances[neighbor] = clearance
        if clearance.view === view, clearance.gap?.isActive == true { return }
        clearance.gap?.isActive = false
        clearance.gap = nil
        clearance.view = view
        guard let host, let view, host.ancestorShared(with: view) != nil else { return }
        let gap = host.leadingAnchor.constraint(greaterThanOrEqualTo: view.trailingAnchor, constant: Self.neighborGap)
        gap.isActive = true
        clearance.gap = gap
    }

    func fit(_ view: NSView, to group: NSWindowTabGroup?) {
        let targetWidth = Self.width(for: group)
        if host === view, self.group === group, let preferredWidth, preferredWidth.isActive {
            if preferredWidth.constant != targetWidth { preferredWidth.constant = targetWidth }
            return
        }
        observation = nil
        preferredWidth?.isActive = false
        host = view
        for neighbor in Neighbor.allCases {
            guard let clearance = clearances[neighbor] else { continue }
            clearance.gap?.isActive = false
            clearance.gap = nil
            place(after: clearance.view, as: neighbor)
        }
        self.group = group
        let width = view.widthAnchor.constraint(equalToConstant: targetWidth)
        // Let the window shrink below the preferred strip width when AppKit
        // measures its minimum size. The native tab bar handles overflow.
        width.priority = NSLayoutConstraint.Priority(rawValue: NSLayoutConstraint.Priority.fittingSizeCompression.rawValue - 1)
        width.isActive = true
        preferredWidth = width
        observation = group?.observe(\.windows, options: [.new]) { [weak self] _, _ in
            DispatchQueue.main.async {
                guard let self else { return }
                self.preferredWidth?.constant = Self.width(for: self.group)
            }
        }
    }

    private static func width(for group: NSWindowTabGroup?) -> CGFloat {
        // Leave room for AppKit's new-tab control after the last tab.
        CGFloat(max(1, group?.windows.count ?? 1)) * preferredTabWidth + 36
    }
}


/// Native leading accessory keeps both actions available when macOS hides
/// the traffic lights. AppKit positions it beside the system controls on reveal.
@MainActor
final class FullscreenWorkspaceControls: NSTitlebarAccessoryViewController {
    weak var terminalWindow: NSWindow?
    private var tabStrip: WorkspaceTabStrip? {
        (terminalWindow as? TitlebarTabsTahoeTerminalWindow)?.workspaceTabs
    }

    override func viewDidLayout() {
        super.viewDidLayout()
        tabStrip?.place(after: view)
    }

    override func viewDidDisappear() {
        super.viewDidDisappear()
        tabStrip?.place(after: nil)
    }

    override func loadView() {
        let sidebar = button("sidebar.left", "Toggle Tab Sidebar", #selector(toggleSidebar))
        let exit = button("arrow.down.right.and.arrow.up.left", "Exit Full Screen", #selector(leaveFullscreen))
        let buttons = NSStackView(views: [sidebar, exit])
        buttons.orientation = .horizontal
        buttons.spacing = 2
        buttons.edgeInsets = NSEdgeInsets(top: 0, left: 4, bottom: 0, right: 4)
        buttons.frame.size = NSSize(width: 62, height: 28)
        view = buttons
        layoutAttribute = .left
    }

    private func button(_ symbol: String, _ label: String, _ action: Selector) -> NSButton {
        let icon = NSImage(systemSymbolName: symbol, accessibilityDescription: label) ?? NSImage()
        let button = NSButton(image: icon, target: self, action: action)
        button.isBordered = false
        button.toolTip = label
        button.setAccessibilityLabel(label)
        button.widthAnchor.constraint(equalToConstant: 26).isActive = true
        button.heightAnchor.constraint(equalToConstant: 26).isActive = true
        return button
    }

    @objc private func toggleSidebar() {
        TabSidebarController.shared.toggle(in: terminalWindow)
    }

    @objc private func leaveFullscreen() {
        terminalWindow?.toggleFullScreen(nil)
    }
}
