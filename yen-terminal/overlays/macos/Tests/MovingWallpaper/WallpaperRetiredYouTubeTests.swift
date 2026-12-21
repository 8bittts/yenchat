import Foundation
import Testing
@testable import YEN

/// YEN 2.000 removed the wallpaper's YouTube source. A YouTube wallpaper that
/// 1.313 saved must not load as a file to play.
struct WallpaperRetiredYouTubeTests {
    private static let desktopFilesKey = "com.yenchat.yen.movingWallpaper.desktopFiles"
    private static let youtubeLink = "https://www.youtube.com/watch?v=aaaaaaaaaaa"
    private static let youtubeFile = "/Users/dev/Library/Application Support/com.yenchat.yen/MovingWallpaper/YouTube/aaaaaaaaaaa.1080p.mp4"
    private static let localFile = "/Users/dev/Movies/loop.mp4"

    private static func store(_ defaults: UserDefaults, fileExists: Bool) -> WallpaperPersistenceStore {
        WallpaperPersistenceStore(
            userDefaults: defaults,
            fileExists: { _ in fileExists },
            displayIdentity: DisplayIdentity(uuid: { _ in nil }, connectedDisplayID: { _ in nil })
        )
    }

    /// The record shape 1.313 wrote for a YouTube wallpaper, at schema v3.
    private static func savedYouTubeRecord(displayID: UInt32 = 4, spaceID: UInt64 = 0) -> [String: Any] {
        [
            "displayID": NSNumber(value: displayID),
            "spaceID": NSNumber(value: spaceID),
            "path": youtubeFile,
            "youtubeURL": youtubeLink,
            "displayUUID": "TEST-DISPLAY-UUID",
        ]
    }

    /// The files 1.313 cached stay on disk, so a saved YouTube wallpaper must
    /// not load even when its file is still there.
    @Test(arguments: [true, false])
    func aSavedYouTubeWallpaperLoadsAsNoWallpaper(cachedFileStillThere: Bool) {
        let defaults = WallpaperMemoryDefaults()
        defaults.set(3, forKey: "com.yenchat.yen.movingWallpaper.persistenceSchemaVersion")
        let records: [[String: Any]] = [
            Self.savedYouTubeRecord(),
            ["displayID": NSNumber(value: 5), "spaceID": NSNumber(value: 0), "path": Self.localFile],
        ]
        defaults.set(records, forKey: Self.desktopFilesKey)

        let loaded = Self.store(defaults, fileExists: cachedFileStillThere).load()

        #expect(loaded.state.entries[DesktopKey(displayID: 4)] == nil)
        if cachedFileStillThere {
            #expect(loaded.state.entries == [DesktopKey(displayID: 5): WallpaperEntry(localURL: URL(filePath: Self.localFile))])
        }
    }
}
