// YEN Overlay: replaces upstream macos/Sources/Features/Splits/TerminalSplitTreeView.swift
//
import AppKit
import SwiftUI

/// A single operation within the split tree.
///
/// Rather than binding the split tree (which is immutable), any mutable operations are
/// exposed via this enum to the embedder to handle.
enum TerminalSplitOperation {
    case resize(Resize)
    case drop(Drop)

    struct Resize {
        let node: SplitTree<YEN.SurfaceView>.Node
        let ratio: Double
    }

    struct Drop {
        /// The surface being dragged.
        let payload: YEN.SurfaceView

        /// The surface it was dragged onto
        let destination: YEN.SurfaceView

        /// The zone it was dropped to determine how to split the destination.
        let zone: TerminalSplitDropZone
    }
}

enum SplitPaneLabelForegroundRole {
    case light
    case dark
}

enum SplitPaneLabelRules {
    static let minimumWidth: CGFloat = 140
    static let minimumHeight: CGFloat = 80

    static func isVisible(
        enabled: Bool,
        isSplit: Bool,
        availableSize: CGSize,
        isEditing: Bool = false
    ) -> Bool {
        guard enabled else { return false }
        // An open label edit keeps its header, so the palette can rename a zoomed or small pane in place.
        if isEditing { return true }
        guard isSplit else { return false }
        guard availableSize.width >= minimumWidth, availableSize.height >= minimumHeight else { return false }
        return true
    }

    /// A hand-typed label always wins; `worktreeLabel` is the "Name Panes After Worktree"
    /// value and is nil when that setting is off or the pane is not inside a repository.
    static func displayTitle(
        explicitLabel: String?,
        worktreeLabel: String? = nil,
        surfaceTitle: String,
        workingDirectory: String?
    ) -> String {
        if let label = explicitLabel?.trimmedOrNil ?? worktreeLabel?.trimmedOrNil {
            return label
        }

        if let trimmedTitle = surfaceTitle.trimmedOrNil, trimmedTitle != "YEN" {
            return trimmedTitle
        }

        if let trimmedWorkingDirectory = workingDirectory?.trimmedOrNil {
            let leaf = URL(fileURLWithPath: trimmedWorkingDirectory).lastPathComponent
            if !leaf.isEmpty {
                return leaf
            }

            let abbreviated = NSString(string: trimmedWorkingDirectory).abbreviatingWithTildeInPath
            if !abbreviated.isEmpty {
                return abbreviated
            }
        }

        return "Terminal"
    }

    /// The header's second text: the host of a remote pane (its local directory
    /// belongs to the CLI), else the working directory.
    static func secondaryText(remoteHost: String?, workingDirectory: String?) -> String? {
        if let remoteHost { return remoteHost }
        return workingDirectory.map { NSString(string: $0).abbreviatingWithTildeInPath }
    }

    static func accessibilityLabel(title: String, remoteHost: String?) -> String {
        guard let remoteHost else { return "Focus pane: \(title)" }
        return "Focus pane: \(title), on \(remoteHost)"
    }

    static func foregroundRole(backgroundColor: NSColor) -> SplitPaneLabelForegroundRole {
        backgroundColor.isLightColor ? .dark : .light
    }

    static func textColor(backgroundColor: NSColor) -> NSColor {
        switch foregroundRole(backgroundColor: backgroundColor) {
        case .light:
            return .white.withAlphaComponent(0.96)
        case .dark:
            return .black.withAlphaComponent(0.82)
        }
    }

    static func headerBackgroundColor(backgroundColor: NSColor, opacity: Double = 1) -> NSColor {
        backgroundColor.withAlphaComponent(opacity)
    }
}

enum SplitFocusClickHitTesting {
    static func surfaceOwnsWindowClick(surfaceView: NSView, eventLocationInWindow: NSPoint) -> Bool {
        guard let contentView = surfaceView.window?.contentView else { return false }
        let locationInContentView = contentView.convert(eventLocationInWindow, from: nil)
        return surfaceOwnsContentViewHit(
            surfaceView: surfaceView,
            contentView: contentView,
            locationInContentView: locationInContentView
        )
    }

    static func surfaceOwnsContentViewHit(
        surfaceView: NSView,
        contentView: NSView,
        locationInContentView: NSPoint
    ) -> Bool {
        guard let hitView = contentView.hitTest(locationInContentView) else { return false }
        return hitView === surfaceView || hitView.isDescendant(of: surfaceView)
    }
}

struct TerminalSplitTreeView: View {
    @Environment(\.paneOutline) private var paneOutline
    @ObservedObject private var paneSettings = SplitPaneLabelSettings.shared
    let tree: SplitTree<YEN.SurfaceView>
    let alignsWithTabBar: Bool
    let action: (TerminalSplitOperation) -> Void

    var body: some View {
        if let node = tree.zoomed ?? tree.root {
            let inset: CGFloat = paneSettings.paneStyle == .comfortable ? YENDesignTokens.paneInset : 0
            TerminalSplitSubtreeView(
                node: node,
                // A zoomed node becomes the rendered root, so its leaf should not
                // be treated as a split pane for label visibility.
                isRoot: true,
                meetsTopEdge: alignsWithTabBar,
                action: action)
            // This is necessary because we can't rely on SwiftUI's implicit
            // structural identity to detect changes to this view. Due to
            // the tree structure of splits it could result in bad behaviors.
            // See: https://github.com/yen-org/yen/issues/7546
            .id(node.structuralIdentity)
            .overlay {
                if let paneOutline, paneOutline.target == .grid {
                    // Every leaf insets its frame by the same amount, so this is their union.
                    paneOutline.overlay.paneBorder(framed: true)
                        .padding([.horizontal, .bottom], inset)
                        .padding(.top, alignsWithTabBar ? 0 : inset)
                        .allowsHitTesting(false)
                }
            }
            .padding(alignsWithTabBar ? [.horizontal, .bottom] : .all, inset)
        }
    }
}

private struct TerminalSplitSubtreeView: View {
    @EnvironmentObject var yen: YEN.App

    @ObservedObject private var paneSettings = SplitPaneLabelSettings.shared
    let node: SplitTree<YEN.SurfaceView>.Node
    var isRoot: Bool = false
    var meetsTopEdge = true
    let action: (TerminalSplitOperation) -> Void

    var body: some View {
        switch node {
        case .leaf(let leafView):
            TerminalSplitLeaf(surfaceView: leafView, isSplit: !isRoot, meetsTopEdge: meetsTopEdge, action: action)

        case .split(let split):
            let splitViewDirection: SplitViewDirection = switch split.direction {
            case .horizontal: .horizontal
            case .vertical: .vertical
            }

            SplitView(
                splitViewDirection,
                .init(get: {
                    CGFloat(split.ratio)
                }, set: {
                    action(.resize(.init(node: node, ratio: $0)))
                }),
                dividerColor: paneSettings.paneStyle == .compact ? yen.config.splitDividerColor : .clear,
                resizeIncrements: .init(width: 1, height: 1),
                left: {
                    TerminalSplitSubtreeView(node: split.left, meetsTopEdge: meetsTopEdge, action: action)
                },
                right: {
                    TerminalSplitSubtreeView(node: split.right, meetsTopEdge: meetsTopEdge && split.direction == .horizontal, action: action)
                },
                onEqualize: {
                    node.leftmostLeaf().surfaceModel?.send(.equalize)
                }
            )
        }
    }
}

/// The chromatic outline the split tree draws, and the frame it follows.
struct PaneOutline {
    enum Target: Equatable {
        /// The focused pane's frame.
        case pane(UUID)
        /// The outer edge of the framed pane grid.
        case grid
    }

    let target: Target
    let overlay: WindowBorderOverlay
}

private struct PaneOutlineKey: EnvironmentKey {
    static let defaultValue: PaneOutline? = nil
}

extension EnvironmentValues {
    var paneOutline: PaneOutline? {
        get { self[PaneOutlineKey.self] }
        set { self[PaneOutlineKey.self] = newValue }
    }
}

/// The frame of a pane without the outline, in a color that reads on the pane's background.
private struct QuietPaneFrame: View {
    let surfaceView: YEN.SurfaceView
    let shape: RoundedRectangle
    @StateObject private var changes: PaneChromeChanges

    init(surfaceView: YEN.SurfaceView, shape: RoundedRectangle) {
        self.surfaceView = surfaceView
        self.shape = shape
        _changes = StateObject(wrappedValue: PaneChromeChanges(surfaceView))
    }

    var body: some View {
        let background = NSColor(surfaceView.backgroundColor ?? surfaceView.derivedConfig.backgroundColor)
        shape.strokeBorder(Color(nsColor: SplitPaneLabelRules.textColor(backgroundColor: background)).opacity(0.15))
    }
}

private struct TerminalSplitLeaf: View {
    @Environment(\.paneOutline) private var paneOutline
    let surfaceView: YEN.SurfaceView
    let isSplit: Bool
    let meetsTopEdge: Bool
    let action: (TerminalSplitOperation) -> Void

    @ObservedObject private var splitPaneLabelSettings = SplitPaneLabelSettings.shared
    @ObservedObject private var labelState: SplitPaneLabelState
    @State private var dropState: DropState = .idle
    @State private var isSelfDragging: Bool = false
    @EnvironmentObject private var yen: YEN.App

    init(
        surfaceView: YEN.SurfaceView,
        isSplit: Bool,
        meetsTopEdge: Bool,
        action: @escaping (TerminalSplitOperation) -> Void
    ) {
        self.surfaceView = surfaceView
        self.isSplit = isSplit
        self.meetsTopEdge = meetsTopEdge
        self.action = action
        _labelState = ObservedObject(wrappedValue: surfaceView.splitPaneLabelState)
    }

    var body: some View {
        GeometryReader { geometry in
            let framed = splitPaneLabelSettings.paneStyle == .comfortable
            let inset: CGFloat = framed ? YENDesignTokens.paneInset : 0
            let shape = RoundedRectangle(cornerRadius: framed ? YENDesignTokens.terminalFacingCornerRadius : 0, style: .continuous)
            let topInset = meetsTopEdge ? 0 : inset
            // Every pane keeps the same clearance, so the grid holds its size as the outline moves.
            let clearance = paneOutline?.overlay.contentInset(framed: framed) ?? (framed ? inset : 0)
            let showSplitLabel = SplitPaneLabelRules.isVisible(
                enabled: splitPaneLabelSettings.isEnabled,
                isSplit: isSplit,
                availableSize: CGSize(width: geometry.size.width - 2 * (inset + clearance), height: geometry.size.height - inset - topInset - 2 * clearance),
                isEditing: labelState.isEditing
            )

            VStack(spacing: 0) {
                if showSplitLabel {
                    SplitPaneLabelView(surfaceView: surfaceView, dragEnabled: yen.config.dragHandle != .never)
                }
                Group {
                    #if YEN_WITHOUT_ENGINE
                    YEN.SurfaceWrapper(surfaceView: surfaceView, isSplit: isSplit)
                    #else
                    YEN.InspectableSurface(surfaceView: surfaceView, isSplit: isSplit)
                    #endif
                }
                .environment(\.paneHeaderVisible, showSplitLabel)
            }
            .padding(clearance)
            .clipShape(shape)
            .overlay {
                if let paneOutline, paneOutline.target == .pane(surfaceView.id) {
                    paneOutline.overlay.paneBorder(framed: framed)
                        .allowsHitTesting(false)
                } else if framed {
                    QuietPaneFrame(surfaceView: surfaceView, shape: shape)
                        .allowsHitTesting(false)
                }
            }
            .padding([.horizontal, .bottom], inset)
            .padding(.top, topInset)
            .background {
                // If we're dragging ourself, we hide the entire drop zone. This makes
                // it so that a released drop animates back to its source properly
                // so it is a proper invalid drop zone.
                if !isSelfDragging {
                    Color.clear
                        .onDrop(of: [.yenSurfaceId], delegate: SplitDropDelegate(
                            dropState: $dropState,
                            viewSize: geometry.size,
                            destinationSurface: surfaceView,
                            action: action
                        ))
                }
            }
            .overlay {
                if !isSelfDragging, case .dropping(let zone) = dropState {
                    zone.overlay(in: geometry)
                        .allowsHitTesting(false)
                }
            }
            .onPreferenceChange(YEN.DraggingSurfaceKey.self) { value in
                isSelfDragging = value == surfaceView.id
                if isSelfDragging {
                    dropState = .idle
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Terminal pane")
        }
        // The engine holds every surface with a command after it exits; a
        // remote pane's wrapper only exits on a normal end or after its
        // failure message was dismissed, so close it then.
        .onReceive(surfaceView.$childExitedMessage.compactMap { $0 }) { _ in
            RemotePanes.paneProcessEnded(surfaceView)
        }
    }

    private enum DropState: Equatable {
        case idle
        case dropping(TerminalSplitDropZone)
    }

    private struct SplitDropDelegate: DropDelegate {
        @Binding var dropState: DropState
        let viewSize: CGSize
        let destinationSurface: YEN.SurfaceView
        let action: (TerminalSplitOperation) -> Void

        func validateDrop(info: DropInfo) -> Bool {
            info.hasItemsConforming(to: [.yenSurfaceId])
        }

        func dropEntered(info: DropInfo) {
            dropState = .dropping(.calculate(at: info.location, in: viewSize))
        }

        func dropUpdated(info: DropInfo) -> DropProposal? {
            // For some reason dropUpdated is sent after performDrop is called
            // and we don't want to reset our drop zone to show it so we have
            // to guard on the state here.
            guard case .dropping = dropState else { return DropProposal(operation: .forbidden) }
            dropState = .dropping(.calculate(at: info.location, in: viewSize))
            return DropProposal(operation: .move)
        }

        func dropExited(info: DropInfo) {
            dropState = .idle
        }

        func performDrop(info: DropInfo) -> Bool {
            let zone = TerminalSplitDropZone.calculate(at: info.location, in: viewSize)
            dropState = .idle

            // Load the dropped surface asynchronously using Transferable
            let providers = info.itemProviders(for: [.yenSurfaceId])
            guard let provider = providers.first else { return false }

            // Capture action before the async closure
            _ = provider.loadTransferable(type: YEN.SurfaceView.self) { [weak destinationSurface] result in
                switch result {
                case .success(let sourceSurface):
                    DispatchQueue.main.async {
                        // Don't allow dropping on self
                        guard let destinationSurface else { return }
                        guard sourceSurface !== destinationSurface else { return }
                        action(.drop(.init(payload: sourceSurface, destination: destinationSurface, zone: zone)))
                    }

                case .failure:
                    break
                }
            }

            return true
        }
    }
}

private struct SplitPaneLabelView: View {
    let surfaceView: YEN.SurfaceView
    @StateObject private var changes: PaneChromeChanges
    @ObservedObject private var labelState: SplitPaneLabelState
    /// Observed only to redraw when an agent reports or drops a directory; the value is read
    /// through `surfaceView.effectiveWorkingDirectory`, which also checks the report is still live.
    @ObservedObject private var agentWorkingDirectory: AgentWorkingDirectoryState
    @ObservedObject private var splitPaneLabelSettings = SplitPaneLabelSettings.shared
    @ObservedObject private var worktreeLabels = SplitPaneWorktreeLabelStore.shared
    let dragEnabled: Bool
    @State private var isDragging = false
    @State private var isHovering = false
    @State private var labelDraft = ""
    @FocusState private var labelFieldFocused: Bool
    @EnvironmentObject private var yen: YEN.App
    @FocusedValue(\.yenSurfaceView) private var focusedSurface
    @Environment(\.yenLastFocusedSurface) private var lastFocusedSurface

    init(surfaceView: YEN.SurfaceView, dragEnabled: Bool) {
        self.surfaceView = surfaceView
        self.dragEnabled = dragEnabled
        _changes = StateObject(wrappedValue: PaneChromeChanges(surfaceView))
        _labelState = ObservedObject(wrappedValue: surfaceView.splitPaneLabelState)
        _agentWorkingDirectory = ObservedObject(wrappedValue: surfaceView.agentWorkingDirectoryState)
    }

    private var baseBackgroundColor: NSColor {
        let color = surfaceView.backgroundColor ?? surfaceView.derivedConfig.backgroundColor
        return NSColor(color)
    }

    private var headerTextColor: Color {
        Color(nsColor: SplitPaneLabelRules.textColor(backgroundColor: baseBackgroundColor))
    }

    /// `explicitLabel` nil gives the automatic title, which a blank edit returns to.
    private func displayTitle(for activity: PaneActivity, explicitLabel: String?) -> String {
        // A remote pane's local directory belongs to the CLI, not the shell.
        let remote = surfaceView.remotePaneIdentity != nil
        return SplitPaneLabelRules.displayTitle(
            explicitLabel: explicitLabel,
            worktreeLabel: remote ? nil : worktreeLabel,
            surfaceTitle: activity.agentName ?? surfaceView.title,
            workingDirectory: remote ? nil : surfaceView.effectiveWorkingDirectory
        )
    }

    private var worktreeLabel: String? {
        guard let directory = worktreeWatchDirectory else { return nil }
        return worktreeLabels.label(forWorkingDirectory: directory)
    }

    /// The directory this header keeps watched, or nil when worktree naming is off. An agent's
    /// reported worktree wins over the shell's `pwd` while that agent runs.
    private var worktreeWatchDirectory: String? {
        guard splitPaneLabelSettings.isWorktreeNamingEnabled, surfaceView.remotePaneIdentity == nil else { return nil }
        return surfaceView.effectiveWorkingDirectory
    }

    var body: some View {
        PaneActivityReader(surface: surfaceView) { activity in
            let title = displayTitle(for: activity, explicitLabel: labelState.label)
            let directory = SplitPaneLabelRules.secondaryText(
                remoteHost: surfaceView.remotePaneIdentity?.displayName,
                workingDirectory: surfaceView.effectiveWorkingDirectory
            )
            HStack(spacing: 0) {
                HStack(spacing: SettingsSpacing.iconTextSpacing) {
                    PaneActivityIcon(activity: activity)
                    Text(title)
                        .font(YENDesignTokens.paneTitle)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .layoutPriority(1)
                    if let directory, directory != title {
                        Text(directory)
                            .font(YENDesignTokens.secondaryLabel)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .opacity(0.68)
                    }
                    Spacer(minLength: 0)
                }
                .opacity(labelState.isEditing ? 0 : 1)
                .padding(.leading, YENDesignTokens.contentInset)
                .padding(.vertical, SettingsSpacing.controlSpacing)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
                .overlay {
                    if dragEnabled {
                        YEN.SurfaceDragSource(surfaceView: surfaceView, isDragging: $isDragging, isHovering: $isHovering)
                    } else {
                        Color.clear.contentShape(Rectangle()).onTapGesture { focusSurface() }
                    }
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(SplitPaneLabelRules.accessibilityLabel(title: title, remoteHost: surfaceView.remotePaneIdentity?.displayName))
                .accessibilityAddTraits(.isButton)
                .accessibilityAction { focusSurface() }
                .help(dragEnabled ? "Click to focus. Drag to move this pane." : "Click to focus this pane.")
                .overlay(alignment: .leading) {
                    if let edit = labelState.editor.edit {
                        labelField(edit: edit, activity: activity)
                    }
                }

                Button(action: renameSurface) {
                    Image(systemName: "pencil")
                        .frame(width: 32, height: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .opacity(isHovering ? 0.85 : 0.55)
                .help("Rename Pane…")
                .accessibilityLabel("Rename Pane: \(title)")
            }
            .foregroundStyle(headerTextColor)
            .background {
                Color(nsColor: SplitPaneLabelRules.headerBackgroundColor(
                    backgroundColor: baseBackgroundColor, opacity: surfaceView.derivedConfig.backgroundOpacity
                ))
                if (focusedSurface ?? lastFocusedSurface?.value) !== surfaceView {
                    yen.config.unfocusedSplitFill.opacity(yen.config.unfocusedSplitOpacity)
                }
            }
            .environment(\.colorScheme, ColorScheme(on: Color(nsColor: baseBackgroundColor)))
        }
        .task(id: worktreeWatchDirectory) { [worktreeWatchDirectory] in
            await worktreeLabels.watch(workingDirectory: worktreeWatchDirectory)
        }
    }

    private func focusSurface() {
        if let window = surfaceView.window {
            window.makeFirstResponder(surfaceView)
        } else {
            YEN.moveFocus(to: surfaceView)
        }
    }

    /// Sits over the title row, so the header keeps its height and the icon keeps its place.
    private func labelField(edit: SplitPaneLabelEdit, activity: PaneActivity) -> some View {
        HStack(spacing: SettingsSpacing.iconTextSpacing) {
            PaneActivityIcon(activity: activity)
                .accessibilityHidden(true)
                .allowsHitTesting(false)
            InlineRenameField(
                text: $labelDraft,
                prompt: displayTitle(for: activity, explicitLabel: nil),
                font: YENDesignTokens.paneTitle,
                foreground: headerTextColor,
                accentColor: Color.selectionAccent,
                focus: $labelFieldFocused,
                onCommit: { endLabelEdit(.commit) },
                onCancel: { endLabelEdit(.cancel) },
                onFocusLost: { endLabelEdit(.focusLoss) }
            )
            .accessibilityLabel("Rename Pane")
            .accessibilityHint("Leave blank to use the automatic pane label.")
        }
        .padding(.leading, YENDesignTokens.contentInset)
        .onAppear { labelDraft = edit.initialDraft }
        .onDisappear { endLabelEdit(.focusLoss) }
    }

    private func renameSurface() {
        guard !labelState.isEditing else {
            labelFieldFocused = true
            return
        }
        focusSurface()
        surfaceView.beginSplitPaneLabelEdit()
    }

    private func endLabelEdit(_ end: SplitPaneLabelEditEnd) {
        guard labelState.isEditing else { return }
        labelState.endEdit(end, draft: labelDraft)
        if SplitPaneLabelFocus.returnsFocusImmediately(after: end) {
            focusSurface()
        }
        DispatchQueue.main.async { [surfaceView] in
            guard let window = surfaceView.window else { return }
            if SplitPaneLabelFocus.reclaimsFocus(from: SplitPaneLabelFocus.responder(window.firstResponder)) {
                window.makeFirstResponder(surfaceView)
            }
        }
    }
}

private struct PaneHeaderVisibleKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    var paneHeaderVisible: Bool {
        get { self[PaneHeaderVisibleKey.self] }
        set { self[PaneHeaderVisibleKey.self] = newValue }
    }
}

enum TerminalSplitDropZone: String, Equatable {
    case top
    case bottom
    case left
    case right

    /// Determines which drop zone the cursor is in based on proximity to edges.
    ///
    /// Divides the view into four triangular regions by drawing diagonals from
    /// corner to corner. The drop zone is determined by which edge the cursor
    /// is closest to, creating natural triangular hit regions for each side.
    static func calculate(at point: CGPoint, in size: CGSize) -> TerminalSplitDropZone {
        let relX = point.x / size.width
        let relY = point.y / size.height

        let distToLeft = relX
        let distToRight = 1 - relX
        let distToTop = relY
        let distToBottom = 1 - relY

        let minDist = min(distToLeft, distToRight, distToTop, distToBottom)

        if minDist == distToLeft { return .left }
        if minDist == distToRight { return .right }
        if minDist == distToTop { return .top }
        return .bottom
    }

    @ViewBuilder
    func overlay(in geometry: GeometryProxy) -> some View {
        let overlayColor = Color.selectionAccent.opacity(0.3)

        switch self {
        case .top:
            VStack(spacing: 0) {
                Rectangle()
                    .fill(overlayColor)
                    .frame(height: geometry.size.height / 2)
                Spacer()
            }
        case .bottom:
            VStack(spacing: 0) {
                Spacer()
                Rectangle()
                    .fill(overlayColor)
                    .frame(height: geometry.size.height / 2)
            }
        case .left:
            HStack(spacing: 0) {
                Rectangle()
                    .fill(overlayColor)
                    .frame(width: geometry.size.width / 2)
                Spacer()
            }
        case .right:
            HStack(spacing: 0) {
                Spacer()
                Rectangle()
                    .fill(overlayColor)
                    .frame(width: geometry.size.width / 2)
            }
        }
    }
}
