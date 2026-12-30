#if YEN_VT_DEBUG
import AppKit
import SwiftUI
import Testing
import YenVT
import YENKit
@testable import YEN

/// The typed settings beside the engine's answers for the same file.
@MainActor
struct TypedConfigTests {
    private struct Typed: YEN.TypedConfig {
        let typed: ConfigurationValues
        let typedBackground: YenVT.RGBColor

        @MainActor init(_ path: String) {
            let settings = HostSettings.load(arguments: [], fallbacks: .none, resources: nil, bundleIdentifier: nil,
                                             environment: ["YEN_CONFIG_PATH": path, "HOME": NSHomeDirectory()])
            typed = settings.values(.light)
            typedBackground = settings.background(.light)
        }

        init(_ config: YEN.Config) {
            typed = config.settings.values(config.scheme)
            typedBackground = config.settings.background(config.scheme)
        }
    }

    /// Every setting the app reads, as text, so that one list serves both sides.
    private static func words(_ value: Any) -> String {
        switch value {
        case let color as Color: words(NSColor(color))
        case let color as NSColor:
            color.usingColorSpace(.sRGB).map {
                String(format: "#%.4f %.4f %.4f %.4f", $0.redComponent, $0.greenComponent, $0.blueComponent, $0.alphaComponent)
            } ?? "no color"
        case let colors as [NSColor]: colors.map(words).description
        case let commands as [YEN.Command]:
            commands.map { "\($0.title)|\($0.description)|\($0.action)|\($0.actionKey)" }.joined(separator: "\n")
        default: String(describing: value)
        }
    }

    private struct Read {
        let name: String
        let engine: (YEN.Config) -> Any
        let typed: (Typed) -> Any
    }

    private static let reads: [Read] = [
        Read(name: "bellFeatures", engine: { $0.bellFeatures as Any }, typed: { $0.bellFeatures as Any }),
        Read(name: "bellAudioPath", engine: { $0.bellAudioPath as Any }, typed: { $0.bellAudioPath as Any }),
        Read(name: "bellAudioVolume", engine: { $0.bellAudioVolume as Any }, typed: { $0.bellAudioVolume as Any }),
        Read(name: "notifyOnCommandFinish", engine: { $0.notifyOnCommandFinish as Any }, typed: { $0.notifyOnCommandFinish as Any }),
        Read(name: "notifyOnCommandFinishAction", engine: { $0.notifyOnCommandFinishAction as Any }, typed: { $0.notifyOnCommandFinishAction as Any }),
        Read(name: "notifyOnCommandFinishAfter", engine: { $0.notifyOnCommandFinishAfter as Any }, typed: { $0.notifyOnCommandFinishAfter as Any }),
        Read(name: "progressStyle", engine: { $0.progressStyle as Any }, typed: { $0.progressStyle as Any }),
        Read(name: "abnormalCommandExitRuntime", engine: { $0.abnormalCommandExitRuntime as Any }, typed: { $0.abnormalCommandExitRuntime as Any }),
        Read(name: "initialWindow", engine: { $0.initialWindow as Any }, typed: { $0.initialWindow as Any }),
        Read(name: "shouldQuitAfterLastWindowClosed", engine: { $0.shouldQuitAfterLastWindowClosed as Any }, typed: { $0.shouldQuitAfterLastWindowClosed as Any }),
        Read(name: "title", engine: { $0.title as Any }, typed: { $0.title as Any }),
        Read(name: "windowSaveState", engine: { $0.windowSaveState as Any }, typed: { $0.windowSaveState as Any }),
        Read(name: "windowPositionX", engine: { $0.windowPositionX as Any }, typed: { $0.windowPositionX as Any }),
        Read(name: "windowPositionY", engine: { $0.windowPositionY as Any }, typed: { $0.windowPositionY as Any }),
        Read(name: "windowNewTabPosition", engine: { $0.windowNewTabPosition as Any }, typed: { $0.windowNewTabPosition as Any }),
        Read(name: "windowDecorations", engine: { $0.windowDecorations as Any }, typed: { $0.windowDecorations as Any }),
        Read(name: "windowTheme", engine: { $0.windowTheme as Any }, typed: { $0.windowTheme as Any }),
        Read(name: "windowStepResize", engine: { $0.windowStepResize as Any }, typed: { $0.windowStepResize as Any }),
        Read(name: "windowTitleFontFamily", engine: { $0.windowTitleFontFamily as Any }, typed: { $0.windowTitleFontFamily as Any }),
        Read(name: "windowCloseTabFocus", engine: { $0.windowCloseTabFocus as Any }, typed: { $0.windowCloseTabFocus as Any }),
        Read(name: "maximize", engine: { $0.maximize as Any }, typed: { $0.maximize as Any }),
        Read(name: "windowFullscreen", engine: { $0.windowFullscreen as Any }, typed: { $0.windowFullscreen as Any }),
        Read(name: "windowFullscreenMode", engine: { $0.windowFullscreenMode as Any }, typed: { $0.windowFullscreenMode as Any }),
        Read(name: "macosWindowButtons", engine: { $0.macosWindowButtons as Any }, typed: { $0.macosWindowButtons as Any }),
        Read(name: "macosWindowShadow", engine: { $0.macosWindowShadow as Any }, typed: { $0.macosWindowShadow as Any }),
        Read(name: "macosTitlebarStyle", engine: { $0.macosTitlebarStyle as Any }, typed: { $0.macosTitlebarStyle as Any }),
        Read(name: "macosTitlebarProxyIcon", engine: { $0.macosTitlebarProxyIcon as Any }, typed: { $0.macosTitlebarProxyIcon as Any }),
        Read(name: "backgroundColor", engine: { $0.backgroundColor as Any }, typed: { $0.backgroundColor as Any }),
        Read(name: "backgroundOpacity", engine: { $0.backgroundOpacity as Any }, typed: { $0.backgroundOpacity as Any }),
        Read(name: "backgroundBlur", engine: { $0.backgroundBlur as Any }, typed: { $0.backgroundBlur as Any }),
        Read(name: "backgroundImageOpacity", engine: { $0.backgroundImageOpacity as Any }, typed: { $0.backgroundImageOpacity as Any }),
        Read(name: "splitPreserveZoom", engine: { $0.splitPreserveZoom as Any }, typed: { $0.splitPreserveZoom as Any }),
        Read(name: "unfocusedSplitOpacity", engine: { $0.unfocusedSplitOpacity as Any }, typed: { $0.unfocusedSplitOpacity as Any }),
        Read(name: "unfocusedSplitFill", engine: { $0.unfocusedSplitFill as Any }, typed: { $0.unfocusedSplitFill as Any }),
        Read(name: "splitDividerColor", engine: { $0.splitDividerColor as Any }, typed: { $0.splitDividerColor as Any }),
        Read(name: "dragHandle", engine: { $0.dragHandle as Any }, typed: { $0.dragHandle as Any }),
        Read(name: "focusFollowsMouse", engine: { $0.focusFollowsMouse as Any }, typed: { $0.focusFollowsMouse as Any }),
        Read(name: "scrollbar", engine: { $0.scrollbar as Any }, typed: { $0.scrollbar as Any }),
        Read(name: "resizeOverlay", engine: { $0.resizeOverlay as Any }, typed: { $0.resizeOverlay as Any }),
        Read(name: "resizeOverlayPosition", engine: { $0.resizeOverlayPosition as Any }, typed: { $0.resizeOverlayPosition as Any }),
        Read(name: "resizeOverlayDuration", engine: { $0.resizeOverlayDuration as Any }, typed: { $0.resizeOverlayDuration as Any }),
        Read(name: "quickTerminalPosition", engine: { $0.quickTerminalPosition as Any }, typed: { $0.quickTerminalPosition as Any }),
        Read(name: "quickTerminalScreen", engine: { $0.quickTerminalScreen as Any }, typed: { $0.quickTerminalScreen as Any }),
        Read(name: "quickTerminalAnimationDuration", engine: { $0.quickTerminalAnimationDuration as Any }, typed: { $0.quickTerminalAnimationDuration as Any }),
        Read(name: "quickTerminalAutoHide", engine: { $0.quickTerminalAutoHide as Any }, typed: { $0.quickTerminalAutoHide as Any }),
        Read(name: "quickTerminalSpaceBehavior", engine: { $0.quickTerminalSpaceBehavior as Any }, typed: { $0.quickTerminalSpaceBehavior as Any }),
        Read(name: "quickTerminalSize", engine: { $0.quickTerminalSize as Any }, typed: { $0.quickTerminalSize as Any }),
        Read(name: "undoTimeout", engine: { $0.undoTimeout as Any }, typed: { $0.undoTimeout as Any }),
        Read(name: "autoUpdate", engine: { $0.autoUpdate as Any }, typed: { $0.autoUpdate as Any }),
        Read(name: "autoUpdateChannel", engine: { $0.autoUpdateChannel as Any }, typed: { $0.autoUpdateChannel as Any }),
        Read(name: "autoSecureInput", engine: { $0.autoSecureInput as Any }, typed: { $0.autoSecureInput as Any }),
        Read(name: "secureInputIndication", engine: { $0.secureInputIndication as Any }, typed: { $0.secureInputIndication as Any }),
        Read(name: "macosAppleScript", engine: { $0.macosAppleScript as Any }, typed: { $0.macosAppleScript as Any }),
        Read(name: "macosShortcuts", engine: { $0.macosShortcuts as Any }, typed: { $0.macosShortcuts as Any }),
        Read(name: "macosHidden", engine: { $0.macosHidden as Any }, typed: { $0.macosHidden as Any }),
        Read(name: "macosDockDropBehavior", engine: { $0.macosDockDropBehavior as Any }, typed: { $0.macosDockDropBehavior as Any }),
        Read(name: "macosIcon", engine: { $0.macosIcon as Any }, typed: { $0.macosIcon as Any }),
        Read(name: "macosCustomIcon", engine: { $0.macosCustomIcon as Any }, typed: { $0.macosCustomIcon as Any }),
        Read(name: "macosIconFrame", engine: { $0.macosIconFrame as Any }, typed: { $0.macosIconFrame as Any }),
        Read(name: "macosIconGhostColor", engine: { $0.macosIconGhostColor as Any }, typed: { $0.macosIconGhostColor as Any }),
        Read(name: "macosIconScreenColor", engine: { $0.macosIconScreenColor as Any }, typed: { $0.macosIconScreenColor as Any }),
        Read(name: "commandPaletteEntries", engine: { $0.commandPaletteEntries as Any }, typed: { $0.commandPaletteEntries as Any }),
    ]

    private func differences(_ text: String) throws -> [String] {
        let path = NSTemporaryDirectory() + "typed-\(UUID().uuidString).yen"
        try Data(text.utf8).write(to: URL(fileURLWithPath: path))
        defer { unlink(path) }
        let engine = YEN.Config(at: path)
        try #require(engine.loaded)
        let typed = Typed(path)
        return Self.reads.compactMap { read in
            let expected = Self.words(read.engine(engine)), actual = Self.words(read.typed(typed))
            return expected == actual ? nil : "\(read.name): engine \(expected), typed \(actual)"
        }
    }

    private enum Found: CaseIterable { case nothing, empty, text, brokenLink, closed, folder }

    /// Each of the 4 default files is missing, empty, with text, a link without its target, closed to the user, or a folder.
    @Test func openConfigNamesTheFileOfTheEngine() throws {
        #expect(YEN.Config.fileToOpen(at: "/tmp/named.yen") == "/tmp/named.yen")
        let files = FileManager.default, environment = ProcessInfo.processInfo.environment
        let home = try #require(environment["CFFIXED_USER_HOME"]), release = "com.yenchat.yen"
        try #require(URL.applicationSupportDirectory.path.hasPrefix(home + "/") && environment["XDG_CONFIG_HOME"] == nil)
        let support = home + "/Library/Application Support/", own = try #require(Bundle.main.bundleIdentifier)

        /// What opens, and what is there afterwards. The engine's folder has the name of this tool.
        func answer(_ bundle: String, _ found: [Found], _ open: () -> String) throws -> [String] {
            let folders = [support + bundle, home + "/.config/yen"]
            defer { folders.forEach { try? files.removeItem(atPath: $0) } }
            let paths = folders.flatMap { [$0 + "/config.yen", $0 + "/config"] }
            for (path, found) in zip(paths, found) where found != .nothing {
                try files.createDirectory(atPath: (path as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
                switch found {
                case .brokenLink: try files.createSymbolicLink(atPath: path, withDestinationPath: home + "/nowhere")
                case .text: try Data("title = mine\n".utf8).write(to: URL(fileURLWithPath: path))
                case .closed: try #require(files.createFile(atPath: path, contents: Data("title = mine\n".utf8), attributes: [.posixPermissions: 0]))
                case .folder: try files.createDirectory(atPath: path, withIntermediateDirectories: false)
                default: try Data().write(to: URL(fileURLWithPath: path))
                }
            }
            let path = open()
            return [path.replacing(bundle, with: "BUNDLE")] + paths.map { files.fileExists(atPath: $0) ? "file" : "none" }
        }

        var named = environment
        named["YEN_CONFIG_PATH"] = nil
        var opened: Set<String> = []
        let kinds = Found.allCases
        for index in 0..<(kinds.count * kinds.count * kinds.count * kinds.count) {
            var rest = index
            let found = (0..<4).map { _ in
                defer { rest /= kinds.count }
                return kinds[rest % kinds.count]
            }
            let engine = try answer(own, found) { YEN.AllocatedString(yen_config_open_path()).string }
            let typed = try answer(release, found) { HostSettings.fileToOpen(bundleIdentifier: release, environment: named) }
            #expect(typed == engine, "\(found)")
            opened.insert(engine[0])
        }
        // One of the 4 files, or none when the engine cannot read one that comes first.
        #expect(opened.count == 5 && opened.contains(""))
    }

    /// What both readers answer after the engine took the words of a command line, which it takes once in a process.
    static func answers() -> [String: [String]] {
        let config = YEN.Config(at: ProcessInfo.processInfo.environment["YEN_CONFIG_PATH"]), typed = Typed(config)
        var answers = Dictionary(uniqueKeysWithValues: reads.map { ($0.name, [words($0.engine(config)), words($0.typed(typed))]) })
        answers["errors"] = [config.errors, config.settings.errors(config.scheme)].map { $0.joined(separator: "\n") }
        if case .direct(let words) = config.settings.values(config.scheme).initialCommand {
            answers["command"] = [words.map(\.string).joined(separator: " ")]
        }
        return answers
    }

    /// The file has a title. Each case names the words and what the app must read after them.
    private static let commandLines: [(words: [String], expected: [String: String])] = [
        (["--title=words", "--quick-terminal-position=left"], ["title": "words", "quickTerminalPosition": "left", "errors": ""]),
        // src/config/Config.zig loadRecursiveFiles: included files come last, and theirs is relative to the start folder.
        (["--title=words", "--config-file=more"], ["title": "more", "errors": ""]),
        (["--theme=FOLDER/day"], ["backgroundColor": "#1.0000 1.0000 1.0000 1.0000", "title": "file"]),
        (["--config-default-files=false"], ["title": "nil", "errors": ""]),
        (["--title=words", "-e", "/bin/echo", "--title=no"],
         ["title": "words", "command": "/bin/echo --title=no", "shouldQuitAfterLastWindowClosed": "true"]),
        (["--font-size=big", "stray", "--nothing=1", "--config-file=missing", "-e"], ["title": "file"]),
        // After a theme the engine reads the words again, without their places and with -e last.
        (["--theme=FOLDER/day", "stray", "--nothing=1", "--config-file=missing", "-e"], ["title": "file"]),
        (["--theme=FOLDER/none", "stray", "--nothing=1", "-x=1", "--"], ["title": "file"]),
    ]

    @Test(arguments: commandLines) func theCommandLineReachesBothReaders(_ words: [String], _ expected: [String: String]) async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("words-\(UUID().uuidString)")
        let start = folder.appendingPathComponent("start")
        try FileManager.default.createDirectory(at: start, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        try Data("title = file\n".utf8).write(to: folder.appendingPathComponent("config"))
        try Data("title = more\n".utf8).write(to: start.appendingPathComponent("more"))
        try Data("background = #ffffff\n".utf8).write(to: folder.appendingPathComponent("day"))

        let child = Process(), output = Pipe()
        child.executableURL = Bundle.main.executableURL
        child.arguments = ["--read-config"] + words.map { $0.replacingOccurrences(of: "FOLDER", with: folder.path) }
        child.currentDirectoryURL = start
        child.environment = ProcessInfo.processInfo.environment.merging(
            ["YEN_CONFIG_PATH": folder.appendingPathComponent("config").path]) { $1 }
        child.standardOutput = output
        try child.run()
        let data = try #require(try output.fileHandleForReading.readToEnd())
        child.waitUntilExit()
        #expect(child.terminationStatus == 0)
        let answers = try JSONDecoder().decode([String: [String]].self, from: data)
        #expect(answers.count >= Self.reads.count + 1)
        for (name, both) in answers { #expect(both.first == both.last, "\(name)") }
        for (name, value) in expected {
            let read = try #require(answers[name]?.last, "\(name)")
            #expect(read == value || read == "Optional(\"\(value)\")", "\(name)")
        }
        #expect(answers["errors"]?.first?.isEmpty == !words.contains("stray"))
    }

    @Test func theDefaultsAreTheEngineDefaults() throws {
        #expect(try differences("") == [])
    }

    @Test func aCloneAnswersForItsAppearance() throws {
        let folder = NSTemporaryDirectory() + "typed-\(UUID().uuidString)"
        try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(atPath: folder) }
        try Data("background = #ffffff\nwindow-theme = light\n".utf8).write(to: URL(fileURLWithPath: folder + "/day"))
        try Data("background = #101010\nwindow-theme = dark\n".utf8).write(to: URL(fileURLWithPath: folder + "/night"))
        try Data("theme = light:\(folder)/day,dark:\(folder)/night\n".utf8)
            .write(to: URL(fileURLWithPath: folder + "/config"))
        let loaded = YEN.Config(at: folder + "/config")
        let light = Typed(loaded)
        let dark = Typed(YEN.Config(clone: try #require(loaded.config), settings: loaded.settings, scheme: .dark))
        #expect(Self.words(light.backgroundColor) == Self.words(Color(red: 1, green: 1, blue: 1)))
        #expect(Self.words(dark.backgroundColor) == Self.words(Color(red: 16 / 255, green: 16 / 255, blue: 16 / 255)))
        #expect(dark.splitDividerColor != light.splitDividerColor)
    }

    /// `chain=` on the first line can hang the engine or end it, so an app with YEN's own reader must start and reload without it.
    @Test func onlyAnEnginePaneOfADirectBuildMakesTheEngineReadTheFiles() throws {
        let path = NSTemporaryDirectory() + "typed-\(UUID().uuidString).yen"
        defer { unlink(path) }
        func write(_ title: String, chain: Bool = true) throws {
            let lines = (chain ? "keybind = chain=new_tab\nfont-size = big\n" : "") + "title = \(title)\n"
            try Data(lines.utf8).write(to: URL(fileURLWithPath: path))
        }
        try write("first")
        #if YEN_DIRECT_PANES
        let shared = try #require((NSApp.delegate as? AppDelegate)?.yen)
        // The reload below also reaches everything that listens to the shared app.
        defer { shared.reloadConfig() }
        /// The engine reads the file when a pane asks for its copy, so it has the text of that time.
        func engineTitle(_ config: YEN.Config) throws -> String {
            var title: UnsafePointer<Int8>?
            let copy = try #require(config.config)
            #expect(yen_config_get(copy, &title, "title", 5) && config.config == copy)
            return try String(cString: #require(title))
        }
        let app = YEN.App(configPath: path)
        #expect(app.readiness == .ready && app.config.title == "first")
        try write("second", chain: false)
        #expect(try engineTitle(app.config) == "second" && app.config.title == "first")

        try write("third")
        app.reloadConfig()
        #expect(app.app == nil && app.config.title == "third")
        #expect(app.config.allErrors.count == 1 && app.config.allErrors == app.config.settings.errors(.light))
        try write("fourth", chain: false)
        #expect(try engineTitle(app.config) == "fourth" && app.config.title == "third")

        // A window with one background asks this before it gives its panes a file of its own.
        let own = YEN.Config(at: path)
        #expect(own.canApply)
        try write("fifth", chain: false)
        #expect(try engineTitle(own) == "fifth" && own.title == "fourth")
        #else
        #expect(Typed(path).title == "first")
        #endif
    }

    /// Each value of the settings differs from its default, so a getter of the wrong key shows.
    private static let changed = """
        abnormal-command-exit-runtime = 41
        auto-update = check
        auto-update-channel = tip
        background = #102030
        background-blur = 17
        background-image-opacity = 0.35
        background-opacity = 0.45
        bell-audio-path = ?/tmp/bell.aiff
        bell-audio-volume = 0.25
        bell-features = audio,no-attention,border
        command-palette-entry = clear
        command-palette-entry = title:First,description:"One, two",action:goto_split:left
        command-palette-entry = title:Second,action:new_tab
        drag-handle = always
        focus-follows-mouse = true
        fullscreen = non-native-visible-menu
        initial-window = false
        macos-applescript = false
        macos-auto-secure-input = false
        macos-custom-icon = ~/Icons/one.icns
        macos-dock-drop-behavior = new-window
        macos-hidden = always
        macos-icon = custom-style
        macos-icon-frame = chrome
        macos-icon-ghost-color = #405060
        macos-icon-screen-color = #010203,#040506
        macos-non-native-fullscreen = padded-notch
        macos-secure-input-indication = false
        macos-shortcuts = deny
        macos-titlebar-proxy-icon = hidden
        macos-titlebar-style = hidden
        macos-window-buttons = hidden
        macos-window-shadow = false
        maximize = true
        notify-on-command-finish = unfocused
        notify-on-command-finish-action = no-bell,notify
        notify-on-command-finish-after = 1m30s
        progress-style = false
        quick-terminal-animation-duration = 0.75
        quick-terminal-autohide = false
        quick-terminal-position = center
        quick-terminal-screen = macos-menu-bar
        quick-terminal-size = 35%,420px
        quick-terminal-space-behavior = remain
        quit-after-last-window-closed = true
        resize-overlay = never
        resize-overlay-duration = 1s250ms
        resize-overlay-position = bottom-left
        scrollbar = never
        split-divider-color = #708090
        split-preserve-zoom = navigation
        title = A title
        undo-timeout = 7s
        unfocused-split-fill = #a0b0c0
        unfocused-split-opacity = 0.55
        window-close-tab-focus = left
        window-decoration = none
        window-new-tab-position = end
        window-position-x = -30
        window-position-y = 40
        window-save-state = never
        window-step-resize = true
        window-theme = dark
        window-title-font-family = Menlo
        """

    @Test func changedSettingsAreTheEngineValues() throws {
        #expect(try differences(Self.changed) == [])
        // The default file is the one that the other suites write.
        let path = NSTemporaryDirectory() + "typed-all.yen", empty = NSTemporaryDirectory() + "typed-none.yen"
        try Data(Self.changed.utf8).write(to: URL(fileURLWithPath: path))
        try Data().write(to: URL(fileURLWithPath: empty))
        defer { [path, empty].forEach { unlink($0) } }
        let changed = YEN.Config(at: path), unchanged = YEN.Config(at: empty)
        let same = Self.reads.filter { Self.words($0.engine(unchanged)) == Self.words($0.engine(changed)) }
        #expect(same.map(\.name) == [])
    }

    #if !YEN_TYPED_CONFIG
    /// The 2 known cases in which the engine leaves a menu a key that no longer runs its action.
    private static func staleKey(_ key: KeyboardShortcut, _ lines: [String]) -> String? {
        let spellings: [KeyboardShortcut: [String]] = [
            .init("a", modifiers: .command): ["super+a", "super+A"], .init("b", modifiers: .command): ["super+b"],
            .init("1", modifiers: .command): ["super+1", "super+digit_1"], .init("ä", modifiers: .control): ["ctrl+ä"],
            .init(.return, modifiers: .shift): ["shift+enter"], .init(.home, modifiers: .command): ["super+home"],
        ]
        let names = spellings[key] ?? []
        /// A line names the key alone or as the first of a sequence.
        func used(_ name: String, by flag: Substring? = nil) -> Bool {
            lines.contains { line in
                let trigger = line.prefix { $0 != "=" }.split(separator: ":")
                return trigger.last?.split(separator: ">").first == name[...] && flag.map(trigger.dropLast().contains) != false
            }
        }
        if names.contains(where: { used($0, by: "performable") }) { return "performable" }
        return names.first == "super+a" && names.allSatisfy({ used($0) }) ? "two cases" : nil
    }
    #endif

    /// The engine's own keys, by lines of a file: Config.zig Keybinds.init, and Binding.zig Set.put, chain and remove.
    private static func menuKeys() throws -> [(lines: String, keys: [(action: String, key: KeyboardShortcut?)])] {
        func key(_ key: KeyEquivalent, _ modifiers: EventModifiers = []) -> KeyboardShortcut {
            .init(key, modifiers: modifiers.union(.command))
        }
        // The file names this one by its place, so the keyboard layout names the character.
        let backquote = KeyEquivalent(try #require(KeyboardLayout.character(for: 0x32, modifiers: [])))
        return [
            ("", [
                ("reload_config", key(",", .shift)), ("open_config", key(",")), ("quit", key("q")), ("check_for_updates", nil),
                ("new_window", key("n")), ("new_tab", key("t")), ("close_surface", key("w")), ("close_tab", key("w", .option)),
                ("close_window", key("w", .shift)), ("close_all_windows", key("w", [.option, .shift])),
                ("new_split:right", key("d")), ("new_split:down", key("d", .shift)), ("new_split:left", nil), ("new_split:up", nil),
                // Only a key that no menu can show, or a `performable:` one, starts these.
                ("copy_to_clipboard", nil), ("paste_from_clipboard", nil), ("undo", nil), ("redo", nil), ("start_search", nil),
                ("search_selection", nil), ("scroll_to_selection", nil), ("navigate_search:next", nil),
                ("navigate_search:previous", nil), ("end_search", nil), ("clear_screen", nil), ("adjust_selection:left", nil),
                ("paste_from_selection", key("v", .shift)), ("select_all", key("a")),
                ("toggle_split_zoom", key(.return, .shift)), ("equalize_splits", key("=", .control)), ("reset_window_size", nil),
                ("goto_split:previous", key("[")), ("goto_split:next", key("]")),
                ("goto_split:up", key(.upArrow, .option)), ("goto_split:down", key(.downArrow, .option)),
                ("goto_split:left", key(.leftArrow, .option)), ("goto_split:right", key(.rightArrow, .option)),
                ("resize_split:up,10", key(.upArrow, .control)), ("resize_split:down,10", key(.downArrow, .control)),
                ("resize_split:left,10", key(.leftArrow, .control)), ("resize_split:right,10", key(.rightArrow, .control)),
                ("increase_font_size:1", key("+")), ("decrease_font_size:1", key("-")), ("reset_font_size", key("0")),
                ("toggle_quick_terminal", .init(backquote, modifiers: .control)), ("inspector:toggle", key("i", .option)),
                ("toggle_command_palette", key("p", .shift)), ("toggle_fullscreen", key("f", .control)),
                ("previous_tab", key("[", .shift)), ("next_tab", key("]", .shift)), ("last_tab", key("9")), ("goto_tab:9", nil),
                ("scroll_to_top", key(.home)), ("scroll_to_bottom", key(.end)), ("scroll_page_up", key(.pageUp)),
                ("scroll_page_down", key(.pageDown)), ("jump_to_prompt:-1", key(.upArrow)), ("jump_to_prompt:1", key(.downArrow)),
                ("write_screen_file:copy,plain", key("u", [.control, .shift])),
                ("write_screen_file:paste,plain", key("u", .shift)), ("write_screen_file:open,plain", key("u", [.option, .shift])),
            ] + (1...8).map { ("goto_tab:\($0)", key(KeyEquivalent(Character("\($0)")))) }),
            // The newest key wins, and the one before comes back.
            ("super+y=new_window", [("new_window", key("y")), ("new_tab", key("t"))]),
            ("super+y=new_window\nsuper+y=unbind", [("new_window", key("n"))]),
            // An action does not get another key when its key changes its action.
            ("super+y=new_window\nsuper+y=new_tab", [("new_window", nil), ("new_tab", key("y"))]),
            // Also not when that key starts it again as a `performable:` one.
            ("super+y=new_window\nsuper+y=new_tab\nperformable:super+y=new_window", [("new_window", nil)]),
            ("super+n=unbind", [("new_window", nil)]), ("clear", [("new_window", nil), ("goto_tab:1", nil)]),
            ("super+n=new_tab", [("new_window", nil), ("new_tab", key("n"))]),
            // Neither a sequence nor a chain has one key for one action.
            ("super+y>super+x=new_window", [("new_window", key("n"))]), ("super+n>x=new_tab", [("new_window", nil), ("new_tab", key("t"))]),
            ("super+n=new_window\nchain=new_tab", [("new_window", nil), ("new_tab", key("t"))]),
            ("performable:super+y=new_window", [("new_window", key("n"))]), ("table/super+y=new_window", [("new_window", key("n"))]),
            ("global:super+y=new_window", [("new_window", key("y"))]), ("super+shift+arrow_left=new_window", [("new_window", key(.leftArrow, .shift))]),
            // A menu can not show a function key.
            ("super+f5=new_window", [("new_window", nil)]),
        ]
    }

    private func load(keys lines: [String]) throws -> YEN.Config {
        let path = NSTemporaryDirectory() + "keys-\(UUID().uuidString).yen"
        defer { unlink(path) }
        try Data(lines.map { "keybind = \($0)" }.joined(separator: "\n").utf8).write(to: URL(fileURLWithPath: path))
        let config = YEN.Config(at: path)
        try #require(config.loaded)
        return config
    }

    /// Menus, the palette and tabs ask for the key of an action. In a build that asks the engine this also checks the list.
    @Test func eachActionHasTheKeyThatTheEngineGivesAMenu() throws {
        for (lines, keys) in try Self.menuKeys() {
            let config = try load(keys: lines.split(separator: "\n").map(String.init))
            for (action, key) in keys {
                #expect(config.keyboardShortcut(for: action) == key, "\(action) after\n\(lines)")
                #expect(config.settings.shortcut(for: action, .light)?.shortcut == key, "\(action) after\n\(lines)")
            }
        }
        #if !YEN_TYPED_CONFIG
        try compareKeysWithTheEngine()
        #endif
    }

    #if !YEN_TYPED_CONFIG
    /// The order of the lines decides the key of an action, so many orders run.
    private func compareKeysWithTheEngine() throws {
        let actions = ["new_window", "new_tab", "goto_tab:1", "new_split:auto", "last_tab"]
        let keys = ["super+a", "super+A", "super+b", "super+1", "super+digit_1", "ctrl+ä", "shift+enter", "super+home",
                    "super+a>super+b", "super+a>b", "table/super+b", "catch_all"]
        let flags = ["", "", "", "performable:", "global:", "unconsumed:"]
        var seed: UInt64 = 0x9E37_79B9_7F4A_7C15
        func pick<Value>(_ values: [Value]) -> Value {
            seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return values[Int(seed >> 33) % values.count]
        }
        var found = 0, stale: Set<String> = []
        for round in 0..<120 {
            let lines = (round % 3 == 0 ? [] : ["clear"]) + (0..<(round / 4)).map { _ in
                if pick([true, false, false, false, false]) { return "chain=\(pick(actions))" }
                return "\(pick(flags))\(pick(keys))=\(pick(actions + ["new_split", "unbind", "unbind"]))"
            }
            let config = try load(keys: lines)
            for action in actions + ["no_action"] {
                let expected = config.keyboardShortcut(for: action)
                let actual = config.settings.shortcut(for: action, .light)?.shortcut
                if expected != nil { found += 1 }
                if actual == nil, let expected, let reason = Self.staleKey(expected, lines) {
                    stale.insert(reason)
                    continue
                }
                #expect(actual == expected, "\(action) after\n\(lines.joined(separator: "\n"))")
            }
        }
        #expect(found > 150)
        #expect(stale == ["two cases", "performable"])
    }
    #endif

    @Test(arguments: [
        "background-blur = macos-glass-regular", "background-blur = macos-glass-clear", "background-blur = true",
        "background = #f0f0f0", "background = #000000\nunfocused-split-fill =", "unfocused-split-opacity = 0",
        "fullscreen = true", "fullscreen = non-native", "fullscreen = non-native-padded-notch",
        "macos-non-native-fullscreen = true", "macos-non-native-fullscreen = visible-menu",
        "bell-audio-path = relative.aiff", "bell-features = false", "bell-features = true", "title =",
        "quick-terminal-size = 300px", "quick-terminal-screen = mouse", "macos-custom-icon =",
        "undo-timeout = 100d", "command-palette-entry =", "window-theme = ghostty", "window-decoration = client",
        "macos-icon-screen-color = red\nmacos-icon-screen-color = false", "macos-titlebar-style =", "maximize", "auto-update = off", "window-position-x = 99999",
    ])
    func edgesAreTheEngineValues(_ line: String) throws {
        #expect(try differences(line) == [])
    }

    /// The error window shows each of the engine's errors once, and then what only YEN's reader can say.
    @Test func theErrorWindowGetsTheErrorsOfBothReaders() throws {
        let app = try #require((NSApp.delegate as? AppDelegate)?.yen)
        let environment = ProcessInfo.processInfo.environment
        let path = try #require(environment["YEN_CONFIG_PATH"])
        // Only the test tool's own file may be written.
        try #require(path.hasPrefix(try #require(environment["CFFIXED_USER_HOME"]) + "/"))
        func load(_ text: String) throws -> YEN.Config {
            try Data(text.utf8).write(to: URL(fileURLWithPath: path))
            app.reloadConfig()
            return app.config
        }
        defer { _ = try? load("") }
        let theme = URL(fileURLWithPath: path).deletingLastPathComponent().appendingPathComponent("window-theme-test").path
        try Data("background = #ffffff\nfont-size = small\n".utf8).write(to: URL(fileURLWithPath: theme))
        defer { unlink(theme) }
        let bad = "font-size = big\nnothing = 1\nconfig-file = missing\n"
        // The theme paths are absolute, because only the app itself has a folder of bundled themes.
        for text in ["", bad, "theme = \(theme)-missing\ntitle\nmaximize = 7\n", "theme = \(theme)\n" + bad] {
            let config = try load(text)
            #expect(config.settings.errors(config.scheme) == config.errors)
            #expect(config.allErrors == config.errors && config.errors.isEmpty == text.isEmpty)
        }
        let large = try load("font-size = big\n" + String(repeating: "# a comment that fills the file\n", count: 140_000))
        #if !YEN_TYPED_CONFIG
        #expect(large.errors.count == 1)
        #endif
        #expect(large.allErrors.count == 2)
        #expect(large.allErrors.last?.hasSuffix("the rest of it is not read") == true)
    }

    /// The engine reads the lines again for the dark theme and then loses their places (Config.zig changeConditionalState).
    /// Its text of an error also ends at a NUL byte.
    @Test(arguments: [("theme = light:PATH,dark:PATH-missing\nfont-size = big\n", 2), ("font-size = a<NUL>b\n", 1),
                      ("theme = light:PATH,dark:PATH-missing\nfont-size = a<NUL>b\n", 2)])
    func theErrorWindowShowsAnErrorOnce(_ input: String, count: Int) throws {
        // A literal NUL in a test argument truncates the test log before the next result.
        let text = input.replacing("<NUL>", with: "\u{0}")
        let app = try #require((NSApp.delegate as? AppDelegate)?.yen)
        let environment = ProcessInfo.processInfo.environment
        let path = try #require(environment["YEN_CONFIG_PATH"])
        // Only the test tool's own file may be written.
        try #require(path.hasPrefix(try #require(environment["CFFIXED_USER_HOME"]) + "/"))
        let theme = URL(fileURLWithPath: path).deletingLastPathComponent().appendingPathComponent("once-theme-test").path
        try Data("background = #ffffff\n".utf8).write(to: URL(fileURLWithPath: theme))
        let appearance = NSApp.appearance
        defer {
            unlink(theme)
            NSApp.appearance = appearance
            try? Data().write(to: URL(fileURLWithPath: path))
            app.reloadConfig()
        }
        NSApp.appearance = NSAppearance(named: .darkAqua)
        yen_app_set_color_scheme(try #require(app.startEngine()), YEN_COLOR_SCHEME_DARK)
        try Data(text.replacing("PATH", with: theme).utf8).write(to: URL(fileURLWithPath: path))
        app.reloadConfig()
        try #require(app.config.scheme == .dark && app.config.errors.count == count)
        #if !YEN_TYPED_CONFIG
        try #require(app.config.settings.errors(.dark) != app.config.errors)
        #endif
        #expect(app.config.allErrors == app.config.errors && app.config.allErrors.count == count)
    }

    /// A build with `--direct-panes` changes only what a missing preference means.
    @Test func thePreferenceSelectsTheEngineOfANewPane() {
        for direct in [true, false] {
            YEN.DirectSurface.choose(direct)
            #expect(YEN.DirectSurface.isEnabled == direct)
        }
        YEN.DirectSurface.choose(nil)
        #if YEN_DIRECT_PANES
        #expect(YEN.DirectSurface.isEnabled)
        #else
        #expect(!YEN.DirectSurface.isEnabled)
        #endif
    }

    /// The other tests choose in memory. Here the preferences file is there before a new process asks for it.
    @Test(arguments: [true, false]) func aStoredPreferenceSelectsTheEngine(_ direct: Bool) throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("stored-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        try PropertyListSerialization.data(fromPropertyList: ["YENDirectPanes": direct], format: .xml, options: 0)
            .write(to: folder.appendingPathComponent("choice.plist"))
        let child = Process(), output = Pipe()
        child.executableURL = Bundle.main.executableURL
        child.arguments = ["--pane-choice"]
        child.environment = ProcessInfo.processInfo.environment.merging(
            ["YEN_USER_DEFAULTS_SUITE": folder.appendingPathComponent("choice").path]) { $1 }
        child.standardOutput = output
        try child.run()
        let data = try #require(try output.fileHandleForReading.readToEnd())
        child.waitUntilExit()
        #expect(String(decoding: data, as: UTF8.self) == (direct ? "direct\n" : "engine\n"))
    }

    private static func engineWords(_ text: String) throws -> [String] {
        let path = NSTemporaryDirectory() + "typed-\(UUID().uuidString).yen"
        try Data(text.utf8).write(to: URL(fileURLWithPath: path))
        defer { unlink(path) }
        let engine = YEN.Config(at: path)
        try #require(engine.loaded)
        return reads.map { "\($0.name): \(words($0.engine(engine)))".replacingOccurrences(of: NSHomeDirectory(), with: "HOME")
            .replacingOccurrences(of: NSTemporaryDirectory(), with: "TEMP/") }
    }

    private func engineChanges(_ text: String) throws -> [String] {
        let changes = zip(try Self.engineWords(""), try Self.engineWords(text)).filter { $0 != $1 }.map(\.1)
        return changes.isEmpty ? ["unchanged"] : changes
    }

    @Test func recordValues() throws {
        try EngineRecord.check("defaults", settings: ["an empty file"], try Self.engineWords(""))
        try EngineRecord.check("changed", settings: Self.changed.components(separatedBy: "\n"), try engineChanges(Self.changed))
    }

    @Test(arguments: [
        "background-blur = macos-glass-regular", "background-blur = macos-glass-clear", "background-blur = true",
        "background = #f0f0f0", "background = #000000\nunfocused-split-fill =", "unfocused-split-opacity = 0",
        "fullscreen = true", "fullscreen = non-native", "fullscreen = non-native-padded-notch",
        "macos-non-native-fullscreen = true", "macos-non-native-fullscreen = visible-menu",
        "bell-audio-path = relative.aiff", "bell-features = false", "bell-features = true", "title =",
        "quick-terminal-size = 300px", "quick-terminal-screen = mouse", "macos-custom-icon =",
        "undo-timeout = 100d", "command-palette-entry =", "window-theme = ghostty", "window-decoration = client",
        "macos-icon-screen-color = red\nmacos-icon-screen-color = false", "macos-titlebar-style =", "maximize", "auto-update = off", "window-position-x = 99999",
    ])
    func recordLine(_ line: String) throws {
        try EngineRecord.check("line \(line)", settings: line.components(separatedBy: "\n"), try engineChanges(line))
    }

    /// Each of the 4 default files is missing, empty, with text, a link without its target, closed to the user, or a folder.
    @Test func recordFiles() throws {
        #expect(YEN.Config.fileToOpen(at: "/tmp/named.yen") == "/tmp/named.yen")
        let files = FileManager.default, environment = ProcessInfo.processInfo.environment
        let home = try #require(environment["CFFIXED_USER_HOME"]), bundle = try #require(Bundle.main.bundleIdentifier)
        try #require(URL.applicationSupportDirectory.path.hasPrefix(home + "/") && environment["XDG_CONFIG_HOME"] == nil)
        let folders = [home + "/Library/Application Support/" + bundle, home + "/.config/yen"]
        let paths = folders.flatMap { [$0 + "/config.yen", $0 + "/config"] }

        /// What opens, and which of the files are there afterwards.
        func answer(_ found: [Found]) throws -> String {
            defer { folders.forEach { try? files.removeItem(atPath: $0) } }
            for (path, found) in zip(paths, found) where found != .nothing {
                try files.createDirectory(atPath: (path as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
                switch found {
                case .brokenLink: try files.createSymbolicLink(atPath: path, withDestinationPath: home + "/nowhere")
                case .text: try Data("title = mine\n".utf8).write(to: URL(fileURLWithPath: path))
                case .closed: try #require(files.createFile(atPath: path, contents: Data("title = mine\n".utf8), attributes: [.posixPermissions: 0]))
                case .folder: try files.createDirectory(atPath: path, withIntermediateDirectories: false)
                default: try Data().write(to: URL(fileURLWithPath: path))
                }
            }
            let path = YEN.AllocatedString(yen_config_open_path()).string
            let opened = try path.isEmpty ? 0 : #require(paths.firstIndex(of: path)) + 1
            return "\(opened)" + paths.map { files.fileExists(atPath: $0) ? "+" : "-" }.joined()
        }

        var answers: [String] = []
        let kinds = Found.allCases
        for index in 0..<(kinds.count * kinds.count * kinds.count * kinds.count) {
            var rest = index
            let found = (0..<4).map { _ in
                defer { rest /= kinds.count }
                return kinds[rest % kinds.count]
            }
            answers.append(try answer(found))
        }
        // The number is the file that opens, and 0 is none: the engine cannot read one that comes first.
        #expect(Set(answers.compactMap(\.first)) == Set("01234"))
        try EngineRecord.check("file to open", settings: ["files = 4, the first one changes fastest", "kinds = " + kinds.map { "\($0)" }.joined(separator: " ")], [answers.joined(separator: " ")])
    }

    @Test(arguments: commandLines) func recordCommandLine(_ words: [String], _ expected: [String: String]) async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("words-\(UUID().uuidString)")
        let start = folder.appendingPathComponent("start")
        try FileManager.default.createDirectory(at: start, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        try Data("title = file\n".utf8).write(to: folder.appendingPathComponent("config"))
        try Data("title = more\n".utf8).write(to: start.appendingPathComponent("more"))
        try Data("background = #ffffff\n".utf8).write(to: folder.appendingPathComponent("day"))

        let child = Process(), output = Pipe()
        child.executableURL = Bundle.main.executableURL
        child.arguments = ["--read-config"] + words.map { $0.replacingOccurrences(of: "FOLDER", with: folder.path) }
        child.currentDirectoryURL = start
        child.environment = ProcessInfo.processInfo.environment.merging(
            ["YEN_CONFIG_PATH": folder.appendingPathComponent("config").path]) { $1 }
        child.standardOutput = output
        try child.run()
        let data = try #require(try output.fileHandleForReading.readToEnd())
        child.waitUntilExit()
        #expect(child.terminationStatus == 0)
        let answers = try JSONDecoder().decode([String: [String]].self, from: data).compactMapValues(\.first)
        #expect(answers.count >= Self.reads.count + 1)
        let recorded = answers.map { "\($0): \($1)".replacingOccurrences(of: folder.path, with: "FOLDER").replacingOccurrences(of: NSHomeDirectory(), with: "HOME") }.sorted()
        try EngineRecord.check("command line \(words.joined(separator: " "))", settings: ["words = \(words.joined(separator: " "))", "config = title = file", "start/more = title = more", "day = background = #ffffff"], recorded)
        for (name, value) in expected {
            let read = try #require(answers[name], "\(name)")
            #expect(read == value || read == "Optional(\"\(value)\")", "\(name)")
        }
        #expect(answers["errors"]?.isEmpty == !words.contains("stray"))
    }

    /// The error window shows each of the engine's errors once, and then that the rest of a large file is not read.
    @Test func recordErrors() throws {
        let app = try #require((NSApp.delegate as? AppDelegate)?.yen)
        let environment = ProcessInfo.processInfo.environment
        let path = try #require(environment["YEN_CONFIG_PATH"])
        // Only the test tool's own file may be written.
        try #require(path.hasPrefix(try #require(environment["CFFIXED_USER_HOME"]) + "/"))
        func load(_ text: String) throws -> YEN.Config {
            try Data(text.utf8).write(to: URL(fileURLWithPath: path))
            app.reloadConfig()
            return app.config
        }
        defer { _ = try? load("") }
        let theme = URL(fileURLWithPath: path).deletingLastPathComponent().appendingPathComponent("window-theme-test").path
        try Data("background = #ffffff\nfont-size = small\n".utf8).write(to: URL(fileURLWithPath: theme))
        defer { unlink(theme) }
        let bad = "font-size = big\nnothing = 1\nconfig-file = missing\n"
        // The theme paths are absolute, because only the app itself has a folder of bundled themes.
        var shown: [String] = [], texts: [String] = []
        for text in ["", bad, "theme = \(theme)-missing\ntitle\nmaximize = 7\n", "theme = \(theme)\n" + bad] {
            let config = try load(text)
            #expect(config.errors.isEmpty == text.isEmpty)
            let errors = config.errors.map { $0.replacing(theme, with: "THEME").replacing(path, with: "FILE").replacing(NSHomeDirectory(), with: "HOME") }.joined(separator: "\n")
            shown.append(errors.isEmpty ? "no error" : errors)
            texts.append(text.isEmpty ? "an empty file" : text.replacing(theme, with: "THEME"))
        }
        try EngineRecord.check("errors", settings: texts + ["THEME = background = #ffffff, font-size = small"], shown)
    }
}
#endif
