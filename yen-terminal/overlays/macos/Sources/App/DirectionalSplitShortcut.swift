import AppKit

enum DirectionalSplitDirection: Equatable {
    case left
    case right
    case down
    case up

    var selector: Selector {
        switch self {
        case .left: #selector(BaseTerminalController.splitLeft(_:))
        case .right: #selector(BaseTerminalController.splitRight(_:))
        case .down: #selector(BaseTerminalController.splitDown(_:))
        case .up: #selector(BaseTerminalController.splitUp(_:))
        }
    }
}

enum DirectionalSplitShortcut {
    private static let arrowDirections: [(keyCode: UInt16, direction: DirectionalSplitDirection)] = [
        (123, .left),
        (124, .right),
        (125, .down),
        (126, .up),
    ]

    static func direction(
        charactersIgnoringModifiers: String?,
        modifierFlags: NSEvent.ModifierFlags,
        pressedKeyCodes: Set<UInt16>
    ) -> DirectionalSplitDirection? {
        resolve(
            modifierFlags: modifierFlags,
            charactersIgnoringModifiers: { charactersIgnoringModifiers },
            isKeyPressed: { pressedKeyCodes.contains($0) }
        )
    }

    static func resolve(
        modifierFlags: NSEvent.ModifierFlags,
        charactersIgnoringModifiers: () -> String?,
        isKeyPressed: (UInt16) -> Bool
    ) -> DirectionalSplitDirection? {
        let shortcutModifiers = modifierFlags.intersection([.command, .control, .option, .shift])
        guard shortcutModifiers == .command,
              charactersIgnoringModifiers()?.lowercased() == "d" else {
            return nil
        }

        var heldDirection: DirectionalSplitDirection?
        for arrow in arrowDirections where isKeyPressed(arrow.keyCode) {
            guard heldDirection == nil else { return nil }
            heldDirection = arrow.direction
        }
        return heldDirection
    }

    static func direction(
        for event: NSEvent,
        isKeyPressed: (UInt16) -> Bool = DirectionalSplitShortcut.isArrowKeyPressed
    ) -> DirectionalSplitDirection? {
        guard !event.isARepeat else { return nil }
        return resolve(
            modifierFlags: event.modifierFlags,
            charactersIgnoringModifiers: { event.charactersIgnoringModifiers },
            isKeyPressed: isKeyPressed
        )
    }

    static func isArrowKeyPressed(_ keyCode: UInt16) -> Bool {
        CGEventSource.keyState(.combinedSessionState, key: CGKeyCode(keyCode))
    }
}

extension AppDelegate {
    @MainActor func directionalSplitSelector(for event: NSEvent) -> Selector? {
        DirectionalSplitShortcut.direction(for: event)?.selector
    }
}
