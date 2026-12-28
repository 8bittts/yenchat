// The first step of engine-keys.sh: the keys of 14 layouts as the app sends them, one key on each line.
// The rules are those of the app's view: NSEvent+Extension.swift (yenKeyEvent, yenCharacters),
// String+Extension.swift (keyEventText) and SurfaceView_AppKit.swift (keyDown takes Option from the text when it counts as Alt).
import Carbon.HIToolbox
import Foundation

let layouts = ["US", "German", "French", "SwissGerman", "Spanish-ISO", "Dvorak", "DVORAK-QWERTYCMD", "Brazilian-ABNT2",
               "PolishPro", "Turkish-QWERTY-PC", "Russian", "Greek", "Hebrew", "KANA"]
// The bits of GHOSTTY_MODS_*, which the app's key events share.
let shift: UInt16 = 1, control: UInt16 = 2, option: UInt16 = 4, command: UInt16 = 8, capsLock: UInt16 = 16
let codes = Array(0x00...0x33) + [0x35, 0x5D, 0x5E]
    + [0x41, 0x43, 0x45, 0x4B, 0x4C, 0x4E, 0x51, 0x52, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5B, 0x5C] // The keypad.
    + [0x60, 0x61, 0x62, 0x63, 0x64, 0x65, 0x67, 0x69, 0x6B, 0x6D, 0x6F, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7A, 0x7B,
       0x7C, 0x7D, 0x7E]

struct Layout {
    let data: Data

    init(_ name: String) {
        let id = "com.apple.keylayout." + name
        let found = TISCreateInputSourceList([kTISPropertyInputSourceID: id] as CFDictionary, true).takeRetainedValue() as! [TISInputSource]
        let property = TISGetInputSourceProperty(found[0], kTISPropertyUnicodeKeyLayoutData)!
        data = Unmanaged<CFData>.fromOpaque(property).takeUnretainedValue() as Data
    }

    /// The text of a key, and whether it only starts a character.
    func text(_ code: Int, _ mods: UInt16) -> (String, dead: Bool) {
        var state = 0
        if mods & command != 0 { state |= cmdKey }
        if mods & shift != 0 { state |= shiftKey }
        if mods & capsLock != 0 { state |= alphaLock }
        if mods & option != 0 { state |= optionKey }
        if mods & control != 0 { state |= controlKey }
        func translate(_ options: Int) -> (String, UInt32) {
            var dead: UInt32 = 0, count = 0
            var units = [UniChar](repeating: 0, count: 8)
            data.withUnsafeBytes { bytes in
                _ = UCKeyTranslate(bytes.bindMemory(to: UCKeyboardLayout.self).baseAddress, UInt16(code), UInt16(kUCKeyActionDown),
                                   UInt32(state >> 8), UInt32(LMGetKbdType()), OptionBits(options), &dead, units.count, &count, &units)
            }
            return (String(decoding: units.prefix(count), as: UTF16.self), dead)
        }
        let (text, dead) = translate(0)
        return dead == 0 ? (text, false) : (translate(1 << kUCKeyTranslateNoDeadKeysBit).0, true)
    }
}

func printable(_ text: String) -> String {
    guard let first = text.unicodeScalars.first, first.value >= 0x20, first.value != 0x7F else { return "" }
    return text
}

func write(_ layout: String, _ code: Int, _ mods: UInt16, isAlt: Bool, press: Bool, text: String, base: String, composing: Bool) {
    let consumed = mods & ~(control | command) & (isAlt ? ~option : ~0)
    let hex = text.utf8.map { String(format: "%02x", $0) }.joined()
    print([layout, press ? "press" : "release", "\(code)", "\(mods)", "\(consumed)", isAlt ? "alt" : "text",
           composing ? "composing" : "-", hex.isEmpty ? "-" : hex, "\(base.unicodeScalars.first?.value ?? 0)"].joined(separator: "\t"))
}

let american = Layout("US")
let combinations: [UInt16] = [0, shift, option, shift | option, control, control | shift, control | option, command, command | shift, capsLock]
for name in layouts {
    let layout = Layout(name)
    for code in codes {
        // The keys that this layout shares with the American one say nothing new.
        let same = combinations.allSatisfy { layout.text(code, $0) == american.text(code, $0) }
        if name != "US" && same { continue }
        let base = layout.text(code, 0).0
        for mods in combinations {
            for isAlt in mods & option == 0 ? [false] : [false, true] {
                let applied = mods & (isAlt ? ~option : ~0)
                var (text, dead) = layout.text(code, applied)
                // yenCharacters takes Control away only from a control character.
                let plain = layout.text(code, applied & ~control).0
                // AppKit has a control character for these 2 also where the layout has none.
                if text.utf8.count == 1 && text.utf8.first! < 0x20 || applied & control != 0 && ["@", "^"].contains(plain) { text = plain }
                write(name, code, mods, isAlt: isAlt, press: true, text: dead ? "" : printable(text), base: base, composing: dead)
            }
        }
        write(name, code, 0, isAlt: false, press: false, text: "", base: base, composing: false)
    }
}
