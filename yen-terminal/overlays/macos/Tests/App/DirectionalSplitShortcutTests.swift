import AppKit
import Testing

@testable import YEN

struct DirectionalSplitShortcutTests {
    @Test(arguments: [
        (keyCode: UInt16(123), direction: DirectionalSplitDirection.left),
        (keyCode: UInt16(124), direction: DirectionalSplitDirection.right),
        (keyCode: UInt16(125), direction: DirectionalSplitDirection.down),
        (keyCode: UInt16(126), direction: DirectionalSplitDirection.up),
    ])
    func cmdDUsesTheHeldArrowDirection(keyCode: UInt16, direction: DirectionalSplitDirection) {
        #expect(chordDirection(
            charactersIgnoringModifiers: "d",
            modifierFlags: .command,
            pressedKeyCodes: [keyCode]
        ) == direction)
    }

    @Test func chordRequiresCmdDAndExactlyOneArrow() {
        #expect(chordDirection(
            charactersIgnoringModifiers: "d",
            modifierFlags: [],
            pressedKeyCodes: [123]
        ) == nil)
        #expect(chordDirection(
            charactersIgnoringModifiers: "d",
            modifierFlags: [.command, .shift],
            pressedKeyCodes: [123]
        ) == nil)
        #expect(chordDirection(
            charactersIgnoringModifiers: "x",
            modifierFlags: .command,
            pressedKeyCodes: [123]
        ) == nil)
        #expect(chordDirection(
            charactersIgnoringModifiers: "d",
            modifierFlags: .command,
            pressedKeyCodes: []
        ) == nil)
        #expect(chordDirection(
            charactersIgnoringModifiers: "d",
            modifierFlags: .command,
            pressedKeyCodes: [123, 126]
        ) == nil)
    }

    @MainActor
    @Test func keysOtherThanCmdDReadNoArrowState() {
        let keys: [(characters: String, flags: NSEvent.ModifierFlags, isARepeat: Bool)] = [
            ("a", [], false),
            ("d", [], false),
            ("x", .command, false),
            ("d", [.command, .shift], false),
            ("d", [.command, .option], false),
            ("d", .command, true),
        ]
        for key in keys {
            var reads = 0
            let event = makeKeyEvent(characters: key.characters, flags: key.flags, isARepeat: key.isARepeat)
            let direction = DirectionalSplitShortcut.direction(for: event) { _ in
                reads += 1
                return true
            }
            #expect(direction == nil, "\(key.characters) \(key.flags.rawValue)")
            #expect(reads == 0, "\(key.characters) \(key.flags.rawValue)")
        }
    }

    @MainActor
    @Test func cmdDReadsTheArrowStateAfterTheMatch() {
        var reads: [UInt16] = []
        let event = makeKeyEvent(characters: "d", flags: .command, isARepeat: false)
        let direction = DirectionalSplitShortcut.direction(for: event) { keyCode in
            reads.append(keyCode)
            return keyCode == 125
        }
        #expect(direction == .down)
        #expect(reads == [123, 124, 125, 126])
    }

    @Test func charactersAreReadOnlyForCommandAlone() {
        var characterReads = 0
        let readCharacters: () -> String? = {
            characterReads += 1
            return "d"
        }
        #expect(DirectionalSplitShortcut.resolve(
            modifierFlags: [],
            charactersIgnoringModifiers: readCharacters,
            isKeyPressed: { _ in true }
        ) == nil)
        #expect(DirectionalSplitShortcut.resolve(
            modifierFlags: [.command, .control],
            charactersIgnoringModifiers: readCharacters,
            isKeyPressed: { _ in true }
        ) == nil)
        #expect(characterReads == 0)
    }

    private func chordDirection(
        charactersIgnoringModifiers: String?,
        modifierFlags: NSEvent.ModifierFlags,
        pressedKeyCodes: Set<UInt16>
    ) -> DirectionalSplitDirection? {
        DirectionalSplitShortcut.resolve(
            modifierFlags: modifierFlags,
            charactersIgnoringModifiers: { charactersIgnoringModifiers },
            isKeyPressed: { pressedKeyCodes.contains($0) }
        )
    }

    private func makeKeyEvent(characters: String, flags: NSEvent.ModifierFlags, isARepeat: Bool) -> NSEvent {
        NSEvent.keyEvent(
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
        )!
    }
}
