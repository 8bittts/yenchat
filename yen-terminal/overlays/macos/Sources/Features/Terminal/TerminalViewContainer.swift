import AppKit
import Combine
import SwiftUI

struct DockedSidebarWindowExpansion: Codable, Equatable {
	let widthDelta: CGFloat
	let originShift: CGFloat
}

struct DockedSidebarFrameAdjustment: Equatable {
	let frame: NSRect
	let expansion: DockedSidebarWindowExpansion
}

enum DockedSidebarGeometry {
	static func expandedFrame(
		for frame: NSRect,
		visibleFrame: NSRect,
		sidebarWidth: CGFloat
	) -> DockedSidebarFrameAdjustment? {
		let availableLeft = max(0, frame.minX - visibleFrame.minX)
		let availableRight = max(0, visibleFrame.maxX - frame.maxX)
		let widthDelta = min(sidebarWidth, availableLeft + availableRight)
		guard widthDelta > 0 else { return nil }

		let originShift = min(widthDelta, availableLeft)
		var expanded = frame
		expanded.origin.x -= originShift
		expanded.size.width += widthDelta

		return .init(
			frame: expanded,
			expansion: .init(widthDelta: widthDelta, originShift: originShift)
		)
	}

	static func contractedFrame(
		for frame: NSRect,
		expansion: DockedSidebarWindowExpansion,
		minWidth: CGFloat
	) -> NSRect {
		let widthDelta = min(expansion.widthDelta, max(0, frame.width - minWidth))
		guard widthDelta > 0 else { return frame }

		var contracted = frame
		contracted.size.width -= widthDelta
		contracted.origin.x += min(expansion.originShift, widthDelta)
		return contracted
	}
}

/// Focus, occlusion and full-screen events of one container's window, for the terminal view it hosts.
final class TerminalWindowEvents {
	enum Event {
		case stateChanged(NSWindow)
		case fullscreenTransition(NSWindow)
	}

	static let never = Empty<Event, Never>().eraseToAnyPublisher()

	let publisher: AnyPublisher<Event, Never>
	private let subject: PassthroughSubject<Event, Never>

	init() {
		let subject = PassthroughSubject<Event, Never>()
		self.subject = subject
		publisher = subject.eraseToAnyPublisher()
	}

	func send(_ event: Event) {
		subject.send(event)
	}
}

private struct TerminalWindowEventsKey: EnvironmentKey {
	static let defaultValue: TerminalWindowEvents? = nil
}

extension EnvironmentValues {
	var terminalWindowEvents: TerminalWindowEvents? {
		get { self[TerminalWindowEventsKey.self] }
		set { self[TerminalWindowEventsKey.self] = newValue }
	}
}

/// Use this container to achieve a glass effect at the window level.
/// Modifying `NSThemeFrame` can sometimes be unpredictable.
class TerminalViewContainer: NSView {
	private let terminalView: NSView
	private let shouldShowDockedSidebarInWindow: (NSWindow?) -> Bool
	private let makeDockedSidebarHostingView: (DockedTabSidebarModel) -> NSView
	private var terminalLeadingConstraint: NSLayoutConstraint?
	private var dockedSidebarWidthConstraint: NSLayoutConstraint?
	private var dockedSidebarHostingView: NSView?
	private var fullscreenControls: FullscreenWorkspaceControls?
	private var updateTitlebarStatus: UpdateTitlebarStatus?
	private var dockedSidebarModel: DockedTabSidebarModel?
	/// The room for the sidebar in the window's frame, or nil while the frame has none.
	/// Whoever saves the frame saves this too, or the next window adds the room again.
	var dockedSidebarWindowExpansion: DockedSidebarWindowExpansion? {
		didSet { window?.invalidateRestorableState() }
	}
	/// The tabs whose shared frame holds that room.
	private weak var roomTabGroup: NSWindowTabGroup?
	private var dockedSidebarUpdateScheduled = false
	private var dockedSidebarLayoutScheduled = false
	private var dockedSidebarActivationScheduled = false
	private var sidebarObservers: [NSObjectProtocol] = []
	private var windowScopedObservers: [NSObjectProtocol] = []
	private weak var observedWindow: NSWindow?
	let windowEvents: TerminalWindowEvents

	/// Background color applied with glass effect
	private(set) var glassEffectView: NSView?
	private var derivedConfig: DerivedConfig?

	var windowThemeFrameView: NSView? {
		window?.contentView?.superview
	}

	convenience init<Root: View>(
		dockedSidebarVisibility: @escaping (NSWindow?) -> Bool = { window in
			MainActor.assumeIsolated {
				TabSidebarController.shouldShowDockedSidebar(in: window)
			}
		},
		dockedSidebarHostingViewFactory: @escaping (DockedTabSidebarModel) -> NSView = TerminalViewContainer.defaultDockedSidebarHostingView,
		@ViewBuilder rootView: () -> Root
	) {
		let windowEvents = TerminalWindowEvents()
		let terminalView = NSHostingView(
			rootView: rootView().environment(\.terminalWindowEvents, windowEvents)
		)
		self.init(
			terminalContentView: terminalView,
			dockedSidebarVisibility: dockedSidebarVisibility,
			dockedSidebarHostingViewFactory: dockedSidebarHostingViewFactory,
			windowEvents: windowEvents
		)
	}

	init(
		terminalContentView: NSView,
		dockedSidebarVisibility: @escaping (NSWindow?) -> Bool = { window in
			MainActor.assumeIsolated {
				TabSidebarController.shouldShowDockedSidebar(in: window)
			}
		},
		dockedSidebarHostingViewFactory: @escaping (DockedTabSidebarModel) -> NSView = TerminalViewContainer.defaultDockedSidebarHostingView,
		windowEvents: TerminalWindowEvents = TerminalWindowEvents()
	) {
		self.terminalView = terminalContentView
		self.windowEvents = windowEvents
		self.shouldShowDockedSidebarInWindow = dockedSidebarVisibility
		self.makeDockedSidebarHostingView = dockedSidebarHostingViewFactory
		super.init(frame: .zero)
		setup()
		installDockedSidebarObservers()
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) {
		fatalError("init(coder:) has not been implemented")
	}

	deinit {
		MainActor.assumeIsolated {
			dockedSidebarModel?.attach(to: nil)
		}
		let center = NotificationCenter.default
		for observer in windowScopedObservers {
			center.removeObserver(observer)
		}
		for observer in sidebarObservers {
			center.removeObserver(observer)
		}
	}

	/// The initial content size to use as a fallback before the SwiftUI
	/// view hierarchy has completed layout (i.e. before @FocusedValue
	/// propagates `lastFocusedSurface`). Once the hosting view reports
	/// a valid intrinsic size, this fallback is no longer used.
	var initialContentSize: NSSize?

	/// To make ``TerminalController/DefaultSize/contentIntrinsicSize``
	/// work in ``TerminalController/windowDidLoad()``,
	/// we override this to provide the correct size.
	override var intrinsicContentSize: NSSize {
		let hostingSize = terminalView.intrinsicContentSize
		var size: NSSize
		if let initialContentSize,
		   hostingSize.width < initialContentSize.width || hostingSize.height < initialContentSize.height {
			size = initialContentSize
		} else {
			size = hostingSize
		}
		if dockedSidebarHostingView != nil {
			size.width += TabSidebarController.panelWidth
		}
		return size
	}

	private func setup() {
		addSubview(terminalView)
		terminalView.translatesAutoresizingMaskIntoConstraints = false
		let leading = terminalView.leadingAnchor.constraint(equalTo: leadingAnchor)
		terminalLeadingConstraint = leading

		NSLayoutConstraint.activate([
			terminalView.topAnchor.constraint(equalTo: topAnchor),
			leading,
			terminalView.bottomAnchor.constraint(equalTo: bottomAnchor),
			terminalView.trailingAnchor.constraint(equalTo: trailingAnchor),
		])
	}

	private func installDockedSidebarObservers() {
		let center = NotificationCenter.default

		// Neither names its window. Non-native full screen posts no window event when it ends.
		for name in [Notification.Name.yenTabSidebarStateDidChange, .fullscreenDidExit] {
			sidebarObservers.append(
				center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
					self?.scheduleDockedSidebarUpdate()
				}
			)
		}
	}

	private func installWindowScopedObservers(for window: NSWindow) {
		removeWindowScopedObservers()
		observedWindow = window

		observe([
			NSWindow.didEnterFullScreenNotification,
			NSWindow.didExitFullScreenNotification,
		], of: window) { container, _ in
			container.scheduleDockedSidebarUpdate()
		}
		observe([.yenNativeFullscreenTransitionDidChange], of: window) { container, window in
			container.scheduleDockedSidebarUpdate()
			container.updateTitlebarStatus?.attach()
			container.windowEvents.send(.fullscreenTransition(window))
		}
		observe([NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification], of: window) { container, window in
			container.scheduleDockedSidebarUpdate()
			container.windowStateDidChange(window)
		}
		observe([
			NSWindow.didBecomeMainNotification,
			NSWindow.didResignMainNotification,
			NSWindow.didChangeOcclusionStateNotification,
		], of: window) { container, window in
			container.windowStateDidChange(window)
		}
	}

	private func observe(
		_ names: [Notification.Name],
		of window: NSWindow,
		_ handle: @escaping (TerminalViewContainer, NSWindow) -> Void
	) {
		for name in names {
			windowScopedObservers.append(
				NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) { [weak self] notification in
					guard let self, let window = notification.object as? NSWindow else { return }
					handle(self, window)
				}
			)
		}
	}

	private func windowStateDidChange(_ window: NSWindow) {
		makeRoomForDockedSidebarIfNeeded()
		windowEvents.send(.stateChanged(window))
	}

	private func removeWindowScopedObservers() {
		let center = NotificationCenter.default
		for observer in windowScopedObservers {
			center.removeObserver(observer)
		}
		windowScopedObservers.removeAll()
		observedWindow = nil
	}

	override func viewDidMoveToWindow() {
		super.viewDidMoveToWindow()
		if let window {
			if window !== observedWindow {
				installWindowScopedObservers(for: window)
			}
		} else {
			removeWindowScopedObservers()
		}
		scheduleDockedSidebarUpdate()
		updateGlassEffectIfNeeded()
		updateGlassEffectTopInsetIfNeeded()
		if window == nil {
			updateTitlebarStatus?.detach()
			updateTitlebarStatus = nil
		} else if updateTitlebarStatus == nil {
			let updates = AppDelegate.shared?.updateController
			// A new window or tab is a moment the user chose, so a found update may show.
			updates?.settingsModel.windowOrTabOpened()
			updateTitlebarStatus = UpdateTitlebarStatus(window: window, controller: updates)
		}
		updateTitlebarStatus?.attach()
	}

	override func layout() {
		super.layout()
		updateTitlebarStatus?.attach()
		updateGlassEffectTopInsetIfNeeded()
	}

	func yenConfigDidChange(_ config: YEN.Config, preferredBackgroundColor: NSColor?) {
		let newValue = DerivedConfig(config: config, preferredBackgroundColor: preferredBackgroundColor, cornerRadius: window.flatMap(EdgeRevealPanelGeometry.liveCornerRadius(of:)))
		guard newValue != derivedConfig else { return }
		derivedConfig = newValue

		// Attach the glass effect synchronously if missing to prevent flicker when a new tab appears.
		// Existing updates remain deferred, as they can occur during SwiftUI rendering.
		if glassEffectView == nil {
			updateGlassEffectIfNeeded()
		} else {
			DispatchQueue.main.async(execute: updateGlassEffectIfNeeded)
		}
	}

	private func updateDockedSidebarIfNeeded() {
		updateFullscreenControls()
		guard shouldShowDockedSidebarInWindow(window) else {
			removeDockedSidebarIfNeeded()
			return
		}

		if ensureDockedSidebarIfNeeded() {
			// Let AppKit finish mounting the hosting view before we publish tab state into it.
			scheduleDockedSidebarActivation()
			return
		}

		activateDockedSidebarIfNeeded()
	}

	@discardableResult
	private func ensureDockedSidebarIfNeeded() -> Bool {
		guard dockedSidebarHostingView == nil else { return false }

		let model = dockedSidebarModel ?? DockedTabSidebarModel()
		dockedSidebarModel = model

		let hostingView = makeDockedSidebarHostingView(model)
		hostingView.translatesAutoresizingMaskIntoConstraints = false
		hostingView.setContentHuggingPriority(.required, for: .horizontal)
		hostingView.setContentCompressionResistancePriority(.required, for: .horizontal)
		dockedSidebarHostingView = hostingView

		addSubview(hostingView)

		terminalLeadingConstraint?.isActive = false
		let terminalLeading = terminalView.leadingAnchor.constraint(equalTo: hostingView.trailingAnchor)
		terminalLeadingConstraint = terminalLeading
		let widthConstraint = hostingView.widthAnchor.constraint(equalToConstant: TabSidebarController.panelWidth)
		dockedSidebarWidthConstraint = widthConstraint

		NSLayoutConstraint.activate([
			hostingView.topAnchor.constraint(equalTo: topAnchor),
			hostingView.leadingAnchor.constraint(equalTo: leadingAnchor),
			hostingView.bottomAnchor.constraint(equalTo: bottomAnchor),
			widthConstraint,
			terminalLeading,
		])

		invalidateIntrinsicContentSize()
		needsLayout = true
		scheduleDockedSidebarLayoutIfNeeded()
		window?.invalidateRestorableState()
		return true
	}

	private func removeDockedSidebarIfNeeded() {
		// A saved frame can hold room for a sidebar that closed before this window opened.
		reverseDockedSidebarWindowCompensationIfNeeded()
		dockedSidebarModel?.attach(to: nil)
		// Full screen only hides the rail, so the window gets the same one back after it.
		if window?.yenIsEffectivelyFullscreen != true { dockedSidebarModel = nil }
		guard dockedSidebarHostingView != nil else { return }

		dockedSidebarHostingView?.removeFromSuperview()
		dockedSidebarHostingView = nil
		dockedSidebarWidthConstraint?.isActive = false
		dockedSidebarWidthConstraint = nil

		terminalLeadingConstraint?.isActive = false
		let leading = terminalView.leadingAnchor.constraint(equalTo: leadingAnchor)
		terminalLeadingConstraint = leading
		leading.isActive = true

		invalidateIntrinsicContentSize()
		needsLayout = true
		scheduleDockedSidebarLayoutIfNeeded()
		window?.invalidateRestorableState()
	}

	private func scheduleDockedSidebarUpdate() {
		guard !dockedSidebarUpdateScheduled else { return }
		dockedSidebarUpdateScheduled = true
		DispatchQueue.main.async { [weak self] in
			guard let self else { return }
			self.dockedSidebarUpdateScheduled = false
			self.updateDockedSidebarIfNeeded()
		}
	}

	private func scheduleDockedSidebarLayoutIfNeeded() {
		guard !dockedSidebarLayoutScheduled else { return }
		dockedSidebarLayoutScheduled = true
		DispatchQueue.main.async { [weak self] in
			guard let self else { return }
			self.dockedSidebarLayoutScheduled = false
			self.layoutSubtreeIfNeeded()
		}
	}

	private func scheduleDockedSidebarActivation() {
		guard !dockedSidebarActivationScheduled else { return }
		dockedSidebarActivationScheduled = true
		DispatchQueue.main.async { [weak self] in
			guard let self else { return }
			self.dockedSidebarActivationScheduled = false
			self.activateDockedSidebarIfNeeded()
		}
	}

	private func activateDockedSidebarIfNeeded() {
		guard shouldShowDockedSidebarInWindow(window) else { return }
		guard dockedSidebarHostingView != nil else { return }
		dockedSidebarModel?.attach(to: window)
		makeRoomForDockedSidebarIfNeeded()
		invalidateIntrinsicContentSize()
		needsLayout = true
		scheduleDockedSidebarLayoutIfNeeded()
		window?.invalidateRestorableState()
	}

	/// The other tabs of the window. Tabs share one frame, so one tab makes the room
	/// and one gives it back, and each knows what was taken in case the others close.
	private var otherTabs: [TerminalViewContainer] {
		(window?.tabGroup?.windows ?? [])
			.compactMap { $0.contentView as? TerminalViewContainer }
			.filter { $0 !== self && $0.dockedSidebarHostingView != nil }
	}

	/// Full screen, native or not, has the frame of its display. The window gets its
	/// own frame back after it.
	private var fillsItsDisplay: Bool {
		window?.yenIsEffectivelyFullscreen == true
			|| (window?.windowController as? BaseTerminalController)?.fullscreenStyle?.isFullscreen == true
	}

	/// Tabs share one frame.
	var ownsWindowFrame: Bool {
		guard let window, !fillsItsDisplay else { return false }
		return (window.tabGroup?.windows.count ?? 1) == 1
	}

	/// A tab that joins other tabs gets their frame, so its own room is gone and theirs counts.
	private func takeRoomOfJoinedTabs() {
		guard let group = window?.tabGroup, group !== roomTabGroup else { return }
		roomTabGroup = group
		let tabs = group.windows.compactMap { $0.contentView as? TerminalViewContainer }
		if let tab = tabs.first(where: { $0 !== self && $0.roomTabGroup === group }) {
			dockedSidebarWindowExpansion = tab.dockedSidebarWindowExpansion
		}
	}

	/// Once for each time the sidebar opens. Later moves and resizes are the user's.
	private func makeRoomForDockedSidebarIfNeeded() {
		guard dockedSidebarHostingView != nil else { return }
		takeRoomOfJoinedTabs()
		let others = otherTabs
		if dockedSidebarWindowExpansion == nil {
			if let tab = others.first(where: { $0.dockedSidebarWindowExpansion != nil }) {
				dockedSidebarWindowExpansion = tab.dockedSidebarWindowExpansion
			} else {
				expandWindowForDockedSidebar()
			}
		}
		guard let expansion = dockedSidebarWindowExpansion else { return }
		for tab in others where tab.dockedSidebarWindowExpansion == nil {
			tab.dockedSidebarWindowExpansion = expansion
		}
	}

	private func expandWindowForDockedSidebar() {
		guard let window, window.isVisible, !fillsItsDisplay else { return }
		guard let visibleFrame = (window.screen ?? NSScreen.main)?.visibleFrame else { return }
		let adjustment = DockedSidebarGeometry.expandedFrame(
			for: window.frame,
			visibleFrame: visibleFrame,
			sidebarWidth: TabSidebarController.panelWidth
		)
		// Set before the frame, because the window saves both when its frame changes.
		dockedSidebarWindowExpansion = adjustment?.expansion ?? .init(widthDelta: 0, originShift: 0)
		guard let adjustment else { return }
		window.setFrame(adjustment.frame, display: true)
	}

	private func reverseDockedSidebarWindowCompensationIfNeeded() {
		takeRoomOfJoinedTabs()
		guard let expansion = dockedSidebarWindowExpansion else { return }
		// The frame that comes back after full screen has the room in it.
		if fillsItsDisplay { return }
		// The selected tab gives the room back for all of them, and can read it from another.
		if let selected = window?.tabGroup?.selectedWindow, selected !== window { return }
		for tab in window?.tabGroup?.windows ?? [] {
			(tab.contentView as? TerminalViewContainer)?.dockedSidebarWindowExpansion = nil
		}
		dockedSidebarWindowExpansion = nil
		guard expansion.widthDelta > 0, let window else { return }

		let minWidth = max(window.minSize.width, 1)
		let contractedFrame = DockedSidebarGeometry.contractedFrame(
			for: window.frame,
			expansion: expansion,
			minWidth: minWidth
		)
		window.setFrame(YENGeometryClamp.reachable(contractedFrame), display: true)
	}

	private func updateFullscreenControls() {
		guard let window, window.windowController is TerminalController else { return }
		if window.styleMask.contains(.fullScreen) {
			guard fullscreenControls == nil else { return }
			let controls = FullscreenWorkspaceControls()
			controls.terminalWindow = window
			fullscreenControls = controls
			window.addTitlebarAccessoryViewController(controls)
		} else if let controls = fullscreenControls {
			controls.removeFromParent()
			fullscreenControls = nil
			TabSidebarController.shared.clearFullscreenSidebar(for: window)
		}
	}

	private static func defaultDockedSidebarHostingView(_ model: DockedTabSidebarModel) -> NSView {
		TabSidebarHostingViewFactory.make(model: model, style: .docked)
	}
}

// MARK: - BaseTerminalController + terminalViewContainer

extension BaseTerminalController {
	var terminalViewContainer: TerminalViewContainer? {
		window?.contentView as? TerminalViewContainer
	}
}

// MARK: Glass

/// An `NSView` that contains a liquid glass background effect.
private class TerminalGlassView: NSView, ObservableObject {
	struct GlassBackground: View {
		@ObservedObject var model: GlassViewModel

		var body: some View {
			model.color
				.glassEffect(
					model.glass,
					in: RoundedRectangle(cornerRadius: model.cornerRadius)
				)
		}
	}

	class GlassViewModel: ObservableObject {
		@Published var backgroundColor: Color = .clear
		@Published var backgroundOpacity: Double = 0
		@Published var cornerRadius: CGFloat = 0
		@Published var glass: Glass = .identity

		var color: Color {
			backgroundColor.opacity(backgroundOpacity)
		}
	}

	private let glassEffectView: NSView
	private var topConstraint: NSLayoutConstraint!
	private let glassViewModel: GlassViewModel

	init(topOffset: CGFloat) {
		let viewModel = GlassViewModel()
		self.glassEffectView = NSHostingView(rootView: GlassBackground(model: viewModel))
		self.glassViewModel = viewModel
		super.init(frame: .zero)

		translatesAutoresizingMaskIntoConstraints = false

		// Glass effect view fills this view.
		glassEffectView.translatesAutoresizingMaskIntoConstraints = false
		addSubview(glassEffectView)
		topConstraint = glassEffectView.topAnchor.constraint(
			equalTo: topAnchor,
			constant: topOffset
		)
		NSLayoutConstraint.activate([
			topConstraint,
			glassEffectView.leadingAnchor.constraint(equalTo: leadingAnchor),
			glassEffectView.bottomAnchor.constraint(equalTo: bottomAnchor),
			glassEffectView.trailingAnchor.constraint(equalTo: trailingAnchor),
		])
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) {
		fatalError("init(coder:) has not been implemented")
	}

	/// Configures the glass, tint color, and corner radius.
	func configure(
		glass: Glass,
		backgroundColor: NSColor,
		backgroundOpacity: Double,
		cornerRadius: CGFloat?
	) {
		glassViewModel.backgroundColor = Color(backgroundColor)
		glassViewModel.backgroundOpacity = backgroundOpacity
		glassViewModel.cornerRadius = cornerRadius ?? 0
		glassViewModel.glass = glass
	}

	/// Updates the top inset offset for the glass effect.
	/// Call this when the safe area insets change (e.g., during layout).
	func updateTopInset(_ offset: CGFloat) {
		topConstraint.constant = offset
	}
}

extension TerminalViewContainer {
	private func addGlassEffectViewIfNeeded() -> TerminalGlassView? {
		if let existed = glassEffectView as? TerminalGlassView {
			updateGlassEffectTopInsetIfNeeded()
			return existed
		}
		guard let themeFrameView = windowThemeFrameView else {
			return nil
		}
		let effectView = TerminalGlassView(topOffset: -themeFrameView.safeAreaInsets.top)
		addSubview(effectView, positioned: .below, relativeTo: terminalView)
		NSLayoutConstraint.activate([
			effectView.topAnchor.constraint(equalTo: topAnchor),
			effectView.leadingAnchor.constraint(equalTo: leadingAnchor),
			effectView.bottomAnchor.constraint(equalTo: bottomAnchor),
			effectView.trailingAnchor.constraint(equalTo: trailingAnchor),
		])
		glassEffectView = effectView
		return effectView
	}

	private func updateGlassEffectIfNeeded() {
		guard let derivedConfig else {
			glassEffectView?.removeFromSuperview()
			glassEffectView = nil
			return
		}
		guard let effectView = addGlassEffectViewIfNeeded() else {
			return
		}

		effectView.configure(
			glass: derivedConfig.glass,
			backgroundColor: derivedConfig.backgroundColor,
			backgroundOpacity: derivedConfig.backgroundOpacity,
			cornerRadius: derivedConfig.cornerRadius
		)
	}

	private func updateGlassEffectTopInsetIfNeeded() {
		guard
			let effectView = glassEffectView as? TerminalGlassView,
			let themeFrameView = windowThemeFrameView
		else {
			return
		}
		effectView.updateTopInset(-themeFrameView.safeAreaInsets.top)
	}

	struct DerivedConfig: Equatable {
		let glass: Glass
		let backgroundColor: NSColor
		let backgroundOpacity: Double
		let cornerRadius: CGFloat?

		init?(config: YEN.Config, preferredBackgroundColor: NSColor?, cornerRadius: CGFloat?) {
			switch config.backgroundBlur {
			case .macosGlassRegular:
				glass = .regular
			case .macosGlassClear:
				glass = .clear
			default:
				return nil
			}
			self.backgroundColor = preferredBackgroundColor ?? NSColor(config.backgroundColor)
			self.backgroundOpacity = config.backgroundOpacity
			self.cornerRadius = cornerRadius
		}
	}
}
