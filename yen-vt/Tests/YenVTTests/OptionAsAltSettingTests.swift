import GhosttyVt
import Testing
@testable import YenVT

struct OptionAsAltSettingTests {
    private let us = "com.apple.keylayout.US"
    private let leftA = KeyInput(key: GHOSTTY_KEY_A, mods: UInt16(GHOSTTY_MODS_ALT),
                                 text: "å", unshifted: 0x61)
    private let rightA = KeyInput(key: GHOSTTY_KEY_A, mods: UInt16(GHOSTTY_MODS_ALT | GHOSTTY_MODS_ALT_SIDE),
                                  text: "å", unshifted: 0x61)
    private let escaped: [UInt8] = [0x1b, 0x61]
    private let translated: [UInt8] = [0xc3, 0xa5]

    @Test func unsetOnUSUsesEscapeForEitherOptionKey() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"))
        defer { pane.close() }
        OptionAsAltSetting().apply(to: pane, layoutID: us)
        #expect(try pane.send(key: leftA) == escaped)
        #expect(try pane.send(key: rightA) == escaped)
    }

    @Test func switchingLayoutsResolvesUnsetAndPreservesRightOnOnePane() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 10"))
        defer { pane.close() }
        var setting = OptionAsAltSetting()
        let layouts = [(us, escaped), ("com.apple.keylayout.ABC", translated),
                       ("com.apple.keylayout.USInternational", escaped)]
        for (layout, expected) in layouts {
            setting.apply(to: pane, layoutID: layout)
            #expect(try pane.send(key: leftA) == expected, "\(layout) left")
            #expect(try pane.send(key: rightA) == expected, "\(layout) right")
        }

        try setting.assign("right")
        for (layout, _) in layouts {
            setting.apply(to: pane, layoutID: layout)
            #expect(try pane.send(key: leftA) == translated, "\(layout) left")
            #expect(try pane.send(key: rightA) == escaped, "\(layout) right")
        }
    }

    @Test func layoutFallbackUsesExactAppleIdentifiers() throws {
        var setting = OptionAsAltSetting()
        let international = "com.apple.keylayout.USInternational"
        #expect(setting.resolved(layoutID: us) == .both)
        #expect(setting.resolved(layoutID: international) == .both)
        #expect(setting.resolved(layoutID: "com.apple.keylayout.ABC") == .none)
        #expect(setting.resolved(layoutID: "com.apple.keylayout.us") == .none)
        #expect(setting.resolved(layoutID: nil) == .none)
        try setting.assign("false")
        #expect(setting.resolved(layoutID: international) == .none)
        try setting.assign("true")
        #expect(setting.resolved(layoutID: nil) == .both)
    }

    @Test func missingAndInvalidValuesLeaveLastAssignmentIntact() throws {
        var setting = OptionAsAltSetting()
        try setting.assign("right")
        #expect(throws: OptionAsAltSetting.Diagnostic.valueRequired) {
            try setting.assign(nil)
        }
        #expect(setting.resolved(layoutID: us) == .right)
        for token in ["TRUE", "1", "0", "yes", "no", "both", "none", " left ", "true # comment", " "] {
            #expect(throws: OptionAsAltSetting.Diagnostic.invalidValue(token)) {
                try setting.assign(token)
            }
            #expect(setting.resolved(layoutID: us) == .right)
        }
        try setting.assign("left")
        #expect(setting.resolved(layoutID: nil) == .left)
    }

    @Test func repeatedAssignmentsAndResetChangeEncodedBytesOnTheSamePane() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"))
        defer { pane.close() }
        var setting = OptionAsAltSetting()
        for (token, left, right) in [
            ("left", escaped, translated),
            ("right", translated, escaped),
            ("true", escaped, escaped),
            ("false", translated, translated),
            ("", escaped, escaped),
        ] {
            try setting.assign(token)
            setting.apply(to: pane, layoutID: us)
            #expect(try pane.send(key: leftA) == left)
            #expect(try pane.send(key: rightA) == right)
        }
        setting.apply(to: pane, layoutID: nil)
        #expect(try pane.send(key: leftA) == translated)
        #expect(try pane.send(key: rightA) == translated)
    }
}
