import GhosttyVt
import Testing
@testable import YenVT

struct KeyMapTests {
    @Test func extendedMacPhysicalKeys() {
        // The Mac Help/Insert key sends Insert. ISO and JIS keys retain their physical identities.
        let cases: [(UInt16, GhosttyKey)] = [
            (0x69, GHOSTTY_KEY_F13), (0x6B, GHOSTTY_KEY_F14), (0x71, GHOSTTY_KEY_F15),
            (0x6A, GHOSTTY_KEY_F16), (0x40, GHOSTTY_KEY_F17), (0x4F, GHOSTTY_KEY_F18),
            (0x50, GHOSTTY_KEY_F19), (0x5A, GHOSTTY_KEY_F20), (0x47, GHOSTTY_KEY_NUM_LOCK),
            (0x6E, GHOSTTY_KEY_CONTEXT_MENU), (0x72, GHOSTTY_KEY_INSERT),
            (0x0A, GHOSTTY_KEY_INTL_BACKSLASH), (0x5D, GHOSTTY_KEY_INTL_YEN),
            (0x5E, GHOSTTY_KEY_INTL_RO), (0xFFFF, GHOSTTY_KEY_UNIDENTIFIED),
        ]
        for (code, expected) in cases {
            #expect(KeyMap.key(forKeyCode: code) == expected, "Mac code 0x\(String(code, radix: 16))")
        }
    }

    @Test func macFunctionKeysReachTheChildInBothProtocols() throws {
        let codes: [UInt16] = [0x69, 0x6B, 0x71, 0x6A, 0x40, 0x4F, 0x50, 0x5A, 0x47, 0x6E, 0x72]
        let legacy = ["25~", "26~", "28~", "29~", "31~", "32~", "33~", "34~", "", "29~", "2~"]
        let kitty = ["57376u", "57377u", "57378u", "57379u", "57380u", "57381u", "57382u", "57383u",
                     "57360u", "", "2~"]
        for (mode, expected) in [("", legacy), ("\\e[>31u", kitty)] {
            let pane = try readyHexPane(mode)
            defer { pane.close() }
            try #require(codes.count == expected.count)
            let sequences = expected.map { $0.isEmpty ? "" : "\u{1b}[" + $0 }
            for (code, sequence) in zip(codes, sequences) {
                let sent = try pane.send(key: HostKey(keyCode: UInt32(code), action: .press).input)
                #expect(sent == Array(sequence.utf8), "mode \(mode), code 0x\(String(code, radix: 16))")
            }
            let bytes = sequences.joined()
            #expect(try waitUntil(2) { try pane.hexScreen() == hex(bytes) }, "mode \(mode)")
        }
    }
}
