// Links under the pointer. Expected results come from the pinned engine: Surface.zig linkAtPos, linkAtPin,
// mouseRefreshLinks, processLinks, resolvePathForOpening and copy_url_to_clipboard; renderer/generic.zig and
// terminal/render.zig linkCells for the underline.
import CoreGraphics
import Foundation
import GhosttyVt
import Metal
import Testing
@testable import YenVT

private let esc = "\u{1b}"
private let command = UInt16(GHOSTTY_MODS_SUPER)
private let shift = UInt16(GHOSTTY_MODS_SHIFT)
private let commandKey: UInt32 = 0x37

@MainActor
struct HostLinkTests {
    /// Row 0 holds a URL from column 4, and row 1 a hyperlink with other text from column 0.
    private static let page = "see https://example.com/a now\r\n\(esc)]8;;https://yen.chat/b\(esc)\\two words\(esc)]8;;\(esc)\\ end"

    private func quiet(_ output: String = page, _ change: (inout InputSettings) -> Void = { _ in }) throws -> (HostFixture, Pane) {
        try HostFixture.quiet(output, settings: HostFixture.settings { change(&$0.input) })
    }

    private func move(_ host: HostFixture, _ column: Double, _ row: Double, mods: UInt16 = command) throws {
        let grid = try #require(host.pane.pane).geometry
        host.pane.movePointer(to: CGPoint(x: 2 + (column + 0.5) * Double(grid.cellWidth) / 2,
                                          y: 2 + (row + 0.5) * Double(grid.cellHeight) / 2), mods: mods)
    }

    /// The link events since the last call.
    private func hovers(_ host: HostFixture) -> [HostEvent] {
        defer { host.recorder.events = [] }
        return host.recorder.events.filter {
            switch $0 {
            case .linkHover, .mouseShape, .openURL: true
            default: false
            }
        }
    }

    private func click(_ host: HostFixture, mods: UInt16 = command) -> Bool {
        _ = host.pane.press(.left, down: true, mods: mods)
        return host.pane.press(.left, down: false, mods: mods)
    }

    private let left: [HostEvent] = [.mouseShape("text"), .linkHover(nil)]

    @Test func aLinkIsShownWhileCommandIsDownOverIt() throws {
        let (host, _) = try quiet()
        defer { host.pane.close() }
        try move(host, 6, 0, mods: 0)
        #expect(hovers(host) == [])
        try move(host, 6, 0, mods: command | shift)
        #expect(hovers(host) == [])
        try move(host, 7, 0)
        #expect(hovers(host) == [.mouseShape("pointer"), .linkHover("https://example.com/a")])
        try move(host, 1, 0)
        #expect(hovers(host) == left)
        try move(host, 2, 0)
        #expect(hovers(host) == [])
        try move(host, 2, 1)
        #expect(hovers(host) == [.mouseShape("pointer"), .linkHover("https://yen.chat/b")])
        host.pane.movePointer(to: CGPoint(x: -1, y: -1), mods: command)
        #expect(hovers(host) == left)
    }

    @Test func theCommandKeyShowsTheLinkUnderAStillPointer() throws {
        let (host, _) = try quiet()
        defer { host.pane.close() }
        try move(host, 6, 0, mods: 0)
        _ = host.pane.send(HostKey(keyCode: commandKey, action: .press, mods: command))
        #expect(hovers(host) == [.mouseShape("pointer"), .linkHover("https://example.com/a")])
        _ = host.pane.send(HostKey(keyCode: commandKey, action: .release))
        #expect(hovers(host).prefix(2) == left[...])
    }

    /// The window moves to a display of another scale while Command is down. The engine keeps the pointer in pixels of
    /// the old scale until its next event (apprt/embedded.zig cursorPosCallback), and then the link counts again.
    @Test func aNewScaleKeepsLinksUnderTheHeldCommandKey() throws {
        let (host, pane) = try quiet(), device = try #require(MTLCreateSystemDefaultDevice()), size = CGSize(width: 804, height: 204)
        defer { host.pane.close() }
        _ = host.pane.resize(to: size, scale: 2)
        try move(host, 6, 0, mods: 0)
        _ = host.pane.send(HostKey(keyCode: commandKey, action: .press, mods: command))
        #expect(hovers(host) == [.mouseShape("pointer"), .linkHover("https://example.com/a")])
        func underlined() throws -> Int { try pane.capture().lines[0].cells.filter { StyleBit.underline($0.flags) != 0 }.count }
        for scale in [1, 2] {
            let before = pane.geometry.cellHeight
            _ = host.pane.resize(to: size, scale: scale)
            try #require(host.pane.content).showSurface(device: device, scale: scale) { _ in { { _, _ in } } }
            #expect(pane.geometry.cellHeight != before)
            for column in [6.0, 7] {
                host.pane.movePointer(to: CGPoint(x: 2 + (column + 0.5) * Double(pane.geometry.cellWidth) / Double(scale),
                                                  y: 2 + 0.5 * Double(pane.geometry.cellHeight) / Double(scale)), mods: command)
            }
            let shown = hovers(host).last { if case .linkHover = $0 { true } else { false } }
            #expect(shown == nil || shown == .linkHover("https://example.com/a"))
            #expect(try underlined() == 21)
            #expect(click(host))
            #expect(hovers(host) == [.openURL("https://example.com/a", .unknown)])
        }
        _ = host.pane.send(HostKey(keyCode: commandKey, action: .release))
        #expect(hovers(host).prefix(2) == left[...])
        #expect(try underlined() == 0)
    }

    @Test func aClickOpensTheLinkUnlessThePointerMoved() throws {
        let (host, _) = try quiet()
        defer { host.pane.close() }
        try move(host, 6, 0)
        _ = hovers(host)
        #expect(click(host))
        #expect(hovers(host) == [.openURL("https://example.com/a", .unknown)])
        try move(host, 2, 1)
        _ = hovers(host)
        #expect(click(host))
        #expect(hovers(host) == [.openURL("https://yen.chat/b", .osc8)])
        // A drag inside the link opens nothing, and the link is not shown.
        _ = host.pane.press(.left, down: true, mods: command)
        try move(host, 5, 1)
        #expect(hovers(host) == left)
        _ = host.pane.press(.left, down: false, mods: command)
        #expect(hovers(host) == [])
        // Nor does one that ends where it began.
        try move(host, 6, 0)
        _ = hovers(host)
        _ = host.pane.press(.left, down: true, mods: command)
        try move(host, 2, 1)
        try move(host, 6, 0)
        _ = hovers(host)
        _ = host.pane.press(.left, down: false, mods: command)
        #expect(hovers(host) == [])
        try move(host, 6, 0, mods: 0)
        #expect(hovers(host) == left)
        #expect(!click(host, mods: 0))
        #expect(hovers(host) == [])
    }

    /// src/termio/Exec.zig initTerminal: the terminal has the folder of the start before a shell reports one.
    @Test func aRelativePathOpensInTheFolderOfTheStart() async throws {
        let folder = Fixture.scratch.appendingPathComponent("start \(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder.appendingPathComponent("sub"), withIntermediateDirectories: true)
        try Data().write(to: folder.appendingPathComponent("sub/a.txt"))
        let host = try HostFixture("printf '\\033[H\\033[2J./sub/a.txt\\r\\nREADY'; exec sleep 60") {
            $0.workingDirectory = folder.path
        }
        defer { host.pane.close() }
        _ = host.pane.resize(to: CGSize(width: 804, height: 204), scale: 2)
        let pane = try #require(host.pane.start())
        #expect(await host.until { host.pane.text(visibleOnly: true).contains("READY") })
        // A new tab or split takes the folder that the app knows. The engine gives it no title.
        #expect(host.recorder.events.filter { if case .workingDirectory = $0 { true } else { false } } == [.workingDirectory(folder.path)])
        #expect(!host.recorder.events.contains(.title(folder.path)))
        #expect(try pane.core.inspect().workingDirectory == folder.path)
        try move(host, 3, 0)
        _ = click(host)
        #expect(hovers(host).last == .openURL(folder.path + "/sub/a.txt", .unknown))
    }

    @Test func aRelativePathOpensInTheProgramsFolder() async throws {
        let folder = Fixture.scratch.appendingPathComponent("link \(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder.appendingPathComponent("sub"), withIntermediateDirectories: true)
        try Data().write(to: folder.appendingPathComponent("sub/a.txt"))
        let (host, pane) = try quiet("./sub/../sub/a.txt\r\n./sub/b.txt")
        defer { host.pane.close() }
        pane.writeOutput("\(esc)]7;file://localhost\(folder.path)\(esc)\\")
        try #require(await host.until { host.recorder.events.contains(.workingDirectory(folder.path)) })
        try move(host, 3, 0)
        _ = click(host)
        #expect(hovers(host).last == .openURL(folder.path + "/sub/a.txt", .unknown))
        try move(host, 3, 1)
        _ = click(host)
        #expect(hovers(host).last == .openURL("./sub/b.txt", .unknown))
    }

    @Test func aLinkRunsAcrossASoftWrap() throws {
        let (host, pane) = try quiet("")
        defer { host.pane.close() }
        let columns = Int(pane.geometry.cols)
        let url = "https://example.com/" + String(repeating: "a", count: columns)
        pane.writeOutput("\u{4e2d}\u{4e2d} " + url + " end\r\nnext")
        try move(host, 2, 1)
        #expect(hovers(host).last == .linkHover(url))
        try move(host, 2, 2)
        #expect(hovers(host) == left)
    }

    @Test func theSettingsTurnLinksAndTheirPreviewsOff() throws {
        let cases: [((inout InputSettings) -> Void, url: [HostEvent], hyperlink: [HostEvent])] = [
            ({ $0.matchesURLs = false }, [], [.mouseShape("pointer"), .linkHover("https://yen.chat/b")]),
            ({ $0.followsHyperlinks = false }, [.mouseShape("pointer"), .linkHover("https://example.com/a")], []),
            ({ $0.linkPreviews = .none }, [.mouseShape("pointer")], [.mouseShape("pointer")]),
            ({ $0.linkPreviews = .hyperlinks }, [.mouseShape("pointer")],
             [.mouseShape("pointer"), .linkHover("https://yen.chat/b")]),
        ]
        for (change, url, hyperlink) in cases {
            let (host, _) = try quiet(Self.page, change)
            defer { host.pane.close() }
            try move(host, 6, 0)
            #expect(hovers(host) == url)
            try move(host, 0, 5)
            _ = hovers(host)
            try move(host, 2, 1)
            #expect(hovers(host) == hyperlink)
        }
    }

    @Test func aProgramThatTracksTheMouseKeepsItsLinksUnlessShiftIsDown() throws {
        let (host, _) = try quiet(Self.page + "\(esc)[?1000h")
        defer { host.pane.close() }
        try move(host, 6, 0)
        #expect(hovers(host) == [])
        try move(host, 7, 0, mods: command | shift)
        #expect(hovers(host) == [.mouseShape("pointer"), .linkHover("https://example.com/a")])
        #expect(click(host, mods: command | shift))
        #expect(hovers(host) == [.openURL("https://example.com/a", .unknown)])
    }

    @Test func aDoubleClickSelectsTheWholeURL() throws {
        let (host, pane) = try quiet()
        defer { host.pane.close() }
        for (column, row, text) in [(6.0, 0.0, "https://example.com/a"), (1, 1, "two")] {
            try move(host, column, row, mods: 0)
            for _ in 0..<2 { _ = click(host, mods: 0) }
            #expect(try pane.selectionText() == text)
        }
    }

    @Test func theLinkUnderThePointerIsCopied() throws {
        let (host, _) = try quiet()
        defer { host.pane.close() }
        try move(host, 6, 0, mods: 0)
        #expect(!host.pane.perform(action: "copy_url_to_clipboard"))
        try move(host, 6, 0)
        #expect(host.pane.perform(action: "copy_url_to_clipboard"))
        try move(host, 1, 1)
        #expect(host.pane.perform(action: "copy_url_to_clipboard"))
        #expect(host.recorder.actions == ["https://example.com/a", "https://yen.chat/b"].map {
            .copy([ClipboardContent(mime: "text/plain", data: Array($0.utf8))], .standard)
        })
    }

    @Test func theShownLinkIsUnderlined() throws {
        let (host, pane) = try quiet("\(esc)[4msee https://a.b/c\(esc)[0m ./d.e\r\n\(esc)]8;;https://f.g\(esc)\\one\(esc)]8;;\(esc)\\ x "
            + "\(esc)]8;;https://h.i\(esc)\\no\(esc)]8;;\(esc)\\\r\n\(esc)]8;;https://f.g\(esc)\\two\(esc)]8;;\(esc)\\")
        defer { host.pane.close() }
        func underlines(_ row: Int) throws -> String {
            try pane.capture().lines[row].cells.prefix(24).map { String(StyleBit.underline($0.flags)) }.joined()
        }
        func rows(_ count: Int) throws -> [UInt64] { try pane.capture().lines.prefix(count).map(\.revision) }
        #expect(try underlines(0) == "111111111111111110000000")
        let plain = try rows(3)
        try move(host, 6, 0)
        #expect(try underlines(0) == "111122222222222220000000")
        let shown = try rows(3)
        #expect(shown[0] != plain[0] && shown[1...] == plain[1...])
        #expect(try rows(3) == shown)
        try move(host, 20, 0)
        #expect(try underlines(0) == "111111111111111110111110")
        try move(host, 1, 1)
        #expect(try underlines(0) == "111111111111111110000000")
        #expect(try underlines(1) == "111000000000000000000000")
        #expect(try underlines(2) == "000000000000000000000000")
        try move(host, 1, 1, mods: 0)
        #expect(try rows(3) == plain)
    }

    /// Links with one address: `<` starts one, `<1:` starts one with an id, and `>` ends it.
    /// One start, or one id, is one link (terminal/hyperlink.zig eql, terminal/Screen.zig startHyperlink).
    @Test(arguments: [
        ("<a><b>", 0, "1"), ("<a><bc>", 1, "011"), ("<a>\r\n<b>", 0, "1|"), ("<a> <b>", 0, "1"), ("<a>\u{1b}[4C<b>", 0, "1"),
        ("<1:a> <1:b>", 0, "101"), ("<1:a><2:b>", 0, "1"), ("<1:a><b>", 0, "1"), ("<1:a> x\r\n x <1:b>", 0, "1|0001"),
        ("<a b>", 0, "111"), ("<\u{4f60}a>", 0, "111"), ("<a\r\nb>", 0, "1|1"), ("<a\u{1b}[4Cb>", 0, "100001"),
        ("<ab\u{1b}[2;1Hcd>\u{1b}[1;3Hx", 0, "11|11"),
        ("<\u{4f60}><b>", 0, "11"), ("<\u{4f60}>\r\n<b>", 0, "11|"), ("<\u{4f60}>\u{1b}[2;2H<b>", 0, "11|"),
        ("<a><\u{4f60}><c>", 1, "011"), ("<1:a><2:b><1:c>", 0, "101"),
    ])
    func aHyperlinkIsUnderlinedWholeAndAlone(_ page: String, _ column: Int, _ expected: String) throws {
        let output = page.replacing(/<(?:(\d):)?/) { "\(esc)]8;\($0.1.map { "id=\($0)" } ?? "");https://a.b\(esc)\\" }
            .replacing(">", with: "\(esc)]8;;\(esc)\\")
        let (host, pane) = try quiet(output)
        defer { host.pane.close() }
        try move(host, Double(column), 0)
        #expect(try underlined(pane, rows: expected.count { $0 == "|" } + 1) == expected)
    }

    /// The library keeps the ids of a link for each page of its history.
    @Test func aHyperlinkIsOneAcrossThePagesOfTheHistory() throws {
        let (host, pane) = try quiet("\(esc)]8;;https://a.b\(esc)\\" + String(repeating: "x", count: 1500 * 80) + "\(esc)]8;;\(esc)\\")
        defer { host.pane.close() }
        let grid = pane.geometry
        func pages() throws -> Int {
            try Set((0..<UInt32(grid.rows)).map { try pane.core.gridRef(x: 0, y: $0).node }).count
        }
        for _ in 0..<1500 where try pages() == 1 { try pane.scroll(by: -1) }
        try #require(try pages() == 2)
        try move(host, 0, 0)
        #expect(try underlined(pane, rows: Int(grid.rows))
            == Array(repeating: String(repeating: "1", count: Int(grid.cols)), count: Int(grid.rows)).joined(separator: "|"))
    }

    /// A 1 for each underlined cell, up to the last one of its row.
    private func underlined(_ pane: Pane, rows: Int) throws -> String {
        try pane.capture().lines.prefix(rows).map { line in
            let marks = line.cells.map { StyleBit.underline($0.flags) == 0 ? "0" : "1" }.joined()
            return marks.lastIndex(of: "1").map { String(marks[...$0]) } ?? ""
        }.joined(separator: "|")
    }
}
