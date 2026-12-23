import SwiftUI

enum TabSidebarStyle {
	case floating
	case docked
}

/// Builds sidebar hosting views whose size is owned by AppKit.
///
/// Both presentation modes have an explicit external frame: the transient panel
/// mirrors its terminal window, while the docked rail is pinned by constraints.
/// Keeping content-derived sizing enabled lets a short intrinsic SwiftUI tree
/// resize or center itself inside that frame when only a few tabs are open.
@MainActor
enum TabSidebarHostingViewFactory {
	static func make<Model: TabSidebarDataSource>(
		model: Model,
		style: TabSidebarStyle
	) -> NSHostingView<TabSidebarView<Model>> {
		let hostingView = NSHostingView(rootView: TabSidebarView(model: model, style: style))
		hostingView.sizingOptions = []
		return hostingView
	}
}

struct TabSidebarRowAccessibilityDescriptor: Equatable {
	static let renameActionName = "Rename Tab"

	let label: String
	let value: String
	let hint: String
	let showsRenameAction: Bool

	init(tab: TabSidebarItem, isEditingTitle: Bool) {
		var parts = [tab.title]
		if let cwdSummary = tab.cwdSummary {
			parts.append(cwdSummary)
		}
		if let gitSummary = tab.gitSummary {
			parts.append(gitSummary)
		}
		if let statusSummary = tab.statusSummary {
			parts.append(statusSummary)
		}
		if let tokenSummary = tab.tokenSummary {
			parts.append(tokenSummary)
		}
		if let sessionState = tab.sessionState {
			parts.append(sessionState.label)
		}
		if let shortcut = tab.shortcut {
			parts.append("Command \(shortcut)")
		}

		label = parts.joined(separator: ", ")
		value = isEditingTitle ? "Editing title" : (tab.isSelected ? "Selected" : "Not selected")
		hint = isEditingTitle
			? "Finish or cancel the rename to return to the tab list."
			: "Opens this tab. Use the Rename Tab action or the context menu to rename it."
		showsRenameAction = !isEditingTitle
	}
}

struct TabSidebarColorControlAccessibilityDescriptor: Equatable {
	let label: String
	let hint: String

	init(color: TerminalTabColor) {
		label = "Tab color: \(color.localizedName)"
		hint = "Change tab color"
	}
}

/// SwiftUI view for the tab sidebar.
/// Shared between the transient floating panel and the persistent docked rail.
struct TabSidebarView<Model: TabSidebarDataSource>: View {
	@ObservedObject var model: Model
	let style: TabSidebarStyle
	/// Not observed here: a theme change must not redraw every row.
	var chrome = TerminalChromeAppearance.shared

	// Match the terminal-facing edge of a Comfortable pane.
	private var cornerRadius: CGFloat { YENDesignTokens.terminalFacingCornerRadius }

	private var bodyPadding: CGFloat { YENDesignTokens.contentInset }

	private static var listMargin: CGFloat { 6 }

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			header

			ScrollViewReader { proxy in
				ScrollView {
					LazyVStack(alignment: .leading, spacing: 3) {
						ForEach(model.tabs) { tab in
							TabSidebarRow(tab: tab, style: style, accentColor: Color.selectionAccent) {
								model.switchToTab(tab.window)
							}
						}
					}
					.padding(.horizontal, bodyPadding)
					.padding(.bottom, Self.listMargin)
					.accessibilityElement(children: .contain)
					.accessibilityLabel("Open tabs")

					TabSidebarHostsSectionView(section: model.hostsSection, targetWindow: { model.commandTargetWindow })
						.padding(.horizontal, bodyPadding)
				}
				// A margin of the list, not of its content, so a row it scrolls to keeps it.
				.contentMargins(.vertical, Self.listMargin, for: .scrollContent)
				.onChange(of: SelectedTabPlace(in: model.tabs), initial: true) { old, new in
					// A tab that opens or closes elsewhere leaves the list where a person scrolled it.
					guard let new, old?.id != new.id || old?.tabCount == new.tabCount else { return }
					proxy.scrollTo(new.id)
				}
			}

			Spacer(minLength: 0)

			footer
		}
		.frame(width: TabSidebarController.panelWidth)
		.background(SidebarBackgroundView(chrome: chrome, style: style))
		.modifier(SidebarClipModifier(cornerRadius: cornerRadius))
		.modifier(SidebarColorScheme(chrome: chrome))
	}

	private var header: some View {
		SidebarHeaderView(
			tabCount: model.tabs.count,
			style: style,
			bodyPadding: bodyPadding
		)
	}

	private var footer: some View {
		SidebarFooterView(
			style: style,
			bodyPadding: bodyPadding,
			newTab: model.newTab
		)
	}
}

private struct SelectedTabPlace: Equatable {
	let id: TabSidebarItem.ID
	let index: Int
	let tabCount: Int

	init?(in tabs: [TabSidebarItem]) {
		guard let index = tabs.firstIndex(where: \.isSelected) else { return nil }
		id = tabs[index].id
		self.index = index
		tabCount = tabs.count
	}
}

/// Scoped view that reads SettingsController only for sidebar header actions.
private struct SidebarHeaderView: View {
	private let settings = SettingsController.shared
	let tabCount: Int
	let style: TabSidebarStyle
	let bodyPadding: CGFloat

	var body: some View {
		HStack(alignment: .center, spacing: 10) {
			Text("Tabs")
				.font(YENTypography.headline)
			Text("\(tabCount)")
				.font(YENTypography.secondary.weight(.medium))
				.foregroundColor(.secondary)
				.accessibilityLabel("\(tabCount) open tabs")

			Spacer(minLength: 0)

			Button(action: togglePersistentMode) {
				Image(systemName: settings.tabSidebarPresentationMode == .persistent ? "pin.fill" : "pin")
					.font(YENTypography.callout.weight(.semibold))
					.foregroundColor(settings.tabSidebarPresentationMode == .persistent ? Color.selectionAccentText : .secondary)
					.frame(width: 28, height: 28)
					.contentShape(Rectangle())
			}
			.buttonStyle(.plain)
			.accessibilityLabel(settings.tabSidebarPresentationMode == .persistent ? "Switch the tab sidebar to Floating" : "Switch the tab sidebar to Docked")
			.help(settings.tabSidebarPresentationMode == .persistent ? "Switch to Floating" : "Switch to Docked")

			Button(action: openWorkspaceSettings) {
				Image(systemName: "gearshape")
					.font(YENTypography.callout.weight(.semibold))
					.foregroundColor(.secondary)
					.frame(width: 28, height: 28)
					.contentShape(Rectangle())
			}
			.buttonStyle(.plain)
			.accessibilityLabel("Open tab sidebar settings")
			.help("Open General settings")
		}
		.padding(.horizontal, bodyPadding)
		.padding(.top, style == .floating ? 12 : 10)
		.padding(.bottom, 10)
		.overlay(alignment: .bottom) {
			Divider()
				.opacity(style == .floating ? 0.35 : 0.6)
		}
	}

	private func togglePersistentMode() {
		let nextMode: TabSidebarPresentationMode =
			settings.tabSidebarPresentationMode == .persistent ? .transient : .persistent
		settings.tabSidebarPresentationMode = nextMode
	}

	private func openWorkspaceSettings() {
		SettingsController.shared.show(pane: .general)
	}
}

private struct SidebarFooterView: View {
	let style: TabSidebarStyle
	let bodyPadding: CGFloat
	let newTab: () -> Void

	var body: some View {
		HStack(spacing: SettingsSpacing.controlSpacing) {
			Button(action: newTab) {
				HStack(spacing: SettingsSpacing.iconTextSpacing) {
					Image(systemName: "plus")
						.font(YENTypography.secondary.weight(.semibold))
					Text("New Tab")
						.font(YENTypography.callout.weight(.medium))
				}
				.foregroundColor(.secondary)
				.padding(.horizontal, YENDesignTokens.contentInset)
				.padding(.vertical, 8)
				.background(Color.primary.opacity(0.05))
				.clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
			}
			.buttonStyle(.plain)

			Spacer(minLength: 0)
		}
		.padding(.horizontal, bodyPadding)
		.padding(.top, 10)
		.padding(.bottom, style == .floating ? 10 : 12)
		.overlay(alignment: .top) {
			Divider()
				.opacity(style == .floating ? 0.35 : 0.6)
		}
	}
}

/// Scoped view that follows the terminal's resolved background color.
/// Theme updates stay localized here instead of invalidating the full sidebar tree.
private struct SidebarBackgroundView: View {
	@ObservedObject var chrome: TerminalChromeAppearance
	let style: TabSidebarStyle

	var body: some View {
		// Both styles sit flush against the window's leading edge, so the background
		// fills the rail and a 1pt border marks the terminal-facing trailing edge.
		ZStack {
			VisualEffectBackground(material: .sidebar, blendingMode: .behindWindow)
			chrome.backgroundColor.opacity(style == .floating ? 0.9 : 0.96)
		}
		.overlay(alignment: .trailing) {
			Rectangle()
				.fill(borderColor)
				.frame(width: 1)
		}
	}

	private var borderColor: Color {
		Color(NSColor.separatorColor).opacity(0.45)
	}
}

private struct SidebarColorScheme: ViewModifier {
	@ObservedObject var chrome: TerminalChromeAppearance

	func body(content: Content) -> some View {
		content.environment(\.colorScheme, ColorScheme(on: chrome.backgroundColor))
	}
}

private struct SidebarClipModifier: ViewModifier {
	let cornerRadius: CGFloat

	func body(content: Content) -> some View {
		// The Tab Sidebar is the left panel, so its trailing (right) edge faces into
		// the terminal. Both styles are flush against the window's leading edge: the
		// docked rail expands the window, and the transient panel rests inside it and
		// reveals from behind that edge. Only the terminal-facing trailing corners
		// round here; the transient panel's `EdgeRevealView` rounds the outer corners
		// it shares with the window to the window's own radius.
		content.clipShape(
			UnevenRoundedRectangle(
				topLeadingRadius: 0,
				bottomLeadingRadius: 0,
				bottomTrailingRadius: cornerRadius,
				topTrailingRadius: cornerRadius,
				style: .continuous
			)
		)
	}
}

enum TabSidebarInlineRenameResolver {
	static func resolvedTitleOverride(
		draftTitle: String,
		initialDraftTitle: String,
		existingOverride: String?
	) -> String? {
		guard !draftTitle.isEmpty else { return nil }
		if existingOverride == nil, draftTitle == initialDraftTitle {
			return nil
		}
		return draftTitle
	}
}

enum TabSidebarRenameInteraction: Equatable {
	case sidebarInline
	case nativeWindow

	static func resolve(for style: TabSidebarStyle) -> Self {
		switch style {
		case .docked:
			return .sidebarInline
		case .floating:
			// Floating panels intentionally stay non-key, so hand transient rename
			// off to the existing terminal-window title editor instead.
			return .nativeWindow
		}
	}

	/// The window to make key before a tab's title is edited. A docked rail
	/// edits the row in place, and each tab has its own rail, so the selected
	/// tab stays in front: a switch would leave the field in a hidden rail.
	@MainActor
	static func window(renaming tab: NSWindow?, style: TabSidebarStyle) -> NSWindow? {
		switch resolve(for: style) {
		case .sidebarInline: tab?.tabGroup?.selectedWindow ?? tab
		case .nativeWindow: tab
		}
	}
}

/// A single tab row in the sidebar.
private struct TabSidebarRow: View {
	let tab: TabSidebarItem
	let style: TabSidebarStyle
	let accentColor: Color
	let action: () -> Void
	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@State private var isHovered = false
	@State private var isEditingTitle = false
	@State private var draftTitle = ""
	@State private var initialDraftTitle = ""
	@FocusState private var titleFieldFocused: Bool

	private var controller: BaseTerminalController? {
		tab.window?.windowController as? BaseTerminalController
	}

	private var terminalWindow: TerminalWindow? {
		tab.window as? TerminalWindow
	}

	private var rowBackground: Color {
		if tab.isSelected { return Color.primary.opacity(0.12) }
		return isHovered ? Color.primary.opacity(0.06) : .clear
	}

	private var rowAnimation: Animation? {
		YENMotion.feedback(reduceMotion: reduceMotion)
	}

	/// The strength the pane header gives the same folder; the system's secondary
	/// color is too pale on the selected row.
	private static let detailColor = Color.primary.opacity(0.68)

	private var rowCornerRadius: CGFloat {
		YENDesignTokens.terminalFacingCornerRadius
	}

	private var rowHorizontalPadding: CGFloat {
		8
	}

	private var rowVerticalPadding: CGFloat {
		5
	}

	private var accessibilityDescriptor: TabSidebarRowAccessibilityDescriptor {
		TabSidebarRowAccessibilityDescriptor(tab: tab, isEditingTitle: isEditingTitle)
	}

	var body: some View {
		VStack(alignment: .leading, spacing: 5) {
			HStack(alignment: .center, spacing: 8) {
				tabColorMenu

				titleView

				Spacer(minLength: 0)

				if let sessionState = tab.sessionState {
					Image(systemName: sessionState.symbolName)
						.font(YENTypography.caption)
						.foregroundColor(.secondary)
						.help(sessionState.label)
				}

				if let shortcut = tab.shortcut {
					Text("⌘\(shortcut)")
						.font(YENTypography.caption.monospaced())
						.foregroundColor(Self.detailColor)
				}
			}

			rowMetadataView
				.padding(.leading, 32)
		}
		.padding(.horizontal, rowHorizontalPadding)
		.padding(.vertical, rowVerticalPadding)
		.frame(maxWidth: .infinity, alignment: .leading)
		.background(
			RoundedRectangle(cornerRadius: rowCornerRadius, style: .continuous)
				.fill(rowBackground)
		)
		.contentShape(RoundedRectangle(cornerRadius: rowCornerRadius, style: .continuous))
		.onHover { hovering in
			isHovered = hovering
		}
		.onTapGesture {
			guard !isEditingTitle else { return }
			action()
		}
		.contextMenu {
			rowContextMenu
		}
		.accessibilityElement(children: .ignore)
		.accessibilityLabel(accessibilityDescriptor.label)
		.accessibilityValue(accessibilityDescriptor.value)
		.accessibilityHint(accessibilityDescriptor.hint)
		.accessibilityAddTraits(.isButton)
		.accessibilityAddTraits(tab.isSelected ? .isSelected : [])
		.accessibilityAction {
			guard !isEditingTitle else { return }
			action()
		}
		.accessibilityAction(named: TabSidebarRowAccessibilityDescriptor.renameActionName) {
			guard accessibilityDescriptor.showsRenameAction else { return }
			beginRenameInteraction()
		}
		.animation(rowAnimation, value: isHovered)
		.animation(rowAnimation, value: tab.isSelected)
	}

	@ViewBuilder
	private var rowMetadataView: some View {
		if tab.cwdSummary != nil || tab.gitSummary != nil || tab.statusSummary != nil || tab.tokenSummary != nil {
			HStack(alignment: .center, spacing: 6) {
				if let cwdSummary = tab.cwdSummary {
					Text(cwdSummary)
						.lineLimit(1)
						.truncationMode(.middle)
				}

				if let gitSummary = tab.gitSummary {
					if tab.cwdSummary != nil {
						rowMetadataSeparator
					}
					Text(gitSummary)
						.lineLimit(1)
						.truncationMode(.tail)
				}

				if let tokenSummary = tab.tokenSummary {
					if tab.cwdSummary != nil || tab.gitSummary != nil {
						rowMetadataSeparator
					}
					Text(tokenSummary.replacingOccurrences(of: " today", with: ""))
						.lineLimit(1)
						.fixedSize()
						.help(tokenSummary)
				}

				if let statusSummary = tab.statusSummary {
					if tab.cwdSummary != nil || tab.gitSummary != nil {
						Spacer(minLength: 0)
					}
					HStack(spacing: 4) {
						Circle()
							.fill(tab.statusTone.color)
							.frame(width: 6, height: 6)
						Text(statusSummary)
							.lineLimit(1)
							.truncationMode(.tail)
					}
					.foregroundColor(tab.statusTone.color)
				}
			}
			.font(YENTypography.secondary)
			.foregroundColor(Self.detailColor)
		}
	}

	private var rowMetadataSeparator: some View {
		Circle()
			.fill(Color.secondary.opacity(0.55))
			.frame(width: 3, height: 3)
	}

	@ViewBuilder
	private var titleView: some View {
		if isEditingTitle {
			InlineRenameField(
				text: $draftTitle,
				prompt: "Untitled Tab",
				font: YENTypography.body.weight(.medium),
				foreground: .primary,
				accentColor: accentColor,
				focus: $titleFieldFocused,
				onCommit: commitInlineRename,
				onCancel: cancelInlineRename,
				onFocusLost: {
					guard isEditingTitle else { return }
					commitInlineRename()
				}
			)
		} else {
			Text(tab.title)
				.font(YENTypography.body.weight(.medium))
				.lineLimit(1)
				.truncationMode(.tail)
				.foregroundColor(.primary)
				.frame(maxWidth: .infinity, alignment: .leading)
		}
	}

	private var tabColorMenu: some View {
		Menu {
			ForEach(TerminalTabColor.allCases, id: \.self) { color in
				Button {
					changeTabColor(to: color)
				} label: {
					HStack(spacing: SettingsSpacing.controlSpacing) {
						TabSidebarColorSwatch(color: color)
						Text(color.localizedName)
						if color == tab.color {
							Image(systemName: "checkmark")
						}
					}
				}
			}
		} label: {
			TabSidebarColorControl(color: tab.color, isSelected: tab.isSelected, isHovered: isHovered)
		}
		.buttonStyle(.plain)
		.help("Change tab color")
	}

	@ViewBuilder
	private var rowContextMenu: some View {
		if let controller = tab.window?.windowController as? TerminalController {
			Button("Rename Tab…") {
				beginRenameInteraction()
			}
			Divider()
			Button("Close Tab") {
				controller.closeTab(nil)
			}
			Button("Close Other Tabs") {
				controller.closeOtherTabs(nil)
			}
			.disabled(!tab.hasOtherTabs)
			Button("Close Tabs to the Right") {
				controller.closeTabsOnTheRight(nil)
			}
			.disabled(!tab.hasTabsToTheRight)
			Divider()
			Menu("Tab Color") {
				ForEach(TerminalTabColor.allCases, id: \.self) { color in
					Button {
						changeTabColor(to: color)
					} label: {
						HStack {
							Text(color.localizedName)
							if color == tab.color {
								Image(systemName: "checkmark")
							}
						}
					}
				}
			}
		} else {
			Button("Rename Tab…") {
				beginRenameInteraction()
			}
			Divider()
			Button("Close Tab") {
				tab.window?.performClose(nil)
			}
		}
	}

	private func changeTabColor(to color: TerminalTabColor) {
		terminalWindow?.tabColor = color
	}

	private func beginRenameInteraction() {
		guard let controller else { return }
		TabSidebarRenameInteraction.window(renaming: tab.window, style: style)?.makeKeyAndOrderFront(nil)
		switch TabSidebarRenameInteraction.resolve(for: style) {
		case .sidebarInline:
			let startingTitle = controller.titleOverride ?? tab.title
			draftTitle = startingTitle
			initialDraftTitle = startingTitle
			isEditingTitle = true
		case .nativeWindow:
			DispatchQueue.main.async {
				controller.changeTabTitle(self)
			}
		}
	}

	private func cancelInlineRename() {
		isEditingTitle = false
		titleFieldFocused = false
		draftTitle = ""
		initialDraftTitle = ""
	}

	private func commitInlineRename() {
		guard let controller else {
			cancelInlineRename()
			return
		}

		controller.titleOverride = TabSidebarInlineRenameResolver.resolvedTitleOverride(
			draftTitle: draftTitle,
			initialDraftTitle: initialDraftTitle,
			existingOverride: controller.titleOverride
		)
		isEditingTitle = false
		titleFieldFocused = false
		draftTitle = ""
		initialDraftTitle = ""
	}
}

private struct TabSidebarColorControl: View {
	let color: TerminalTabColor
	let isSelected: Bool
	let isHovered: Bool

	private var accessibilityDescriptor: TabSidebarColorControlAccessibilityDescriptor {
		TabSidebarColorControlAccessibilityDescriptor(color: color)
	}

	var body: some View {
		Group {
			if color == .none {
				Image(systemName: "terminal")
					.font(YENTypography.body.weight(.medium))
					.foregroundColor(isSelected || isHovered ? .primary : .secondary)
			} else {
				TabSidebarColorSwatch(color: color)
			}
		}
		.frame(width: 24, height: 24)
		.contentShape(Rectangle())
		.accessibilityElement(children: .ignore)
		.accessibilityLabel(accessibilityDescriptor.label)
		.accessibilityHint(accessibilityDescriptor.hint)
		.accessibilityAddTraits(.isButton)
	}
}

private struct TabSidebarColorSwatch: View {
	let color: TerminalTabColor
	var diameter: CGFloat = 10

	var body: some View {
		Circle()
			.fill(color.displayColor.map { Color(nsColor: $0) } ?? Color.clear)
			.overlay(
				Circle()
					.strokeBorder(Color.secondary.opacity(color == .none ? 0.45 : 0), lineWidth: 1)
			)
			.overlay {
				if color == .none {
					Rectangle()
						.fill(Color.secondary)
						.frame(width: diameter * 0.8, height: max(1, diameter * 0.12))
						.rotationEffect(.degrees(-45))
				}
			}
			.frame(width: diameter, height: diameter)
	}
}
