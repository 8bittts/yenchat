// The inspector's panel "Terminal IO" (src/inspector/widgets/termio.zig).
import Dispatch
import GhosttyVt
import Synchronization

/// One thing that the terminal read from the program.
public struct InspectorEvent: Sendable, Equatable {
    public enum Kind: String, Sendable { case print, execute, csi, esc, osc, dcs, apc }

    /// Counts the events that were recorded, also those that are left out as text.
    public internal(set) var number: Int
    public let kind: Kind
    /// Without the content of a control string, which can be the clipboard or a typed command line.
    public let text: String
}

public enum InspectorRecording: Sendable, Equatable {
    case on
    /// A program reads a password, secure input is on, or the terminal gives no answer.
    case secret
    /// The person typed while it was secret, and the program can still print that text.
    case stopped
    case paused
    /// The program has ended.
    case ended
}

/// Splits output where the library's own parser does. The library reports no plain sequence, so the bytes get their
/// names here. The lock of its log guards it.
final class InspectorEventReader: @unchecked Sendable {
    /// No sequence that has a name is longer.
    private static let limit = 4096
    private static let escape: UInt8 = 0x1b, bell: UInt8 = 0x07, cancel: UInt8 = 0x18, substitute: UInt8 = 0x1a

    let terminal: GhosttyTerminal
    private let commands: GhosttyOscParser
    /// The open sequence or character, up to the limit.
    private var piece: [UInt8] = []
    private(set) var isOpen = false
    private var endedString = false
    var count = 0
    private var events: [InspectorEvent] = []
    private var keepsText = false

    var keptBytes: Int { piece.count }

    init() throws {
        var terminal: GhosttyTerminal?, commands: GhosttyOscParser?
        try vt(ghostty_terminal_new(nil, &terminal, 1, 1), "terminal_new")
        guard let terminal else { throw VTError.host("Terminal creation returned no handle") }
        var noHistory = 0
        guard ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_BYTES, &noHistory) == GHOSTTY_SUCCESS,
              ghostty_osc_new(nil, &commands) == GHOSTTY_SUCCESS, let commands else {
            ghostty_terminal_free(terminal)
            throw VTError.host("The parsers of the inspector could not be created")
        }
        (self.terminal, self.commands) = (terminal, commands)
    }

    deinit {
        ghostty_osc_free(commands)
        ghostty_terminal_free(terminal)
    }

    func read(_ bytes: UnsafeRawBufferPointer, text: Bool) -> [InspectorEvent] {
        keepsText = text
        defer { events = [] }
        var rest = bytes.bindMemory(to: UInt8.self)[...]
        while let byte = rest.first {
            if !isOpen, byte < 0x80, byte != Self.escape {
                add(Unicode.Scalar(byte))
                rest = rest.dropFirst()
                continue
            }
            let payload = payload(rest)
            if payload.isEmpty { rest = rest.dropFirst(parse(rest)) } else {
                keep(payload)
                rest = rest.dropFirst(payload.count)
            }
        }
        return events
    }

    /// The part of an open string that cannot end it. It stays out of the second terminal, which must not run an
    /// image or clipboard command again.
    private func payload(_ bytes: Slice<UnsafeBufferPointer<UInt8>>) -> Slice<UnsafeBufferPointer<UInt8>> {
        switch string {
        case UInt8(ascii: "]"): bytes.prefix { $0 >= 0x20 }
        case .some: bytes.prefix { (0x20..<0x7f).contains($0) }
        case nil: bytes.prefix(0)
        }
    }

    /// The byte after the escape of an open OSC, APC, SOS or PM string.
    private var string: UInt8? {
        guard isOpen, piece.count > 1, piece[0] == Self.escape, "]_X^".utf8.contains(piece[1]) else { return nil }
        return piece[1]
    }

    /// Answers how many bytes the library took.
    private func parse(_ bytes: Slice<UnsafeBufferPointer<UInt8>>) -> Int {
        var taken = 0
        if !isOpen {
            // At ground the library stops before the first byte.
            ghostty_terminal_vt_write(terminal, bytes.base.baseAddress! + bytes.startIndex, 1)
            isOpen = true
            collect(bytes.prefix(1))
            taken = 1
        }
        let rest = UnsafeBufferPointer(rebasing: bytes.dropFirst(taken))
        var stop = GhosttyTerminalWriteStop()
        stop.size = MemoryLayout<GhosttyTerminalWriteStop>.size
        let ends = GHOSTTY_TERMINAL_BOUNDARY_GROUND.rawValue | GHOSTTY_TERMINAL_BOUNDARY_OSC_START.rawValue
            | GHOSTTY_TERMINAL_BOUNDARY_APC_START.rawValue
        let result = ghostty_terminal_vt_write_until(terminal, rest.baseAddress, rest.count, ends, &stop)
        collect(rest[..<stop.consumed])
        if result == GHOSTTY_SUCCESS, stop.reached & GHOSTTY_TERMINAL_BOUNDARY_GROUND.rawValue != 0 {
            finish()
            isOpen = false
        }
        return taken + stop.consumed
    }

    private func collect(_ bytes: Slice<UnsafeBufferPointer<UInt8>>) {
        for byte in bytes {
            if byte == Self.escape {
                begin([byte])
            } else if piece.first != Self.escape {
                piece.append(byte)
            } else if (0x80..<0xa0).contains(byte), !takesHighBytes {
                // Inside a sequence the 8-bit form of a control is the same as its form with an escape.
                begin([Self.escape, byte - 0x40])
            } else {
                collect(byte)
            }
        }
    }

    private func begin(_ bytes: [UInt8]) {
        finish()
        piece = bytes
    }

    /// A byte of an escape sequence.
    private func collect(_ byte: UInt8) {
        if byte == Self.cancel || byte == Self.substitute {
            piece = []
            add(Unicode.Scalar(byte))
        } else if string == nil, piece.dropFirst().first != UInt8(ascii: "P"), byte < 0x20 || byte == 0x7f {
            if byte < 0x20 { add(Unicode.Scalar(byte)) }
        } else if piece.count < Self.limit {
            piece.append(byte)
        }
    }

    /// An OSC string, and a DCS string after its header, can hold UTF-8 text.
    private var takesHighBytes: Bool {
        switch piece.dropFirst().first {
        case UInt8(ascii: "]"): true
        case UInt8(ascii: "P"): !Self.isHeader(piece[2...])
        default: false
        }
    }

    private static func isHeader(_ bytes: ArraySlice<UInt8>) -> Bool {
        // Lazy, because a payload asks this for each of its high bytes.
        let rest = bytes.lazy.filter { $0 >= 0x20 && $0 != 0x7f }
        let numbers = rest.dropFirst((0x3c..<0x40).contains(rest.first ?? 0) ? 1 : 0).drop { (0x30..<0x3a).contains($0) || $0 == 0x3b }
        return numbers.allSatisfy { (0x20..<0x30).contains($0) }
    }

    private func keep(_ bytes: Slice<UnsafeBufferPointer<UInt8>>) {
        piece.append(contentsOf: bytes.prefix(max(0, Self.limit - piece.count)))
    }

    private func finish() {
        let bytes = piece, followsString = endedString
        piece = []
        endedString = false
        guard bytes.first == Self.escape else { return String(decoding: bytes, as: UTF8.self).unicodeScalars.forEach(add) }
        guard bytes.count > 1 else { return }
        let body = bytes[2...]
        endedString = "P]_X^".utf8.contains(bytes[1])
        switch bytes[1] {
        case UInt8(ascii: "["): Self.command(body).map { add(.csi, $0) }
        case UInt8(ascii: "P"): Self.command(body, isString: true).map { add(.dcs, $0) }
        case UInt8(ascii: "]"): name(body).map { add(.osc, $0) }
        case UInt8(ascii: "_"): add(.apc, "APC")
        case UInt8(ascii: "X"): add(.apc, "SOS")
        case UInt8(ascii: "^"): add(.apc, "PM")
        // The second byte of a string's end.
        case UInt8(ascii: "\\") where followsString: break
        default: Self.escaped(bytes[1...]).map { add(.esc, $0) }
        }
    }

    private func add(_ scalar: Unicode.Scalar) {
        switch scalar.value {
        case 0..<0x20: add(.execute, "\(Self.control(scalar.value)) (0x\(String(scalar.value, radix: 16, uppercase: true)))")
        // The terminal ignores these when they come as UTF-8.
        case 0x80..<0xa0: break
        default: add(.print, "'\(scalar)' (U+\(String(scalar.value, radix: 16, uppercase: true)))")
        }
    }

    private func add(_ kind: InspectorEvent.Kind, _ text: @autoclosure () -> String) {
        count += 1
        if kind != .print || keepsText { events.append(InspectorEvent(number: count, kind: kind, text: text())) }
    }

    private static func control(_ byte: UInt32) -> String {
        let names = ["NUL", "SOH", "STX", "ETX", "EOT", "ENQ", "ACK", "BEL", "BS", "HT", "LF", "VT", "FF", "CR", "SO", "SI"]
        return names.indices.contains(Int(byte)) ? names[Int(byte)] : "?"
    }

    private static func escaped(_ bytes: ArraySlice<UInt8>) -> String? {
        let bytes = bytes.filter { $0 != 0x7f }, marks = bytes.prefix { (0x20..<0x30).contains($0) }
        guard bytes.count == marks.count + 1, let final = bytes.last, (0x30..<0x7f).contains(final) else { return nil }
        return spaced(marks) + String(UnicodeScalar(final))
    }

    private static func spaced(_ marks: some Sequence<UInt8>) -> String {
        marks.prefix(4).map { "\(UnicodeScalar($0)) " }.joined()
    }

    /// Nil for what the parser ignores (src/terminal/parse_table.zig, and Parser.zig csi_dispatch and dcs_hook).
    private static func command(_ bytes: ArraySlice<UInt8>, isString: Bool = false) -> String? {
        var rest = bytes.filter { $0 != 0x7f }[...]
        let mark = rest.prefix(1).filter { (0x3c..<0x40).contains($0) }
        rest = rest.dropFirst(mark.count)
        let numbers = rest.prefix { (0x30..<0x3c).contains($0) }
        rest = rest.dropFirst(numbers.count)
        let marks = rest.prefix { (0x20..<0x30).contains($0) }
        guard let final = rest.dropFirst(marks.count).first, (0x40..<0x7f).contains(final) else { return nil }
        if numbers.contains(UInt8(ascii: ":")), isString || final != UInt8(ascii: "m") { return nil }
        var values = numbers.split(omittingEmptySubsequences: false) { $0 >= 0x3a }
        guard values.count <= 24 else { return nil }
        if values.last?.isEmpty == true { values.removeLast() }
        let shown = values.map { String($0.reduce(0) { min($0 * 10 + Int($1) - 0x30, Int(UInt16.max)) }) }.joined(separator: ";")
        let start = spaced(mark + marks) + shown
        return start + (start.isEmpty ? "" : " ") + String(UnicodeScalar(final))
    }

    /// The library's name of the command (src/terminal/osc.zig Key), or nil for one that it does not know.
    private func name(_ bytes: ArraySlice<UInt8>) -> String? {
        ghostty_osc_reset(commands)
        for byte in bytes where byte >= 0x20 { ghostty_osc_next(commands, byte) }
        guard let command = ghostty_osc_end(commands, bytes.last == Self.bell ? Self.bell : Self.escape) else { return nil }
        let type = Int(ghostty_osc_command_type(command).rawValue)
        return Self.names.indices.contains(type) ? Self.names[type] : nil
    }

    private static let names: [String?] = [
        nil, "change_window_title", "change_window_icon", "semantic_prompt", "clipboard_contents", "report_pwd",
        "mouse_shape", "color_operation", "kitty_color_protocol", "show_desktop_notification", "hyperlink_start",
        "hyperlink_end", "conemu_sleep", "conemu_show_message_box", "conemu_change_tab_title",
        "conemu_progress_report", "conemu_wait_input", "conemu_guimacro", "conemu_run_process",
        "conemu_output_environment_variable", "conemu_xterm_emulation", "conemu_comment", "kitty_text_sizing",
        "kitty_clipboard_protocol", "kitty_dnd_protocol", "hierarchical_context", "kitty_desktop_notification",
        nil, "program_status",
    ]
}

/// The last events of a pane's output, in memory only, and only while the panel is shown.
final class InspectorOutputLog: Sendable {
    static let limit = 100

    enum Pause { case person, secret }

    private struct State {
        /// Nil until the terminal is between two sequences, so the rest of an unseen one never shows as text.
        var reader: InspectorEventReader?
        var keepsText = false
        var pause: Pause?
        var isCovered = false
        var readsPassword: @Sendable () -> Bool? = { nil }
        /// Nil while the recording is off.
        var isSecure: (@MainActor () -> Bool)?
        var count = 0
        var events: [InspectorEvent] = []
        /// Events that wait until the main thread has asked for secure input. Their numbers start at 1.
        var fresh: [InspectorEvent] = []
        var freshCount = 0
        var asks = false

        mutating func dropFresh() { (fresh, freshCount) = ([], 0) }
    }

    private let state = Mutex(State())

    var isOn: Bool { isSecure != nil }
    var isReading: Bool { state.withLock { $0.reader != nil } }
    /// The oldest first.
    var events: [InspectorEvent] { state.withLock { $0.events } }
    var pause: Pause? { state.withLock { $0.pause } }
    var isSecure: (@MainActor () -> Bool)? { state.withLock { $0.isSecure } }

    func turnOn(text: Bool, readsPassword: @escaping @Sendable () -> Bool?, isSecure: @escaping @MainActor () -> Bool) {
        state.withLock { state in
            state.keepsText = text
            guard state.isSecure == nil else { return }
            state.readsPassword = readsPassword
            state.isSecure = isSecure
        }
    }

    /// Text that was typed in secret can still come, so that stop stays.
    func turnOff() {
        state.withLock { state in
            let pause = state.pause
            state = State()
            if pause == .secret { state.pause = pause }
        }
    }

    func stop(_ pause: Pause) {
        state.withLock { state in
            if state.pause != .secret { state.pause = pause }
            state.dropFresh()
        }
    }

    func resume() { state.withLock { $0.pause = nil } }

    func cover(_ isCovered: Bool) { state.withLock { $0.isCovered = isCovered } }

    func clear() {
        state.withLock { state in
            state.events = []
            state.dropFresh()
        }
    }

    /// Takes the program's output on the queue that parses it, before the terminal gets it.
    func feed(_ bytes: UnsafeRawBufferPointer, atGround: () -> Bool) throws {
        let asks = try state.withLock { state in
            guard state.isSecure != nil, state.pause == nil, !state.isCovered, state.readsPassword() == false else {
                state.reader = nil
                return false
            }
            guard state.reader != nil || atGround() else { return false }
            let reader = try state.reader ?? InspectorEventReader()
            state.reader = reader
            reader.count = state.freshCount
            state.fresh = (state.fresh + reader.read(bytes, text: state.keepsText)).suffix(Self.limit)
            state.freshCount = reader.count
            guard reader.count > 0, !state.asks else { return false }
            state.asks = true
            return true
        }
        // Carbon answers only on the main thread.
        if asks { DispatchQueue.main.async { [weak self] in self?.keepFresh() } }
    }

    @MainActor private func keepFresh() {
        let isSecret = isSecure?() != false
        state.withLock { state in
            if !isSecret {
                for index in state.fresh.indices { state.fresh[index].number += state.count }
                state.events = (state.events + state.fresh).suffix(Self.limit)
                state.count += state.freshCount
            }
            state.dropFresh()
            state.asks = false
        }
    }
}
