import Foundation
import GhosttyVt
import Synchronization
import Testing
@testable import YenVT

/// Kinds and descriptions: src/inspector/widgets/termio.zig encodeAction. OSC names: src/terminal/osc.zig Key.
struct InspectorOutputTests {
    private func events(_ output: [UInt8], text: Bool = true, pieces: [Int] = []) throws -> [InspectorEvent] {
        let reader = try InspectorEventReader()
        var found: [InspectorEvent] = [], start = 0
        for end in pieces + [output.count] {
            found += output[start..<end].withUnsafeBytes { reader.read($0, text: text) }
            start = end
        }
        return found
    }

    private func shown(_ output: String, text: Bool = true) throws -> [String] {
        try events(Array(output.utf8), text: text).map { "\($0.kind.rawValue) \($0.text)" }
    }

    @Test(arguments: [
        ("\u{1b}[H", "csi H"), ("\u{1b}[?2004h", "csi ? 2004 h"), ("\u{1b}[1;;38:5:9m", "csi 1;0;38;5;9 m"),
        ("\u{1b}[5;m", "csi 5 m"), ("\u{1b}[99999d", "csi 65535 d"), ("\u{1b}[2 q", "csi   2 q"),
        ("\u{1b}(B", "esc ( B"), ("\u{1b}7", "esc 7"), ("\u{7}", "execute BEL (0x7)"), ("\r", "execute CR (0xD)"),
        ("\u{11}", "execute ? (0x11)"), ("a", "print 'a' (U+61)"), ("é", "print 'é' (U+E9)"),
        ("\u{1b}]2;x\u{7}", "osc change_window_title"), ("\u{1b}]2;x\u{1b}\\", "osc change_window_title"),
        ("\u{1b}]52;c;eA==\u{7}", "osc clipboard_contents"), ("\u{1b}]133;A\u{7}", "osc semantic_prompt"),
        ("\u{1b}]8;;https://x.example\u{7}", "osc hyperlink_start"), ("\u{1b}P$qm\u{1b}\\", "dcs $  q"),
        ("\u{1b}_Ga=q\u{1b}\\", "apc APC"), ("\u{1b}Xa\u{1b}\\", "apc SOS"), ("\u{1b}^a\u{1b}\\", "apc PM"),
    ]) func eachSequenceHasTheEnginesName(_ output: String, _ row: String) throws {
        #expect(try shown(output) == [row])
    }

    @Test func textIsLeftOutUntilThePersonAsksAndItsNumbersStayFree() throws {
        let output = Array("ab\r\u{1b}[m".utf8)
        #expect(try events(output, text: false).map(\.number) == [3, 4])
        #expect(try events(output).map(\.number) == [1, 2, 3, 4])
    }

    @Test(arguments: [
        ("\u{1b}[1\u{1b}[2J", ["csi 2 J"]), ("\u{1b}[1\u{18}a", ["execute ? (0x18)", "print 'a' (U+61)"]),
        ("\u{1b}[1\u{8}2C", ["execute BS (0x8)", "csi 12 C"]), ("\u{1b}[1?h", []), ("\u{1b}[4:3h", []),
        ("\u{1b}[\(String(repeating: "1;", count: 24))m", []), ("\u{1b}]2;x\u{18}", ["execute ? (0x18)"]),
        ("\u{1b}]2;x\u{1b}[m", ["osc change_window_title", "csi m"]), ("\u{1b}\\", ["esc \\"]),
    ]) func aBrokenSequenceLeavesNoRowOfItsOwn(_ output: String, _ rows: [String]) throws {
        #expect(try shown(output) == rows)
    }

    @Test func badUTF8ShowsAsTheReplacementCharacter() throws {
        #expect(try events([0xe2, 0x61]).map(\.text) == ["'\u{fffd}' (U+FFFD)", "'a' (U+61)"])
        #expect(try events([0xe2, 0x1b, 0x5b, 0x6d]).map(\.kind) == [.print, .csi])
    }

    @Test func aSequenceInPiecesIsOneRow() throws {
        let output = Array("é\u{1b}[?2004h\u{1b}]2;tïtle\u{1b}\\\u{1b}P+q544e\u{1b}\\\u{1b}_Gi=1;AAAA\u{1b}\\日\r\n\u{1b}(B\u{1b}]7;x\u{7}".utf8)
        let whole = try events(output)
        #expect(whole.map(\.kind) == [.print, .csi, .osc, .dcs, .apc, .print, .execute, .execute, .esc, .osc])
        for cut in 1..<output.count { #expect(try events(output, pieces: [cut]) == whole, "cut at \(cut)") }
        #expect(try events(output, pieces: Array(1..<output.count)) == whole)
    }

    /// The library's own terminal says whether a sequence is open.
    @Test func randomBytesEndWhereTheTerminalEndsThem() throws {
        var random = SplitMix(state: 7)
        let bytes: [UInt8] = [0x1b, 0x1b, 0x5b, 0x5d, 0x50, 0x5f, 0x5c, 0x07, 0x18, 0x9b, 0x9d, 0x9c, 0x31, 0x3b, 0x3a, 0x3f, 0x6d,
                              0x41, 0x20, 0x7f, 0x0a, 0xc3, 0xa9, 0xe2, 0xff]
        for _ in 0..<400 {
            let output = (0..<60).map { _ in bytes.randomElement(using: &random)! }
            let core = try TerminalCore(geometry: Geometry(cols: 80, rows: 24, cellWidth: 8, cellHeight: 16),
                                        scrollback: .reference, label: "random")
            let reader = try InspectorEventReader()
            var pieces: [InspectorEvent] = []
            for byte in output {
                core.write([byte])
                pieces += [byte].withUnsafeBytes { reader.read($0, text: true) }
                let ground = try core.flag(GHOSTTY_TERMINAL_DATA_VT_GROUND)
                #expect(reader.isOpen == (ground != true), "\(output)")
            }
            #expect(try events(output) == pieces, "\(output)")
        }
    }

    @Test(arguments: ["\u{1b}]52;c;", "\u{1b}_G", "\u{1b}P+q", "\u{1b}["]) func anEndlessSequenceKeepsLittle(_ start: String) throws {
        let reader = try InspectorEventReader()
        func read(_ bytes: [UInt8]) -> [InspectorEvent] { bytes.withUnsafeBytes { reader.read($0, text: true) } }
        #expect(read(Array(start.utf8)).isEmpty)
        for _ in 0..<64 { #expect(read([UInt8](repeating: 0x31, count: 65536)).isEmpty) }
        #expect(reader.keptBytes <= 4096)
        _ = read([0x18])
        #expect(read(Array("\u{1b}[m".utf8)).map(\.kind) == [.csi])
    }

    /// A title can be the command line that the person typed, and OSC 52 is the clipboard.
    @Test func theContentOfAControlStringIsNotKept() throws {
        let rows = try shown("\u{1b}]2;mysql -phunter2\u{7}\u{1b}]52;c;aHVudGVyMg==\u{7}\u{1b}_hunter2\u{1b}\\\u{1b}P+qhunter2\u{1b}\\"
            + "\u{1b}]66;;hunter2\u{7}\u{1b}]5522;type=read:pw=aHVudGVyMg==\u{7}")
        #expect(rows.count == 6)
        #expect(!rows.contains { $0.contains("hunter2") || $0.contains("aHVudGVyMg") })
    }

    /// The second terminal would keep a picture or a title for as long as the panel is open.
    @Test func theSecondTerminalGetsNoContentOfAControlString() throws {
        let reader = try InspectorEventReader()
        _ = Array("\u{1b}]2;hunter2\u{7}".utf8).withUnsafeBytes { reader.read($0, text: true) }
        var title = GhosttyString()
        #expect(ghostty_terminal_get(reader.terminal, GHOSTTY_TERMINAL_DATA_TITLE, &title) == GHOSTTY_SUCCESS)
        #expect(title.len == 0)
    }
}

/// The recording of a pane, without the pane.
@MainActor
struct InspectorOutputLogTests {
    private final class Flags: Sendable {
        let readsPassword = Atomic(false), isSecure = Atomic(false)
    }

    private func recording(_ flags: Flags) -> InspectorOutputLog {
        let log = InspectorOutputLog()
        log.turnOn(text: true, readsPassword: { flags.readsPassword.load(ordering: .relaxed) },
                       isSecure: { flags.isSecure.load(ordering: .relaxed) })
        return log
    }

    /// The main thread answers about secure input in its next turn.
    private func feed(_ output: String, to log: InspectorOutputLog, atGround: Bool = true) async throws {
        try Array(output.utf8).withUnsafeBytes { try log.feed($0) { atGround } }
        try await Task.sleep(for: .milliseconds(20))
    }

    /// A gap would tell the length of a password that shows as stars.
    @Test(arguments: ["password", "secure input", "stop"]) func hiddenEventsUseNoNumber(reason: String) async throws {
        let flags = Flags(), log = recording(flags)
        try await feed("a", to: log)
        flags.readsPassword.store(reason == "password", ordering: .relaxed)
        flags.isSecure.store(reason == "secure input", ordering: .relaxed)
        if reason == "stop" {
            try Array("*******\u{7}".utf8).withUnsafeBytes { try log.feed($0) { true } }
            log.stop(.person)
            log.resume()
        } else {
            try await feed("*******\u{7}", to: log)
        }
        flags.readsPassword.store(false, ordering: .relaxed)
        flags.isSecure.store(false, ordering: .relaxed)
        try await feed("b", to: log)
        #expect(log.events.map(\.number) == [1, 2])
        #expect(log.events.map(\.text) == ["'a' (U+61)", "'b' (U+62)"])
    }

    @Test func aHiddenByteHidesItsWholeSequence() async throws {
        let flags = Flags(), log = recording(flags)
        try await feed("a\u{1b}[1", to: log)
        flags.readsPassword.store(true, ordering: .relaxed)
        try await feed("23", to: log, atGround: false)
        flags.readsPassword.store(false, ordering: .relaxed)
        try await feed("4m", to: log, atGround: false)
        try await feed("\u{1b}[m", to: log)
        #expect(log.events.map(\.kind) == [.print, .csi])
        #expect(log.events.map(\.text) == ["'a' (U+61)", "m"])
    }

    /// No reader means no parsing, and no question to the terminal of a session.
    @Test(arguments: ["pause", "cover", "password"]) func outputThatIsNotKeptIsNotRead(reason: String) async throws {
        let flags = Flags(), log = recording(flags)
        try await feed("a", to: log)
        #expect(log.isReading)
        switch reason {
        case "pause": log.stop(.person)
        case "cover": log.cover(true)
        default: flags.readsPassword.store(true, ordering: .relaxed)
        }
        try await feed("b\u{1b}[1", to: log)
        #expect(!log.isReading)
        log.resume()
        log.cover(false)
        flags.readsPassword.store(false, ordering: .relaxed)
        try await feed("2m", to: log, atGround: false)
        #expect(!log.isReading)
        try await feed("c", to: log)
        #expect(log.events.map(\.text) == ["'a' (U+61)", "'c' (U+63)"])
    }
}

private struct SplitMix: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
        state &+= 0x9e3779b97f4a7c15
        var z = state
        z = (z ^ (z >> 30)) &* 0xbf58476d1ce4e5b9
        z = (z ^ (z >> 27)) &* 0x94d049bb133111eb
        return z ^ (z >> 31)
    }
}
