import AppKit
import Testing
@testable import YEN

/// macOS gives a display new Space ids when it is plugged in again, and when
/// the app starts after that happened. A Per Desktop wallpaper must follow its
/// desktop onto the new ids instead of being lost. `WallpaperStateTests` holds
/// the rules, and `tests/518-wallpaper-displays.test.ts` holds 2 displays.
@MainActor
struct WallpaperDisplayReplugTests {
    private let fixture: WallpaperFixture
    private let display: UUID

    init() throws {
        fixture = try WallpaperFixture()
        display = try #require(NSScreen.screens.first?.displayUUID)
    }

    private func desktop(_ space: UInt64) -> DesktopKey { DesktopKey(display: display, spaceID: space) }

    private func snapshot(_ spaces: [UInt64], current: UInt64) -> ManagedDisplaySpacesSnapshot {
        WallpaperFixture.snapshot(display: display, spaces: spaces, current: current)
    }

    /// The wallpaper panels that cover the display.
    private var panels: Int {
        let frame = NSScreen.screens.first?.frame
        return NSApp.windows.filter { $0 is WallpaperPanel && $0.isVisible && $0.frame == frame }.count
    }

    /// Each desktop lands on the new Space at its old position, whatever Space is current.
    @Test func eachDesktopKeepsItsWallpaperAcrossAReplug() {
        fixture.save([desktop(1501): fixture.wallpaper, desktop(1502): fixture.otherWallpaper])
        var live = snapshot([1501, 1502], current: 1501)
        let manager = WallpaperManager(persistenceStore: fixture.store, spacesSnapshot: { live })
        defer { manager.tearDown() }
        #expect(manager.controlsState.fileName == "loop.gif")

        live = snapshot([2198, 2199], current: 2199)
        NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: NSApp)

        #expect(manager.controlsState.fileName == "other.gif")
        #expect(panels == 1)
        #expect(fixture.saved == [desktop(2198): "loop.gif", desktop(2199): "other.gif"])
    }

    /// The app was not running when the display came back with new Space ids.
    @Test func aWallpaperKeepsItsDesktopAcrossARestart() {
        fixture.save([desktop(1501): fixture.wallpaper])
        let live = snapshot([2198], current: 2198)
        let manager = WallpaperManager(persistenceStore: fixture.store, spacesSnapshot: { live })
        defer { manager.tearDown() }

        #expect(manager.controlsState.fileName == "loop.gif")
        #expect(panels == 1)
        #expect(fixture.saved == [desktop(2198): "loop.gif"])
    }
}
