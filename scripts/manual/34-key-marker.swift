import Darwin
import Foundation

enum KeyMarker {
    enum Failure: String, LocalizedError {
        case terminal = "Run target in a terminal with at least 52 columns and 6 rows."
        case input = "Check the delay, sample count, posting permission, output path and keyboard layout."
        case capture = "No initial marker. Start a fresh target with the same delay in the selected window."
        case focus = "The selected window lost focus."
        case timeout = "The expected key response did not arrive within one second."
        case sequence = "The marker disappeared, changed delay or arrived out of order."
        case event = "Could not create a key event."
        var errorDescription: String? { rawValue }
    }

    static func target(delay: UInt16) throws {
        var original = termios()
        guard isatty(STDOUT_FILENO) == 1, tcgetattr(STDIN_FILENO, &original) == 0 else {
            throw Failure.terminal
        }
        var size = winsize()
        guard ioctl(STDOUT_FILENO, TIOCGWINSZ, &size) == 0, size.ws_col >= 52, size.ws_row >= 6 else {
            throw Failure.terminal
        }
        var raw = original
        cfmakeraw(&raw)
        guard tcsetattr(STDIN_FILENO, TCSAFLUSH, &raw) == 0 else { throw Failure.terminal }
        let out = FileHandle.standardOutput
        defer {
            tcsetattr(STDIN_FILENO, TCSAFLUSH, &original)
            try? out.write(contentsOf: Data("\u{1B}[0m\u{1B}[?25h\u{1B}[?1049l".utf8))
        }
        try out.write(contentsOf: Data("\u{1B}[?1049h\u{1B}[?25l\u{1B}[2J".utf8))
        for index in 0...255 {
            if index > 0 {
                var byte: UInt8 = 0
                guard read(STDIN_FILENO, &byte, 1) == 1 else { throw Failure.input }
                if byte == 113 || byte == 3 { return }
                guard byte == 97 else { throw Failure.input }
            }
            let payload = Int(delay) << 8 | index
            let blue = "\u{1B}[48;2;0;0;255m "
            var frame = "\u{1B}[6;4H" + blue
            for bit in (0..<24).reversed() {
                frame += payload & (1 << bit) == 0 ? "\u{1B}[48;2;255;0;0m " : "\u{1B}[48;2;0;255;0m "
                frame += blue
            }
            if index > 0 && delay > 0 { usleep(useconds_t(delay)) }
            try out.write(contentsOf: Data((frame + "\u{1B}[0m").utf8))
        }
        // Keep the last response visible until the operator finishes the run.
        var quit: UInt8 = 0
        _ = read(STDIN_FILENO, &quit, 1)
    }

    // Blue separates bits so repeated values remain distinct at any cell width.
    static func decode(_ row: UnsafeBufferPointer<UInt8>) -> UInt32? {
        var previous = -1, bits = 0
        var value: UInt32 = 0
        for x in stride(from: 0, to: row.count - 3, by: 4) {
            let b = Int(row[x]), g = Int(row[x + 1]), r = Int(row[x + 2])
            let color: Int
            if b > max(g, r) + 96 { color = 2 }
            else if r > max(g, b) + 96 { color = 0 }
            else if g > max(r, b) + 96 { color = 1 }
            else { color = -1 }
            if color == previous { continue }
            if color == 2 {
                if bits == 24 { return value }
            } else if color >= 0 && previous == 2 {
                value = (value << 1) | UInt32(color)
                bits += 1
            } else {
                value = 0
                bits = 0
            }
            previous = color
        }
        return nil
    }
}

struct KeySequence {
    let delay: UInt16
    private(set) var invalid = false
    private var times: [UInt64] = []

    init(delay: UInt16) { self.delay = delay }

    var ready: Bool { canPost(1) }

    func canPost(_ index: Int) -> Bool { !invalid && index > 0 && times.count == index }

    mutating func missing() {
        if !times.isEmpty { invalid = true }
    }

    mutating func observe(_ marker: UInt32, at time: UInt64) {
        let index = Int(marker & 255)
        guard marker >> 8 == UInt32(delay), time > 0 else { invalid = true; return }
        if index == times.count - 1 { return }
        guard index == times.count, time > times.last ?? 0 else { invalid = true; return }
        times.append(time)
    }

    func response(to index: Int, since start: UInt64) -> UInt64? {
        guard !invalid, index > 0, times.count == index + 1, times[index] >= start else { return nil }
        return times[index]
    }
}
