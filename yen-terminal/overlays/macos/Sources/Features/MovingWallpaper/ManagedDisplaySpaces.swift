import AppKit

@_silgen_name("CGSMainConnectionID")
private func CGSMainConnectionID() -> CGSConnectionID

@_silgen_name("CGSCopyManagedDisplaySpaces")
private func CGSCopyManagedDisplaySpaces(_: CGSConnectionID) -> Unmanaged<CFArray>?

/// Snapshot of the active and ordered desktops of each display the system lists.
/// The Space of a full-screen app is not a desktop, so it is never one of them.
struct ManagedDisplaySpacesSnapshot: Equatable {
    /// The desktop on screen, or the one a full-screen app covers.
    var activeSpaces: [UUID: UInt64] = [:]
    /// Each display's desktops in the order the system lists them (Mission
    /// Control order).
    var orderedSpaces: [UUID: [UInt64]] = [:]

    static func current() -> ManagedDisplaySpacesSnapshot {
        ManagedDisplaySpacesSnapshot(rawEntries: systemEntries())
    }

    /// The Space each display shows, the Space of a full-screen app included. Not
    /// part of the snapshot, whose desktops stay the same behind such an app.
    static func shownSpaces(on displays: [UUID]) -> [UUID: UInt64] {
        let listed = systemEntries().compactMap(currentSpace(in:))
        let active = activeGlobalSpaceID()
        return Dictionary(
            displays.map { display in (display, listed.first { $0.display == display }?.space ?? active) },
            uniquingKeysWith: { first, _ in first }
        )
    }

    /// The active Space of the display with keyboard focus. The fallback for a
    /// display the managed-spaces snapshot does not list.
    static func activeGlobalSpaceID() -> UInt64 {
        UInt64(CGSSpace.active().rawValue)
    }

    init(rawEntries: [[String: Any]] = []) {
        for entry in rawEntries {
            guard let (display, currentSpace) = Self.currentSpace(in: entry) else { continue }
            let listed = (entry["Spaces"] as? [Any] ?? []).compactMap { space in
                Self.spaceID(from: space).map { (id: $0, isDesktop: !Self.isFullScreen(space)) }
            }
            let desktops = listed.filter(\.isDesktop).map(\.id)
            if !desktops.isEmpty {
                orderedSpaces[display] = desktops
            }
            activeSpaces[display] = currentSpace
            if let position = listed.firstIndex(where: { $0.id == currentSpace && !$0.isDesktop }) {
                // A full-screen app opens its Space after the desktop it leaves.
                activeSpaces[display] = listed[..<position].last(where: \.isDesktop)?.id ?? desktops.first
            }
        }
    }

    private static func systemEntries() -> [[String: Any]] {
        (CGSCopyManagedDisplaySpaces(CGSMainConnectionID())?.takeRetainedValue() as? [[String: Any]]) ?? []
    }

    private static func currentSpace(in entry: [String: Any]) -> (display: UUID, space: UInt64)? {
        guard
            let display = (entry["Display Identifier"] as? String).flatMap(UUID.init(uuidString:)),
            let space = spaceID(from: entry["Current Space"])
        else { return nil }
        return (display, space)
    }

    private static func isFullScreen(_ value: Any) -> Bool {
        ((value as? [String: Any])?["type"] as? NSNumber)?.uint32Value == CGSSpaceType.fullscreen.rawValue
    }

    private static func spaceID(from value: Any?) -> UInt64? {
        // Every numeric plist value bridges to NSNumber, whatever its width.
        ((value as? [String: Any])?["id64"] as? NSNumber)?.uint64Value
    }
}
