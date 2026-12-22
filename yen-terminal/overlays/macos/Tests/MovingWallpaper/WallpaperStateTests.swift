import CoreMedia
import Foundation
import Testing
@testable import YEN

struct WallpaperStateTests {
    private let entry = WallpaperEntry(localURL: URL(filePath: "/Users/dev/Movies/loop.mp4"))

    @Test func visibleFileIncludesASecondaryDisplayAndSkipsInactiveDesktops() {
        let main = DesktopKey(display: .display(1), spaceID: 10)
        let secondary = DesktopKey(display: .display(2), spaceID: 20)
        var state = WallpaperState()
        state.setEntry(entry, for: DesktopKey(display: .display(1), spaceID: 11))
        #expect(state.firstEntry(on: [main, secondary]) == nil)
        state.setEntry(entry, for: secondary)
        #expect(state.firstEntry(on: [main, secondary]) == entry)
    }

    /// A wallpaper saved while only an external display was connected must
    /// appear on the built-in display when that is the one connected now.
    @Test func allDesktopsWallpaperFollowsTheConnectedDisplays() {
        var state = WallpaperState()
        state.entries[DesktopKey(display: .display(99))] = entry
        let changed = state.reconcileAllDesktops(connectedDisplays: [.display(1)])

        #expect(changed)
        #expect(state.entries == [DesktopKey(display: .display(1)): entry])
    }

    /// With every display gone there is nowhere to move the wallpaper, and
    /// dropping it would lose the user's choice for good once that is saved.
    @Test func allDesktopsWallpaperSurvivesAMomentWithNoDisplay() {
        var state = WallpaperState()
        state.entries[DesktopKey(display: .display(1))] = entry
        let changed = state.reconcileAllDesktops(connectedDisplays: [])

        #expect(!changed)
        #expect(state.entries == [DesktopKey(display: .display(1)): entry])
    }
    /// The order of a display's Spaces is the only thing that survives macOS
    /// renumbering them, so the snapshot must keep it as the system lists it.
    @Test func snapshotKeepsTheSystemOrderOfEachDisplaysSpaces() {
        let snapshot = ManagedDisplaySpacesSnapshot(rawEntries: [[
            "Display Identifier": UUID.display(4).uuidString,
            "Current Space": ["id64": NSNumber(value: 30)],
            "Spaces": [30, 10, 20].map { ["id64": NSNumber(value: $0)] },
        ]])

        #expect(snapshot.orderedSpaces == [.display(4): [30, 10, 20]])
    }

    /// A full-screen app's Space is never a desktop: the desktop it covers is
    /// the current one, and positions count desktops only.
    @Test func snapshotLeavesOutTheSpaceOfAFullScreenApp() {
        let space = { (id: Int, type: UInt32) in ["id64": NSNumber(value: id), "type": NSNumber(value: type)] }
        let fullScreen = CGSSpaceType.fullscreen.rawValue
        let snapshot = ManagedDisplaySpacesSnapshot(rawEntries: [[
            "Display Identifier": UUID.display(4).uuidString,
            "Current Space": space(20, fullScreen),
            "Spaces": [space(10, 0), space(20, fullScreen), space(30, 0)],
        ]])

        #expect(snapshot.activeSpaces == [.display(4): 10])
        #expect(snapshot.orderedSpaces == [.display(4): [10, 30]])
    }

    /// A Space the user removed while its siblings stay is not a renumbering:
    /// its wallpaper must not jump to the desktop that took its place.
    @Test func aRemovedSpaceMovesNothingWhileAnotherAssignedSpaceLives() {
        var state = WallpaperState()
        let gone = DesktopKey(display: .display(4), spaceID: 11)
        let kept = DesktopKey(display: .display(4), spaceID: 12)
        state.entries = [gone: entry, kept: entry]
        state.spacePositions = [gone: 0, kept: 1]
        state.followSpaces([.display(4): [12, 13]]) { _ in 12 }

        #expect(Set(state.entries.keys) == [gone, kept])
    }

    /// Renumbering one display never moves another display's wallpaper.
    @Test func renumberingOneDisplayLeavesTheOtherAlone() {
        var state = WallpaperState()
        let builtIn = DesktopKey(display: .display(1), spaceID: 1)
        let external = DesktopKey(display: .display(4), spaceID: 1501)
        state.entries = [builtIn: entry, external: entry]
        state.spacePositions = [builtIn: 0, external: 0]
        state.followSpaces([.display(1): [1, 2], .display(4): [2198]]) { _ in 1 }

        #expect(Set(state.entries.keys) == [builtIn, DesktopKey(display: .display(4), spaceID: 2198)])
    }

    /// A video resumes where it was after it follows its desktop.
    @Test func playbackPositionMovesWithTheWallpaper() {
        var state = WallpaperState()
        let old = DesktopKey(display: .display(4), spaceID: 1501)
        let time = CMTime(seconds: 42, preferredTimescale: 600)
        state.entries = [old: entry]
        state.playbackPositions = [old: time]
        state.followSpaces([.display(4): [2198]]) { _ in 2198 }

        #expect(state.playbackPositions == [DesktopKey(display: .display(4), spaceID: 2198): time])
    }

    /// The position is saved, so a restart can follow the desktop too.
    @Test func spacePositionSurvivesSaveAndLoad() {
        let defaults = WallpaperMemoryDefaults()
        let store = WallpaperPersistenceStore(userDefaults: defaults, fileExists: { _ in true })
        var state = WallpaperState()
        let key = DesktopKey(display: .display(4), spaceID: 1502)
        state.entries = [key: entry]
        state.spacePositions = [key: 1]
        store.save(mode: .perDesktop, isMuted: true, state: state)

        #expect(store.load().state.spacePositions == [key: 1])
    }

    // MARK: - One stored format

    private static let desktopFilesKey = "com.yenchat.yen.movingWallpaper.desktopFiles"

    private static func store(_ defaults: UserDefaults) -> WallpaperPersistenceStore {
        WallpaperPersistenceStore(userDefaults: defaults, fileExists: { _ in true })
    }

    private static func record(display: Int, extra: [String: Any] = [:]) -> [String: Any] {
        [
            "displayUUID": UUID.display(display).uuidString,
            "spaceID": NSNumber(value: 0),
            "path": "/Users/dev/Movies/\(display).mp4",
        ]
            .merging(extra) { _, new in new }
    }

    @Test func aRecordTheStoreCannotMatchLoadsAsNoWallpaper() {
        let defaults = WallpaperMemoryDefaults()
        defaults.set([
            Self.record(display: 4, extra: ["youtubeURL": "https://www.youtube.com/watch?v=aaaaaaaaaaa"]),
            Self.record(display: 5, extra: ["unknown": true]),
            Self.record(display: 6, extra: ["displayID": NSNumber(value: 6), "spaceIndex": NSNumber(value: 0)]),
            ["path": "/Users/dev/Movies/no-display.mp4"],
            ["displayID": NSNumber(value: 7), "spaceID": NSNumber(value: 0), "path": "/Users/dev/Movies/7.mp4"],
        ], forKey: Self.desktopFilesKey)

        let loaded = Self.store(defaults).load()

        #expect(loaded.state.entries == [
            DesktopKey(display: .display(6)): WallpaperEntry(localURL: URL(filePath: "/Users/dev/Movies/6.mp4")),
        ])
    }

    @Test func aStoredValueOfAnotherTypeLoadsAsTheDefault() {
        let defaults = WallpaperMemoryDefaults()
        defaults.set(NSNumber(value: 5), forKey: "com.yenchat.yen.movingWallpaper.wallpaperMode")
        defaults.set("yes", forKey: "com.yenchat.yen.movingWallpaper.isMuted")
        defaults.set("not a list", forKey: Self.desktopFilesKey)

        #expect(Self.store(defaults).load() == .empty)
    }

    /// Loading reads; it stamps no version and rewrites no record.
    @Test func loadingWritesNothing() {
        let defaults = WallpaperMemoryDefaults()
        let records = [Self.record(display: 4), Self.record(display: 5, extra: ["unknown": true])]
        defaults.set(records, forKey: Self.desktopFilesKey)

        _ = Self.store(defaults).load()

        #expect((defaults.object(forKey: Self.desktopFilesKey) as? NSArray) == records as NSArray)
        #expect(defaults.object(forKey: "com.yenchat.yen.movingWallpaper.persistenceSchemaVersion") == nil)
    }
}
