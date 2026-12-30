import Foundation
import GhosttyVt
import Testing
@testable import YenVT

/// The replies of YEN 1.313 in a fresh pane of 96 by 37 cells, as its app gave them in an isolated guest. The record is in
/// the history: `rebuild/guest/probes/ar-replies-off.json` and `scripts/rebuild/lib/app-replies.ts` before commit af810f812.
/// `LaunchEnvironmentTests` asks for the name of the bundled terminal.
enum ReferenceReplies {
    static let columns: UInt16 = 96, rows: UInt16 = 37
    static let theme = PaneTheme(foreground: .init(red: 0xff, green: 0xff, blue: 0xff),
                                 background: .init(red: 0x26, green: 0x2b, blue: 0x36),
                                 cursor: .init(red: 0xff, green: 0x51, blue: 0),
                                 palette: [1: .init(red: 0xe0, green: 0x6c, blue: 0x75)])
    private static let esc = "\u{1b}", st = "\u{1b}\\"
    /// Without white space. The status query has no reply here, because the readers end at its answer.
    static let all: [(query: String, reply: String)] = [
        ("\(esc)[>q", "^[P>|yen2.0.0^[\\"), // The version is the app's own.
        ("\(esc)[c", "^[[?62;22;52c"), ("\(esc)[>c", "^[[>1;10;0c"), ("\(esc)[5n", ""),
        ("\(esc)[6n", "^[[1;1R"), ("\(esc)[?6n", "^[[?1;1;1R"),
        ("\(esc)[?2026$p", "^[[?2026;2$y"), ("\(esc)[?2004$p", "^[[?2004;2$y"), ("\(esc)[?1004$p", "^[[?1004;2$y"),
        ("\(esc)[?1$p", "^[[?1;2$y"), ("\(esc)[?1049$p", "^[[?1049;2$y"), ("\(esc)[?2027$p", "^[[?2027;1$y"),
        ("\(esc)[?2031$p", "^[[?2031;2$y"), ("\(esc)[?u", "^[[?0u"),
        ("\(esc)P+q636f6c6f7273\(st)", "^[P1+r636F6C6F7273=323536^[\\"),
        ("\(esc)P$qm\(st)", "^[P1$r0m^[\\"), ("\(esc)P$qr\(st)", "^[P1$r1;37r^[\\"), ("\(esc)P$q q\(st)", "^[P1$r1q^[\\"),
        ("\(esc)]10;?\(st)", "^[]10;rgb:ffff/ffff/ffff^[\\"), ("\(esc)]11;?\(st)", "^[]11;rgb:2626/2b2b/3636^[\\"),
        ("\(esc)]12;?\(st)", "^[]12;rgb:ffff/5151/0000^[\\"), ("\(esc)]4;1;?\(st)", "^[]4;1;rgb:e0e0/6c6c/7575^[\\"),
        ("\(esc)_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\(st)", "^[_Gi=31;OK^[\\"), ("\(esc)[18t", "^[[8;37;96t"),
    ]
}

/// Settings that decide what a program gets back, and how the pane stores its history.
@MainActor
struct HostProgramSettingsTests {
    typealias Change = (inout HostSettings.Resolved) -> Void

    private let esc = "\u{1b}", st = "\u{1b}\\"

    private func start(_ change: Change = { _ in }) async throws -> HostFixture {
        let host = try HostFixture.asking("READY", change)
        host.pane.start()
        try #require(await host.until { host.pane.text(visibleOnly: true).contains("READY") })
        return host
    }

    /// What the program receives for `output`. The answer to the status query ends it. An `output` that asks for the
    /// status too gets one more, which would else arrive in the next reply.
    private func reply(_ host: HostFixture, to output: String) async throws -> String {
        let core = try #require(host.pane.pane).core
        core.write(Array("\(esc)[2J\(esc)[H\(output)\(esc)[2J\(esc)[H\(esc)[5n".utf8))
        func text() -> String { host.pane.text(visibleOnly: true).filter { !$0.isWhitespace } }
        let ends = output.components(separatedBy: "\(esc)[5n").count
        try #require(await host.until { text().components(separatedBy: "^[[0n").count > ends })
        return try #require(text().components(separatedBy: "^[[0n").first)
    }

    @Test func aFreshPaneAnswersEachQueryAsTheReferenceRelease() async throws {
        let host = try HostFixture.asking("READY") { $0.theme = ReferenceReplies.theme }
        defer { host.pane.close() }
        host.pane.start()
        try #require(await host.until { host.pane.text(visibleOnly: true).contains("READY") })
        let pane = try #require(host.pane.pane)
        try pane.resize(cols: ReferenceReplies.columns, rows: ReferenceReplies.rows)
        for (query, expected) in ReferenceReplies.all {
            #expect(try await reply(host, to: query) == expected, "\(query.replacing(esc, with: "ESC "))")
        }
        for (dark, expected) in [(false, "^[[?997;2n"), (true, "^[[?997;1n")] {
            host.pane.setScheme(dark ? .dark : .light)
            #expect(try await reply(host, to: "\(esc)[?996n") == expected)
        }
    }

    // src/termio/stream_handler.zig colorOperation: the format covers OSC 4, 10, 11 and 12, and `none` is silence.
    @Test func colorRepliesTakeTheConfiguredForm() async throws {
        let theme = PaneTheme(foreground: .init(red: 0x1, green: 0x23, blue: 0xff), background: .init(red: 0, green: 0x45, blue: 0x9),
                              cursor: nil, palette: [7: .init(red: 0xab, green: 0xc, blue: 0xde)])
        let host = try await start { $0.theme = theme }
        defer { host.pane.close() }
        let query = "\(esc)]4;7;?;300;?\u{7}\(esc)]10;?;?;?\(st)"
        #expect(try await reply(host, to: query)
            == #"^[]4;7;rgb:abab/0c0c/dede^G^[]10;rgb:0101/2323/ffff^[\^[]11;rgb:0000/4545/0909^[\^[]12;rgb:0101/2323/ffff^[\"#)
        host.pane.apply(try HostFixture.settings { $0.theme = theme; $0.values.oscColorReportFormat = .bit8 })
        #expect(try await reply(host, to: query)
            == #"^[]4;7;rgb:ab/0c/de^G^[]10;rgb:01/23/ff^[\^[]11;rgb:00/45/09^[\^[]12;rgb:01/23/ff^[\"#)
        // A program can still set colors, and OSC 21 has a form of its own.
        #expect(try await reply(host, to: "\(esc)]11;#102030\(st)\(esc)]11;?\(st)") == #"^[]11;rgb:10/20/30^[\"#)
        let kitty = try await reply(host, to: "\(esc)]21;background=?\(st)")
        #expect(kitty.contains("rgb:10/20/30"))
        host.pane.apply(try HostFixture.settings { $0.theme = theme; $0.values.oscColorReportFormat = .none })
        #expect(try await reply(host, to: query) == "")
        #expect(try await reply(host, to: "\(esc)]21;background=?\(st)") == kitty)
    }

    // src/Surface.zig report_title: off by default, and then the title that the app shows.
    @Test func aTitleIsReportedOnlyWhenAllowed() async throws {
        let host = try await start()
        defer { host.pane.close() }
        let query = "\(esc)]2;mine\(st)\(esc)[21t"
        #expect(try await reply(host, to: query) == "")
        #expect(try await reply(host, to: "") == "")
        host.pane.apply(try HostFixture.settings { $0.values.titleReport = true })
        func report(_ title: String, _ output: String) async throws -> Bool {
            let core = try #require(host.pane.pane).core
            core.write(Array("\(esc)[2J\(esc)[H\(output)".utf8))
            return await host.until { host.pane.text(visibleOnly: true).contains("^[]l\(title)^[\\") }
        }
        #expect(try await report("mine", query))
        // A pane without a title shows its folder.
        #expect(try await report("/tmp", "\(esc)]2;\(st)\(esc)]7;file://localhost/tmp\(st)\(esc)[21t"))
        #expect(host.pane.perform(action: "set_surface_title:chosen"))
        #expect(try await report("chosen", "\(esc)[21t"))
        host.pane.apply(try HostFixture.settings { $0.values.titleReport = true; $0.values.title = .init("fixed") })
        #expect(try await report("fixed", query))
    }

    // src/termio/Termio.zig xtChecksumFlags and src/terminal/xt_checksum.zig: 'A' is 41, bold adds 80.
    @Test func checksumsFollowTheirSettings() async throws {
        let host = try await start()
        defer { host.pane.close() }
        let query = "\(esc)[1mA\(esc)[0m\(esc)[9;1;1;1;1;1*y"
        #expect(try await reply(host, to: query) == "")
        host.pane.apply(try HostFixture.settings { $0.values.vtXtChecksumReport = true })
        #expect(try await reply(host, to: query) == #"^[P9!~FF3F^[\"#)
        host.pane.apply(try HostFixture.settings {
            $0.values.vtXtChecksumReport = true
            $0.values.vtXtChecksumExtension = [.trim]
        })
        #expect(try await reply(host, to: query) == #"^[P9!~0041^[\"#)
        // A program's own choice ends with a reset, and then the setting counts again.
        #expect(try await reply(host, to: "\(esc)[0#y" + query) == #"^[P9!~FF3F^[\"#)
        #expect(try await reply(host, to: "\(esc)[!p" + query) == #"^[P9!~0041^[\"#)
        host.pane.apply(try HostFixture.settings())
        #expect(try await reply(host, to: query) == "")
    }

    // src/termio/Termio.zig init: the method counts when the pane starts, so a reload leaves an open pane alone.
    @Test(arguments: [(ConfigurationValues.GraphemeWidthMethod.unicode, 3), (.legacy, 7)])
    func aFamilyTakesTheWidthOfItsMethod(_ method: ConfigurationValues.GraphemeWidthMethod, _ column: Int) async throws {
        let host = try await start { $0.values.graphemeWidthMethod = method }
        defer { host.pane.close() }
        let query = "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}\(esc)[6n"
        #expect(try await reply(host, to: query) == "^[[1;\(column)R")
        #expect(try await reply(host, to: "\(esc)c" + query) == "^[[1;\(column)R")
        host.pane.apply(try HostFixture.settings { $0.values.graphemeWidthMethod = method == .legacy ? .unicode : .legacy })
        #expect(try await reply(host, to: query) == "^[[1;\(column)R")
    }

    // src/termio/stream_handler.zig kittyClipboardWriteBegin: a transaction keeps the limit it began with.
    @Test func aLargeClipboardWriteFails() async throws {
        let host = try await start { $0.values.clipboardWriteLimitBytes = .init(4) }
        defer { host.pane.close() }
        func write(_ text: String) -> String {
            let mime = Data("text/plain".utf8).base64EncodedString(), data = Data(text.utf8).base64EncodedString()
            return "\(esc)]5522;type=write:id=w\(st)\(esc)]5522;type=wdata:mime=\(mime);\(data)\(st)\(esc)]5522;type=wdata\(st)"
        }
        #expect(try await reply(host, to: write("12345")) == #"^[]5522;type=write:status=EFBIG:id=w^[\"#)
        #expect(host.recorder.actions.isEmpty)
        try #require(host.pane.pane).core.write(Array(write("1234").utf8))
        #expect(await host.until { host.recorder.actions.count == 1 })
        host.pane.apply(try HostFixture.settings { $0.values.clipboardWriteLimitBytes = .init(5) })
        try #require(host.pane.pane).core.write(Array(write("12345").utf8))
        #expect(await host.until { host.recorder.actions.count == 2 })
    }

    // src/renderer/Thread.zig Compression: an idle terminal compresses its history, also history from before a reload.
    @Test func anIdlePaneCompressesItsHistoryWhenAllowed() async throws {
        let host = try await start { $0.values.scrollbackCompression = false }
        defer { host.pane.close() }
        let core = try #require(host.pane.pane).core
        for part in 0..<20 {
            core.write(Array((0..<1000).map { "line \(part * 1000 + $0)\r\n" }.joined().utf8))
        }
        let before = try core.memory(), text = host.pane.text(visibleOnly: false)
        try #require(before.compressionSupported)
        try await Task.sleep(for: .seconds(1))
        #expect(try core.memory().compressedPages == 0)
        host.pane.apply(try HostFixture.settings())
        #expect(await host.until { ((try? core.memory().compressedPages) ?? 0) > 0 })
        #expect(await host.until { ((try? core.memory().residentBytes) ?? .max) < before.residentBytes / 2 })
        #expect(host.pane.text(visibleOnly: false) == text)
    }

    // The timer of the compression can hold the last reference.
    @Test func aTerminalCanEndOnItsOwnQueue() async throws {
        weak var ended: TerminalCore?
        do {
            let core = try TerminalCore(geometry: Geometry(cols: 80, rows: 24, cellWidth: 8, cellHeight: 16),
                                        scrollback: .reference, label: "own queue")
            ended = core
            core.queue.async { [core] in
                usleep(50_000)
                _ = core.isOnQueue
            }
        }
        for _ in 0..<100 where ended != nil { try await Task.sleep(for: .milliseconds(10)) }
        #expect(ended == nil)
    }

    /// A pane that closes during a step of the compression must not end the app.
    @Test func aTerminalCanEndDuringACompression() async {
        // The exit helper cannot start under the sanitizer (TestChild).
        if TestChild.sanitizer != nil { return Self.endDuringCompressions() }
        await #expect(processExitsWith: .success) { HostProgramSettingsTests.endDuringCompressions() }
    }

    private nonisolated static func endDuringCompressions() {
        let history = Array(String(repeating: "a line that stays in the history\r\n", count: 20_000).utf8)
        DispatchQueue.concurrentPerform(iterations: 200) { index in
            guard let core = try? TerminalCore(geometry: Geometry(cols: 80, rows: 24, cellWidth: 8, cellHeight: 16),
                                               scrollback: .reference, label: "ends \(index)") else { exit(2) }
            core.write(history)
            core.perform { _ in core.compression.isEnabled = true }
            // The first step comes after 250 ms.
            usleep(250_000 + UInt32(index % 20) * 1_000)
        }
    }
}
