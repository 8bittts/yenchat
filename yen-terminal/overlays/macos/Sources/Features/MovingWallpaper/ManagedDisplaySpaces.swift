import AppKit

@_silgen_name("CGSMainConnectionID")
private func CGSMainConnectionID() -> CGSConnectionID

@_silgen_name("CGSCopyManagedDisplaySpaces")
private func CGSCopyManagedDisplaySpaces(_: CGSConnectionID) -> Unmanaged<CFArray>?

/// Snapshot of the active and ordered Spaces of each display the system lists.
struct ManagedDisplaySpacesSnapshot: Equatable {
    var activeSpaces: [UUID: UInt64] = [:]
    /// Each display's Spaces in the order the system lists them (Mission
    /// Control order).
    var orderedSpaces: [UUID: [UInt64]] = [:]

    static func current() -> ManagedDisplaySpacesSnapshot {
        ManagedDisplaySpacesSnapshot(
            rawEntries: (CGSCopyManagedDisplaySpaces(CGSMainConnectionID())?.takeRetainedValue() as? [[String: Any]]) ?? []
        )
    }

    /// The active Space of the display with keyboard focus. The fallback for a
    /// display the managed-spaces snapshot does not list.
    static func activeGlobalSpaceID() -> UInt64 {
        UInt64(CGSSpace.active().rawValue)
    }

    init(rawEntries: [[String: Any]] = []) {
        for entry in rawEntries {
            guard
                let display = (entry["Display Identifier"] as? String).flatMap(UUID.init(uuidString:)),
                let currentSpace = Self.spaceID(from: entry["Current Space"])
            else {
                continue
            }
            activeSpaces[display] = currentSpace

            let ordered = (entry["Spaces"] as? [Any])?.compactMap(Self.spaceID(from:)) ?? []
            if !ordered.isEmpty {
                orderedSpaces[display] = ordered
            }
        }
    }

    private static func spaceID(from value: Any?) -> UInt64? {
        // Every numeric plist value bridges to NSNumber, whatever its width.
        ((value as? [String: Any])?["id64"] as? NSNumber)?.uint64Value
    }
}
