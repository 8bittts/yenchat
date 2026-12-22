import Foundation
import Cocoa

enum QuickTerminalSpaceBehavior {
    case remain
    case move

    init?(fromYENConfig string: String) {
        switch string {
        case "move":
            self = .move

        case "remain":
            self = .remain

        default:
            return nil
        }
    }

    /// Whether the display shows another space than before. The active space alone
    /// can't tell: it also changes when the keyboard goes to another display.
    static func changedSpace(
        on display: CGDirectDisplayID?,
        from old: [CGDirectDisplayID: UInt64],
        to new: [CGDirectDisplayID: UInt64]
    ) -> Bool {
        guard let display, let before = old[display], let now = new[display] else { return false }
        return before != now
    }

    var collectionBehavior: NSWindow.CollectionBehavior {
        let commonBehavior: [NSWindow.CollectionBehavior] = [
            .ignoresCycle,
            .fullScreenAuxiliary
        ]

        switch self {
        case .move:
            // We want this to move the window to the active space.
            return NSWindow.CollectionBehavior([.canJoinAllSpaces] + commonBehavior)
        case .remain:
            // We want this to remain the window in the current space.
            return NSWindow.CollectionBehavior([.moveToActiveSpace] + commonBehavior)
        }
    }
}
