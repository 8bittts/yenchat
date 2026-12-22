import Foundation
import Testing
@testable import YEN

/// Preferences kept in memory. A named suite leaves an empty file in
/// `~/Library/Preferences` even after `removePersistentDomain`.
final class WallpaperMemoryDefaults: UserDefaults {
    private nonisolated(unsafe) var values: [String: Any] = [:]

    init() {
        super.init(suiteName: nil)!
    }

    override func object(forKey defaultName: String) -> Any? { values[defaultName] }
    override func set(_ value: Any?, forKey defaultName: String) { values[defaultName] = value }
    override func removeObject(forKey defaultName: String) { values[defaultName] = nil }
}

extension UUID {
    /// A made-up display. No connected display has this UUID.
    static func display(_ number: Int) -> UUID {
        UUID(uuidString: String(format: "00000000-0000-4000-8000-%012d", number))!
    }
}

/// Preferences of its own and 2 wallpapers in a folder of its own.
struct WallpaperFixture {
    let defaults = WallpaperMemoryDefaults()
    let folder: TemporaryFolder
    let wallpaper: URL
    let otherWallpaper: URL

    init() throws {
        folder = try TemporaryFolder()
        // One-pixel GIFs: real files the engine accepts, with no video decode.
        let gif = try #require(Data(base64Encoded: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"))
        wallpaper = try folder.file("loop.gif", gif)
        otherWallpaper = try folder.file("other.gif", gif)
    }

    var store: WallpaperPersistenceStore { WallpaperPersistenceStore(userDefaults: defaults) }

    /// The file name that is saved for each desktop.
    var saved: [DesktopKey: String] { store.load().state.entries.mapValues(\.localURL.lastPathComponent) }

    func save(_ entries: [DesktopKey: URL]) {
        var state = WallpaperState()
        state.entries = entries.mapValues(WallpaperEntry.init(localURL:))
        store.save(mode: entries.keys.contains(where: \.isAllDesktops) ? .allDesktops : .perDesktop, isMuted: true, state: state)
    }

    /// What macOS reports for a display: its Spaces in Mission Control order.
    static func snapshot(display: UUID, spaces: [UInt64], current: UInt64) -> ManagedDisplaySpacesSnapshot {
        ManagedDisplaySpacesSnapshot(rawEntries: [[
            "Display Identifier": display.uuidString,
            "Current Space": ["id64": NSNumber(value: current)],
            "Spaces": spaces.map { ["id64": NSNumber(value: $0)] },
        ]])
    }
}
