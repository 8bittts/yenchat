import CoreMedia
import Foundation

/// A single per-desktop wallpaper assignment.
struct WallpaperEntry: Equatable {
    var localURL: URL
}

/// In-memory assignments and their playback and Space positions.
struct WallpaperState: Equatable {
    var entries: [DesktopKey: WallpaperEntry] = [:]
    var playbackPositions: [DesktopKey: CMTime] = [:]
    /// Each Per Desktop assignment's position among its display's Spaces, in
    /// the system's order, the last time that display listed the Space. Saved,
    /// because it is what finds the desktop again once the ids change.
    var spacePositions: [DesktopKey: Int] = [:]

    var isEmpty: Bool { entries.isEmpty }

    func localURL(for key: DesktopKey) -> URL? { entries[key]?.localURL }

    /// The first assignment among the desktops currently on screen.
    func firstEntry(on desktops: [DesktopKey]) -> WallpaperEntry? {
        desktops.lazy.compactMap { entries[$0] }.first
    }

    /// The entry with the smallest `DesktopKey`, chosen deterministically so that
    /// collapsing differing per-desktop assignments to one shared wallpaper always
    /// picks the same one (dictionary order is otherwise arbitrary). In
    /// `.allDesktops` mode every entry is identical, so this is stable there too.
    var canonicalEntry: WallpaperEntry? {
        entries.min {
            ($0.key.display.uuidString, $0.key.spaceID) < ($1.key.display.uuidString, $1.key.spaceID)
        }?.value
    }

    /// The single shared URL when all desktops share one wallpaper, or `nil`.
    var sharedLocalURL: URL? { canonicalEntry?.localURL }

    /// Write one assignment. A saved playback position belongs to the file that
    /// was playing, so it is dropped when the key gets a different file;
    /// otherwise a new video would start at the old one's offset.
    mutating func setEntry(_ entry: WallpaperEntry, for key: DesktopKey) {
        if entries[key]?.localURL != entry.localURL {
            playbackPositions.removeValue(forKey: key)
        }
        entries[key] = entry
    }

    mutating func clearEntry(for key: DesktopKey) {
        entries.removeValue(forKey: key)
        playbackPositions.removeValue(forKey: key)
        spacePositions.removeValue(forKey: key)
    }

    /// Replace all assignments with a single shared entry across the given displays.
    /// Used when switching to `.allDesktops` mode or when the wallpaper changes globally.
    mutating func applyShared(entry: WallpaperEntry, across displays: [UUID]) {
        spacePositions.removeAll()
        let keys = Set(displays.map(DesktopKey.init(display:)))
        for key in Array(entries.keys) where !keys.contains(key) {
            entries.removeValue(forKey: key)
        }
        playbackPositions = playbackPositions.filter { keys.contains($0.key) }
        for key in keys {
            setEntry(entry, for: key)
        }
    }

    /// Apply one wallpaper choice according to the current mode.
    ///
    /// - allDesktops: pin the entry on every connected display (sentinel space 0).
    /// - perDesktop: assign every connected display's current Space.
    mutating func assign(
        _ entry: WallpaperEntry,
        mode: WallpaperMode,
        connectedDisplays: [UUID],
        currentSpaceID: (UUID) -> UInt64
    ) {
        switch mode {
        case .allDesktops:
            applyShared(entry: entry, across: connectedDisplays)
        case .perDesktop:
            for display in connectedDisplays {
                setEntry(entry, for: DesktopKey(display: display, spaceID: currentSpaceID(display)))
            }
        }
    }

    /// Drop assignments for displays not in `connectedDisplays` and pin the
    /// shared value (if any) to every connected display. With no display
    /// connected the state is left alone, so the wallpaper is still there for
    /// the next display.
    @discardableResult
    mutating func reconcileAllDesktops(connectedDisplays: [UUID]) -> Bool {
        guard let shared = canonicalEntry, !connectedDisplays.isEmpty else { return false }
        let expected = Set(connectedDisplays.map(DesktopKey.init(display:)))
        var changed = false

        for key in Array(entries.keys) where !expected.contains(key) {
            entries.removeValue(forKey: key)
            playbackPositions.removeValue(forKey: key)
            changed = true
        }

        for display in connectedDisplays {
            let key = DesktopKey(display: display)
            if entries[key] != shared {
                setEntry(shared, for: key)
                changed = true
            }
        }

        return changed
    }

    /// Re-key existing assignments to (display, currentSpace) so per-desktop
    /// switching from `.allDesktops` preserves the wallpaper on the active Space.
    mutating func migrateToPerDesktop(currentSpace: (UUID) -> UInt64) {
        let snapshot = entries
        let positions = playbackPositions
        entries.removeAll()
        playbackPositions.removeAll()
        for (oldKey, entry) in snapshot {
            let space = currentSpace(oldKey.display)
            let newKey = DesktopKey(display: oldKey.display, spaceID: space)
            entries[newKey] = entry
            playbackPositions[newKey] = positions[oldKey]
        }
    }

    /// Keep Per Desktop assignments on their desktops when macOS renumbers a
    /// display's Spaces, which it does when the display is plugged in again.
    ///
    /// `liveSpaces` holds each listed display's Spaces in the system's order.
    /// When none of a display's assigned Spaces is live any more, each of its
    /// assignments moves to the live Space at its saved position, and the
    /// first one with no usable position goes to the display's current Space
    /// (records from older builds carry no position). A live Space that
    /// already has a wallpaper is never overwritten, nothing moves to another
    /// display, and an assignment that finds no Space is kept for later. While
    /// any assigned Space is still live, a missing one was removed by the user
    /// and nothing moves. Returns whether anything to save changed.
    @discardableResult
    mutating func followSpaces(
        _ liveSpaces: [UUID: [UInt64]],
        currentSpace: (UUID) -> UInt64
    ) -> Bool {
        var changed = false
        for (display, live) in liveSpaces where !live.isEmpty {
            let assigned = entries.keys.filter { $0.display == display && !$0.isAllDesktops }
            if !assigned.isEmpty, !assigned.contains(where: { live.contains($0.spaceID) }) {
                changed = moveOrphans(assigned, onto: live, currentSpace: currentSpace(display)) || changed
            }
            for key in entries.keys where key.display == display && !key.isAllDesktops {
                guard let position = live.firstIndex(of: key.spaceID), spacePositions[key] != position else { continue }
                spacePositions[key] = position
                changed = true
            }
        }
        return changed
    }

    private mutating func moveOrphans(_ orphans: [DesktopKey], onto live: [UInt64], currentSpace: UInt64) -> Bool {
        var changed = false
        var unplaced: [DesktopKey] = []
        for key in orphans.sorted(by: { $0.spaceID < $1.spaceID }) {
            if let position = spacePositions[key], live.indices.contains(position),
               move(key, to: live[position]) {
                changed = true
            } else {
                unplaced.append(key)
            }
        }
        if let first = unplaced.first, live.contains(currentSpace), move(first, to: currentSpace) {
            changed = true
        }
        return changed
    }

    /// Move one assignment, with its playback position, to another Space of
    /// the same display. Refuses a Space that already has a wallpaper.
    private mutating func move(_ key: DesktopKey, to spaceID: UInt64) -> Bool {
        let target = DesktopKey(display: key.display, spaceID: spaceID)
        guard entries[target] == nil, let entry = entries.removeValue(forKey: key) else { return false }
        entries[target] = entry
        playbackPositions[target] = playbackPositions.removeValue(forKey: key)
        spacePositions.removeValue(forKey: key)
        return true
    }
}
