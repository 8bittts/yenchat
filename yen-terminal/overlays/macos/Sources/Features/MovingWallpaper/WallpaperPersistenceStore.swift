import Foundation

/// One on-disk wallpaper record. `bookmark` finds a user's file after it is
/// moved or renamed, and `spaceIndex`, the Space's position on its display,
/// finds the desktop again after macOS gives the display new Space ids. A
/// record with no display UUID, or with a key outside `keys`, is not one this
/// store reads, so its desktop starts without a wallpaper. A record can hold
/// the display's number (`displayID`), which is ignored.
struct WallpaperPersistedRecord: Equatable {
    static let keys: Set<String> = ["displayID", "spaceID", "path", "displayUUID", "bookmark", "spaceIndex"]

    var key: DesktopKey
    var path: String
    var bookmark: Data?
    var spaceIndex: Int?

    init(
        key: DesktopKey,
        path: String,
        bookmark: Data? = nil,
        spaceIndex: Int? = nil
    ) {
        self.key = key
        self.path = path
        self.bookmark = bookmark
        self.spaceIndex = spaceIndex
    }

    init?(plistObject: [String: Any]) {
        guard
            let display = (plistObject["displayUUID"] as? String).flatMap(UUID.init(uuidString:)),
            let spaceIDNum = plistObject["spaceID"] as? NSNumber,
            let path = plistObject["path"] as? String,
            Set(plistObject.keys).isSubset(of: Self.keys)
        else {
            return nil
        }
        self.key = DesktopKey(display: display, spaceID: spaceIDNum.uint64Value)
        self.path = path
        self.bookmark = plistObject["bookmark"] as? Data
        self.spaceIndex = (plistObject["spaceIndex"] as? NSNumber)?.intValue
    }

    func plistObject() -> [String: Any] {
        var record: [String: Any] = [
            "displayUUID": key.display.uuidString,
            "spaceID": NSNumber(value: key.spaceID),
            "path": path,
        ]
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

    init(
        userDefaults: UserDefaults = .standard,
        fileExists: @escaping (String) -> Bool = { FileManager.default.fileExists(atPath: $0) }
    ) {
        self.userDefaults = userDefaults
        self.fileExists = fileExists
    }

    private func record(key: DesktopKey, path: URL, spaceIndex: Int? = nil) -> [String: Any] {
        WallpaperPersistedRecord(
            key: key,
            path: path.path(percentEncoded: false),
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

            let key = parsed.key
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
