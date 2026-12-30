import AppKit
import GhosttyVt
import Testing
@testable import YenVT

/// Configuration files in a folder of their own, never the person's.
@MainActor
struct SettingsFixture {
    let root: URL

    init() throws {
        root = Fixture.scratch.appendingPathComponent("settings-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root.appendingPathComponent("themes"), withIntermediateDirectories: true)
    }

    func write(_ name: String, _ text: String) throws {
        try Data(text.utf8).write(to: root.appendingPathComponent(name))
    }

    /// The settings of one configuration text.
    func load(_ text: String, fallbacks: FallbackFonts = TextReference.fallbacks) throws -> HostSettings {
        try write("config.yen", text)
        let roots = ConfigurationRoots(environment: ["YEN_CONFIG_PATH": root.path + "/config.yen", "HOME": root.path],
                                       homeDirectory: root.path, applicationSupportDirectory: root.path,
                                       bundleIdentifier: "com.yenchat.vt-tests")
        let host = ConfigurationValues.Host(
            home: Array(root.path.utf8), accountShell: Array("/bin/zsh".utf8), accountHome: Array(root.path.utf8),
            shell: nil, startedFromCommandLine: false, clickInterval: 500, channel: .stable)
        return HostSettings.load(roots, themes: .init(user: root.path + "/themes", bundled: nil, home: root.path),
                                 fallbacks: fallbacks, host: host)
    }
}

@MainActor
struct HostSettingsTests {
    private static func color(_ value: UInt32) -> YenVT.RGBColor {
        .init(red: UInt8(value >> 16 & 255), green: UInt8(value >> 8 & 255), blue: UInt8(value & 255))
    }

    private static func rgb(_ value: UInt32) -> RGB {
        RGB(UInt8(value >> 16 & 255), UInt8(value >> 8 & 255), UInt8(value & 255))
    }

    // MARK: Loading

    @Test func bothAppearancesUseTheFontsOfTheApp() throws {
        let settings = try SettingsFixture().load("font-size = 15")
        for resolved in [settings.light, settings.dark] {
            #expect(resolved.face.settings.styles.fallbacks === TextReference.fallbacks)
        }
    }

    @Test func eachAppearanceUsesItsOwnThemeUnderTheSameUserSettings() throws {
        let files = try SettingsFixture()
        try files.write("themes/Day", "background = #ffffff\npalette = 1=#aa0000\ncursor-style = bar\n")
        try files.write("themes/Night", "background = #101010\npalette = 1=#ff5555\n")
        try files.write("extra", "foreground = #123456\n")
        let settings = try files.load("theme = light:Day,dark:Night\nconfig-file = extra\npalette = 2=#00ff00\n")
        #expect(settings.light.theme?.background == Self.color(0xffffff))
        #expect(settings.dark.theme?.background == Self.color(0x101010))
        #expect(settings.light.theme?.palette == [1: Self.color(0xaa0000), 2: Self.color(0x00ff00)])
        #expect(settings.dark.theme?.palette == [1: Self.color(0xff5555), 2: Self.color(0x00ff00)])
        #expect(settings.light.values.cursorStyle == .bar && settings.dark.values.cursorStyle == .block)
        for side in [settings.light, settings.dark] {
            #expect(side.theme?.foreground == Self.color(0x123456))
            // Config.zig finalize: a pair of different themes turns `auto` into `system`.
            #expect(side.values.windowTheme == .system)
        }
    }

    /// The words and order of the engine in the app (TypedConfigTests) and in `+validate-config` (CLIAnswersTests).
    @Test func thePersonLearnsWhatIsWrongInTheFiles() throws {
        let files = try SettingsFixture()
        let path = files.root.path
        try files.write("themes/Day", "background = #ffffff\n")
        let settings = try files.load("""
            theme = light:Day,dark:Nig\u{e9}t
            font-size = big
            nothing = 1
            config-file = missing
            """)
        let bad = ["font-size: invalid value \"big\"", "nothing: unknown field"]
        let include = "error opening config-file \(path)/missing: error.FileNotFound"
        #expect(settings.errors(.light) == bad + [include])
        let theme = "theme \"Nig\u{e9}t\" not found, tried path \"\(path)/themes/Nig\u{e9}t\""
        #expect(settings.errors(.dark) == ["\(path)/config.yen:2:" + bad[0], "\(path)/config.yen:3:" + bad[1], include, theme])
        #expect(try files.load("font-size = 14\n").errors(.light).isEmpty)
    }

    /// Only YEN ends the reading at 4 MB, so only YEN can tell it.
    @Test func thePersonLearnsThatAFileIsTooLarge() throws {
        let errors = try SettingsFixture().load(String(repeating: "# a comment that fills the file\n", count: 140_000)).errors(.light)
        #expect(errors.count == 1 && errors.first?.hasSuffix("the rest of it is not read") == true)
    }

    @Test func theSameThemeThroughTheHomeFolderIsNotAPair() throws {
        let files = try SettingsFixture()
        try files.write("themes/One", "background = #222222\n")
        // The engine compares the names after it expands `~/`.
        let settings = try files.load("theme = light:~/themes/One,dark:\(files.root.path)/themes/One\n")
        #expect(settings.light.theme?.background == Self.color(0x222222))
        #expect(settings.dark.values.windowTheme == .auto)
    }

    @Test func theCLIAndHostCompareThemeNamesAfterHomeExpansion() throws {
        let files = try SettingsFixture(), home = files.root.path
        try files.write("themes/One", "background = #222222\n")
        try files.write("themes/Two", "background = #222222\n")
        let environment = ["HOME": home, "YEN_CONFIG_PATH": home + "/config.yen"]
        let roots = ConfigurationRoots(environment: environment, homeDirectory: home,
                                       applicationSupportDirectory: home, bundleIdentifier: nil)
        let system = CLISystem(arguments: [], environment: environment, version: "2",
                               host: .current(environment: environment, channel: .stable), support: home, resources: nil)
        for name in ["One", "Two"] {
            let settings = try files.load("theme = light:~/themes/One,dark:\(home)/themes/\(name)\n")
            let cli = CLIConfiguration(roots.read(), system, isDefault: false)
            #expect(cli.resolution.values.windowTheme == (name == "One" ? .auto : .system))
            #expect(cli.resolution.values.windowTheme == settings.dark.values.windowTheme)
        }
    }

    @Test func theCLIAndHostUseTheReplacementThemeDirectoryBeforeTheBundle() throws {
        let files = try SettingsFixture(), home = files.root.path
        try files.write("config.yen", "theme = One\n")
        try files.write("themes/One", "background = #222222\n")
        try FileManager.default.createDirectory(at: files.root.appending(path: "yen/themes"), withIntermediateDirectories: true)
        try files.write("yen/themes/One", "background = #333333\n")
        for replacement in [home, ""] {
            let environment = ["YEN_CONFIG_PATH": home + "/config.yen", "HOME": home, "YEN_RESOURCES_DIR": replacement]
            let roots = ConfigurationRoots(environment: environment, homeDirectory: home,
                                           applicationSupportDirectory: home, bundleIdentifier: nil)
            let system = CLISystem(arguments: [], environment: environment, version: "2",
                                   host: .current(environment: environment, channel: .stable), support: home, resources: home + "/yen")
            let cli = CLIConfiguration(roots.read(), system, isDefault: false)
            let settings = HostSettings.load(arguments: [], fallbacks: TextReference.fallbacks, resources: home,
                                             bundleIdentifier: nil, environment: environment)
            let color = Self.color(replacement.isEmpty ? 0x333333 : 0x222222)
            #expect(cli.theme.file.colors.background == color)
            #expect(settings.light.theme?.background == color)
            #expect(settings.dark.theme?.background == color)
        }
    }

    @Test func aPaneGetsEverySettingItUses() throws {
        let settings = try SettingsFixture().load("""
            font-size = 15.5
            font-feature = -calt
            font-variation = wght=600
            window-padding-x = 3,7
            window-padding-y = 4
            window-padding-balance = equal
            scrollback-limit-bytes = 1000000
            scrollback-limit-lines = 200
            macos-option-as-alt = left
            cursor-style = underline
            cursor-style-blink = false
            cursor-color = cell-foreground
            cursor-text = #010203
            selection-foreground = cell-background
            selection-background = #040506
            wait-after-command = true
            abnormal-command-exit-runtime = 40
            keybind = clear
            keybind = ctrl+a=new_tab
            title = Fixed
            """).dark
        #expect(settings.face.points == 15.5)
        #expect(settings.face.settings.features.resolved(includingDefaults: false).count == 1)
        #expect(settings.face.settings.styles.variations[.regular].map(\.value) == [600])
        #expect(NSEdgeInsetsEqual(settings.padding, NSEdgeInsets(top: 4, left: 3, bottom: 4, right: 7)))
        #expect(settings.values.windowPaddingBalance == .equal)
        #expect(settings.scrollback == ScrollbackLimits(maxBytes: 1_000_000, maxLines: 200))
        #expect(settings.optionAsAlt == .left)
        #expect(settings.values.cursorStyle == .underline && settings.cursorBlink == false)
        #expect(settings.theme?.cursorColors == CursorColors(fill: .cellForeground, text: .rgb(Self.color(0x010203))))
        #expect(settings.theme?.selectionColors
                == SelectionColors(foreground: .cellBackground, background: .rgb(Self.color(0x040506))))
        #expect(settings.waitAfterCommand && settings.abnormalExit == .milliseconds(40))
        #expect(settings.bindings.binding(for: KeyInput(key: GHOSTTY_KEY_A, mods: UInt16(GHOSTTY_MODS_CTRL),
                                                        unshifted: 97)) != nil)
        #expect(settings.bindings.binding(for: KeyInput(key: GHOSTTY_KEY_T, mods: UInt16(GHOSTTY_MODS_SUPER),
                                                        unshifted: 116)) == nil)
        #expect(settings.values.title == "Fixed")
    }

    @Test func unsetLimitsAreTheEngineDefaults() throws {
        let settings = try SettingsFixture().load("font-size = 9999\n").light
        // Config.zig: 50 MB of scrollback and no line limit; Surface.zig updateConfig: 1 to 255 points.
        #expect(settings.scrollback == ScrollbackLimits(maxBytes: 50_000_000, maxLines: nil))
        #expect(settings.face.points == 255)
        let open = try SettingsFixture().load("scrollback-limit-bytes = unlimited\n").light
        #expect(open.scrollback.maxBytes == .max)
    }

    @Test func aPaneGetsEveryPointerSelectionAndLinkSetting() throws {
        let settings = try SettingsFixture().load("""
            selection-clear-on-typing = false
            selection-clear-on-copy = true
            selection-word-chars = ;,
            clipboard-trim-trailing-spaces = false
            copy-on-select = clipboard
            scroll-to-bottom = no-keystroke,output
            vt-kam-allowed = true
            clipboard-codepoint-map = U+2500-U+2502=U+002D
            clipboard-codepoint-map = U+2503=pipe
            clipboard-paste-protection = false
            clipboard-paste-bracketed-safe = false
            clipboard-read = deny
            clipboard-write = ask
            click-repeat-interval = 250
            mouse-reporting = false
            mouse-shift-capture = true
            mouse-scroll-multiplier = precision:0.5,discrete:20000
            mouse-hide-while-typing = true
            right-click-action = copy-or-paste
            middle-click-action = clipboard-paste
            cursor-click-to-move = false
            link-url = false
            link-osc8 = false
            link-previews = osc8
            desktop-notifications = false
            vt-window-resize-allowed = true
            """).dark
        var expected = InputSettings()
        expected.clearsSelectionOnTyping = false
        expected.clearsSelectionOnCopy = true
        // Config.zig SelectionWordChars: U+0000 always ends a word.
        expected.wordBoundaries = [0, 0x3b, 0x2c]
        expected.trimsCopiedSpaces = false
        expected.copyOnSelect = .clipboard
        expected.scrollsToBottomOnKeystroke = false
        expected.scrollsToBottomOnOutput = true
        expected.allowsKeyboardLock = true
        expected.copiedCodepoints = [.init(range: 0x2500...0x2502, text: "-"), .init(range: 0x2503...0x2503, text: "pipe")]
        expected.protectsPaste = false
        expected.trustsBracketedPaste = false
        expected.clickIntervalNs = 250_000_000
        expected.reportsMouse = false
        // Surface.zig mouseShiftCapture: a program can still refuse `true` and ask for `false`.
        expected.shiftCapture = .unlessRefused
        // Config.zig finalize limits each part to 0.01...10000.
        expected.scrollMultiplier = .init(precise: 0.5, discrete: 10_000)
        expected.hidesPointerWhileTyping = true
        expected.rightClick = .copyOrPaste
        expected.middleClick = .clipboard
        expected.movesCursorOnClick = false
        expected.matchesURLs = false
        expected.followsHyperlinks = false
        expected.linkPreviews = .hyperlinks
        #expect(settings.input == expected)
        #expect(!settings.notifications && settings.windowResizeAllowed)
        #expect(settings.values.clipboardRead == .deny && settings.values.clipboardWrite == .ask)
    }

    @Test func unsetPointerSettingsAreTheEngineDefaults() throws {
        let settings = try SettingsFixture().load("").dark
        var expected = InputSettings()
        expected.wordBoundaries = [0] + " \t'\"│`|:;,()[]{}<>$".unicodeScalars.map(\.value)
        #expect(settings.input == expected)
        #expect(settings.notifications && !settings.windowResizeAllowed)
    }

    @Test func everyChoiceOfAPointerSettingReachesThePane() throws {
        func inputs(_ key: String, _ values: [String]) throws -> [InputSettings] {
            try values.map { try SettingsFixture().load("\(key) = \($0)\n").dark.input }
        }
        #expect(try inputs("mouse-shift-capture", ["false", "true", "always", "never"]).map(\.shiftCapture)
                == [.whenRequested, .unlessRefused, .always, .never])
        #expect(try inputs("copy-on-select", ["none", "primary", "clipboard", "both"]).map(\.copyOnSelect)
                == [.none, .primary, .clipboard, .both])
        #expect(try inputs("right-click-action", ["ignore", "paste", "copy", "copy-or-paste", "context-menu"]).map(\.rightClick)
                == [.ignore, .paste, .copy, .copyOrPaste, .menu])
        #expect(try inputs("middle-click-action", ["primary-paste", "clipboard-paste", "ignore"]).map(\.middleClick)
                == [.selection, .clipboard, .ignore])
        #expect(try inputs("link-previews", ["false", "true", "osc8"]).map(\.linkPreviews) == [.none, .all, .hyperlinks])
    }

    // MARK: A live pane

    /// login(1) can print lines of its own before the script's.
    private func color(of text: String, in frame: FrameModel) -> RGB? {
        frame.lines.lazy.flatMap(\.cells).first { $0.text == text }?.foreground
    }

    private func live(_ script: String, _ text: String, _ files: SettingsFixture) async throws -> HostFixture {
        let host = try HostFixture(script + "; printf READY; sleep 60", settings: files.load(text))
        _ = host.pane.resize(to: CGSize(width: 400, height: 200), scale: 2)
        host.pane.start()
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("READY") })
        return host
    }

    @Test func aReloadChangesTheColorsAndCursorOfALivePane() async throws {
        let files = try SettingsFixture()
        let host = try await live(#"printf '\033[31m@\033[0m'"#, """
            foreground = #111111
            background = #222222
            palette = 1=#333333
            cursor-color = #444444
            cursor-style = bar
            """, files)
        defer { host.pane.close() }
        let pane = try #require(host.pane.pane)
        let first = try pane.capture()
        #expect(first.foreground == Self.rgb(0x111111) && first.background == Self.rgb(0x222222))
        #expect(color(of: "@", in: first) == Self.rgb(0x333333))
        #expect(first.cursorColor == Self.rgb(0x444444) && first.cursor?.style == GHOSTTY_CURSOR_STYLE_BAR.rawValue)

        host.pane.apply(try files.load("""
            background = #555555
            selection-background = #666666
            cursor-style = underline
            cursor-style-blink = false
            """))
        let second = try pane.capture()
        #expect(second.foreground == Self.rgb(0xffffff) && second.background == Self.rgb(0x555555))
        // Color 1 goes back to the engine's own red (src/terminal/color.zig default).
        #expect(color(of: "@", in: second) == Self.rgb(0xcc6666))
        #expect(second.cursorColor == nil)
        #expect(second.cursor?.style == GHOSTTY_CURSOR_STYLE_UNDERLINE.rawValue && second.cursor?.blinking == false)
        #expect(second.selectionColors.background == .rgb(Self.color(0x666666)))
    }

    @Test func aReloadFitsTheGridToANewFontSizeAndPadding() async throws {
        let files = try SettingsFixture()
        let host = try await live("true", "font-size = 13\n", files)
        defer { host.pane.close() }
        let pane = try #require(host.pane.pane)
        let before = pane.geometry
        host.pane.apply(try files.load("font-size = 26\nwindow-padding-x = 40\n"))
        let layout = try #require(try PhysicalPaneLayout(
            data: HostFixture.settings().dark.face.data, points: 26, scale: 2, size: CGSize(width: 400, height: 200),
            insets: NSEdgeInsets(top: 2, left: 40, bottom: 2, right: 40)))
        #expect(pane.geometry.cols == layout.geometry.grid.cols && pane.geometry.rows == layout.geometry.grid.rows)
        #expect(pane.geometry.cellWidth > before.cellWidth)
        #expect(host.pane.content?.physical?.points == 26)
        #expect(host.recorder.events.last { if case .cellSize = $0 { true } else { false } }
                == .cellSize(width: pane.geometry.cellWidth, height: pane.geometry.cellHeight))
    }

    @Test func aReloadChangesTheKeysAndThePointerOfALivePane() async throws {
        let files = try SettingsFixture()
        let host = try await live("true", "mouse-reporting = false\n", files)
        defer { host.pane.close() }
        #expect(host.pane.pane?.inputSettings.reportsMouse == false)
        host.pane.apply(try files.load("click-repeat-interval = 250\nkeybind = ctrl+a=new_tab\n"))
        #expect(host.pane.pane?.inputSettings.reportsMouse == true)
        #expect(host.pane.pane?.inputSettings.clickIntervalNs == 250_000_000)
        #expect(host.pane.send(.letter("a", UInt16(GHOSTTY_MODS_CTRL))))
        #expect(host.recorder.actions == [.newTab])
    }

    @Test func aChosenFontSizeSurvivesAReload() async throws {
        let files = try SettingsFixture()
        let host = try await live("true", "font-size = 13\n", files)
        defer { host.pane.close() }
        host.pane.setFontSize(20)
        #expect(host.pane.content?.physical?.points == 20)
        host.pane.apply(try files.load("font-size = 15\n"))
        #expect(host.pane.content?.physical?.points == 20)
        host.pane.setFontSize(nil)
        #expect(host.pane.content?.physical?.points == 15)
        host.pane.apply(try files.load("font-size = 17\n"))
        #expect(host.pane.content?.physical?.points == 17)
        host.pane.setFontSize(400)
        #expect(host.pane.content?.physical?.points == 255)
    }

    @Test func anAppearanceChangeUsesTheOtherThemeAndTellsTheProgram() async throws {
        let files = try SettingsFixture()
        try files.write("themes/Day", "background = #ffffff\n")
        try files.write("themes/Night", "background = #101010\n")
        let host = try HostFixture(#"stty -echo raw; printf '\033[?2031hREADY'; cat -v"#,
                                   settings: files.load("theme = light:Day,dark:Night\n"))
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("READY") })
        #expect(try host.pane.pane?.capture().background == Self.rgb(0x101010))
        host.pane.setScheme(.light)
        #expect(try host.pane.pane?.capture().background == Self.rgb(0xffffff))
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("^[[?997;2n") })
        for _ in 0..<3 { host.pane.apply(try files.load("theme = light:Day,dark:Night\n")) }
        host.pane.send(text: "!")
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("!") })
        let output = host.pane.text(visibleOnly: false).filter { !$0.isWhitespace }
        #expect(output.hasSuffix("READY^[[?997;2n!"), "\(output)")
    }

    /// YEN's engine puts the configured cursor back on a reload (src/termio/stream_handler.zig changeConfig),
    /// but never inside a sequence that the program is still sending.
    @Test(arguments: ["", "\u{1B}[3"]) func aReloadTakesTheCursorBackFromAProgram(unfinished: String) async throws {
        let files = try SettingsFixture()
        let host = try await live("true", "", files)
        defer { host.pane.close() }
        let pane = try #require(host.pane.pane)
        pane.core.write(Array(("\u{1B}[H\u{1B}[2J\u{1B}[5 q" + unfinished).utf8))
        #expect(try pane.capture().cursor?.style == GHOSTTY_CURSOR_STYLE_BAR.rawValue)
        host.pane.apply(try files.load("cursor-style = underline\ncursor-style-blink = false\npalette = 1=#123456\n"))
        pane.core.write(Array((unfinished.isEmpty ? "\u{1B}[31m@" : "1m@").utf8))
        let frame = try pane.capture()
        #expect(frame.cursor?.style == GHOSTTY_CURSOR_STYLE_UNDERLINE.rawValue && frame.cursor?.blinking == false)
        #expect(color(of: "@", in: frame) == Self.rgb(0x123456))
    }

    /// Only what the person sends is dropped (src/Surface.zig queueIo); the report comes from the terminal (src/termio/Termio.zig).
    @Test func aReadOnlyPaneStillTellsTheProgramAboutTheAppearance() async throws {
        let host = try HostFixture(#"stty -echo raw; printf '\033[?2031hREADY'; exec cat -vu"#, settings: SettingsFixture().load(""))
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("READY") })
        host.pane.pane?.readOnly = true
        host.pane.setScheme(.light)
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("^[[?997;2n") })
    }

    /// The engine keeps at least 1 cell (src/renderer/size.zig GridSize.update).
    @Test func aPaneStartsWhenThePaddingLeavesNoRoom() async throws {
        let files = try SettingsFixture()
        let host = try HostFixture("stty size; read line; stty size", settings: files.load("window-padding-x = 500\n"))
        defer { host.pane.close() }
        let small = CGSize(width: 400, height: 200)
        _ = host.pane.resize(to: small, scale: 2)
        let pane = try #require(host.pane.start())
        let rows = pane.geometry.rows
        #expect(pane.geometry.cols == 1 && rows > 1)
        #expect(host.pane.view.frame.size == small)
        // Without the padding the pane gets its room back.
        host.pane.apply(try files.load(""))
        #expect(pane.geometry.cols > 40 && pane.geometry.rows == rows)
        host.pane.send(text: "\n")
        #expect(await host.until { host.closed == [true] })
        #expect(host.pane.text(visibleOnly: false).contains("\(rows) \(pane.geometry.cols)"))
    }

    @Test func settingsWithoutAFileEqualAnEmptyFile() throws {
        let font = try HostFixture.settings().dark.face.data
        let plain = HostSettings(font: font, fallbacks: TextReference.fallbacks).dark, empty = try SettingsFixture().load("").dark
        #expect(plain.scrollback == empty.scrollback)
        for layout in ["com.apple.keylayout.US", "com.apple.keylayout.German"] {
            #expect(plain.option.resolved(layoutID: layout) == empty.option.resolved(layoutID: layout))
        }
        #expect(plain.input == empty.input && plain.face.points == empty.face.points)
        #expect(HostSettings(font: font, points: 20, fallbacks: TextReference.fallbacks).light.face.points == 20)
    }

    @Test func aConfiguredTitleHidesTheTitlesOfPrograms() async throws {
        let files = try SettingsFixture()
        let host = try await live(#"printf '\033]7;file://localhost/tmp\007\033]2;program\007'"#, "title = Fixed\n", files)
        defer { host.pane.close() }
        host.pane.apply(try files.load("title = Changed\n"))
        let titles = host.recorder.events.compactMap { if case .title(let title) = $0 { title } else { nil } }
        #expect(titles == ["Fixed", "Changed"])
    }

    @Test func aGeneratedPaletteKeepsOnlyTheConfiguredColors() async throws {
        let files = try SettingsFixture()
        let script = #"printf '\033[38;5;20m@\033[38;5;21m~\033[0m'"#
        let colors = "palette = 1=#ff0000\npalette = 20=#abcdef\n"
        let host = try await live(script, colors + "palette-generate = true\n", files)
        defer { host.pane.close() }
        let pane = try #require(host.pane.pane)
        let generated = try pane.capture()
        #expect(color(of: "@", in: generated) == Self.rgb(0xabcdef))
        host.pane.apply(try files.load(colors))
        let plain = try pane.capture()
        // The xterm cube holds #0000ff at index 21.
        #expect(color(of: "~", in: plain) == Self.rgb(0x0000ff) && color(of: "~", in: generated) != Self.rgb(0x0000ff))
    }

    /// src/terminal/color.zig generate256Color: the cube starts at the darker default color unless it is harmonious.
    @Test func aHarmoniousPaletteOfALightThemeStartsAtTheBackground() async throws {
        let files = try SettingsFixture()
        let theme = "background = #ffffff\nforeground = #000000\npalette = 1=#aa0000\npalette-generate = true\n"
        let host = try await live(#"printf '\033[38;5;16m@\033[0m'"#, theme, files)
        defer { host.pane.close() }
        let pane = try #require(host.pane.pane)
        #expect(color(of: "@", in: try pane.capture()) == Self.rgb(0x000000))
        host.pane.apply(try files.load(theme + "palette-harmonious = true\n"))
        #expect(color(of: "@", in: try pane.capture()) == Self.rgb(0xffffff))
    }

    /// Config.zig scrollback-limit-lines: the engine drops whole pages, so a few hundred rows more can stay.
    /// PageList.zig minMaxSize: 2 pages always stay, however few bytes the limit names.
    @Test(arguments: [("", 9_000...10_000), ("scrollback-limit-lines = 200\n", 200...1_000),
                      ("scrollback-limit-bytes = 10000\n", 0...5_000)])
    func theHistoryEndsAtItsLimit(_ text: String, _ kept: ClosedRange<Int>) async throws {
        let host = try await live("true", text, SettingsFixture())
        defer { host.pane.close() }
        let pane = try #require(host.pane.pane)
        pane.writeOutput((0..<10_000).map { "row \($0)" }.joined(separator: "\r\n"))
        #expect(kept.contains(try pane.scrollbackRows()))
    }

    /// Config.zig image-storage-limit: zero turns the image protocol off.
    @Test func withoutImageStorageAProgramGetsNoAnswerAboutImages() async throws {
        let files = try SettingsFixture()
        let host = try HostFixture("stty raw -echo; printf READY; exec cat -vu", settings: files.load("image-storage-limit = 0\n"))
        defer { host.pane.close() }
        let core = try #require(host.pane.start()).core
        func shown() -> String { host.pane.text(visibleOnly: true) }
        #expect(await host.until { shown().contains("READY") })
        for (text, answers) in [("image-storage-limit = 0\n", false), ("", true)] {
            host.pane.apply(try files.load(text))
            core.write(Array("\u{1B}[H\u{1B}[2J\u{1B}_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\u{1B}\\\u{1B}[5n".utf8))
            #expect(await host.until { shown().contains("^[[0n") })
            #expect(shown().contains("Gi=31;OK") == answers)
        }
    }

    /// Surface.zig keyCallback: Escape clears the selection whatever the setting says.
    @Test func typingKeepsTheSelectionWhenSet() async throws {
        let files = try SettingsFixture()
        let host = try await live("true", "", files)
        defer { host.pane.close() }
        let pane = try #require(host.pane.pane)
        for (text, keeps) in [("", false), ("selection-clear-on-typing = false\n", true)] {
            host.pane.apply(try files.load(text))
            #expect(host.pane.perform(action: "select_all"))
            #expect(host.pane.send(.letter("a")))
            #expect(try (pane.selectionText() != nil) == keeps)
            #expect(host.pane.send(.escape))
            #expect(try pane.selectionText() == nil)
        }
    }

    // MARK: Drawing

    @Test func aNewSelectionColorRedrawsOnlyTheSelectedRows() async throws {
        let host = try await live(#"printf '\033[H\033[2Jone\r\ntwo\r\n'"#, "", SettingsFixture())
        defer { host.pane.close() }
        #expect(host.pane.perform(action: "select_all"))
        let pane = try #require(host.pane.pane)
        // The first frame redraws everything.
        _ = try pane.capture()
        let first = try pane.capture()
        let selected = first.lines.indices.filter { first.lines[$0].selection != nil }
        #expect(!selected.isEmpty && selected.count < first.lines.count)
        var next = first
        next.selectionColors = SelectionColors(foreground: nil, background: .cellForeground)
        #expect(next.rowsToDraw(after: first) { _, row in row...row } == selected)
    }

    @Test func selectionAndCursorColorsFollowTheirRoles() throws {
        let cell = CellModel(text: "a", foreground: Self.rgb(0x010101), background: Self.rgb(0x020202), flags: 0, wide: 0)
        var inverse = cell
        inverse.flags = StyleBit.inverse
        var frame = FrameModel(
            cols: 2, rows: 1, cellWidth: 8, cellHeight: 16, background: Self.rgb(0x0b0b0b),
            foreground: Self.rgb(0x0f0f0f), cursorColor: nil,
            lines: [RowModel(id: 1, revision: 1, cells: [cell, inverse], selection: nil)],
            cursor: CursorModel(x: 1, y: 0, visible: true, style: GHOSTTY_CURSOR_STYLE_BLOCK.rawValue, blinking: false),
            images: [], dirty: "full", rowsRebuilt: 1, rowsReused: 0, held: false)
        let font = try PhysicalFont(data: HostFixture.settings().dark.face.data, points: 13, scale: 1).font
        func selected(_ cell: CellModel) -> [RGB] {
            let colors = cell.colors(in: frame, mark: .selection)
            return [colors.foreground, colors.background]
        }
        func cursor() -> CursorPaint? { CursorPaint(frame, scale: 1, font: font) }
        // renderer/generic.zig: with no setting, a selection swaps the default colors.
        #expect(selected(cell) == [Self.rgb(0x0b0b0b), Self.rgb(0x0f0f0f)])
        #expect(cursor()?.color == Self.rgb(0x0f0f0f) && cursor()?.textColor == Self.rgb(0x0b0b0b))

        frame.cursorColors = CursorColors(fill: .cellForeground, text: .cellBackground)
        frame.selectionColors = SelectionColors(foreground: .cellBackground, background: .cellForeground)
        #expect(selected(cell) == [Self.rgb(0x020202), Self.rgb(0x010101)])
        #expect(selected(inverse) == [Self.rgb(0x010101), Self.rgb(0x020202)])
        #expect(cursor()?.color == Self.rgb(0x020202) && cursor()?.textColor == Self.rgb(0x010101))

        frame.cursorColors = CursorColors(text: .rgb(Self.color(0x070707)))
        frame.selectionColors = SelectionColors(background: .rgb(Self.color(0x080808)))
        #expect(selected(cell) == [Self.rgb(0x0b0b0b), Self.rgb(0x080808)])
        #expect(cursor()?.textColor == Self.rgb(0x070707))
    }

    @Test(arguments: [("false", 1, 1), ("true", 3, 5), ("equal", 3, 7)])
    func extraSpaceIsBalancedAsConfigured(_ mode: String, _ left: CGFloat, _ top: CGFloat) throws {
        let font = try PhysicalFont(data: HostFixture.settings().dark.face.data, points: 13, scale: 1)
        try #require(font.width == 8 && font.height == 17)
        let balance = try #require(ConfigurationValues.WindowPaddingBalance(rawValue: mode))
        // 7 and 15 pixels stay free. `true` allows (1 + 1 + 8) / 2 above the first row (src/renderer/size.zig).
        let fit = try #require(try PhysicalViewGeometry.fitting(
            bounds: CGRect(x: 0, y: 0, width: 87, height: 83), insets: NSEdgeInsets(top: 1, left: 1, bottom: 1, right: 1),
            balance: balance, font: font))
        #expect(fit.grid.cols == 10 && fit.grid.rows == 4)
        #expect(fit.layerFrame == CGRect(x: left, y: top, width: 80, height: 68))
    }
}
