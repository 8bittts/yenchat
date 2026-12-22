import CoreMedia
import Foundation
import Testing
@testable import YEN

struct WallpaperStateTests {
    private let entry = WallpaperEntry(localURL: URL(filePath: "/Users/dev/Movies/loop.mp4"))

    private static func desktop(_ space: UInt64) -> DesktopKey { DesktopKey(display: .display(4), spaceID: space) }

    /// A wallpaper saved while only an external display was connected must
    /// appear on the built-in display when that is the one connected now. With
    /// no display there is nowhere to move it, and to drop it would lose the
    /// user's choice for good.
    @Test func allDesktopsWallpaperFollowsTheConnectedDisplays() {
        var state = WallpaperState()
        state.entries = [DesktopKey(display: .display(99)): entry]
        let unplugged = state

        let changedWithNoDisplay = state.reconcileAllDesktops(connectedDisplays: [])
        #expect(!changedWithNoDisplay)
        #expect(state == unplugged)

        let changed = state.reconcileAllDesktops(connectedDisplays: [.display(1)])
        #expect(changed)
        #expect(state.entries == [DesktopKey(display: .display(1)): entry])
    }

    /// The order of a display's Spaces is the only thing that survives macOS
    /// renumbering them. A full-screen app's Space is never a desktop: the
    /// desktop it covers is the current one, and positions count desktops only.
    @Test func theSnapshotListsDesktopsInTheSystemsOrder() {
        let space = { (id: Int, type: UInt32) in ["id64": NSNumber(value: id), "type": NSNumber(value: type)] }
        let fullScreen = CGSSpaceType.fullscreen.rawValue
        let snapshot = ManagedDisplaySpacesSnapshot(rawEntries: [[
            "Display Identifier": UUID.display(4).uuidString,
            "Current Space": space(20, fullScreen),
            "Spaces": [space(40, 0), space(30, 0), space(20, fullScreen), space(10, 0)],
        ]])

        #expect(snapshot.activeSpaces == [.display(4): 30])
        #expect(snapshot.orderedSpaces == [.display(4): [40, 30, 10]])
    }

    @Test(arguments: [
        // Saved positions, the Spaces that are live now, the current one, and the old Space of each wallpaper.
        ("each goes to its old position", [1501: 0, 1502: 1], [2198, 2199], 2198, [2198: 1501, 2199: 1502]),
        ("2 never share a desktop, so one waits", [1501: 0, 1502: 1], [2198], 2198, [2198: 1501, 1502: 1502]),
        ("one without a position goes to the current desktop", [1501: nil], [2198, 2199], 2199, [2199: 1501]),
        ("a removed desktop is not a renumbering", [11: 0, 12: 1], [12, 13], 12, [11: 11, 12: 12]),
    ] as [(String, [UInt64: Int?], [UInt64], UInt64, [UInt64: UInt64])])
    func wallpapersFollowTheirDesktops(
        rule: String, positions: [UInt64: Int?], live: [UInt64], current: UInt64, expected: [UInt64: UInt64]
    ) {
        var state = WallpaperState()
        for (space, position) in positions {
            state.entries[Self.desktop(space)] = WallpaperEntry(localURL: URL(filePath: "/\(space)"))
            state.spacePositions[Self.desktop(space)] = position
        }
        state.followSpaces([.display(4): live]) { _ in current }

        #expect(state.entries == Dictionary(uniqueKeysWithValues: expected.map { now, before in
            (Self.desktop(now), WallpaperEntry(localURL: URL(filePath: "/\(before)")))
        }), "\(rule)")
    }

    /// A video resumes where it was after it follows its desktop.
    @Test func renumberingOneDisplayMovesOnlyItsWallpaperAndItsPlaceInTheVideo() {
        let builtIn = DesktopKey(display: .display(1), spaceID: 1)
        let time = CMTime(seconds: 42, preferredTimescale: 600)
        var state = WallpaperState()
        state.entries = [builtIn: entry, Self.desktop(1501): entry]
        state.playbackPositions = [Self.desktop(1501): time]
        state.spacePositions = [builtIn: 0, Self.desktop(1501): 0]
        state.followSpaces([.display(1): [1, 2], .display(4): [2198]]) { _ in 1 }

        #expect(state.entries == [builtIn: entry, Self.desktop(2198): entry])
        #expect(state.playbackPositions == [Self.desktop(2198): time])
    }

    @Test func onlyAnotherVideoStartsAtItsBeginning() {
        let key = Self.desktop(1)
        let time = CMTime(seconds: 42, preferredTimescale: 600)
        var state = WallpaperState()
        state.entries = [key: entry]
        state.playbackPositions = [key: time]

        state.setEntry(entry, for: key)
        #expect(state.playbackPositions == [key: time])
        state.setEntry(WallpaperEntry(localURL: URL(filePath: "/Users/dev/Movies/other.mp4")), for: key)
        #expect(state.playbackPositions.isEmpty)
    }

    // MARK: - The stored format

    private static let desktopFilesKey = "com.yenchat.yen.movingWallpaper.desktopFiles"

    private static func store(_ defaults: UserDefaults) -> WallpaperPersistenceStore {
        WallpaperPersistenceStore(userDefaults: defaults, fileExists: { _ in true })
    }

    @Test func theNextLaunchHasEverythingThatWasSaved() {
        let store = Self.store(WallpaperMemoryDefaults())
        var state = WallpaperState()
        state.entries = [Self.desktop(1502): entry]
        state.spacePositions = [Self.desktop(1502): 1]
        store.save(mode: .perDesktop, isMuted: false, state: state)

        #expect(store.load() == WallpaperPersistedState(mode: .perDesktop, isMuted: false, state: state))
    }

    @Test func aFileThatMovedIsFoundAgainAndADeletedOneIsNot() throws {
        let fixture = try WallpaperFixture()
        fixture.save([Self.desktop(1): fixture.wallpaper, Self.desktop(2): fixture.otherWallpaper])
        try FileManager.default.moveItem(at: fixture.wallpaper, to: fixture.folder.url.appendingPathComponent("renamed.gif"))
        try FileManager.default.removeItem(at: fixture.otherWallpaper)

        #expect(fixture.saved == [Self.desktop(1): "renamed.gif"])
    }

    @Test func aRecordTheStoreCannotReadLoadsAsNoWallpaperAndStaysAsItIs() {
        func record(_ display: Int, _ extra: [String: Any] = [:]) -> [String: Any] {
            ["displayUUID": UUID.display(display).uuidString, "spaceID": 0, "path": "/Users/dev/Movies/\(display).mp4"]
                .merging(extra) { $1 }
        }
        let records: [[String: Any]] = [
            record(5, ["unknown": true]),
            record(6, ["displayID": 6, "spaceIndex": 0]),
            ["displayID": 7, "spaceID": 0, "path": "/Users/dev/Movies/7.mp4"],
        ]
        let defaults = WallpaperMemoryDefaults()
        defaults.set(records, forKey: Self.desktopFilesKey)

        #expect(Self.store(defaults).load().state.entries == [
            DesktopKey(display: .display(6)): WallpaperEntry(localURL: URL(filePath: "/Users/dev/Movies/6.mp4")),
        ])
        #expect((defaults.object(forKey: Self.desktopFilesKey) as? NSArray) == records as NSArray)
    }

    @Test func aStoredValueOfAnotherTypeLoadsAsTheDefault() {
        let defaults = WallpaperMemoryDefaults()
        defaults.set(5, forKey: "com.yenchat.yen.movingWallpaper.wallpaperMode")
        defaults.set("yes", forKey: "com.yenchat.yen.movingWallpaper.isMuted")
        defaults.set("not a list", forKey: Self.desktopFilesKey)

        #expect(Self.store(defaults).load() == .empty)
    }
}
