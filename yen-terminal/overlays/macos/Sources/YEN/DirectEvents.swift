#if YEN_VT_DEBUG
import AppKit
import SwiftUI
import YENKit
import YenVT

/// Turns what a pane reports and asks into the properties and notifications the app already watches.
/// `Ghostty.App.swift` does the same for the engine's action callbacks.
extension YEN.DirectSurface: HostPaneDelegate {
    var app: YEN.App? { (NSApp.delegate as? AppDelegate)?.yen }
    private var controller: BaseTerminalController? { view?.window?.windowController as? BaseTerminalController }

    func post(_ name: Notification.Name, _ info: [AnyHashable: Any]? = nil) {
        NotificationCenter.default.post(name: name, object: view, userInfo: info)
    }

    // MARK: Events

    func paneSent(_ event: HostEvent) {
        guard let view else { return }
        switch event {
        case .title(let title): view.setTitle(title)
        case .workingDirectory(let path): view.pwd = path
        case .bell: post(.yenBellDidRing)
        case .notification(let title, let body): YEN.App.showDesktopNotification(view, title: title, body: body)
        case .progress(let state, let percent): progress(state, percent, in: view)
        case .commandFinished(let code, let duration): commandFinished(code, .nanoseconds(duration), in: view)
        case .childExited(let exit, let runtime): childExited(exit, runtime, in: view)
        case .cellSize(let width, let height):
            view.cellSize = view.convertFromBacking(NSSize(width: Int(width), height: Int(height)))
            if let size = host.configuredSize { view.initialSize = size }
        case .resizeWindow(let width, let height):
            _ = (controller as? TerminalController)?
                .resizeWindow(view, to: NSSize(width: Int(width), height: Int(height)))
        case .scrollbar(let total, let offset, let visible):
            post(.yenDidUpdateScrollbar, [
                Notification.Name.ScrollbarKey: YEN.Action.Scrollbar(c: .init(total: total, offset: offset, len: visible))
            ])
        case .colorChanged(let role, let color):
            post(.yenColorDidChange, [Notification.Name.YENColorChangeKey: YEN.Action.ColorChange(c: role.change(color))])
        case .rendererHealthy(let healthy):
            post(YEN.Notification.didUpdateRendererHealth,
                 ["health": healthy ? YEN_RENDERER_HEALTH_HEALTHY : YEN_RENDERER_HEALTH_UNHEALTHY])
        case .launchFailed(let reason):
            YEN.logger.error("A pane did not start: \(reason, privacy: .public)")
            view.error = YEN.Error.apiFailed
        case .failed(let reason): YEN.logger.error("A pane call failed: \(reason, privacy: .public)")
        case .selectionChanged, .readOnly, .secureInput, .mouseShape, .mouseVisible, .linkHover, .openURL,
             .searchStarted, .searchEnded, .searchTotal, .searchSelected, .keySequence, .keyTable:
            interaction(event, in: view)
        }
    }

    private func interaction(_ event: HostEvent, in view: YEN.SurfaceView) {
        switch event {
        case .selectionChanged: post(.yenSelectionDidChange)
        case .readOnly(let on): post(.yenDidChangeReadonly, [Notification.Name.ReadonlyKey: on])
        case .secureInput(let on): if app?.config.autoSecureInput == true { view.passwordInput = on }
        case .mouseShape(let name): if let shape = Self.shapes[name] { view.setCursorShape(shape) }
        case .mouseVisible(let visible): view.setCursorVisibility(visible)
        case .linkHover(let url): view.hoverUrl = url
        case .openURL(let url, let kind): open(url, kind)
        case .searchStarted(let needle):
            if let state = view.searchState {
                if !needle.isEmpty { state.setNeedle(needle) }
            } else {
                view.searchState = needle.withCString { .init(from: .init(c: .init(needle: $0))) }
            }
            post(.yenSearchFocus)
        case .searchEnded: view.endSearch()
        case .searchTotal(let total): view.searchState?.total = total.map(UInt.init)
        case .searchSelected(let selected): view.searchState?.selected = selected.map(UInt.init)
        case .keySequence(let trigger?):
            post(YEN.Notification.didContinueKeySequence,
                 [YEN.Notification.KeySequenceKey: YEN.keyboardShortcut(for: trigger.engine) as Any])
        case .keySequence(nil): post(YEN.Notification.didEndKeySequence)
        case .keyTable(let table): post(YEN.Notification.didChangeKeyTable, [YEN.Notification.KeyTableKey: table.action])
        default: break
        }
    }

    private func progress(_ state: Int32, _ percent: Int32, in view: YEN.SurfaceView) {
        let report = YEN.Action.ProgressReport(c: .init(
            state: yen_action_progress_report_state_e(UInt32(clamping: state)), progress: Int8(clamping: percent)))
        view.progressReport = app?.config.progressStyle == true && report.state != .remove ? report : nil
    }

    private func childExited(_ exit: ProcessExit, _ runtime: UInt64, in view: YEN.SurfaceView) {
        // A pane with no window has no place for the message.
        guard view.window != nil, runtime > 0, let config = app?.config else { return }
        view.setChildExitedMessage(.init(
            .init(exit_code: UInt32(bitPattern: exit.code ?? 128 + (exit.signal ?? 0)), timetime_ms: runtime),
            threshold: config.abnormalCommandExitRuntime))
    }

    private func commandFinished(_ code: UInt8?, _ duration: Duration, in view: YEN.SurfaceView) {
        guard let config = app?.config, duration >= config.notifyOnCommandFinishAfter else { return }
        switch config.notifyOnCommandFinish {
        case .never: return
        case .unfocused where view.focused: return
        case .unfocused, .always: break
        }
        if config.notifyOnCommandFinishAction.contains(.bell) { post(.yenBellDidRing) }
        guard config.notifyOnCommandFinishAction.contains(.notify) else { return }
        let took = duration.formatted(.units(allowed: [.hours, .minutes, .seconds, .milliseconds],
                                             width: .abbreviated, fractionalPart: .hide))
        let title = code.map { $0 == 0 ? "Command Succeeded" : "Command Failed" } ?? "Command Finished"
        let body = "Command took \(took)" + (code.map { " and exited with code \($0)." } ?? ".")
        YEN.App.showDesktopNotification(view, title: title, body: body, requireFocus: false)
    }

    private func open(_ url: String, _ kind: HostLinkKind) {
        let source = switch kind {
        case .osc8: YEN_ACTION_OPEN_URL_KIND_OSC8
        case .text: YEN_ACTION_OPEN_URL_KIND_TEXT
        case .html: YEN_ACTION_OPEN_URL_KIND_HTML
        case .unknown: YEN_ACTION_OPEN_URL_KIND_UNKNOWN
        }
        url.withCString {
            _ = YEN.App.openURL(.init(kind: source, url: $0, len: UInt(url.utf8.count)))
        }
    }

    // MARK: Questions

    func paneAsks(_ question: HostQuestion) {
        guard let view else { return }
        let kind: YEN.ClipboardRequest = switch question.kind {
        case .unsafePaste: .paste
        case .clipboardRead: .osc_52_read
        case .clipboardWrite: .osc_52_write
        }
        // As Ghostty.App.swift confirmReadClipboard shows it.
        let picture = question.contents.lazy.filter { $0.mime.hasPrefix("image/") }
            .compactMap { NSImage(data: Data($0.data)) }.first
        view.pendingClipboardConfirmation = .init(surface: view, contents: question.text, kind: kind,
                                                  canRemember: question.canRemember,
                                                  previewImage: picture) { _, allow, remember in
            question.answer(allow: allow, remember: remember)
        }
    }

    func paneReads(_ clipboard: HostClipboard, mimes: [String],
                   list: Bool) -> (contents: [YenVT.ClipboardContent], available: [String]) {
        Self.read(Self.board(clipboard), mimes: mimes, list: list)
    }

    static func board(_ clipboard: HostClipboard) -> NSPasteboard {
        switch clipboard {
        case .standard: .general
        case .selection: .yenSelection
        }
    }

    static func read(_ board: NSPasteboard, mimes: [String],
                     list: Bool) -> (contents: [YenVT.ClipboardContent], available: [String]) {
        let contents = mimes.compactMap { mime in
            board.yenData(forMime: mime).map { YenVT.ClipboardContent(mime: mime, data: Array($0)) }
        }
        return (contents, list ? board.yenAvailableMimes() : [])
    }

    // MARK: Actions

    func panePerform(_ action: HostAction) -> Bool {
        guard let view else { return false }
        switch action {
        case .newSplit, .focusSplit, .resizeSplit, .equalizeSplits, .toggleSplitZoom:
            return splits(action, in: view)
        case .newTab, .closeTab, .selectTab, .moveTab, .moveTabToNewWindow:
            return tabs(action, in: view)
        case .promptPaneTitle, .promptTabTitle, .setPaneTitle, .setTabTitle, .copyTitle:
            return titles(action, in: view)
        case .closePane:
            post(YEN.Notification.yenCloseSurface, ["process_alive": view.needsConfirmQuit])
        case .newWindow:
            post(YEN.Notification.yenNewWindow,
                 [YEN.Notification.NewSurfaceConfigKey: inherited(YEN_SURFACE_CONTEXT_WINDOW)])
        case .closeWindow: post(.yenCloseWindow)
        case .toggleFullscreen:
            guard let config = app?.config else { return false }
            post(YEN.Notification.yenToggleFullscreen, [YEN.Notification.FullscreenModeKey: config.windowFullscreenMode])
        case .toggleMaximize: post(.yenMaximizeDidToggle)
        case .resetWindowSize: post(.yenResetWindowSize)
        case .toggleCommandPalette: post(.yenCommandPaletteDidToggle)
        case .toggleBackgroundOpacity:
            guard let controller else { return false }
            controller.toggleBackgroundOpacity()
        case .toggleFloating:
            guard let window = view.window as? TerminalWindow else { return false }
            window.level = window.level == .floating ? .normal : .floating
            (NSApp.delegate as? AppDelegate)?.syncFloatOnTopMenu(window)
        case .toggleSecureInput:
            guard app?.config.autoSecureInput == true else { return false }
            view.passwordInput.toggle()
        case .undo:
            guard let undo = view.undoManager, undo.canUndo else { return false }
            undo.undo()
        case .redo:
            guard let undo = view.undoManager, undo.canRedo else { return false }
            undo.redo()
        case .focusWindow(let next): return focusWindow(next: next)
        case .inspector: return false
        case .copy(let contents, let clipboard):
            return Self.board(clipboard).take(contents, write: setPasteboardData)
        case .paste(let clipboard):
            guard let text = Self.board(clipboard).getOpinionatedStringContents() else { return false }
            pasteText(text)
        case .closeAllWindows, .toggleVisibility, .toggleQuickTerminal, .setWindowTheme, .openConfig, .reloadConfig,
             .checkForUpdates, .quit, .everyPane:
            return Self.application(action)
        }
        return true
    }

    private func splits(_ action: HostAction, in view: YEN.SurfaceView) -> Bool {
        if case .newSplit(let direction) = action {
            post(YEN.Notification.yenNewSplit, [
                "direction": direction.command,
                YEN.Notification.NewSurfaceConfigKey: inherited(YEN_SURFACE_CONTEXT_SPLIT),
            ])
            return true
        }
        if action == .equalizeSplits {
            post(YEN.Notification.didEqualizeSplits)
            return true
        }
        // The others run only in a split window, so a `performable:` key reaches the program elsewhere.
        guard let tree = controller?.surfaceTree, tree.isSplit else { return false }
        switch action {
        case .toggleSplitZoom: post(YEN.Notification.didToggleSplitZoom)
        case .resizeSplit(let direction, let amount):
            post(YEN.Notification.didResizeSplit, [
                YEN.Notification.ResizeSplitDirectionKey: direction.resize,
                YEN.Notification.ResizeSplitAmountKey: amount,
            ])
        case .focusSplit(let focus):
            guard let node = tree.root?.node(view: view),
                  tree.focusTarget(for: focus.direction.toSplitTreeFocusDirection(), from: node) != nil
            else { return false }
            post(YEN.Notification.yenFocusSplit, [YEN.Notification.SplitDirectionKey: focus.direction])
        default: return false
        }
        return true
    }

    private func tabs(_ action: HostAction, in view: YEN.SurfaceView) -> Bool {
        switch action {
        case .newTab:
            guard app?.config.windowDecorations == true else {
                NewTabRefusal.noWindowDecorations.post(in: view.window)
                return true
            }
            post(YEN.Notification.yenNewTab, [YEN.Notification.NewSurfaceConfigKey: inherited(YEN_SURFACE_CONTEXT_TAB)])
            return true
        case .closeTab(let which):
            let name: Notification.Name = switch which {
            case .this: .yenCloseTab
            case .other: .yenCloseOtherTabs
            case .right: .yenCloseTabsOnTheRight
            }
            post(name)
            return true
        default: break
        }
        guard (view.window?.tabGroup?.windows.count ?? 0) > 1 else { return false }
        switch action {
        case .moveTab(let amount):
            post(.yenMoveTab, [Notification.Name.YENMoveTabKey: YEN.Action.MoveTab(c: .init(amount: amount))])
        case .moveTabToNewWindow: view.window?.moveTabToNewWindow(nil)
        case .selectTab(let tab): post(YEN.Notification.yenGotoTab, [YEN.Notification.GotoTabKey: tab.destination])
        default: return false
        }
        return true
    }

    private func titles(_ action: HostAction, in view: YEN.SurfaceView) -> Bool {
        switch action {
        case .promptPaneTitle: view.promptTitle()
        case .setPaneTitle(let title): view.setTitle(title)
        case .promptTabTitle:
            guard let controller else { return false }
            controller.promptTabTitle()
        case .setTabTitle(let title):
            guard let controller else { return false }
            controller.titleOverride = title.isEmpty ? nil : title
        case .copyTitle:
            guard !view.title.isEmpty else { return false }
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(view.title, forType: .string)
        default: return false
        }
        return true
    }

    private func focusWindow(next: Bool) -> Bool {
        guard let app = app?.app else { return false }
        return YEN.App.gotoWindow(app, target: yen_target_s(),
                                  direction: next ? YEN_GOTO_WINDOW_NEXT : YEN_GOTO_WINDOW_PREVIOUS)
    }

    /// Work that needs no pane, for a key in one or for a key that no pane took.
    @discardableResult
    static func application(_ action: HostAction) -> Bool {
        guard let delegate = NSApp.delegate as? AppDelegate else { return false }
        switch action {
        case .newWindow: NotificationCenter.default.post(name: YEN.Notification.yenNewWindow, object: nil)
        case .undo: delegate.undoManager.undo()
        case .redo: delegate.undoManager.redo()
        case .everyPane(let work): performEverywhere(work)
        case .closeAllWindows: delegate.closeAllWindows(nil)
        case .toggleVisibility: delegate.toggleVisibility(delegate)
        case .toggleQuickTerminal: delegate.toggleQuickTerminal(delegate)
        case .openConfig: delegate.yen.openConfig()
        case .reloadConfig: delegate.yen.reloadConfig()
        case .checkForUpdates: delegate.checkForUpdates(nil)
        case .quit: NSApp.terminate(nil)
        case .setWindowTheme(let theme):
            let appearance: AppDelegate.Appearance? = switch theme {
            case .config: nil
            case .system: .system
            case .light: .light
            case .dark: .dark
            }
            delegate.setAppearance(appearance)
        default: return false
        }
        return true
    }

    /// The names that OSC 22 selects and the app can show.
    private static let shapes: [String: yen_action_mouse_shape_e] = [
        "default": YEN_MOUSE_SHAPE_DEFAULT, "text": YEN_MOUSE_SHAPE_TEXT, "grab": YEN_MOUSE_SHAPE_GRAB,
        "grabbing": YEN_MOUSE_SHAPE_GRABBING, "pointer": YEN_MOUSE_SHAPE_POINTER,
        "w-resize": YEN_MOUSE_SHAPE_W_RESIZE, "e-resize": YEN_MOUSE_SHAPE_E_RESIZE,
        "n-resize": YEN_MOUSE_SHAPE_N_RESIZE, "s-resize": YEN_MOUSE_SHAPE_S_RESIZE,
        "ns-resize": YEN_MOUSE_SHAPE_NS_RESIZE, "ew-resize": YEN_MOUSE_SHAPE_EW_RESIZE,
        "vertical-text": YEN_MOUSE_SHAPE_VERTICAL_TEXT, "context-menu": YEN_MOUSE_SHAPE_CONTEXT_MENU,
        "crosshair": YEN_MOUSE_SHAPE_CROSSHAIR, "not-allowed": YEN_MOUSE_SHAPE_NOT_ALLOWED,
    ]
}

private extension NSPasteboard {
    func take(_ contents: [YenVT.ClipboardContent],
              write: (NSPasteboardItem, Data, PasteboardType) -> Bool) -> Bool {
        guard !contents.isEmpty else { return false }
        let item = NSPasteboardItem()
        for content in contents {
            guard let type = PasteboardType(mimeType: content.mime),
                  write(item, Data(content.data), type) else { return false }
        }
        clearContents()
        return writeObjects([item])
    }
}

private extension HostColorRole {
    func change(_ color: YenVT.RGBColor) -> yen_action_color_change_s {
        let kind = switch self {
        case .foreground: YEN_ACTION_COLOR_KIND_FOREGROUND
        case .background: YEN_ACTION_COLOR_KIND_BACKGROUND
        case .cursor: YEN_ACTION_COLOR_KIND_CURSOR
        case .palette(let index): yen_action_color_kind_e(Int32(index))
        }
        return .init(kind: kind, r: color.red, g: color.green, b: color.blue)
    }
}

private extension HostKeyTable {
    var action: YEN.Action.KeyTable {
        switch self {
        case .activate(let name): .activate(name: name)
        case .deactivate: .deactivate
        case .deactivateAll: .deactivateAll
        }
    }
}

extension HostTrigger {
    var engine: yen_input_trigger_s {
        var trigger = yen_input_trigger_s()
        switch self {
        case .physical(let keyCode, let mods):
            let key = YEN.Input.Key.allCases.first { $0.keyCode == keyCode }
            trigger.tag = YEN_TRIGGER_PHYSICAL
            trigger.key.physical = key?.cKey ?? YEN_KEY_UNIDENTIFIED
            trigger.mods = yen_input_mods_e(UInt32(mods))
        case .unicode(let scalar, let mods):
            trigger.tag = YEN_TRIGGER_UNICODE
            trigger.key.unicode = scalar
            trigger.mods = yen_input_mods_e(UInt32(mods))
        case .catchAll(let mods):
            trigger.tag = YEN_TRIGGER_CATCH_ALL
            trigger.mods = yen_input_mods_e(UInt32(mods))
        }
        return trigger
    }
}

private extension HostDirection {
    var command: TerminalCommand.Direction {
        switch self {
        case .up: .up
        case .down: .down
        case .left: .left
        case .right: .right
        }
    }

    var resize: YEN.SplitResizeDirection {
        switch self {
        case .up: .up
        case .down: .down
        case .left: .left
        case .right: .right
        }
    }
}

private extension HostAction.Focus {
    var direction: YEN.SplitFocusDirection {
        switch self {
        case .previous: .previous
        case .next: .next
        case .toward(.up): .up
        case .toward(.down): .down
        case .toward(.left): .left
        case .toward(.right): .right
        }
    }
}

private extension HostAction.Tab {
    var destination: TabDestination {
        switch self {
        case .previous: .previous
        case .next: .next
        case .last: .last
        case .number(let number): .number(Int(clamping: number))
        }
    }
}
#endif
