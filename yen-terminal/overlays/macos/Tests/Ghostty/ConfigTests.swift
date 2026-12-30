import SwiftUI
import Testing
@testable import YEN

/// The values that the app reads from its configuration file.
@MainActor
struct ConfigTests {
    @Test func eachValueReachesTheApp() throws {
        let config = try TemporaryConfig("""
        window-decoration = none
        title = My Terminal
        window-title-font-family = Menlo
        scrollbar = never
        background-opacity = 0.5
        initial-window = false
        quit-after-last-window-closed = true
        maximize = true
        focus-follows-mouse = true
        """)
        #expect(!config.windowDecorations)
        #expect(config.title == "My Terminal")
        #expect(config.windowTitleFontFamily == "Menlo")
        #expect(config.scrollbar == .never)
        #expect(config.backgroundOpacity == 0.5)
        #expect(!config.initialWindow)
        #expect(config.shouldQuitAfterLastWindowClosed)
        #expect(config.maximize)
        #expect(config.focusFollowsMouse)
    }

    @Test func aMistakeInTheConfigurationIsReported() throws {
        #expect(try TemporaryConfig("not-a-real-key = value").shownErrors.contains { $0.contains("not-a-real-key") })
    }

    @Test(arguments: [
        ("macos-titlebar-style = native", YEN.Config.MacOSTitlebarStyle.native),
        ("macos-titlebar-style = transparent", .transparent),
        ("macos-titlebar-style = tabs", .tabs),
        ("macos-titlebar-style = hidden", .hidden),
        // The restored tabs of a window need this style.
        ("", .tabs),
    ])
    func titlebarStyleFollowsTheConfiguration(config: String, expected: YEN.Config.MacOSTitlebarStyle) throws {
        #expect(try TemporaryConfig(config).macosTitlebarStyle == expected)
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

    @Test(arguments: [
        ("", Duration.milliseconds(250)),
        ("abnormal-command-exit-runtime = 2500", .milliseconds(2500)),
        ("abnormal-command-exit-runtime = 0", .zero),
    ])
    func abnormalCommandExitRuntimeFollowsTheConfiguration(config: String, expected: Duration) throws {
        #expect(try TemporaryConfig(config).abnormalCommandExitRuntime == expected)
    }

    /// The first length runs away from the edge that the position names.
    @Test(arguments: [
        ("", .top, CGSize(width: 1500, height: 1000), CGSize(width: 1500, height: 400)),
        ("50%", .top, CGSize(width: 1500, height: 1000), CGSize(width: 1500, height: 500)),
        ("300px,80%", .bottom, CGSize(width: 1500, height: 1000), CGSize(width: 1200, height: 300)),
        ("20%", .left, CGSize(width: 1500, height: 1000), CGSize(width: 300, height: 1000)),
        ("300px,80%", .right, CGSize(width: 1500, height: 1000), CGSize(width: 300, height: 800)),
        ("600px,50%", .center, CGSize(width: 1500, height: 1000), CGSize(width: 600, height: 500)),
        ("600px,50%", .center, CGSize(width: 1000, height: 1500), CGSize(width: 500, height: 600)),
    ] as [(String, QuickTerminalPosition, CGSize, CGSize)])
    func theQuickTerminalTakesItsConfiguredPartOfTheDisplay(
        size: String, position: QuickTerminalPosition, display: CGSize, expected: CGSize
    ) throws {
        let config = try TemporaryConfig("quick-terminal-size = \(size)")
        #expect(config.quickTerminalSize.calculate(position: position, screenDimensions: display) == expected)
    }

    @Test(arguments: [
        ("keybind=cmd+L=goto_split:left", "goto_split:left", KeyboardShortcut("l", modifiers: .command)),
        ("keybind=cmd+Ä=goto_split:left", "goto_split:left", KeyboardShortcut("ä", modifiers: .command)),
        ("", "new_window", KeyboardShortcut("n", modifiers: .command)),
        ("", "goto_split:next", KeyboardShortcut("]", modifiers: .command)),
    ])
    func aMenuShowsTheShortcutOfItsAction(config: String, action: String, expected: KeyboardShortcut) throws {
        #expect(try TemporaryConfig(config).keyboardShortcut(for: action) == expected)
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
