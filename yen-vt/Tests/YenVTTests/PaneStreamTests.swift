import Foundation
import Testing
@testable import YenVT

/// A pane reads its program through a terminal, in pieces that the kernel chooses, answers queries and draws meanwhile.
/// Its screen and history must still be those of a library terminal that got the same bytes at once.
struct PaneStreamTests {
    private static let esc = "\u{1b}", st = "\u{1b}\\"

    /// They erase the traces of earlier bytes, so they are rare. After a full reset the pane clusters graphemes again.
    private static let resets = ["\(esc)[3J", "\(esc)c\(esc)[?2027h"]
    private static let pieces: [String] = [
        "plain text ", "wrap" + String(repeating: "-", count: 90), "\r\n", "\n", "\r", "\t", "\u{8}", "\u{7}", "日本語", "e\u{301}", "👩‍👩‍👧", "✋🏽",
        "\(esc)[H", "\(esc)[2J", "\(esc)[K", "\(esc)[1K", "\(esc)[J", "\(esc)[5;9H", "\(esc)[999;999H", "\(esc)[3A", "\(esc)[2B",
        "\(esc)[7C", "\(esc)[4D", "\(esc)[2L", "\(esc)[2M", "\(esc)[3P", "\(esc)[3@", "\(esc)[4X", "\(esc)[2S", "\(esc)[2T", "\(esc)[3b",
        "\(esc)[5;15r", "\(esc)[r", "\(esc)[?69h\(esc)[10;50s", "\(esc)[?69l", "\(esc)[?6h", "\(esc)[?6l", "\(esc)[?7l", "\(esc)[?7h",
        "\(esc)[4h", "\(esc)[4l", "\(esc)7", "\(esc)8", "\(esc)D", "\(esc)M", "\(esc)E", "\(esc)H", "\(esc)[3g", "\(esc)#8", "\(esc)(0lqqk\(esc)(B",
        "\(esc)[1;3;4;31m", "\(esc)[4:3;58:2::9:8:7m", "\(esc)[38;5;201;48;2;1;2;3m", "\(esc)[7m", "\(esc)[m", "\(esc)[?25l", "\(esc)[?25h",
        "\(esc)[4 q", "\(esc)[?1049h", "\(esc)[?1049l", "\(esc)[?47h", "\(esc)[?47l", "\(esc)[?2026h", "\(esc)[?2026l", "\(esc)[?2004h",
        "\(esc)[?1003;1006h", "\(esc)[?1003;1006l", "\(esc)[>1u", "\(esc)[<u", "\(esc)[!p",
        "\(esc)]8;id=a;https://example.com\(st)link\(esc)]8;;\(st)", "\(esc)]4;1;#102030\(st)", "\(esc)]104\(st)", "\(esc)]133;A\(st)$ \(esc)]133;B\(st)",
        "\(esc)]133;C\(st)", "\(esc)]2;title\(st)", "\(esc)]52;c;?\(st)", "\(esc)]10;?\(st)", "\(esc)[c", "\(esc)[6n", "\(esc)[?2026$p", "\(esc)[>q",
        "\(esc)P+q544e\(st)", "\(esc)P$qm\(st)", "\(esc)_Ga=T,f=24,s=1,v=1,c=2,r=1;AAAA\(st)", "\(esc)_Ga=d\(st)", "\(esc)[;;;;;;;;;;;;m", "\(esc)[99999999999999999999A",
        "\(esc)]", "\(esc)P", "\(esc)[", "\(esc)[?", "\u{18}"
    ]

    private struct Random: RandomNumberGenerator {
        var state: UInt64
        mutating func next() -> UInt64 {
            state &+= 0x9E37_79B9_7F4A_7C15
            var z = state
            z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
            z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
            return z ^ (z >> 31)
        }
    }

    private static func random(_ seed: UInt64) -> [UInt8] {
        var random = Random(state: seed), bytes: [UInt8] = []
        while bytes.count < 200_000 {
            if Int.random(in: 0..<5000, using: &random) == 0 {
                bytes += Array(resets.randomElement(using: &random)!.utf8)
            } else if Int.random(in: 0..<20, using: &random) == 0 {
                bytes += (0..<Int.random(in: 1...6, using: &random)).map { _ in UInt8.random(in: 0...255, using: &random) }
            } else {
                bytes += Array(pieces.randomElement(using: &random)!.utf8)
            }
        }
        return bytes
    }

    /// The program's own end, whatever string, hold or screen the stream left open.
    private static let end = "\u{18}\(esc)\\\(esc)[?2026l\(esc)]2;stream-end\(st)"

    private func compare(_ pane: Pane, with bytes: [UInt8]) throws {
        try #require(waitUntil(60) { pane.title == "stream-end" }, "\(pane.title)")
        let core = try TerminalCore(geometry: pane.geometry, scrollback: .reference, label: "stream")
        core.write(Array("\u{1b}[?2027h".utf8) + bytes)
        #expect(try pane.core.onAlternateScreen() == core.onAlternateScreen())
        #expect(try pane.screenText() == core.text())
        let shown = try pane.capture(), alone = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink).capture()
        #expect(shown.lines.map(\.cells) == alone.lines.map(\.cells))
        #expect(shown.cursor.map { [$0.x, $0.y] } == alone.cursor.map { [$0.x, $0.y] })
    }

    @Test(arguments: 1...12) func randomOutputLeavesTheStateOfTheLibrary(_ seed: Int) throws {
        let file = Fixture.scratch.appendingPathComponent("\(UUID().uuidString).stream"), bytes = Self.random(UInt64(seed)) + Array(Self.end.utf8)
        try Data(bytes).write(to: file)
        // The program never reads, so the answers to its queries wait in its terminal.
        let pane = try Fixture.pane(Fixture.command("stty raw -echo; cat '\(file.path)'; exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        try compare(pane, with: bytes)
        #expect(pane.exitStatus == nil)
    }

    /// script(1) keeps every byte that the program writes and passes it on.
    @Test(arguments: [
"vim -u NONE -N -n -c 'set nu ls=2' -c 'vsplit' -c 'normal 40G' -c 'redraw!' -c 'split' -c 'normal G' -c 'redraw!' -c 'qa!' /etc/zshrc",
        "less -X -N -E +G /etc/services", "ls -lG /usr/bin", "top -l 2 -n 15"
    ]) func aProgramLeavesTheStateOfTheLibrary(_ program: String) throws {
        let file = Fixture.scratch.appendingPathComponent("\(UUID().uuidString).script")
        let pane = try Fixture.pane(Fixture.command("""
        export TERM=xterm-256color LESS=; script -q '\(file.path)' \(program) </dev/tty; printf '\\033]2;stream-end\\033\\\\'; exec /bin/sleep 60
        """))
        defer { pane.close(grace: 0) }
        try #require(waitUntil(60) { pane.title == "stream-end" }, "\(pane.title)")
        let bytes = Array(try Data(contentsOf: file))
        #expect(bytes.count > 1000)
        try compare(pane, with: bytes)
    }
}
