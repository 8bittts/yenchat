#if YEN_VT_DEBUG
import AppKit
import Testing
import YENKit
import YenVT
@testable import YEN

/// What an `EngineApp` did, because its C callback can hold nothing. Nil is an action that no key without a pane may start.
nonisolated(unsafe) private var performed: [HostAction?] = []

/// The engine's app object without the app: it has no pane, and what it asks for is only written down.
@MainActor
private final class EngineApp {
    let config: yen_config_t, app: yen_app_t

    init(_ path: String) throws {
        config = try #require(yen_config_new())
        yen_config_load_file(config, path)
        yen_config_finalize(config)
        var runtime = yen_runtime_config_s(
            userdata: nil, supports_selection_clipboard: true, wakeup_cb: { _ in },
            action_cb: { _, _, action in
                performed += YEN.engineWork(action)
                return true
            },
            read_clipboard_cb: { _, _, _, _, _, _ in YEN_CLIPBOARD_READ_UNAVAILABLE },
            confirm_read_clipboard_cb: { _, _, _, _ in }, write_clipboard_cb: { _, _, _, _, _ in }, close_surface_cb: { _, _ in })
        app = try #require(yen_app_new(&runtime, config))
    }

    isolated deinit {
        yen_app_free(app)
        yen_config_free(config)
    }

    /// As `handleKeyPress` asks the engine. No answer means that the key is not the app's own.
    func work(for event: NSEvent, bindingsOnly: Bool, appIsActive: Bool) -> [HostAction?]? {
        performed = []
        yen_app_set_focus(app, appIsActive)
        performed = []
        var key = event.yenKeyEvent(YEN_ACTION_PRESS)
        guard bindingsOnly else { return yen_app_key(app, key) ? performed : nil }
        return (event.characters ?? "").withCString {
            key.text = $0
            return yen_config_key_is_binding(config, key) && yen_app_key(app, key) ? performed : nil
        }
    }
}

private extension YEN {
    static func engineWork(_ action: yen_action_s) -> [HostAction?] {
        switch action.tag {
        case YEN_ACTION_QUIT: [.quit]
        case YEN_ACTION_NEW_WINDOW: [.newWindow]
        case YEN_ACTION_CLOSE_ALL_WINDOWS: [.closeAllWindows]
        case YEN_ACTION_TOGGLE_QUICK_TERMINAL: [.toggleQuickTerminal]
        case YEN_ACTION_TOGGLE_VISIBILITY: [.toggleVisibility]
        case YEN_ACTION_CHECK_FOR_UPDATES: [.checkForUpdates]
        case YEN_ACTION_RELOAD_CONFIG: [.reloadConfig]
        case YEN_ACTION_OPEN_CONFIG: [.openConfig]
        case YEN_ACTION_UNDO: [.undo]
        case YEN_ACTION_REDO: [.redo]
        case YEN_ACTION_SET_WINDOW_THEME:
            switch action.action.set_window_theme {
            case YEN_ACTION_WINDOW_THEME_DARK: [.setWindowTheme(.dark)]
            case YEN_ACTION_WINDOW_THEME_LIGHT: [.setWindowTheme(.light)]
            case YEN_ACTION_WINDOW_THEME_SYSTEM: [.setWindowTheme(.system)]
            default: [.setWindowTheme(.config)]
            }
        // Only GTK has it.
        case YEN_ACTION_SHOW_GTK_INSPECTOR: []
        default: [nil]
        }
    }
}

/// Keys that no pane takes: YEN's own answer beside the engine's, for each key of a Mac keyboard.
/// It leaves out key repeat, the modifiers of the right side, a second keyboard layout and input methods.
@MainActor
struct AppKeysTests: DirectAppTests {
    let app: YEN.App

    init() throws { app = try Self.testedApp() }

    private static let modifiers: [CGEventFlags] = (0..<32).map { bits in
        [CGEventFlags.maskShift, .maskControl, .maskAlternate, .maskCommand, .maskAlphaShift].enumerated()
            .reduce(into: []) { if bits >> $1.offset & 1 == 1 { $0.insert($1.element) } }
    }

    /// The keys with the characters of the current keyboard layout, as macOS sends them. A modifier key is another kind of event.
    private static func keys() throws -> [NSEvent] {
        try (CGKeyCode(0)..<128).flatMap { code in
            try modifiers.map { flags in
                let key = try #require(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true))
                key.flags = flags
                return try #require(NSEvent(cgEvent: key))
            }
        }.filter { $0.type == .keyDown }
    }

    private func file(_ lines: String) throws -> String {
        let path = NSTemporaryDirectory() + "keys-\(UUID().uuidString).yen"
        let text = lines.split(separator: "\n").map { $0.contains(" = ") ? "\($0)\n" : "keybind = \($0)\n" }.joined()
        try Data(text.utf8).write(to: URL(fileURLWithPath: path))
        return path
    }

    /// The keys that the engine takes, and those for which YEN does anything else.
    private func compare(_ lines: String, own ownLines: String? = nil) throws -> (taken: Int, differences: [String]) {
        let path = try file(lines), ownPath = try ownLines.map(file) ?? path
        defer { [path, ownPath].forEach { unlink($0) } }
        let engine = try EngineApp(path)
        let settings = HostSettings.load(arguments: [], fallbacks: .none, resources: nil, bundleIdentifier: nil,
                                         environment: ["YEN_CONFIG_PATH": ownPath, "HOME": NSHomeDirectory()])
        var taken = 0, differences: [String] = []
        if yen_app_has_global_keybinds(engine.app) != settings.hasGlobalBindings(.light) { differences.append("global") }
        for event in try Self.keys() {
            for bindingsOnly in [true, false] {
                let key = YEN.Input.RawKey(event, action: .press, text: bindingsOnly ? event.characters : nil)
                for isActive in [true, false] {
                    let expected = engine.work(for: event, bindingsOnly: bindingsOnly, appIsActive: isActive)
                    let work = settings.work(for: key.host, appIsActive: isActive, .light)?
                        .filter { if case .everyPane = $0 { false } else { true } }.map(Optional.some)
                    if expected != nil { taken += 1 }
                    if expected != work {
                        differences.append("\(event.keyCode) \(event.modifierFlags.rawValue) \(bindingsOnly) \(isActive): "
                            + "engine \(expected?.description ?? "-"), YEN \(work?.description ?? "-")")
                    }
                }
            }
        }
        return (taken, differences)
    }

    @Test(arguments: [
        // The defaults.
        "",
        "super+key_j=new_window\nctrl+shift+f5=toggle_visibility\nalt+arrow_up=toggle_quick_terminal",
        "global:super+key_j=new_window\nglobal:ctrl+shift+f5=reset\nglobal:alt+space=toggle_quick_terminal",
        "super+j=open_config\nshift+a=check_for_updates\nsuper+/=reload_config\nctrl+[=close_all_windows",
        "all:super+j=new_window\nall:super+k=reset\nunconsumed:super+y=undo\nperformable:super+u=redo",
        "super+j=set_window_theme:dark\nsuper+k=set_window_theme:light\nsuper+y=set_window_theme:system\nsuper+u=set_window_theme:config",
        "super+j=undo\nchain=redo\nsuper+k=new_window\nchain=reset\nglobal:super+y=reset\nchain=quit",
        "super+j>super+k=new_window\nsuper+y=ignore\nsuper+u=show_gtk_inspector\nsuper+n=unbind",
        "clear\ncatch_all=new_window",
        "clear\nsuper+catch_all=undo\nsuper+j=redo",
        "clear\nsuper+key_j=undo\nsuper+j=redo",
        "clear\nmenu/super+j=undo\nsuper+j=redo\nsuper+k=activate_key_table:menu",
        "key-remap = ctrl=super\nsuper+j=undo\nctrl+k=redo",
        "clear",
    ]) func theAppDoesTheWorkOfEachKeyAsTheEngineDoes(_ lines: String) throws {
        let (taken, differences) = try compare(lines)
        #expect((taken == 0) == (lines == "clear"))
        #expect(differences.isEmpty, "\(differences.count): \(differences.prefix(8))")
    }

    /// The control of the comparison: one key with other work, for another app, or without a binding.
    @Test(arguments: ["super+key_j=redo", "global:super+key_j=undo", "super+key_j=undo\nchain=redo", "super+key_k=undo"])
    func theComparisonFindsOneKeyThatDiffers(_ own: String) throws {
        #expect(try compare("clear\nsuper+key_j=undo", own: "clear\n\(own)").differences.isEmpty == false)
    }

    // MARK: Shortcuts of the app's own menu commands

    private final class Target: NSObject {
        var ran: [String] = []
        @objc func run(_ item: NSMenuItem) { ran.append(item.representedObject as? String ?? item.title) }
    }

    /// The items that the app adds to its menus itself. Each controller does that once.
    private static let added: [NSMenuItem] = {
        let menu = NSMenu(), before = NSApp.mainMenu
        for title in ["File", "View"] {
            menu.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = NSMenu(title: title)
            menu.items.last?.submenu?.addItem(withTitle: "Split Up", action: nil, keyEquivalent: "")
        }
        NSApp.mainMenu = menu
        defer { NSApp.mainMenu = before }
        LayoutShortcutController.shared.setup()
        TabSidebarController.shared.setup()
        ScratchpadController.shared.installScratchpadMenuItem()
        return menu.items.flatMap { $0.submenu?.items ?? [] }.filter { $0.action != nil }
    }()

    /// An item of the main menu as its file has it, by the delegate's name for it.
    private func item(_ outlet: String) throws -> NSMenuItem {
        let file = URL(fileURLWithPath: #filePath + "/../../../Sources/App/MainMenu.xib").standardizedFileURL
        let document = try XMLDocument(contentsOf: file)
        let id = try #require(document.nodes(forXPath: "//outlet[@property='\(outlet)']/@destination").first?.stringValue)
        let element = try #require(document.nodes(forXPath: "//menuItem[@id='\(id)']").first as? XMLElement)
        func attribute(_ name: String) -> String { element.attribute(forName: name)?.stringValue ?? "" }
        let selector = try #require(element.nodes(forXPath: "connections/action/@selector").first?.stringValue)
        let item = NSMenuItem(title: attribute("title"), action: Selector(selector), keyEquivalent: attribute("keyEquivalent"))
        if let mask = try element.nodes(forXPath: "modifierMask").first as? XMLElement {
            let flags: [(String, NSEvent.ModifierFlags)] = [("command", .command), ("shift", .shift), ("option", .option), ("control", .control)]
            item.keyEquivalentModifierMask = flags.reduce(into: []) { if mask.attribute(forName: $1.0) != nil { $0.insert($1.1) } }
        }
        return item
    }

    /// No engine knows these commands. A pane must leave their keys to the menu, and Option-Space to dictation.
    @Test(arguments: [true, false]) func eachOwnShortcutRunsItsCommandFromAPane(direct: Bool) async throws {
        let delegate = try #require(NSApp.delegate as? AppDelegate), target = Target()
        let menu = NSMenu(), commands = NSMenu(title: "Commands")
        commands.autoenablesItems = false
        menu.addItem(withTitle: "Commands", action: nil, keyEquivalent: "").submenu = commands
        let settings = try item("menuSettings"), browser = try item("menuOpenFileBrowser")
        for item in Self.added.compactMap({ $0.copy() as? NSMenuItem }) + [settings, browser] {
            item.representedObject = "\(item.title), \(item.action.map(NSStringFromSelector) ?? "") \(item.tag)"
            (item.target, item.action) = (target, #selector(Target.run))
            commands.addItem(item)
        }
        let before = NSApp.mainMenu
        NSApp.mainMenu = menu
        delegate.setValue(settings, forKey: "menuSettings")
        // Command-comma is also the engine's key for the configuration file, which must not open in an editor.
        nonisolated(unsafe) var opened = 0
        let open: @convention(block) (NSWorkspace, NSArray, NSURL, AnyObject, AnyObject?) -> Void = { _, _, _, _, _ in opened += 1 }
        let restore = try replace(NSWorkspace.self, Selector(("openURLs:withApplicationAtURL:configuration:completionHandler:")), open)
        YEN.DirectSurface.choose(direct)
        defer {
            NSApp.mainMenu = before
            delegate.setValue(nil, forKey: "menuSettings")
            restore()
            YEN.DirectSurface.choose(nil)
        }

        func load(_ lines: String) throws {
            try configure(lines)
            delegate.perform(Selector(("yenConfigDidChange:")), with: Notification(
                name: .yenConfigDidChange, userInfo: [Notification.Name.YENConfigChangeKey: app.config]))
        }
        func key(_ code: CGKeyCode, _ flags: CGEventFlags) throws -> CGEvent {
            let key = try #require(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true))
            key.flags = flags
            return key
        }
        try load("")
        let comma = try #require(NSEvent(cgEvent: try key(0x2B, .maskCommand)))
        #expect(await until { delegate.yenMenuActionSelector(for: comma) != nil })

        var config = YEN.SurfaceConfiguration()
        config.command = "/bin/sh -c 'stty raw -echo; printf READY; exec cat -v'"
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 640, height: 400), styleMask: .titled, backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        let pane = YEN.SurfaceView(app, baseConfig: config)
        window.contentView = pane
        pane.sizeDidChange(pane.frame.size)
        #expect((pane.surfaceModel is YEN.DirectSurface) == direct)
        func shown() -> String { pane.surfaceModel?.contents(visibleOnly: false).components(separatedBy: "READY").last ?? "" }
        #expect(await until { pane.surfaceModel?.contents(visibleOnly: false).contains("READY") == true })
        pane.focusDidChange(true)

        let dictation = DictationHotKey(isSpaceDown: { true }, isSecureInputOn: { false })
        /// The event tap of dictation comes first, then the views of the window, then the menu.
        func press(_ code: CGKeyCode, _ flags: CGEventFlags) throws -> String? {
            let key = try key(code, flags), event = try #require(NSEvent(cgEvent: key))
            target.ran = []
            if dictation.consumes(.keyDown, key) { return "dictation" }
            if pane.performKeyEquivalent(with: event) { return target.ran.first ?? "pane" }
            return menu.performKeyEquivalent(with: event) ? target.ran.first : nil
        }
        let digits: [CGKeyCode] = [0x12, 0x13, 0x14, 0x15, 0x17, 0x16, 0x1A, 0x1C, 0x19, 0x1D]
        #expect(LayoutTemplate.allCases.count == digits.count)
        for (index, code) in digits.enumerated() {
            #expect(try press(code, [.maskCommand, .maskAlternate])
                == "\(LayoutTemplate.allCases[index].displayName), applyLayoutAction: \(index)")
        }
        let shifted: CGEventFlags = [.maskCommand, .maskShift]
        #expect(try press(0x2B, .maskCommand) == "Settings…, showSettings: 0")
        #expect(try press(0x0B, shifted) == "Toggle Tab Sidebar, toggleAction: 0")
        #expect(try press(0x26, shifted) == "Toggle Scratchpad, toggleAction: 0")
        #expect(try press(0x1F, shifted) == "Open File Browser, showFileBrowser: 0")
        #expect(try press(0x31, .maskAlternate) == "dictation")
        #expect(opened == 0)
        // The program got none of the keys.
        pane.surfaceModel?.sendText("end")
        #expect(await until { shown().contains("end") })
        #expect(shown().trimmingCharacters(in: .whitespacesAndNewlines) == "end")

        // The control: a key that the file binds stays with the pane.
        try load("keybind = super+shift+o=ignore")
        #expect(await until { (try? press(0x1F, shifted)) == "pane" })
        window.contentView = nil
    }
}
#endif
