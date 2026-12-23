// YEN Overlay: replaces upstream macos/Sources/Features/Command Palette/TerminalCommandPalette.swift
//
// Divergence from upstream:
//   - one action catalog, built again for each update of the view, is the source of
//     the launcher rows and of the search rows, so a query never ranks an older catalog
//   - overlay-owned palette search over the action catalog (title, subtitle,
//     description and tags; deterministic ordering)
//   - a command typed at the prompt goes through the clipboard, without running
//
// Upstream sections preserved conceptually: update actions, terminal actions, jump actions,
// layout options, window-border actions, and ResponderChainInjector remain palette semantics.
// Merge strategy on a vendor bump: diff upstream TerminalCommandPalette.swift and merge generic
// command additions while keeping search orchestration in overlay-owned code.

import AppKit
import SwiftUI
import YENKit

/// Shared title/sort-key order for terminal palette rows.
/// `actionCatalog` sorts with it, and upstream's CommandPaletteTests pins its
/// ObjectIdentifier tie-break for equal titles.
func sortedTerminalPaletteOptions(_ options: [CommandOption]) -> [CommandOption] {
    options.sorted { lhs, rhs in
        let lhsTitle = lhs.title.replacingOccurrences(of: ":", with: "\t")
        let rhsTitle = rhs.title.replacingOccurrences(of: ":", with: "\t")
        let comparison = lhsTitle.localizedCaseInsensitiveCompare(rhsTitle)
        if comparison != .orderedSame {
            return comparison == .orderedAscending
        }
        if let lhsKey = lhs.sortKey, let rhsKey = rhs.sortKey {
            return lhsKey < rhsKey
        }
        return false
    }
}

struct TerminalCommandPaletteView: View {
    /// The surface that this command palette represents.
    let surfaceView: YEN.SurfaceView

    /// Set this to true to show the view, this will be set to false if any actions
    /// result in the view disappearing.
    @Binding var isPresented: Bool

    /// The configuration so we can lookup keyboard shortcuts.
    @ObservedObject var yenConfig: YEN.Config

    /// Shared settings controller for app-level actions surfaced in the palette.
    /// It is observable, so the palette redraws only for the settings it reads.
    var settingsController: SettingsController

    /// The update view model for showing update commands.
    var updateViewModel: UpdateViewModel?

    /// The callback when an action is submitted.
    var onAction: ((String) -> Void)
    @Environment(\.accessibilityReduceMotion) var reduceMotion
    @Environment(\.accessibilityDifferentiateWithoutColor) var differentiateWithoutColor
    @State private var query = ""
    @StateObject var jumpTargetsModel: TerminalCommandPaletteJumpTargetsModel
    /// Hosts discovery runs only while a palette is visible (RemoteHostsStore).
    @ObservedObject var hostsStore: RemoteHostsStore
    @State private var suppressSurfaceRefocusOnDismiss = false
    @State private var dismissalHandled = false

    init(
        surfaceView: YEN.SurfaceView,
        isPresented: Binding<Bool>,
        yenConfig: YEN.Config,
        settingsController: SettingsController,
        updateViewModel: UpdateViewModel?,
        hostsStore: RemoteHostsStore? = nil,
        onAction: @escaping ((String) -> Void)
    ) {
        self.surfaceView = surfaceView
        _isPresented = isPresented
        self.yenConfig = yenConfig
        self.settingsController = settingsController
        self.updateViewModel = updateViewModel
        self.onAction = onAction
        self.hostsStore = hostsStore ?? .shared
        _jumpTargetsModel = StateObject(
            wrappedValue: TerminalCommandPaletteJumpTargetsModel()
        )
    }

    var body: some View {
        ZStack {
            if let paletteActions = Self.visibleActionCatalog(
                isPresented: isPresented,
                build: { actionCatalog }
            ) {
                let rows = Self.rows(query: query, actions: paletteActions)

                GeometryReader { geometry in
                    VStack {
                        Spacer().frame(height: geometry.size.height * 0.05)

                        ResponderChainInjector(responder: surfaceView)
                            .frame(width: 0, height: 0)

                        CommandPaletteView(
                            isPresented: $isPresented,
                            backgroundColor: yenConfig.backgroundColor,
                            query: $query,
                            options: rows,
                            onWillSelectOption: { prepareForOptionSelection(id: $0.id) },
                            onDismiss: { handleDismissal() }
                        )
                        .zIndex(1)

                        Spacer()
                    }
                    .frame(width: geometry.size.width, height: geometry.size.height, alignment: .top)
                }
                .onAppear {
                    dismissalHandled = false
                    jumpTargetsModel.start()
                    if let seed = RemoteHostsPaletteSeed.take() {
                        query = seed
                    }
                    syncHostsDiscovery()
                }
                .onDisappear {
                    jumpTargetsModel.stop()
                    hostsStore.surfaceDidDisappear(surfaceView)
                }
                .onChange(of: hostsIntent) {
                    syncHostsDiscovery()
                }
            }
        }
        .onChange(of: isPresented) { _, newValue in
            if !newValue {
                handleDismissal()
            } else {
                dismissalHandled = false
            }
        }
    }

    private func handleDismissal() {
        guard !dismissalHandled else { return }
        dismissalHandled = true
        jumpTargetsModel.stop()
        hostsStore.surfaceDidDisappear(surfaceView)
        query = ""
        let shouldRestoreSurfaceFocus = Self.shouldRestoreSurfaceFocusOnDismiss(
            suppressSurfaceRefocusOnDismiss: suppressSurfaceRefocusOnDismiss,
            surfaceWindowIsKey: surfaceView.window?.isKeyWindow == true
        )
        suppressSurfaceRefocusOnDismiss = false

        if shouldRestoreSurfaceFocus {
            // Let SwiftUI tear down the field editor before restoring the terminal.
            // An immediate responder change can be overwritten by the disappearing
            // TextField, leaving the window itself as first responder.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
                guard let window = surfaceView.window, window.isKeyWindow else { return }
                window.makeFirstResponder(surfaceView)
            }
        }
    }

    private func prepareForOptionSelection(id: String) {
        suppressSurfaceRefocusOnDismiss = Self.shouldSuppressSurfaceRefocusOnDismiss(for: id)
    }

    func beginPaneRename() {
        restoreSurfaceFocusThen {
            surfaceView.beginSplitPaneLabelEdit()
        }
    }

    func presentTerminalTitleRenamePrompt() {
        restoreSurfaceFocusThen {
            surfaceView.promptTitle()
        }
    }

    func presentTabTitleRenamePrompt() {
        guard let activeTerminalController else { return }
        restoreSurfaceFocusThen {
            activeTerminalController.changeTabTitle(surfaceView)
        }
    }

    /// Re-focuses the terminal surface, then runs `prompt` on the main queue. Shared by the
    /// pane, terminal title and tab title renames; the per-rename trailing call stays at the site.
    private func restoreSurfaceFocusThen(_ prompt: @escaping @MainActor () -> Void) {
        DispatchQueue.main.async {
            if let window = surfaceView.window {
                window.makeFirstResponder(surfaceView)
            } else {
                YEN.moveFocus(to: surfaceView)
            }
            prompt()
        }
    }

    var activeTerminalController: BaseTerminalController? {
        // Resolve through split-tree ownership, not the view's `window`: while
        // AppKit attaches or moves a native tab, a surface's window is briefly
        // nil or still points at its previous one, which would drop the palette's
        // controller and the rows that need it mid-move.
        BaseTerminalController.controller(owning: surfaceView)
    }

    /// The settings the action catalog depends on. The palette body reads the
    /// controller only through this value, so a change to any other setting
    /// does not redraw the palette.
    struct SettingsInputs {
        let tabSidebarEnabled: Bool
        let splitPaneLabelsEnabled: Bool
        let scratchpadEnabled: Bool
        let windowBorderEnabled: Bool
        let windowBorderScope: WindowBorderScope
        let windowBorderColorMode: WindowBorderColorMode
        let windowBorderFocusedPalette: WindowBorderPalette
        let windowBorderUnfocusedPalette: WindowBorderPalette
        let windowBorderMatchThemeUsesManualFallback: Bool
        let windowBorderResolvedThemeName: String?

        @MainActor
        init(_ controller: SettingsController) {
            tabSidebarEnabled = controller.tabSidebarEnabled
            splitPaneLabelsEnabled = controller.splitPaneLabelsEnabled
            scratchpadEnabled = controller.scratchpadEnabled
            windowBorderEnabled = controller.windowBorderEnabled
            windowBorderScope = controller.windowBorderScope
            windowBorderColorMode = controller.windowBorderColorMode
            windowBorderFocusedPalette = controller.windowBorderFocusedPalette
            windowBorderUnfocusedPalette = controller.windowBorderUnfocusedPalette
            windowBorderMatchThemeUsesManualFallback = controller.windowBorderMatchThemeUsesManualFallback
            windowBorderResolvedThemeName = controller.windowBorderResolvedThemeName
        }
    }

    /// The Hosts rows for the query and the store's last state. A session that
    /// a pane here is attached to reads "Open in YEN" and focuses that pane.
    var hostsEntries: [RemoteHostsPaletteEntry] {
        let open = RemoteHostsPaletteActions.openHere(jumpTargetsModel.snapshots.map(\.surface))
        return RemoteHostsPaletteRows.catalogEntries(
            query: query,
            snapshot: hostsStore.snapshot,
            isOpenHere: { identity in open.contains { $0.isSameSession(as: identity) } }
        )
    }

    /// Hosts intent in the query (RemoteHostsIntent).
    var hostsIntent: Bool {
        RemoteHostsIntent.matches(query)
    }

    /// Discovery and its timer run only while the palette is open with Hosts intent.
    private func syncHostsDiscovery() {
        if isPresented && hostsIntent {
            hostsStore.surfaceDidAppear(surfaceView)
        } else {
            hostsStore.surfaceDidDisappear(surfaceView)
        }
    }

    var customCommands: [CustomCommand] {
        guard let appDelegate = AppDelegate.shared else { return [] }
        return Self.customCommands(
            entries: appDelegate.yen.config.commandPaletteEntries,
            keyboardShortcutSymbols: {
                appDelegate.yen.config.keyboardShortcut(for: $0)?.keyList
            }
        )
    }
}

extension LayoutTemplate {
    var commandPaletteIconName: String {
        switch self {
        case .singlePane: return "rectangle"
        case .threeColumns: return "rectangle.split.3x1"
        case .rightStack: return "rectangle.split.2x1"
        case .bottomStack: return "rectangle.split.1x2"
        case .quad: return "square.grid.2x2"
        case .eastward13: return "rectangle.split.2x1"
        case .eastward21: return "rectangle.split.2x1"
        case .eastward23: return "rectangle.split.3x1"
        case .centerStage: return "rectangle.split.3x1"
        case .threeColumnBottom: return "rectangle.split.3x1"
        }
    }
}

/// This is done to ensure that the given view is in the responder chain.
fileprivate struct ResponderChainInjector: NSViewRepresentable {
    let responder: NSResponder

    func makeNSView(context: Context) -> NSView {
        let dummy = NSView()
        DispatchQueue.main.async {
            dummy.nextResponder = responder
        }
        return dummy
    }

    func updateNSView(_ nsView: NSView, context: Context) {}
}
