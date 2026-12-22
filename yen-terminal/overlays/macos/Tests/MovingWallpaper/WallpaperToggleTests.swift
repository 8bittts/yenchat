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

    @Test func theSwitchShowsAndRemovesTheWallpaperNowAndAfterARelaunch() throws {
        let display = try #require(NSScreen.screens.first?.displayUUID)
        fixture.save([DesktopKey(display: display): fixture.wallpaper])

        let extras = DesktopExtras(defaults: fixture.defaults)
        extras.setWallpaper(true)
        #expect(visiblePanels > 0)
        extras.stop()
        #expect(visiblePanels == 0, "a quit removes every panel")

        let relaunched = DesktopExtras(defaults: fixture.defaults)
        defer { relaunched.stop() }
        relaunched.restore()
        #expect(visiblePanels > 0, "the switch is still on after a relaunch")
        relaunched.setWallpaper(false)
        #expect(visiblePanels == 0, "off removes every panel")

        let last = DesktopExtras(defaults: fixture.defaults)
        defer { last.stop() }
        last.restore()
        #expect(!last.showsWallpaper)
        #expect(visiblePanels == 0)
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
