import Foundation

/// What a terminal reports to a full-screen action.
enum CLIEvent: Equatable {
    indirect enum Key: Equatable, Sendable {
        case text(Character), control(Character), alt(Key)
        case up, down, left, right, home, end, pageUp, pageDown
        case enter, escape, backspace, delete, f1
    }
    enum Pointer { case wheelUp, wheelDown, release, other }

    case key(Key)
    /// The place counts from 0.
    case mouse(Pointer, column: Int, row: Int)
    case appearance(isDark: Bool)
}

/// Reads keys from the bytes of a terminal, with and without the Kitty keyboard protocol.
struct CLIKeys {
    private var bytes: [UInt8] = []

    /// The start of a key arrived. A lone ESC is one too, because an arrow key starts with it.
    var isWaiting: Bool { !bytes.isEmpty }

    /// The complete keys. `isLast` says that no more bytes follow the ones that wait.
    mutating func events(_ more: [UInt8], isLast: Bool = false) -> [CLIEvent] {
        bytes += more
        var events: [CLIEvent] = []
        while !bytes.isEmpty {
            guard let (event, count) = Self.first(bytes, isLast) else { break }
            if let event { events.append(event) }
            bytes.removeFirst(count)
        }
        return events
    }

    /// The first key and its length, or nil when more bytes must come.
    private static func first(_ bytes: [UInt8], _ isLast: Bool) -> (CLIEvent?, Int)? {
        guard bytes[0] == 0x1b else {
            guard let (key, count) = plain(bytes[...], isLast) else { return nil }
            return (key.map(CLIEvent.key), count)
        }
        guard bytes.count > 1 else { return isLast ? (.key(.escape), 1) : nil }
        switch bytes[1] {
        case 0x1b: return (.key(.escape), 1)
        case UInt8(ascii: "["):
            guard let end = bytes.dropFirst(2).firstIndex(where: { (0x40...0x7e).contains($0) }) else {
                return isLast ? (nil, bytes.count) : nil
            }
            return (sequence(String(decoding: bytes[2..<end], as: UTF8.self), final: bytes[end]), end + 1)
        case UInt8(ascii: "O"):
            guard bytes.count > 2 else { return isLast ? (nil, 2) : nil }
            return (cursorKeys[bytes[2]].map(CLIEvent.key), 3)
        default:
            guard let (key, count) = plain(bytes[1...], isLast) else { return nil }
            return (key.map { .key(.alt($0)) }, count + 1)
        }
    }

    private static func plain(_ bytes: ArraySlice<UInt8>, _ isLast: Bool) -> (CLIEvent.Key?, Int)? {
        let first = bytes[bytes.startIndex]
        switch first {
        case 0x0d: return (.enter, 1)
        case 0x7f: return (.backspace, 1)
        case 0x1f: return (.control("/"), 1)
        case 1...0x1a where first != 0x09: return (.control(Character(Unicode.Scalar(first + 0x60))), 1)
        case 0..<0x20: return (nil, 1)
        default: break
        }
        let length = first < 0x80 ? 1 : first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4
        let scalar = bytes.prefix(length)
        let isWhole = scalar.count == length
        if !isWhole, !isLast, first >= 0xc2, scalar.dropFirst().allSatisfy({ $0 & 0xc0 == 0x80 }) { return nil }
        guard isWhole, let text = String(validating: scalar, as: UTF8.self), let character = text.first else {
            return (nil, 1)
        }
        return (.text(character), length)
    }

    private static func sequence(_ text: String, final: UInt8) -> CLIEvent? {
        let isMouse = text.first == "<", isReport = text.first == "?"
        let numbers = text.drop { "<?".contains($0) }.split(separator: ";", omittingEmptySubsequences: false)
            .map { Int($0.prefix { $0 != ":" }) }
        switch Character(Unicode.Scalar(final)) {
        case "M" where isMouse, "m" where isMouse: return mouse(numbers, isRelease: final == UInt8(ascii: "m"))
        case "n" where isReport && numbers.first == 997: return .appearance(isDark: numbers.last == 1)
        default: break
        }
        guard !isMouse, !isReport else { return nil }
        let key = switch Character(Unicode.Scalar(final)) {
        case "~": numberedKeys[numbers.first.flatMap(\.self) ?? 0]
        case "u": numbers.first.flatMap(\.self).flatMap(coded)
        default: cursorKeys[final]
        }
        // The value is 1 more than the bits, and the locks do not count.
        let held = ((numbers.dropFirst().first.flatMap(\.self) ?? 1) - 1) & 0b11_1111
        switch (key, held) {
        case (let key?, 0): return .key(key)
        case (let key?, 2): return .key(.alt(key))
        case (.text(let character), 4): return .key(.control(character))
        default: return nil
        }
    }

    private static func mouse(_ numbers: [Int?], isRelease: Bool) -> CLIEvent? {
        guard numbers.count == 3, let button = numbers[0], let column = numbers[1], let row = numbers[2],
              column > 0, row > 0 else { return nil }
        let pointer: CLIEvent.Pointer = switch button {
        case 64: .wheelUp
        case 65: .wheelDown
        case 0 where isRelease: .release
        default: .other
        }
        return .mouse(pointer, column: column - 1, row: row - 1)
    }

    private static let cursorKeys: [UInt8: CLIEvent.Key] = [
        UInt8(ascii: "A"): .up, UInt8(ascii: "B"): .down, UInt8(ascii: "C"): .right, UInt8(ascii: "D"): .left,
        UInt8(ascii: "F"): .end, UInt8(ascii: "H"): .home, UInt8(ascii: "P"): .f1
    ]
    private static let numberedKeys: [Int: CLIEvent.Key] = [
        1: .home, 3: .delete, 4: .end, 5: .pageUp, 6: .pageDown, 7: .home, 8: .end, 11: .f1
    ]

    /// A key of the Kitty protocol by its number. Those of the keypad follow each other.
    private static func coded(_ number: Int) -> CLIEvent.Key? {
        let keypad: [CLIEvent.Key] = "0123456789./*-+".map(CLIEvent.Key.text)
            + [.enter, .text("="), .text(","), .left, .right, .up, .down, .pageUp, .pageDown, .home, .end]
        switch number {
        case 13: return .enter
        case 27: return .escape
        case 127: return .backspace
        case 57_399..<57_399 + keypad.count: return keypad[number - 57_399]
        case 32..<0xe000: return Unicode.Scalar(UInt32(number)).map { .text(Character($0)) }
        default: return nil
        }
    }
}
