import AppKit
import Foundation
import Testing
@testable import YEN

/// What Settings reads from `config.yen` and writes back.
/// `tests/516-settings-config-safety.test.ts` and `tests/517-settings-shortcut-writes.test.ts`
/// run the same merge on real files; the cases here need the whole settings model.
@MainActor
struct SettingsConfigMergeTests {
    private let controller = SettingsController.shared

    // MARK: - Shortcuts

    /// The shortcut list with one action as Settings has it after a load or a recording.
    private func shortcuts(_ action: String, isGlobal: Bool = false, trigger: String? = nil) throws -> [KeybindEntry] {
        var entries = KeybindRegistry.defaults
        let index = try #require(entries.firstIndex { $0.action == action && $0.isEditable })
        entries[index].isGlobal = isGlobal
        if let trigger {
            entries[index].currentTrigger = try #require(KeybindRegistry.parseTrigger(trigger))
            entries[index].isUserOverride = true
        }
        return entries
    }

    @Test func aRemapReplacesOnlyTheLinesOfItsOwnAction() throws {
        let others = [
            "# keyboard hand edits",
            "",
            "  keybind = global:ctrl+backquote=toggle_visual_bell  ",
            "keybind = ctrl+x=do_the_thing",
        ]
        // A key table and a key sequence are not a remap that Settings wrote.
        let ofTheAction = [
            "keybind = work/super+d=new_split:right",
            "keybind = super+d>n=new_split:right",
        ]
        let unbind = ["keybind = super+d=unbind"]
        let defaults = KeybindRegistry.defaults
        // Every default comes back, so the line that unbinds one goes.
        #expect(KeybindConfigMerger.mergingKeybindOverrides(into: others + unbind + ofTheAction, entries: defaults)
            == others + ofTheAction)

        let remapped = KeybindConfigMerger.mergingKeybindOverrides(
            into: others + unbind + ofTheAction,
            entries: try shortcuts("new_split:right", trigger: "super+y")
        )
        #expect(remapped == others + unbind + ["keybind = super+y=new_split:right"])
        #expect(KeybindConfigMerger.mergingKeybindOverrides(into: remapped, entries: defaults) == others)
    }

    /// The bind line carries `global:` and its unbind line must not: the merge could not
    /// take that line back, and a reset would leave the action with no shortcut.
    @Test(arguments: [
        // The default works only in YEN, so a remap of it needs no global event tap either.
        ("toggle_quick_terminal", false, "ctrl+alt+space", [], ["ctrl+backquote=unbind", "ctrl+alt+space=toggle_quick_terminal"]),
        // A shortcut the user made global stays global.
        ("toggle_quick_terminal", true, "ctrl+alt+space", ["global:ctrl+backquote=toggle_quick_terminal"],
         ["ctrl+backquote=unbind", "global:ctrl+alt+space=toggle_quick_terminal"]),
        // A second write adds nothing.
        ("toggle_quick_terminal", true, "ctrl+alt+space",
         ["ctrl+backquote=unbind", "global:ctrl+alt+space=toggle_quick_terminal"],
         ["ctrl+backquote=unbind", "global:ctrl+alt+space=toggle_quick_terminal"]),
        // A reset takes both lines back, for any action.
        ("toggle_quick_terminal", false, nil, ["ctrl+backquote=unbind", "global:ctrl+alt+space=toggle_quick_terminal"], []),
        ("new_window", false, nil, ["super+n=unbind", "global:shift+super+x=new_window"], []),
        // A hand-written prefix on a default shortcut stays.
        ("new_window", true, nil, ["global:super+n=new_window"], ["global:super+n=new_window"]),
    ] as [(String, Bool, String?, [String], [String])])
    func aGlobalShortcutKeepsItsPrefixAndLeavesNoOrphanLine(
        action: String, isGlobal: Bool, trigger: String?, lines: [String], expected: [String]
    ) throws {
        let merged = KeybindConfigMerger.mergingKeybindOverrides(
            into: ["font-size = 14"] + lines.map { "keybind = \($0)" },
            entries: try shortcuts(action, isGlobal: isGlobal, trigger: trigger)
        )
        #expect(merged == ["font-size = 14"] + expected.map { "keybind = \($0)" })
    }

    /// The first has no modifier that a shortcut needs, and YEN reserves the second.
    @Test(arguments: ["shift+g", "shift+super+j"])
    func anInvalidShortcutIsNotWritten(trigger: String) throws {
        let entries = try shortcuts("new_split:right", trigger: trigger)
        #expect(KeybindConfigMerger.mergingKeybindOverrides(into: [], entries: entries).isEmpty)
    }

    @Test func noRegistryDefaultIsGlobal() {
        // A default config must not install the global event tap or ask for
        // Accessibility, so no shortcut Settings writes by default is global.
        #expect(KeybindRegistry.defaults.allSatisfy { !$0.isGlobal })
    }

    @Test func globalKeyTapNeedsAGlobalKeybindAndAnExistingGrant() {
        #expect(GlobalKeyTapPolicy.shouldEnable(hasGlobalKeybinds: true, isAccessibilityTrusted: true))
        // Without the grant YEN installs nothing: no prompt at launch, no 1 s trust poll.
        #expect(!GlobalKeyTapPolicy.shouldEnable(hasGlobalKeybinds: true, isAccessibilityTrusted: false))
        #expect(!GlobalKeyTapPolicy.shouldEnable(hasGlobalKeybinds: false, isAccessibilityTrusted: true))
    }

    @Test func turningTheToggleOffRemovesAHandWrittenGlobalLine() throws {
        let lines = ["font-size = 14", "keybind = global:ctrl+backquote=toggle_quick_terminal"]
        try withSettingsConfigFile(lines.joined(separator: "\n")) { file in
            ConflictDetector._testSetInstalledKnownAppBundleIDs([])
            defer { ConflictDetector._testSetInstalledKnownAppBundleIDs(nil) }
            let host = GlobalToggleKeybindHost(configPath: file.path)
            let store = SettingsKeybindStore()
            store.host = host
            store._testSetConflictShortcutCache(
                ConflictDetector.CachedShortcuts(systemShortcuts: [], appShortcuts: [], installedKnownAppBundleIDs: [])
            )
            store.load()
            @MainActor func opensFromAnyApp() -> Bool {
                GlobalShortcutSettingsState.make(
                    entries: store.entries, configHasGlobalKeybinds: false, isAccessibilityTrusted: true
                ).quickTerminalOpensFromAnyApp
            }

            #expect(opensFromAnyApp())
            #expect(store.merged(into: lines) == lines)

            store.setGlobal(false, action: GlobalShortcutSettingsState.quickTerminalAction)
            #expect(!opensFromAnyApp())
            #expect(store.merged(into: lines) == ["font-size = 14"])
            #expect(host.changeCount == 1)

            // Setting the state it already has writes nothing.
            store.setGlobal(false, action: GlobalShortcutSettingsState.quickTerminalAction)
            #expect(host.changeCount == 1)
        }
    }

    @Test func globalShortcutSettingsMapsConfigAndTrust() throws {
        let local = KeybindRegistry.defaults
        let quickTerminalGlobal = try shortcuts(GlobalShortcutSettingsState.quickTerminalAction, isGlobal: true)
        let otherGlobal = try shortcuts("new_window", isGlobal: true)

        func state(_ entries: [KeybindEntry], engine: Bool, trusted: Bool) -> GlobalShortcutSettingsState {
            .make(entries: entries, configHasGlobalKeybinds: engine, isAccessibilityTrusted: trusted)
        }
        // No global shortcut: toggle off and no row, granted or not.
        #expect(state(local, engine: false, trusted: false) == .init(quickTerminalOpensFromAnyApp: false, showsAccessibilityRow: false))
        #expect(state(local, engine: false, trusted: true) == .init(quickTerminalOpensFromAnyApp: false, showsAccessibilityRow: false))
        // Quick Terminal global: the row shows until the grant arrives, before the
        // engine has read the written line too.
        #expect(state(quickTerminalGlobal, engine: false, trusted: false) == .init(quickTerminalOpensFromAnyApp: true, showsAccessibilityRow: true))
        #expect(state(quickTerminalGlobal, engine: true, trusted: true) == .init(quickTerminalOpensFromAnyApp: true, showsAccessibilityRow: false))
        // Another global shortcut, from the list or only the engine's answer, also
        // needs the grant, and leaves the toggle off.
        #expect(state(otherGlobal, engine: false, trusted: false) == .init(quickTerminalOpensFromAnyApp: false, showsAccessibilityRow: true))
        #expect(state(local, engine: true, trusted: false) == .init(quickTerminalOpensFromAnyApp: false, showsAccessibilityRow: true))
        #expect(state(local, engine: true, trusted: true) == .init(quickTerminalOpensFromAnyApp: false, showsAccessibilityRow: false))
    }

    @Test func aKeybindValueReadsAsTriggerPrefixAndAction() {
        let command = KeyModifiers(cmd: true)
        let values: [(value: String, trigger: KeyTrigger, action: String, isGlobal: Bool)] = [
            ("super+d=new_split:right", KeyTrigger(modifiers: command, key: "d"), "new_split:right", false),
            ("global:ctrl+alt+space=toggle_quick_terminal",
             KeyTrigger(modifiers: KeyModifiers(ctrl: true, option: true), key: "space"), "toggle_quick_terminal", true),
            // `=` and `+` are keys too.
            ("super+=increase_font_size:1", KeyTrigger(modifiers: command, key: "equal"), "increase_font_size:1", false),
            ("super++=increase_font_size:1", KeyTrigger(modifiers: command, key: "plus"), "increase_font_size:1", false),
            // Only the trigger ignores case.
            ("SUPER+L=MixedCase_Action:Value", KeyTrigger(modifiers: command, key: "l"), "MixedCase_Action:Value", false),
        ]
        for expected in values {
            let parsed = KeybindRegistry.parseConfigLine(expected.value)
            #expect(parsed?.trigger == expected.trigger, "\(expected.value)")
            #expect(parsed?.action == expected.action, "\(expected.value)")
            #expect(parsed?.isGlobal == expected.isGlobal, "\(expected.value)")
        }
        // Settings cannot show a key table or a key sequence, so it leaves those lines alone.
        #expect(KeybindRegistry.parseConfigLine("work/super+d=new_split:right") == nil)
        #expect(KeybindRegistry.parseConfigLine("super+d>n=new_split:right") == nil)
        #expect(KeybindRegistry.parseTrigger("global:ctrl+alt+space") == nil)
    }

    @Test(arguments: [
        ("'", "apostrophe"), ("quote", "apostrophe"), ("/", "slash"), ("[", "left_bracket"), ("\\", "backslash"),
        ("←", "left"), ("→", "right"), ("↑", "up"), ("↓", "down"), ("é", "é"),
    ])
    func aKeyHasOneName(written: String, name: String) {
        #expect(KeybindRegistry.parseTrigger("super+\(written)") == KeyTrigger(modifiers: KeyModifiers(cmd: true), key: name))
    }

    @Test func aKeyWithNoKnownCodeIsWrittenAsItsCharacter() {
        let key = KeybindRegistry.keyDescriptor(forKeyCode: 200, translatedCharacters: nil, displayCharacters: "+").key
        let trigger = KeyTrigger(modifiers: KeyModifiers(cmd: true), key: key)
        #expect(trigger.configString == "super+plus")
        #expect(KeybindRegistry.parseTrigger(trigger.configString) == trigger)
    }

    // MARK: - Config text

    /// Every key a theme sets goes, so that its colors show. Keys are case-sensitive.
    @Test func choosingAThemeReplacesItsLineAndTheColorsThatWouldHideIt() {
        let colors = [
            "background = #000000", "foreground = #ffffff", "cursor-color = #111111", "cursor-text = #111111",
            "selection-background = #111111", "selection-foreground = #111111", "search-background = #111111",
            "search-foreground = #111111", "search-selected-background = #111111",
            "search-selected-foreground = #111111", "bold-color = #ff00ff", "palette = 0=#111111", "palette = 1=#111111",
        ]
        let kept = ["# mine", "", "THEME = Upper Theme", "BACKGROUND = #101010", "font-size = 14"]
        let config = kept + ["theme = old"] + colors + ["theme = older"]
        #expect(SettingsController.configByApplyingTheme("YEN", to: config.joined(separator: "\n"))
            == (kept + ["theme = YEN"]).joined(separator: "\n"))

        #expect(SettingsController.configByApplyingTheme("YEN", to: "font-size = 14") == "font-size = 14\ntheme = YEN")
        #expect(SettingsController.configByApplyingTheme("YEN", to: "") == "theme = YEN")
    }

    @Test func aMergeWritesEachManagedKeyOnceAndKeepsEveryOtherLine() {
        let config = [
            "# user config", "", "FONT-SIZE = 99", "font-size = 12", "  # indented",
            "font-family = JetBrains Mono", "font-family = Symbols Nerd Font", "font-family = Apple Color Emoji",
            "font-size = 14", "theme = Nord", "background = #000000", "palette = 0=#111111", "palette = 1=#222222",
            "background-image = /tmp/x.png", "background-image-fit = contain", "background-image-opacity = 0.45",
            "background-image-position = center", "background-image-repeat = true",
            "unknown-key = keep", "config-file = ./work.yen", "config-file = ./personal.yen",
        ]
        let changed = ManagedConfigDocument(
            settings: [
                .init(key: "font-size", value: "16"),
                .init(key: "font-family", value: "SF Mono"),
                .init(key: "cursor-style", value: "block"),
            ],
            hasSelectedTheme: false,
            hasBackgroundImage: false
        )
        // Only the first font is the picker's; the rest is the user's fallback chain.
        #expect(changed.merged(intoExistingLines: config) == [
            "# user config", "", "FONT-SIZE = 99", "font-size = 16", "  # indented",
            "font-family = SF Mono", "font-family = Symbols Nerd Font", "font-family = Apple Color Emoji",
            "background = #000000", "palette = 0=#111111", "palette = 1=#222222",
            "unknown-key = keep", "config-file = ./work.yen", "config-file = ./personal.yen",
            "cursor-style = block",
        ])

        // With a theme and an image chosen, only the colors go.
        let themed = ManagedConfigDocument(settings: [], hasSelectedTheme: true, hasBackgroundImage: true)
        #expect(themed.merged(intoExistingLines: config)
            == config.filter { !$0.hasPrefix("background = ") && !$0.hasPrefix("palette = ") })
    }

    // MARK: - Values

    private var writtenLines: [String] {
        controller.managedSettingsListForTesting().map { "\($0) = \($1)" }
    }

    /// A value in the file, and what Settings would write for the control that shows it.
    @Test(arguments: [
        ("font-size", "12.5", "13"),
        ("font-size", "\"18\"", "18"),
        ("font-size", "99", "32"),
        ("font-size", "-inf", "8"),
        // `Double("nan")` parses. A size that never normalizes to itself made the
        // setter assign again without end, and the app aborted at launch.
        ("font-size", "nan", "13"),
        // The engine compares the case of a name, reports a value it does not know
        // and uses its default, so Settings shows the default as well.
        ("cursor-style", "bar", "bar"),
        ("cursor-style", "BAR", "block"),
        ("cursor-style", "underline", "underline"),
        ("cursor-style", "block_hollow", "block"),
        ("cursor-style-blink", "false", "false"),
        ("cursor-style-blink", "0", "false"),
        ("cursor-style-blink", "F", "false"),
        ("cursor-style-blink", "FALSE", "true"),
        ("cursor-style-blink", "maybe", "true"),
        ("copy-on-select", "false", "false"),
        ("copy-on-select", "true", "both"),
        ("copy-on-select", "CLIPBOARD", "both"),
        // Neither value copies to the clipboard that every app reads.
        ("copy-on-select", "none", "false"),
        ("copy-on-select", "primary", "false"),
        ("copy-on-select", "clipbord", "both"),
        ("copy-on-select", "FALSE", "both"),
        ("scrollbar", "never", "never"),
        ("scrollbar", "NEVER", "system"),
        ("scrollbar", "legacy", "system"),
        ("notify-on-command-finish", "unfocused", "unfocused"),
        ("notify-on-command-finish", "UnFocused", "never"),
        ("notify-on-command-finish", "always", "always"),
        ("notify-on-command-finish", "sometimes", "never"),
        ("notify-on-command-finish-action", "no-bell, notify", "no-bell,notify"),
        ("notify-on-command-finish-action", "NO-BELL,NOTIFY", "bell,no-notify"),
        ("notify-on-command-finish-action", "true", "bell,notify"),
        ("notify-on-command-finish-action", "false", "no-bell,no-notify"),
        ("notify-on-command-finish-action", "no-bell,no-notify", "no-bell,no-notify"),
        ("notify-on-command-finish-action", "notify", "bell,notify"),
        ("notify-on-command-finish-action", "no-bell,ring", "bell,no-notify"),
        ("notify-on-command-finish-after", "0", "0"),
        ("notify-on-command-finish-after", "500ms", "500ms"),
        ("notify-on-command-finish-after", "1w", "1w"),
        ("notify-on-command-finish-after", "9S", "5s"),
        ("notify-on-command-finish-after", "soon", "5s"),
        ("background-opacity", "0.62", "0.60"),
        ("background-opacity", "0.625", "0.65"),
        ("background-opacity", "0.05", "0.10"),
        ("background-opacity", "5", "1.00"),
        ("background-opacity", "nan", "1.00"),
        ("background-opacity", "abc", "1.00"),
        ("window-padding-x", "17", "17"),
        ("window-padding-x", "900", "50"),
        ("window-padding-y", "-4", "0"),
        ("window-padding-y", "2,4", "2"),
        ("window-save-state", "never", "always"),
        ("background-image", "\"/Users/dev/Pictures/space bg.png\"", "\"/Users/dev/Pictures/space bg.png\""),
        ("theme", "\"Mixed Case Theme\"", "Mixed Case Theme"),
    ])
    func aConfigValueReadsAsASupportedChoice(key: String, value: String, written: String) {
        defer { controller.loadConfigForTesting() }
        controller.applyConfigContentsForTesting("\(key) = \(value)")
        #expect(writtenLines.filter { $0.hasPrefix("\(key) = ") } == ["\(key) = \(written)"])
    }

    /// The panel shows whole seconds, and replaces the spelling only when the user changes them.
    @Test(arguments: [("0", 0), ("500ms", 1), ("1m30s", 90), ("1w", 604_800), ("9999999s", 999_999)])
    func aCommandFinishDelayShowsInSeconds(value: String, seconds: Int) throws {
        try withSettingsConfigFile("notify-on-command-finish-after = \(value)") { _ in
            #expect(controller.notifyOnCommandFinishAfterSeconds == seconds)
            controller.notifyOnCommandFinishAfterSeconds = 2
            #expect(writtenLines.contains("notify-on-command-finish-after = 2s"))
        }
    }

    @Test func aKeyThatLeavesTheFileReturnsToItsDefault() {
        defer { controller.loadConfigForTesting() }
        let config = [
            "font-family = Menlo", "font-size = 20", "cursor-style = underline", "cursor-style-blink = false",
            "copy-on-select = false", "scrollbar = never", "notify-on-command-finish = always",
            "notify-on-command-finish-action = no-bell,notify", "notify-on-command-finish-after = 42s",
            "background-opacity = 0.65", "window-padding-x = 17", "window-padding-y = 19", "window-save-state = always",
            "background-image = \"/Users/dev/Pictures/bg.png\"", "background-image-fit = cover",
            "background-image-opacity = 1.0", "background-image-repeat = false", "theme = Custom Theme",
        ]
        controller.applyConfigContentsForTesting(config.joined(separator: "\n"))
        #expect(writtenLines == config)

        // The engine's keys are case-sensitive, so these set nothing.
        controller.applyConfigContentsForTesting("FONT-SIZE = 20\nTHEME = Upper Theme")
        #expect(writtenLines == [
            "font-family = JetBrains Mono", "font-size = 13", "cursor-style = block", "cursor-style-blink = true",
            "copy-on-select = both", "scrollbar = system", "notify-on-command-finish = never",
            "notify-on-command-finish-action = bell,no-notify", "notify-on-command-finish-after = 5s",
            "background-opacity = 1.00", "window-padding-x = 2", "window-padding-y = 2", "window-save-state = always",
        ])
    }

    /// A lone empty value clears what came before it, the first font is the main one,
    /// and the last line of any other key decides.
    @Test func repeatedValuesReadAsTheEngineReadsThem() {
        defer { controller.loadConfigForTesting() }
        controller.applyConfigContentsForTesting(
            """
            font-family = Menlo
            font-family = ""
            font-family = "Fira Code"
            font-family = Symbols Nerd Font
            theme = "First"
            theme = "Last"
            """
        )
        #expect(controller.fontFamily == "Fira Code")
        #expect(controller.selectedTheme == "Last")
        #expect(SettingsController.extractThemeName(from: "theme = First\ntheme = Last") == "Last")
        #expect(SettingsController.extractThemeName(from: "theme = First\ntheme =") == "")
    }

    // MARK: - The file

    /// A write changes only what the panel changed. Every other line stays as the user
    /// wrote it, also when it names a key that Settings manages.
    @Test(arguments: [
        ("# hand-written\nfont-size = 13.5\nwindow-padding-x = 2,4\ncursor-style = block_hollow\nbackground-opacity = 0.93\n", 14),
        ("font-size = 12.5\nfont-size = 14.5", 15),
        ("theme = Nord\nbackground = #000000\npalette = 0=#111111", 13),
        ("background-image = /tmp/yen-no-such-image.png\nbackground-image-fit = contain\nbackground-image-opacity = 0.4", 13),
        ("shell-integration-features = cursor:blink, sudo\nshell-integration-features = no-title", 13),
        // The engine ends a line at a line feed only, so what follows another
        // separator in a comment is still the comment.
        ("font-size = 12\n# \u{2028}font-size = 40\n# \u{2029}font-size = 40\n# \u{85}font-size = 40"
            + "\n# \u{0B}font-size = 40\n# \u{0C}font-size = 40\n# \rfont-size = 40", 12),
    ])
    func anUnrelatedEditKeepsEveryOtherLine(contents: String, fontSize: Double) throws {
        try withSettingsConfigFile("window-save-state = never\n" + contents) { file in
            #expect(controller.fontSize == fontSize)
            controller.cursorBlink = false
            let saved = try String(contentsOf: file, encoding: .utf8)
            // Restored windows need this one key, so every write sets it.
            #expect(saved == "window-save-state = always\n" + contents + "\ncursor-style-blink = false")
        }
    }

    @Test func editingASettingReplacesItsHandWrittenLines() throws {
        try withSettingsConfigFile("window-save-state = always\nfont-size = 13.5\nwindow-padding-x = 2,4\nfont-size = 12.5") { file in
            controller.fontSize = 16
            let saved = try String(contentsOf: file, encoding: .utf8)
            #expect(saved == "window-save-state = always\nfont-size = 16\nwindow-padding-x = 2,4")
        }
    }

    @Test func aConfigFileThatCannotBeReadIsNeverReplaced() throws {
        try withSettingsConfigFile { file in
            let latin = Data([0x23, 0xE9, 0x0A]) + Data("font-size = 12\n".utf8)
            try latin.write(to: file)

            controller.cursorBlink.toggle()

            #expect(try Data(contentsOf: file) == latin)
            #expect(controller.statusMessage.hasPrefix("Apply failed: Could not read config.yen"))
            #expect(controller.statusSeverity == .error)
        }
    }

    /// The Scratchpad and the whole-window background read these values while
    /// Settings is closed.
    @Test func aReloadWhileSettingsIsClosedReadsTheConfigValues() throws {
        try withSettingsConfigFile("copy-on-select = both\n") { file in
            #expect(controller.copyOnSelect)

            let edited = "copy-on-select = false\nbackground-opacity = 0.5\n"
            try edited.write(to: file, atomically: true, encoding: .utf8)
            NotificationCenter.default.post(name: .yenConfigDidReload, object: nil)

            #expect(!controller.copyOnSelect)
            #expect(controller.backgroundOpacity == 0.5)
            #expect(try String(contentsOf: file, encoding: .utf8) == edited)
        }
    }

    /// A whole-window image is drawn behind the terminals, so their own copy of the
    /// config hides the background. With an image in each split they draw it.
    @Test func theRuntimeConfigHidesTheTerminalBackgroundOnlyBehindAWholeWindowImage() throws {
        let contents = """
            # mine
            background-opacity = 0.65
            BACKGROUND-OPACITY = 1
            background-image = "/Users/dev/Pictures/space bg.png"
            window-save-state = always
            """
        try withSettingsConfigFile(contents) { file in
            let runtime = file.deletingLastPathComponent()
                .appendingPathComponent(".yen-whole-window-background-runtime.yen", isDirectory: false)
            let written = try controller.writeSurfaceBackgroundRuntimeConfig(useWholeWindowOverride: true)
            #expect(written == runtime.path)
            let hidden = try String(contentsOf: runtime, encoding: .utf8)
            // The engine takes the last line of a key, so these 2 hide the background.
            #expect(hidden == contents + "\nbackground-opacity = 0.0\nbackground-image-opacity = 0.0")

            try controller.writeSurfaceBackgroundRuntimeConfig(useWholeWindowOverride: false)
            #expect(try String(contentsOf: runtime, encoding: .utf8) == contents)
        }
    }

    @Test func anImageInAnUnsupportedFormatShowsAWarning() throws {
        try withSettingsConfigFile { file in
            let source = try TestImage.write(.tiff, to: file.deletingLastPathComponent().appendingPathComponent("image.tiff"))
            controller.backgroundImagePath = source.path

            #expect(controller.backgroundImagePreview != nil)
            #expect(controller.backgroundImageIssueDescription == "Unsupported format; use PNG or JPEG.")
        }
    }
}

@MainActor
private final class GlobalToggleKeybindHost: SettingsKeybindHost {
    let keybindConfigPath: String
    let keybindShortcutsPaneIsSelected = true
    let keybindSettingsWindowIsVisible = true
    private(set) var changeCount = 0

    init(configPath: String) {
        keybindConfigPath = configPath
    }

    func keybindShowStatus(_ message: String, severity: SettingsStatusSeverity, duration: TimeInterval) {}

    func keybindEntriesDidChange() {
        changeCount += 1
    }
}
