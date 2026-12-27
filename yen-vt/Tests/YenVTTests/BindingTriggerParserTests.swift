import GhosttyVt
import Testing
@testable import YenVT

struct BindingTriggerParserTests {
    private let ctrl = UInt16(GHOSTTY_MODS_CTRL)

    @Test func parsedBindingSpellingSurvivesAliasAndCaseFoldReplacement() throws {
        let first = try BindingTrigger.parse("command+option+shift+control+ẞ")
        let last = try BindingTrigger.parse("ß+ctrl+shift+opt+cmd")
        let held = UInt16(GHOSTTY_MODS_CTRL | GHOSTTY_MODS_SHIFT | GHOSTTY_MODS_ALT | GHOSTTY_MODS_SUPER)
        let event = KeyInput(key: GHOSTTY_KEY_S, mods: held, text: "ẞ")
        var table = [first.trigger: first.spelling]
        #expect(event.binding(in: table) == "command+option+shift+control+ẞ")
        table[last.trigger] = last.spelling
        #expect(table.count == 1)
        #expect(event.binding(in: table) == "ß+ctrl+shift+opt+cmd")
        #expect(try BindingTrigger.parse("alt+super+ctrl+shift+ß").trigger == first.trigger)
    }

    @Test func parsedBindingTableUsesPhysicalThenTextThenBaseThenCatchAll() throws {
        var table: [BindingTrigger: String] = [:]
        for spelling in ["catch_all", "catch_all+control", "ctrl+Q", "ctrl+apostrophe", "ctrl+Quote"] {
            let parsed = try BindingTrigger.parse(spelling)
            table[parsed.trigger] = parsed.spelling
        }
        var event = KeyInput(key: GHOSTTY_KEY_QUOTE, mods: ctrl, text: "'", unshifted: 0x71)
        #expect(event.binding(in: table) == "ctrl+Quote")
        event.key = GHOSTTY_KEY_A
        #expect(event.binding(in: table) == "ctrl+apostrophe")
        event.text = ""
        #expect(event.binding(in: table) == "ctrl+Q")
        event.unshifted = 0
        #expect(event.binding(in: table) == "catch_all+control")
        event.mods = UInt16(GHOSTTY_MODS_ALT)
        #expect(event.binding(in: table) == "catch_all")
        event.action = .release
        #expect(event.binding(in: table) == nil)
    }

    @Test func parsedPhysicalBindingsUsePinnedSnakeAndW3CNames() throws {
        let cases: [(GhosttyKey, [String])] = [
            (GHOSTTY_KEY_A, ["key_a", "KeyA", "keyA", "KEY_A"]),
            (GHOSTTY_KEY_DIGIT_8, ["digit_8", "Digit8"]),
            (GHOSTTY_KEY_INTL_RO, ["intl_ro", "IntlRo"]),
            (GHOSTTY_KEY_PAGE_DOWN, ["page_down", "PageDown", "PAGE_DOWN"]),
            (GHOSTTY_KEY_NUMPAD_MEMORY_ADD, ["numpad_memory_add", "NumpadMemoryAdd"]),
            (GHOSTTY_KEY_F25, ["f25", "F25"]),
            (GHOSTTY_KEY_FN, ["fn", "Fn"]),
            (GHOSTTY_KEY_LAUNCH_APP_2, ["launch_app_2", "LaunchApp2"]),
            (GHOSTTY_KEY_PASTE, ["paste", "Paste"])
        ]
        for (key, names) in cases {
            for name in names {
                let parsed = try BindingTrigger.parse(name)
                #expect(KeyInput(key: key).binding(in: [parsed.trigger: parsed.spelling]) == name)
            }
        }
    }

    @Test func parsedLegacyBindingsDistinguishNamedTextFromPositions() throws {
        let cases: [(String, BindingTrigger)] = [
            ("zero", .unicode("0", mods: ctrl)), ("nine", .unicode("9", mods: ctrl)),
            ("physical:nine", .physical(GHOSTTY_KEY_DIGIT_9, mods: ctrl)),
            ("plus", .unicode("+", mods: ctrl)), ("apostrophe", .unicode("'", mods: ctrl)),
            ("physical:apostrophe", .physical(GHOSTTY_KEY_QUOTE, mods: ctrl)),
            ("grave_accent", .physical(GHOSTTY_KEY_BACKQUOTE, mods: ctrl)),
            ("physical:left_bracket", .physical(GHOSTTY_KEY_BRACKET_LEFT, mods: ctrl)),
            ("right", .physical(GHOSTTY_KEY_ARROW_RIGHT, mods: ctrl)),
            ("kp_1", .physical(GHOSTTY_KEY_NUMPAD_1, mods: ctrl)),
            ("physical:kp_page_up", .physical(GHOSTTY_KEY_NUMPAD_PAGE_UP, mods: ctrl)),
            ("kp_separator", .physical(GHOSTTY_KEY_NUMPAD_SEPARATOR, mods: ctrl)),
            ("right_super", .physical(GHOSTTY_KEY_META_RIGHT, mods: ctrl))
        ]
        for (name, expected) in cases {
            #expect(try BindingTrigger.parse("ctrl+" + name).trigger == expected, "\(name)")
        }
    }

    @Test func parsedBindingSeparatorsAndScalarBytesStayLiteral() throws {
        let cases: [(String, Unicode.Scalar, UInt16)] = [
            ("+", "+", 0), ("ctrl++", "+", ctrl), ("+ctrl", "+", ctrl),
            ("ctrl++shift", "+", ctrl | UInt16(GHOSTTY_MODS_SHIFT)),
            ("=", "=", 0), ("=+ctrl", "=", ctrl), ("ctrl+=", "=", ctrl),
            ("ctrl+>", ">", ctrl), ("a+", "a", 0), ("ctrl+ ", " ", ctrl),
            ("ctrl+\u{301}", "\u{301}", ctrl), ("ctrl+\u{212A}", "k", ctrl),
            ("ctrl+\u{1F680}", "\u{1F680}", ctrl), ("\u{0}", "\u{0}", 0)
        ]
        for (spelling, scalar, mods) in cases {
            let parsed = try BindingTrigger.parse(bytes: spelling.utf8)
            #expect(parsed.spelling.utf8.elementsEqual(spelling.utf8))
            #expect(parsed.trigger == .unicode(scalar, mods: mods), "\(spelling)")
        }
    }

    @Test func parsedBindingLockModifiersAndUnsetKeysFollowPinnedPrecedence() throws {
        let locks = UInt16(GHOSTTY_MODS_CAPS_LOCK | GHOSTTY_MODS_NUM_LOCK)
        let locked = try BindingTrigger.parse("caps_lock+num_lock+a")
        #expect(locked.trigger == .unicode("a", mods: locks))
        #expect(KeyInput(key: GHOSTTY_KEY_A, mods: locks, text: "a").binding(in: [locked.trigger: true]) == nil)
        #expect(try BindingTrigger.parse("CapsLock").trigger == .physical(GHOSTTY_KEY_CAPS_LOCK, mods: 0))
        #expect(try BindingTrigger.parse("NUM_LOCK").trigger == .physical(GHOSTTY_KEY_NUM_LOCK, mods: 0))
        for spelling in ["ctrl", "ctrl+", "unidentified+control", "ctrl+Unidentified"] {
            let parsed = try BindingTrigger.parse(spelling)
            let event = KeyInput(key: GHOSTTY_KEY_UNIDENTIFIED, mods: ctrl)
            #expect(event.binding(in: [parsed.trigger: parsed.spelling]) == spelling)
        }
        #expect(try BindingTrigger.parse("unidentified+ctrl+a").trigger == .unicode("a", mods: ctrl))
    }

    @Test func singleBindingParserRejectsMalformedNamesAndWholeBindings() {
        for spelling in [
            "", "++", "a++", "ctrl+++", "ctrl+a+b", "a+unidentified", "a+catch_all", "catch_all+catch_all",
            "shift+shift+a", "ctrl+a+control", "cmd+super+a", "option+opt+a", "num_lock+num_lock+a",
            "CTRL+a", "ctrl +a", "ctrl+ a", "Keya", "KEYA", "Key_A1", "f_1", "F26", "kp_clear",
            "physical:plus", "physical:a", "physical:key_a", "Plus", "CatchAll", "fn+a", "ctrl_side+a",
            "\u{212A}eyA", "e\u{301}", "ss", "ctrl+a=ignore", "==ignore", "chain=new_tab", "global:ctrl+a",
            "unconsumed:a", "ctrl+a>ctrl+b", "a>", ">a", "a>b=new_window"
        ] {
            #expect(throws: BindingTrigger.ParseError.invalidFormat, "\(spelling)") {
                try BindingTrigger.parse(spelling)
            }
        }
    }

    @Test func singleBindingParserRejectsMalformedUTF8BeforeFolding() throws {
        for invalid: [UInt8] in [[0xff], [0xc0, 0x80], [0xe2, 0x82], [0xed, 0xa0, 0x80]] {
            #expect(throws: BindingTrigger.ParseError.invalidFormat) {
                try BindingTrigger.parse(bytes: Array("ctrl+".utf8) + invalid)
            }
        }
        #expect(try BindingTrigger.parse(bytes: "ctrl+\u{FFFD}".utf8).trigger == .unicode("\u{FFFD}", mods: ctrl))
    }
}
