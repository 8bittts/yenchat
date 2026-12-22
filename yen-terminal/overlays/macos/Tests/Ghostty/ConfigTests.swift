import SwiftUI
import Testing
@testable import YEN

@Suite
struct ConfigTests {
    @Test func windowDecorationsNone() throws {
        let config = try TemporaryConfig("window-decoration = none")
        #expect(!config.windowDecorations)
    }

    @Test func titleSetToCustomValue() throws {
        let config = try TemporaryConfig("title = My Terminal")
        #expect(config.title == "My Terminal")
    }

    @Test func windowTitleFontFamilySetToValue() throws {
        let config = try TemporaryConfig("window-title-font-family = Menlo")
        #expect(config.windowTitleFontFamily == "Menlo")
    }

    @Test func macosTitlebarStyleDefaultPreservesTabRestoration() throws {
        let config = try TemporaryConfig("")
        #expect(config.macosTitlebarStyle == .tabs)
    }

    @Test(arguments: [
        ("native", YEN.Config.MacOSTitlebarStyle.native),
        ("transparent", YEN.Config.MacOSTitlebarStyle.transparent),
        ("tabs", YEN.Config.MacOSTitlebarStyle.tabs),
        ("hidden", YEN.Config.MacOSTitlebarStyle.hidden),
    ])
    func macosTitlebarStyleValues(raw: String, expected: YEN.Config.MacOSTitlebarStyle) throws {
        let config = try TemporaryConfig("macos-titlebar-style = \(raw)")
        #expect(config.macosTitlebarStyle == expected)
    }

    @Test(arguments: [
        ("always", YEN.Config.ResizeOverlay.always),
        ("never", YEN.Config.ResizeOverlay.never),
        ("after-first", YEN.Config.ResizeOverlay.after_first),
    ])
    func resizeOverlayValues(raw: String, expected: YEN.Config.ResizeOverlay) throws {
        let config = try TemporaryConfig("resize-overlay = \(raw)")
        #expect(config.resizeOverlay == expected)
    }

    @Test func scrollbarSetToNever() throws {
        let config = try TemporaryConfig("scrollbar = never")
        #expect(config.scrollbar == .never)
    }

    @Test(arguments: [
        ("", Duration.milliseconds(250)),
        ("abnormal-command-exit-runtime = 2500", .milliseconds(2500)),
        ("abnormal-command-exit-runtime = 0", .zero),
    ])
    func abnormalCommandExitRuntimeFollowsTheConfiguration(config: String, expected: Duration) throws {
        #expect(try TemporaryConfig(config).abnormalCommandExitRuntime == expected)
    }

    @Test func backgroundOpacitySetToCustom() throws {
        let config = try TemporaryConfig("background-opacity = 0.5")
        #expect(config.backgroundOpacity == 0.5)
    }

    @Test func unfinalizedConfigIsLoaded() throws {
        let config = try TemporaryConfig("", finalize: false)
        #expect(config.loaded)
    }

    @Test func defaultConfigIsLoaded() throws {
        let config = try TemporaryConfig("")
        #expect(config.optionalAutoUpdateChannel != nil)
        let config1 = try TemporaryConfig("", finalize: false)
        #expect(config1.optionalAutoUpdateChannel == nil)
    }

    @Test func errorsReportedForInvalidConfig() throws {
        let config = try TemporaryConfig("not-a-real-key = value")
        #expect(!config.errors.isEmpty)
    }

    @Test func multipleConfigValues() throws {
        let config = try TemporaryConfig("""
        initial-window = false
        quit-after-last-window-closed = true
        maximize = true
        focus-follows-mouse = true
        """)
        #expect(!config.initialWindow)
        #expect(config.shouldQuitAfterLastWindowClosed)
        #expect(config.maximize)
        #expect(config.focusFollowsMouse)
    }

    @MainActor @Test func commentsAndBlankLinesAreEquivalentToCompactConfig() throws {
        let decorated = try TemporaryConfig("""
        # leading comment

        initial-window = false

          # indented comment
        background-opacity = 0.5
        keybind=cmd+L=goto_split:left

        focus-follows-mouse = true
        """)
        let compact = try TemporaryConfig("""
        initial-window = false
        background-opacity = 0.5
        keybind=cmd+L=goto_split:left
        focus-follows-mouse = true
        """)

        #expect(decorated.initialWindow == compact.initialWindow)
        #expect(decorated.backgroundOpacity == compact.backgroundOpacity)
        #expect(decorated.focusFollowsMouse == compact.focusFollowsMouse)
        #expect(decorated.loaded)
        #expect(compact.loaded)
        #expect(decorated.errors.isEmpty)
        #expect(compact.errors.isEmpty)
        #expect(
            decorated.keyboardShortcut(for: "goto_split:left")
                == compact.keyboardShortcut(for: "goto_split:left")
        )
    }

    @MainActor @Test func uppercasedLetterShouldBeNormalized() throws {
        let config = try TemporaryConfig("""
        keybind=cmd+L=goto_split:left
        """)
        let shortcut = try #require(config.keyboardShortcut(for: "goto_split:left"))
        #expect(shortcut == .init("l", modifiers: [.command]))

        let config2 = try TemporaryConfig("""
        keybind=cmd+Ä=goto_split:left
        """)
        let shortcut2 = try #require(config2.keyboardShortcut(for: "goto_split:left"))
        #expect(shortcut2 == .init("ä", modifiers: [.command]))
    }

    @MainActor @Test func emptyConfigShouldBeHaveDefaultShortcut() throws {
        let config = try TemporaryConfig("")
        let newWindow = try #require(config.keyboardShortcut(for: "new_window"))
        #expect(newWindow == .init("n", modifiers: [.command]))
        let gotoToNextSplit = try #require(config.keyboardShortcut(for: "goto_split:next"))
        #expect(gotoToNextSplit == .init("]", modifiers: [.command]))
    }

    @Test func bellSoundOptionsAreOffByDefault() throws {
        let config = try TemporaryConfig("")
        #expect(!config.bellFeatures.contains(.system))
        #expect(!config.bellFeatures.contains(.audio))
        #expect(config.bellFeatures.contains(.attention))
        #expect(config.bellAudioPath == nil)
        #expect(config.bellAudioVolume == 0.5)
    }

    @Test func bellSoundOptionsReachTheApp() throws {
        let config = try TemporaryConfig("""
        bell-features = system,audio
        bell-audio-path = /System/Library/Sounds/Ping.aiff
        bell-audio-volume = 0.25
        """)
        #expect(config.bellFeatures.contains(.system))
        #expect(config.bellFeatures.contains(.audio))
        #expect(config.bellAudioVolume == 0.25)

        let path = try #require(config.bellAudioPath?.path)
        let data = try #require(BellAudioPlayer.soundData(atPath: path))
        #expect(NSSound(data: data) != nil)
    }
}
