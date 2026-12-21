import CoreGraphics
import Foundation

/// One on-disk wallpaper record. `displayUUID` survives a restart where
/// `displayID` may not, `bookmark` finds a user's file after it is moved or
/// renamed, and `spaceIndex`, the Space's position on its display, finds the
/// desktop again after macOS gives the display new Space ids. A record with a
/// key outside `keys` is not one this store wrote, so its desktop starts
/// without a wallpaper.
struct WallpaperPersistedRecord: Equatable {
    static let keys: Set<String> = ["displayID", "spaceID", "path", "displayUUID", "bookmark", "spaceIndex"]

    var displayID: CGDirectDisplayID
    var spaceID: UInt64
    var path: String
    var displayUUID: String?
    var bookmark: Data?
    var spaceIndex: Int?

    init(
        key: DesktopKey,
        path: String,
        displayUUID: String? = nil,
        bookmark: Data? = nil,
        spaceIndex: Int? = nil
    ) {
        self.displayID = key.displayID
        self.spaceID = key.spaceID
        self.path = path
        self.displayUUID = displayUUID
        self.bookmark = bookmark
        self.spaceIndex = spaceIndex
    }

    init?(plistObject: [String: Any]) {
        guard
            let displayIDNum = plistObject["displayID"] as? NSNumber,
            let spaceIDNum = plistObject["spaceID"] as? NSNumber,
            let path = plistObject["path"] as? String,
            Set(plistObject.keys).isSubset(of: Self.keys)
        else {
            return nil
        }
        self.displayID = displayIDNum.uint32Value
        self.spaceID = spaceIDNum.uint64Value
        self.path = path
        self.displayUUID = plistObject["displayUUID"] as? String
        self.bookmark = plistObject["bookmark"] as? Data
        self.spaceIndex = (plistObject["spaceIndex"] as? NSNumber)?.intValue
    }

    var key: DesktopKey {
        DesktopKey(displayID: displayID, spaceID: spaceID)
    }

    func plistObject() -> [String: Any] {
        var record: [String: Any] = [
            "displayID": NSNumber(value: displayID),
            "spaceID": NSNumber(value: spaceID),
            "path": path,
        ]
        if let displayUUID {
            record["displayUUID"] = displayUUID
        }
        if let bookmark {
            record["bookmark"] = bookmark
        }
        if let spaceIndex {
            record["spaceIndex"] = NSNumber(value: spaceIndex)
        }
        return record
    }
}

struct WallpaperPersistedState: Equatable {
    var mode: WallpaperMode
    var isMuted: Bool
    var state: WallpaperState

    static let empty = WallpaperPersistedState(
        mode: .allDesktops,
        isMuted: true,
        state: WallpaperState()
    )
}

struct WallpaperPersistenceStore {
    private enum Defaults {
        static let desktopFiles = "com.yenchat.yen.movingWallpaper.desktopFiles"
        static let mode = "com.yenchat.yen.movingWallpaper.wallpaperMode"
        static let isMuted = "com.yenchat.yen.movingWallpaper.isMuted"
    }

    private let userDefaults: UserDefaults
    private let fileExists: (String) -> Bool
    private let displayIdentity: DisplayIdentity

    init(
        userDefaults: UserDefaults = .standard,
        fileExists: @escaping (String) -> Bool = { FileManager.default.fileExists(atPath: $0) },
        displayIdentity: DisplayIdentity = .system
    ) {
        self.userDefaults = userDefaults
        self.fileExists = fileExists
        self.displayIdentity = displayIdentity
    }

    private func record(key: DesktopKey, path: URL, spaceIndex: Int? = nil) -> [String: Any] {
        WallpaperPersistedRecord(
            key: key,
            path: path.path(percentEncoded: false),
            displayUUID: displayIdentity.uuid(key.displayID),
            // Apple: a bookmark "offers a more sure way of locating the file
            // or directory later."
            bookmark: try? path.bookmarkData(),
            spaceIndex: spaceIndex
        ).plistObject()
    }

    /// The record's file: its saved path, or where its bookmark now points when
    /// the user has moved or renamed it.
    private func resolvedFile(for record: WallpaperPersistedRecord) -> URL? {
        if fileExists(record.path) { return URL(filePath: record.path) }
        guard let bookmark = record.bookmark else { return nil }
        var isStale = false
        guard let url = try? URL(resolvingBookmarkData: bookmark, options: .withoutUI, bookmarkDataIsStale: &isStale),
              fileExists(url.path(percentEncoded: false))
        else { return nil }
        return url
    }

    /// The record's key on this boot: its display UUID mapped to the display's
    /// current ID when that display is connected, else the saved ID.
    private func currentKey(for record: WallpaperPersistedRecord) -> DesktopKey {
        guard let uuid = record.displayUUID,
              let displayID = displayIdentity.connectedDisplayID(uuid)
        else { return record.key }
        return DesktopKey(displayID: displayID, spaceID: record.spaceID)
    }

    func save(
        mode: WallpaperMode,
        isMuted: Bool,
        state: WallpaperState
    ) {
        let encoded: [[String: Any]] = state.entries.map { key, entry in
            record(key: key, path: entry.localURL, spaceIndex: state.spacePositions[key])
        }

        userDefaults.set(encoded, forKey: Defaults.desktopFiles)
        userDefaults.set(mode.rawValue, forKey: Defaults.mode)
        userDefaults.set(isMuted, forKey: Defaults.isMuted)
    }

    func load() -> WallpaperPersistedState {
        var persisted = WallpaperPersistedState.empty

        if let raw = userDefaults.string(forKey: Defaults.mode),
           let savedMode = WallpaperMode(rawValue: raw) {
            persisted.mode = savedMode
        }
        persisted.isMuted = userDefaults.object(forKey: Defaults.isMuted) as? Bool ?? true

        guard let records = userDefaults.array(forKey: Defaults.desktopFiles) as? [[String: Any]] else {
            return persisted
        }

        for record in records {
            guard let parsed = WallpaperPersistedRecord(plistObject: record) else {
                continue
            }

            let key = currentKey(for: parsed)
            if let spaceIndex = parsed.spaceIndex, !key.isAllDesktops {
                persisted.state.spacePositions[key] = spaceIndex
            }

            if let file = resolvedFile(for: parsed) {
                persisted.state.entries[key] = WallpaperEntry(localURL: file)
            }
        }

        return persisted
    }
}
