import AppKit
import Testing

@testable import YEN

@MainActor
struct DirectionalSplitShortcutTests {
    /// The split that this key press opens while `held` arrows are down, and how many
    /// times it asked for the state of an arrow.
    private func press(
        _ characters: String,
        _ flags: NSEvent.ModifierFlags = .command,
        held: Set<UInt16>,
        isARepeat: Bool = false
    ) throws -> (split: DirectionalSplitDirection?, arrowReads: Int) {
        let event = try #require(NSEvent.keyEvent(
            with: .keyDown,
            location: .zero,
            modifierFlags: flags,
            timestamp: 0,
            windowNumber: 0,
            context: nil,
            characters: characters,
            charactersIgnoringModifiers: characters,
            isARepeat: isARepeat,
            keyCode: 2
        ))
        var reads = 0
        let split = DirectionalSplitShortcut.direction(for: event) {
            reads += 1
            return held.contains($0)
        }
        return (split, reads)
    }

    @Test func commandDSplitsTowardTheOneHeldArrow() throws {
        let splits: [(held: Set<UInt16>, split: DirectionalSplitDirection?)] = [
            ([123], .left), ([124], .right), ([125], .down), ([126], .up),
            ([], nil), ([123, 126], nil),
        ]
        for (held, split) in splits {
            #expect(try press("d", held: held).split == split, "\(held)")
        }
        #expect(try press("d", [.command, .capsLock], held: [123]).split == .left)
    }

    /// The state of an arrow comes from the window server, so typing must not ask for it.
    @Test func everyOtherKeyIsLeftAloneWithoutReadingTheArrows() throws {
        let keys: [(characters: String, flags: NSEvent.ModifierFlags)] = [
            ("a", []), ("d", []), ("x", .command),
            ("d", [.command, .shift]), ("d", [.command, .option]), ("d", [.command, .control]),
        ]
        for (characters, flags) in keys {
            #expect(try press(characters, flags, held: [123]) == (nil, 0), "\(characters) \(flags.rawValue)")
        }
        #expect(try press("d", held: [123], isARepeat: true) == (nil, 0))
    }
}
