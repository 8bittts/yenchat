#if YEN_VT_DEBUG
import AppKit
import YenVT

extension YEN {
    /// A pane on YEN's own engine. The app's view stays the only view that takes input.
    @MainActor
    final class DirectSurface {
        #if !YEN_WITHOUT_ENGINE
        static let settingKey = "YENDirectPanes"
        static var isEnabled: Bool {
            #if YEN_DIRECT_PANES
            UserDefaults.yen.object(forKey: settingKey) == nil || UserDefaults.yen.bool(forKey: settingKey)
            #else
            UserDefaults.yen.bool(forKey: settingKey)
            #endif
        }
        #endif

        private static let live = NSHashTable<DirectSurface>.weakObjects()
        static var needsConfirmQuit: Bool { live.allObjects.contains { $0.needsConfirmQuit } }

        private var launchCanceled = false
        var movingBetweenWindows = false

        func cancelPendingLaunch() {
            guard !movingBetweenWindows && !host.hasStarted else { return }
            launchCanceled = true
            host.close()
        }

        static func cancelPendingLaunches() {
            for surface in live.allObjects { surface.cancelPendingLaunch() }
        }

        /// Older Undo and Redo snapshots can still refer to a split canceled by a later close.
        static func restorable(_ tree: SplitTree<SurfaceView>, closingWindow: Bool = false) -> SplitTree<SurfaceView> {
            var result = tree
            for view in tree {
                guard let pane = view.surfaceModel as? DirectSurface else { continue }
                if pane.launchCanceled || (closingWindow && !pane.movingBetweenWindows && !pane.host.hasStarted) {
                    result = result.removing(.leaf(view: view))
                }
            }
            return result
        }

        static func performEverywhere(_ action: String) {
            // Undo retains closed splits. A zoomed split can detach its neighbors without closing them.
            let controllers = NSApp.windows.compactMap { window -> BaseTerminalController? in
                guard window.contentView != nil else { return nil }
                return window.windowController as? BaseTerminalController
            }
            let current = Set(controllers.flatMap { $0.surfaceTree.map(\.id) })
            for pane in live.allObjects {
                guard let view = pane.view else { continue }
                let standalone = view.window != nil && view.window?.windowController == nil
                guard standalone || current.contains(view.id) else { continue }
                _ = pane.perform(action: action)
            }
            // `YENDirectPanes` can still put a pane on the engine.
            for pane in controllers.flatMap({ $0.surfaceTree.compactMap(\.surfaceModel) }) where !(pane is DirectSurface) {
                _ = pane.perform(action: action)
            }
        }

        static func applyEverywhere(_ config: YEN.Config) {
            for pane in live.allObjects { pane.apply(config) }
        }

        /// `nil` when the bundle lacks one of them. The pane then does not open.
        static let fallbacks = try? FallbackFonts(Bundle.main.resourceURL?.appendingPathComponent("fonts")) { name in
            YEN.logger.error("The app lacks the font \(name, privacy: .public)")
            throw YEN.Error.apiFailed
        }

        let host: HostPane
        var setPasteboardData: (NSPasteboardItem, Data, NSPasteboard.PasteboardType) -> Bool = {
            $0.setData($1, forType: $2)
        }
        private(set) weak var view: SurfaceView?
        private var scale: Int
        /// The folder it was asked to start in, for a new pane that comes before this one runs (src/termio/Exec.zig initTerminal).
        private let startFolder: String?

        init(_ config: SurfaceConfiguration, in view: SurfaceView) throws {
            guard Self.fallbacks != nil, let app = (NSApp.delegate as? AppDelegate)?.yen else {
                throw YEN.Error.apiFailed
            }
            scale = NSScreen.main.map { Int($0.backingScaleFactor) } ?? 1
            startFolder = config.workingDirectory
            let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
            var launch = HostLaunch(
                inherited: ProcessInfo.processInfo.environment, overrides: config.environmentVariables,
                resources: Bundle.main.resourcePath, version: version ?? "", scale: scale)
            launch.command = config.command
            launch.workingDirectory = config.workingDirectory
            launch.initialInput = config.initialInput
            launch.waitAfterCommand = config.waitAfterCommand
            launch.fontSize = config.fontSize.flatMap { $0 > 0 ? CGFloat($0) : nil }
            host = HostPane(launch: launch, settings: app.config.settings,
                            scheme: view.effectiveAppearance.isDark ? .dark : .light) { ok in
                if !ok { YEN.logger.error("A pane closed without its child's status") }
            }
            self.view = view
            view.initialSize = host.configuredSize
            host.delegate = self
            host.view.autoresizingMask = .minYMargin
            view.addSubview(host.view)
            Self.live.add(self)
        }
    }
}

extension YEN.DirectSurface: YEN.Surface {
    // MARK: Process

    var foregroundPID: Int? { host.foregroundPID.map(Int.init) }
    var ttyName: String? { host.ttyName }
    var mouseCaptured: Bool { host.mouseCaptured }
    var needsConfirmQuit: Bool { host.needsConfirmQuit }
    var processExited: Bool { host.processExited }

    // MARK: Text

    var hasSelection: Bool { host.selection != nil }
    var selectedRange: NSRange? { host.selection.map { NSRange(location: $0.offset, length: $0.length) } }
    var selectedTextRange: NSRange? { host.selectedTextRange }
    var selectionOrigin: CGPoint? { host.selection?.origin }
    var selectedText: String? { host.selection?.text }
    var textFont: CTFont? { host.textFont }
    func wordAtCursor() -> (text: String, origin: CGPoint)? { host.wordAtPointer }
    func contents(visibleOnly: Bool) -> String { host.text(visibleOnly: visibleOnly) }

    func inputMethodRect(cellSize: CGSize) -> CGRect { host.cursorRect ?? CGRect(origin: .zero, size: cellSize) }

    // MARK: Geometry and appearance

    func resize(width: UInt32, height: UInt32) -> TerminalGridSize {
        let size = CGSize(width: CGFloat(width) / CGFloat(scale), height: CGFloat(height) / CGFloat(scale))
        let grid = host.resize(to: size, scale: scale)
        // The host view counts from the top left, and the app's view from the bottom left.
        if let view { host.view.setFrameOrigin(NSPoint(x: 0, y: view.bounds.height - size.height)) }
        return TerminalGridSize(columns: grid?.columns ?? 0, rows: grid?.rows ?? 0)
    }

    func setContentScale(x: Double, y: Double) { scale = max(1, Int(x.rounded())) }
    /// The drawing view follows its own screen.
    func setDisplayID(_ id: UInt32) {}
    func setFocused(_ focused: Bool) { host.setFocused(focused) }
    func setVisible(_ visible: Bool) { host.setVisible(visible) }
    func setDarkMode(_ dark: Bool) {
        let scheme: YenVT.ColorScheme = dark ? .dark : .light
        guard host.scheme != scheme else { return }
        let config = app?.config
        host.setScheme(scheme, settings: config?.settings)
        if let config { post(.yenConfigDidChange, [Notification.Name.YENConfigChangeKey: config]) }
    }

    func apply(_ config: YEN.Config) {
        host.apply(config.settings)
        post(.yenConfigDidChange, [Notification.Name.YENConfigChangeKey: config])
    }

    func derive(_ config: YEN.Config) -> YEN.SurfaceView.DerivedConfig {
        .init(YEN.AppearanceValues(config.settings, host.scheme))
    }

    func splitConfiguration() -> YEN.SurfaceConfiguration { inherited(.split) }

    func inherited(_ context: YEN.SurfaceContext) -> YEN.SurfaceConfiguration {
        var config = YEN.SurfaceConfiguration()
        if let settings = (NSApp.delegate as? AppDelegate)?.yen.config.settings.values(host.scheme) {
            let folder = switch context {
            case .window: settings.windowInheritWorkingDirectory
            case .tab: settings.tabInheritWorkingDirectory
            case .split: settings.splitInheritWorkingDirectory
            }
            if folder { config.workingDirectory = view?.pwd ?? startFolder }
            if settings.windowInheritFontSize { config.fontSize = host.fontSize.map(Float32.init) }
        }
        config.context = context
        return config
    }

    // MARK: Input

    func setPreedit(_ text: String?) { host.setMarkedText(text) }
    func sendText(_ text: String) { host.send(text: text) }
    func pasteText(_ text: String) { host.paste(text) }

    func keyTranslationMods(_ mods: YEN.Input.Mods) -> YEN.Input.Mods {
        YEN.Input.Mods(rawValue: UInt32(host.translationMods(mods.host)))
    }

    func send(_ key: YEN.Input.RawKey) -> Bool { host.send(key.host) }

    func binding(for key: YEN.Input.RawKey) -> YEN.Input.BindingFlags? {
        host.binding(for: key.host).map { binding in
            var flags = YEN.Input.BindingFlags()
            if binding.consumed { flags.insert(.consumed) }
            if binding.all { flags.insert(.all) }
            if binding.global { flags.insert(.global) }
            if binding.performable { flags.insert(.performable) }
            return flags
        }
    }

    func sendMouseButton(_ event: YEN.Input.MouseButtonEvent) -> Bool {
        host.press(event.button.host, down: event.action == .press, mods: event.mods.host)
    }

    func sendMousePos(_ event: YEN.Input.MousePosEvent) {
        host.movePointer(to: CGPoint(x: event.x, y: event.y), mods: event.mods.host)
    }

    func sendMouseScroll(_ event: YEN.Input.MouseScrollEvent) {
        host.scroll(x: event.x, y: event.y, precise: event.mods.precision,
                    momentum: event.mods.momentum.rawValue)
    }

    func sendPressure(stage: UInt32, pressure: Double) { host.setPressure(stage: stage) }

    // MARK: Commands

    func perform(action: String) -> Bool { host.perform(action: action) }

    func send(_ command: TerminalCommand) {
        let done = switch command {
        case .newTab: panePerform(.newTab)
        case .newWindow: panePerform(.newWindow)
        case .toggleFullscreen: panePerform(.toggleFullscreen)
        case .toggleInspector: panePerform(.inspector(.toggle))
        case .toggleSplitZoom: panePerform(.toggleSplitZoom)
        case .increaseFontSize(let amount): perform(action: "increase_font_size:\(amount)")
        case .decreaseFontSize(let amount): perform(action: "decrease_font_size:\(amount)")
        case .resetFontSize: perform(action: "reset_font_size")
        case .resetTerminal: perform(action: "reset")
        case .split(let direction): panePerform(.newSplit(direction.host))
        case .focus(let direction): panePerform(.focusSplit(direction.host))
        case .resize(let direction, let amount): panePerform(.resizeSplit(direction.host, amount))
        case .equalize: panePerform(.equalizeSplits)
        case .requestClose: panePerform(.closePane)
        }
        if !done { YEN.logger.warning("A pane command was not performed") }
    }
}

private extension YEN.Input.Mods {
    var host: UInt16 { UInt16(truncatingIfNeeded: rawValue) }
}

extension YEN.Input.MouseButton {
    /// The library counts the buttons from 1.
    var host: HostButton {
        switch self {
        case .left: .left
        case .right: .right
        case .middle: .middle
        case .unknown: .other(0)
        case .four: .other(4)
        case .five: .other(5)
        case .six: .other(6)
        case .seven: .other(7)
        case .eight: .other(8)
        case .nine: .other(9)
        case .ten: .other(10)
        case .eleven: .other(11)
        }
    }
}

extension YEN.Input.RawKey {
    var host: HostKey {
        let step: KeyInput.Action = switch action {
        case .press: .press
        case .release: .release
        case .repeat: .repeatPress
        }
        return HostKey(keyCode: keyCode, action: step, mods: mods.host, consumedMods: consumedMods.host,
                       text: text ?? "", unshifted: unshiftedCodepoint, composing: composing)
    }
}

private extension TerminalCommand.Direction {
    var host: HostDirection {
        switch self {
        case .up: .up
        case .down: .down
        case .left: .left
        case .right: .right
        }
    }
}

private extension YEN.SplitResizeDirection {
    var host: HostDirection {
        switch self {
        case .up: .up
        case .down: .down
        case .left: .left
        case .right: .right
        }
    }
}

private extension YEN.SplitFocusDirection {
    var host: HostAction.Focus {
        switch self {
        case .previous: .previous
        case .next: .next
        case .up: .toward(.up)
        case .down: .toward(.down)
        case .left: .toward(.left)
        case .right: .toward(.right)
        }
    }
}
#endif
