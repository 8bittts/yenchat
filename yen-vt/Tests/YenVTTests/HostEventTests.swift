import CoreGraphics
import Foundation
import Testing
@testable import YenVT

/// What a program's output makes the app do beside drawing it.
@MainActor
struct HostEventTests {
    private func finished(_ script: String) async throws -> [(code: UInt8?, seconds: Double)] {
        let host = try HostFixture(script)
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.closed == [true] })
        return host.recorder.events.compactMap {
            if case .commandFinished(let code, let time) = $0 { (code, Double(time) / 1e9) } else { nil }
        }
    }

    /// src/Surface.zig start_command and stop_command
    @Test func aCommandReportsItsTimeOnce() async throws {
        let commands = try await finished(#"printf '\033]133;D;9\007\033]133;C\007'; sleep 0.3; printf '\033]133;D;3\007\033]133;D;4\007'"#)
        #expect(commands.map(\.code) == [3])
        #expect(try #require(commands.first).seconds >= 0.25)
    }

    /// src/termio/stream_handler.zig semanticPrompt: no code is 0, and a code that is not a byte is 1.
    @Test(arguments: [("", 0), (";300", 1), (";-1", 1), (";255", 255)])
    func aCommandReportsAByte(_ sent: String, _ code: UInt8) async throws {
        let commands = try await finished(#"printf '\033]133;C\007\033]133;D"# + sent + #"\007'"#)
        #expect(commands.map(\.code) == [code])
    }

    /// src/Surface.zig resizeWindow: at least 40 by 10 cells, a 0 side stays 0, and the padding counts.
    @Test func aProgramResizesTheWindowOnlyWhenAllowed() async throws {
        let script = #"printf '\033[8;30;90t\033[8;2;3t\033[8;0;90t\033[8;30;0t'"#
        for allowed in [false, true] {
            let host = try HostFixture(script, settings: HostFixture.settings { $0.windowResizeAllowed = allowed })
            defer { host.pane.close() }
            host.pane.start()
            #expect(await host.until { host.closed == [true] })
            let cell = try #require(host.pane.pane).geometry
            func points(_ columns: UInt32, _ rows: UInt32) -> HostEvent {
                func side(_ cells: UInt32, _ pixels: UInt32) -> UInt32 {
                    cells == 0 ? 0 : UInt32((Double(cells * pixels) / 2 + 4).rounded(.up))
                }
                return .resizeWindow(width: side(columns, UInt32(cell.cellWidth)), height: side(rows, UInt32(cell.cellHeight)))
            }
            let sizes = host.recorder.events.filter { if case .resizeWindow = $0 { true } else { false } }
            #expect(sizes == (allowed ? [points(90, 30), points(40, 10), points(90, 0), points(0, 30)] : []))
        }
    }

    /// A reload can bring a padding (a 32-bit setting) that no window has while the program asks for a size.
    @Test func aWindowPaddingPastTheRangeOfASizeStopsAtItsEnd() async throws {
        let host = try HostFixture("sleep 60")
        defer { host.pane.close() }
        let pane = try #require(host.pane.start())
        host.pane.settings = try HostFixture.settings {
            $0.windowResizeAllowed = true
            $0.padding.left = CGFloat(UInt32.max)
        }
        pane.writeOutput("\u{1b}[8;30;90t")
        #expect(await host.until {
            host.recorder.events.contains { if case .resizeWindow(UInt32.max, _) = $0 { true } else { false } }
        })
    }

    /// src/termio/Exec.zig termiosTimer: a line read without echo is a password, checked while the pane has focus.
    @Test func aPasswordPromptReportsItsStartAndEnd() async throws {
        let host = try HostFixture("stty -echo; read -r line; stty echo; echo DONE; read -r line")
        defer { host.pane.close() }
        host.pane.setFocused(false)
        host.pane.start()
        func states() -> [Bool] {
            host.recorder.events.compactMap { if case .secureInput(let on) = $0 { on } else { nil } }
        }
        try await Task.sleep(for: .milliseconds(700))
        #expect(states() == [])
        host.pane.setFocused(true)
        #expect(await host.until { states() == [true] })
        host.pane.send(text: "secret\r")
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("DONE") })
        #expect(await host.until { states() == [true, false] })
    }

    @Test func aProgramThatReadsKeysIsNotAPasswordPrompt() async throws {
        let host = try HostFixture("stty -echo -icanon; echo READY; sleep 0.7")
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.closed == [true] })
        #expect(host.pane.text(visibleOnly: false).contains("READY"))
        #expect(!host.recorder.events.contains(.secureInput(true)))
    }

    private func events(_ script: String) async throws -> [HostEvent] {
        let host = try HostFixture(script)
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.closed == [true] })
        return host.recorder.events
    }

    /// What a report changes, after the folder of the start.
    private func folders(_ report: String) async throws -> [HostEvent] {
        let all = try await events("printf '%b' '\\033]7;\(report)\\007'").filter {
            if case .workingDirectory = $0 { true } else if case .title = $0 { true } else { false }
        }
        #expect(all.first == .workingDirectory(Fixture.home))
        return Array(all.dropFirst())
    }

    /// src/termio/stream_handler.zig reportPwd: the path of this Mac, decoded, which is also the first title.
    @Test(arguments: [
        ("file://localhost/tmp/two%20words", "/tmp/two words"), ("file://localhost/h%C3%B6st?a#b", "/höst"),
        ("file://localhost/50%", "/50%"), ("kitty-shell-cwd://localhost/a%20b?c", "/a%20b?c"),
        ("file://me@localhost:22/tmp", "/tmp"), ("", ""),
        // A combining mark joins the "/" or "?" before it into one Character.
        ("file://localhost/\u{301}x", "/\u{301}x"), ("file://localhost/a?\u{301}", "/a"),
    ])
    func aFolderReportGivesItsPath(_ report: String, _ path: String) async throws {
        let wanted: [HostEvent] = [.workingDirectory(path), .title(path)]
        #expect(try await folders(report) == (report.isEmpty ? wanted.reversed() : wanted))
    }

    @Test func aFolderReportNamesThisMacByItsHostName() async throws {
        var name = [CChar](repeating: 0, count: 256)
        try #require(gethostname(&name, name.count) == 0)
        let host = String(cString: name)
        #expect(try await folders("file://\(host)/tmp") == [.workingDirectory("/tmp"), .title("/tmp")])
    }

    /// Any program can send a folder, also one on another machine.
    @Test(arguments: ["file://elsewhere/tmp", "https://localhost/tmp", "file:///tmp", "/tmp", "file://localhost:x/tmp"])
    func aFolderElsewhereIsIgnored(_ report: String) async throws {
        #expect(try await folders(report) == [])
    }

    /// src/termio/stream_handler.zig windowTitle: a title of 256 bytes is too long, and an empty one gives the folder.
    @Test func aTitleHoldsUntilItIsEmpty() async throws {
        let long = String(repeating: "x", count: 256)
        let titles = try await events(#"printf '\033]7;file://localhost/a\007\033]2;own\007\033]7;file://localhost/b\007'; "#
            + "printf '\\033]2;\(long)\\007\\033]2;\(long.dropLast())\\007\\033]2;\\007\\033]7;file://localhost/c\\007'")
            .compactMap { if case .title(let title) = $0 { title } else { nil } }
        #expect(titles == ["/a", "own", String(long.dropLast()), "/b", "/c"])
    }

    /// src/Surface.zig ring_bell: one bell in 100 ms.
    @Test func bellsAreLimited() async throws {
        let bells = try await events(#"printf '\007\007\007'; sleep 0.3; printf '\007\007'"#).filter { $0 == .bell }
        #expect(bells.count == 2)
    }

    /// src/Surface.zig showDesktopNotification: one in a second, and the same text once in 5 seconds.
    @Test func notificationsAreLimited() async throws {
        let sent = try await events(#"printf '\033]9;a\007\033]9;b\007'; sleep 1.3; printf '\033]9;a\007\033]9;c\007'"#)
            .filter { if case .notification = $0 { true } else { false } }
        #expect(sent == [.notification(title: "", body: "a"), .notification(title: "", body: "c")])
        let off = try HostFixture(#"printf '\033]9;d\007'"#, settings: HostFixture.settings { $0.notifications = false })
        defer { off.pane.close() }
        off.pane.start()
        #expect(await off.until { off.closed == [true] })
        #expect(!off.recorder.events.contains(.notification(title: "", body: "d")))
    }

    /// src/termio/stream_handler.zig colorOperation: each set color, and the default again after a reset.
    @Test func aProgramsColorsReachTheHost() async throws {
        let theme = PaneTheme(foreground: .init(red: 1, green: 1, blue: 1), background: .init(red: 2, green: 2, blue: 2),
                              cursor: nil, palette: [:])
        let host = try HostFixture("exec sleep 60", settings: HostFixture.settings { $0.theme = theme })
        let pane = try #require(host.pane.start())
        defer { host.pane.close() }
        func write(_ text: String) throws {
            pane.writeOutput(text)
            _ = try pane.capture()
        }
        try write("text")
        try write("\u{1B}]11;#102030\u{7}")
        try write("more")
        try write("\u{1B}]10;#405060\u{7}\u{1B}]12;#708090\u{7}")
        try write("\u{1B}]111\u{7}\u{1B}]110\u{7}\u{1B}]112\u{7}")
        let wanted: [HostEvent] = [
            .colorChanged(.background, .init(red: 0x10, green: 0x20, blue: 0x30)),
            .colorChanged(.foreground, .init(red: 0x40, green: 0x50, blue: 0x60)),
            .colorChanged(.cursor, .init(red: 0x70, green: 0x80, blue: 0x90)),
            .colorChanged(.foreground, theme.foreground), .colorChanged(.background, theme.background),
        ]
        func colors() -> [HostEvent] {
            host.recorder.events.filter { if case .colorChanged = $0 { true } else { false } }
        }
        #expect(await host.until { colors().count >= wanted.count })
        #expect(colors() == wanted)
    }

    /// src/renderer/generic.zig frameCompleted: only a change of the GPU's result is news.
    @Test func aFailedDrawReportsTheRendererUntilTheNextFrame() async throws {
        let host = try HostFixture("exec sleep 60")
        defer { host.pane.close() }
        host.pane.start()
        let content = try #require(host.pane.content)
        content.completed(success: true)
        content.failed(NoPaneDrawable())
        content.failed(DrawFailure(reason: nil))
        content.failed(DrawFailure(reason: nil))
        content.completed(success: true)
        content.completed(success: true)
        let health = host.recorder.events.compactMap { if case .rendererHealthy(let on) = $0 { on } else { nil } }
        #expect(health == [false, true])
    }

    // A device that refuses its own user makes the pane's open fail, and the app logs `failed` once.
    @Test func aTerminalThatCannotBeHeldIsReportedOnce() async throws {
        let host = try HostFixture("""
            chmod 000 $(tty); printf 'READY'; sleep 0.2; yes | head -c 200000; printf 'LAST LINE'; exec sleep 60
            """)
        let pane = try #require(host.pane.start())
        defer { host.pane.close() }
        #expect(await host.until { host.pane.text(visibleOnly: true).contains("READY") })
        // The parser stops, so the program's output backs up.
        try pane.core.perform { _ in Thread.sleep(forTimeInterval: 1) }
        #expect(await host.until { host.pane.text(visibleOnly: true).contains("LAST LINE") })
        let failures = host.recorder.events.compactMap { if case .failed(let text) = $0 { text } else { nil } }
        #expect(failures == ["Cannot hold the terminal of a busy program: errno 13"])
    }
}
