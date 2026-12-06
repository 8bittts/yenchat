// Key, mouse and focus encoding through the library (guide-input). The pane
// has no window, so a typed character is turned into the physical key a US
// ANSI keyboard would report; a real host gets the key from NSEvent and the
// text from the input method.
import Foundation
import GhosttyVt

private let modShift = GhosttyMods(1 << 0)
let modCtrl = GhosttyMods(1 << 1)

/// The unshifted and shifted characters of each US ANSI punctuation key.
private let punctuation: [(GhosttyKey, Character, Character)] = [
    (GHOSTTY_KEY_BACKQUOTE, "`", "~"), (GHOSTTY_KEY_MINUS, "-", "_"), (GHOSTTY_KEY_EQUAL, "=", "+"),
    (GHOSTTY_KEY_BRACKET_LEFT, "[", "{"), (GHOSTTY_KEY_BRACKET_RIGHT, "]", "}"),
    (GHOSTTY_KEY_BACKSLASH, "\\", "|"), (GHOSTTY_KEY_SEMICOLON, ";", ":"), (GHOSTTY_KEY_QUOTE, "'", "\""),
    (GHOSTTY_KEY_COMMA, ",", "<"), (GHOSTTY_KEY_PERIOD, ".", ">"), (GHOSTTY_KEY_SLASH, "/", "?"),
    (GHOSTTY_KEY_SPACE, " ", " "),
]
private let shiftedDigits: [Character] = [")", "!", "@", "#", "$", "%", "^", "&", "*", "("]

struct KeyStroke {
    let key: GhosttyKey
    let mods: GhosttyMods
    let unshifted: Character
}

/// The key, modifiers and unshifted character that type `ch`, or nil.
func keyStroke(for ch: Character) -> KeyStroke? {
    guard let ascii = ch.asciiValue else { return nil }
    if ch.isLetter {
        let lower = Character(ch.lowercased())
        let key = GhosttyKey(GHOSTTY_KEY_A.rawValue + UInt32(lower.asciiValue! - 97))
        return KeyStroke(key: key, mods: ch.isUppercase ? modShift : 0, unshifted: lower)
    }
    if ch.isNumber {
        return KeyStroke(key: GhosttyKey(GHOSTTY_KEY_DIGIT_0.rawValue + UInt32(ascii - 48)), mods: 0, unshifted: ch)
    }
    if let digit = shiftedDigits.firstIndex(of: ch) {
        return KeyStroke(key: GhosttyKey(GHOSTTY_KEY_DIGIT_0.rawValue + UInt32(digit)), mods: modShift,
                         unshifted: Character(String(digit)))
    }
    for (key, plain, shifted) in punctuation {
        if ch == plain { return KeyStroke(key: key, mods: 0, unshifted: plain) }
        if ch == shifted { return KeyStroke(key: key, mods: modShift, unshifted: plain) }
    }
    return nil
}

final class KeyInput {
    private let encoder: GhosttyKeyEncoder
    private let event: GhosttyKeyEvent
    private(set) var encodedBytes = 0
    private(set) var keyEvents = 0

    init() throws {
        var e: GhosttyKeyEncoder?
        var ev: GhosttyKeyEvent?
        try check(ghostty_key_encoder_new(nil, &e), "ghostty_key_encoder_new")
        try check(ghostty_key_event_new(nil, &ev), "ghostty_key_event_new")
        encoder = e!
        event = ev!
    }

    deinit {
        ghostty_key_event_free(event)
        ghostty_key_encoder_free(encoder)
    }

    /// Encode one press with the terminal's current modes; returns the bytes.
    func encode(_ pane: Pane, key: GhosttyKey, mods: GhosttyMods, unshifted: Character?, text: String) throws -> [UInt8] {
        // guide-input: sync from the terminal right before encoding.
        try check(ghostty_key_encoder_set_from_terminal(encoder, pane.terminal), "set_from_terminal")
        _ = ghostty_key_event_set_action(event, GHOSTTY_KEY_ACTION_PRESS)
        _ = ghostty_key_event_set_key(event, key)
        _ = ghostty_key_event_set_mods(event, mods)
        _ = ghostty_key_event_set_consumed_mods(event, mods & modShift)
        _ = ghostty_key_event_set_unshifted_codepoint(event, unshifted?.unicodeScalars.first?.value ?? 0)
        var out = [UInt8](repeating: 0, count: 128)
        var written = 0
        let utf8 = Array(text.utf8)
        // The event borrows the text, so encode while the bytes are alive.
        let result = utf8.withUnsafeBufferPointer { textBuf in
            _ = ghostty_key_event_set_utf8(event, GhosttyString(ptr: textBuf.baseAddress, len: textBuf.count))
            return ghostty_key_encoder_encode(encoder, event, &out, out.count, &written)
        }
        _ = ghostty_key_event_set_utf8(event, GhosttyString(ptr: nil, len: 0))
        try check(result, "ghostty_key_encoder_encode")
        keyEvents += 1
        encodedBytes += written
        return Array(out[0..<written])
    }

    /// Type a line through the encoder, one key press per character, then Enter.
    func type(_ line: String, into pane: Pane, enter: Bool = true) throws {
        for ch in line {
            guard let stroke = keyStroke(for: ch) else { throw PaneError(description: "no key for \(ch)") }
            let bytes = try encode(pane, key: stroke.key, mods: stroke.mods, unshifted: stroke.unshifted,
                                   text: String(ch))
            bytes.withUnsafeBytes { pane.writePTY($0) }
        }
        if enter {
            let bytes = try encode(pane, key: GHOSTTY_KEY_ENTER, mods: 0, unshifted: nil, text: "")
            bytes.withUnsafeBytes { pane.writePTY($0) }
        }
    }
}

/// One mouse press at a pixel position, encoded with the terminal's tracking
/// mode and format (guide-input, Mouse). Size and button state are the host's.
func encodeMousePress(_ pane: Pane, x: Float, y: Float) throws -> [UInt8] {
    var encoder: GhosttyMouseEncoder?
    var event: GhosttyMouseEvent?
    try check(ghostty_mouse_encoder_new(nil, &encoder), "ghostty_mouse_encoder_new")
    try check(ghostty_mouse_event_new(nil, &event), "ghostty_mouse_event_new")
    defer {
        ghostty_mouse_event_free(event)
        ghostty_mouse_encoder_free(encoder)
    }
    try check(ghostty_mouse_encoder_set_from_terminal(encoder, pane.terminal), "mouse set_from_terminal")
    var size = GhosttyMouseEncoderSize()
    size.size = MemoryLayout<GhosttyMouseEncoderSize>.size
    size.screen_width = UInt32(pane.cols) * pane.cellWidth
    size.screen_height = UInt32(pane.rows) * pane.cellHeight
    size.cell_width = pane.cellWidth
    size.cell_height = pane.cellHeight
    try check(ghostty_mouse_encoder_set(encoder, GHOSTTY_MOUSE_ENCODER_OPT_SIZE, &size), "mouse size")
    _ = ghostty_mouse_event_set_action(event, GHOSTTY_MOUSE_ACTION_PRESS)
    _ = ghostty_mouse_event_set_button(event, GHOSTTY_MOUSE_BUTTON_LEFT)
    _ = ghostty_mouse_event_set_position(event, GhosttyMousePosition(x: x, y: y))
    var out = [UInt8](repeating: 0, count: 128)
    var written = 0
    try check(ghostty_mouse_encoder_encode(encoder, event, &out, out.count, &written), "mouse encode")
    return Array(out[0..<written])
}

/// The text a paste offers; the pane never reads the system pasteboard.
private final class PasteSource {
    let bytes: [UInt8]
    init(_ text: String) { bytes = Array(text.utf8) }
}

private let readPaste: GhosttyMimeReaderFn = { userdata, _, writer in
    let source = Unmanaged<PasteSource>.fromOpaque(userdata!).takeUnretainedValue()
    return source.bytes.withUnsafeBufferPointer { writer.write(writer.userdata, $0.baseAddress, $0.count) }
}

/// guide-input, Paste: the terminal frames the text for its current modes and
/// writes it through the write_pty effect. Returns the library's result.
func paste(_ pane: Pane, text: String) -> GhosttyResult {
    let source = PasteSource(text)
    let mime: StaticString = "text/plain"
    var mimes = [GhosttyString(ptr: mime.utf8Start, len: mime.utf8CodeUnitCount)]
    return withExtendedLifetime(source) {
        mimes.withUnsafeMutableBufferPointer { buf in
            var p = GhosttyPaste()
            p.size = MemoryLayout<GhosttyPaste>.size
            p.location = GHOSTTY_CLIPBOARD_LOCATION_STANDARD
            p.source = GHOSTTY_PASTE_SOURCE_CLIPBOARD
            p.mimes = UnsafePointer(buf.baseAddress)
            p.mimes_len = buf.count
            p.reader = GhosttyMimeReader(read: readPaste, userdata: Unmanaged.passUnretained(source).toOpaque())
            var pasted = false
            return ghostty_terminal_paste(pane.terminal, &p, &pasted)
        }
    }
}

/// Focus has no encoder: check mode 1004 first (guide-input, Focus).
func encodeFocusGained(_ pane: Pane) throws -> [UInt8] {
    guard pane.modeEnabled(ghostty_mode_new(1004, false)) else { return [] }
    var out = [UInt8](repeating: 0, count: 8)
    var written = 0
    try check(ghostty_focus_encode(GHOSTTY_FOCUS_GAINED, &out, out.count, &written), "ghostty_focus_encode")
    return Array(out[0..<written])
}
