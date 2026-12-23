import AppKit
import Testing
@testable import YEN

/// The switch in Settings must own the desktop panels: on shows them, off
/// removes every one, and nothing brings them back while it is off.
@MainActor
struct WallpaperToggleTests {
    private let fixture: WallpaperFixture

    init() throws {
        fixture = try WallpaperFixture()
        try #require(!NSScreen.screens.isEmpty)
    }

    private var visiblePanels: Int {
        NSApp.windows.filter { $0 is WallpaperPanel && $0.isVisible }.count
    }

    private func desktopExtras() -> DesktopExtras {
        DesktopExtras(defaults: fixture.defaults, photosCaches: [])
    }

    @Test func theSwitchShowsAndRemovesTheWallpaperNowAndAfterARelaunch() throws {
        let display = try #require(NSScreen.screens.first?.displayUUID)
        fixture.save([DesktopKey(display: display): fixture.wallpaper])

        let extras = desktopExtras()
        extras.setWallpaper(true)
        #expect(visiblePanels > 0)
        extras.stop()
        #expect(visiblePanels == 0, "a quit removes every panel")

        let relaunched = desktopExtras()
        defer { relaunched.stop() }
        relaunched.restore()
        #expect(visiblePanels > 0, "the switch is still on after a relaunch")
        relaunched.setWallpaper(false)
        #expect(visiblePanels == 0, "off removes every panel")

        let last = desktopExtras()
        defer { last.stop() }
        last.restore()
        #expect(!last.showsWallpaper)
        #expect(visiblePanels == 0)
    }

    @Test func aWallpaperThatCannotPlayLeavesTheDesktopPictureInView() async throws {
        let broken = try fixture.folder.file("broken.gif", Data("not a picture".utf8))
        let manager = WallpaperManager(persistenceStore: fixture.store)
        defer { manager.tearDown() }
        manager.setWallpaper(url: broken)
        #expect(visiblePanels > 0)

        let deadline = Date().addingTimeInterval(10)
        while manager.controlsState.issue == nil, Date() < deadline { try await Task.sleep(for: .milliseconds(20)) }
        #expect(manager.controlsState.issue != nil)
        #expect(visiblePanels == 0)

        manager.setWallpaper(url: fixture.wallpaper)
        #expect(visiblePanels > 0)
    }

    /// A file panel, a download or a Photos export can finish after the engine
    /// was stopped. Its result may be saved, but it must not show a wallpaper.
    @Test func aChoiceThatLandsAfterTheSwitchWentOffShowsNothing() {
        let manager = WallpaperManager(persistenceStore: fixture.store)
        manager.setWallpaper(url: fixture.wallpaper)
        #expect(visiblePanels > 0)

        manager.tearDown()
        manager.setWallpaper(url: fixture.wallpaper)
        #expect(visiblePanels == 0)
    }
}
