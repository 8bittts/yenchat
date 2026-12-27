// Links under the pointer. Expected results come from the pinned engine: Surface.zig linkAtPos, linkAtPin,
// mouseRefreshLinks, processLinks, resolvePathForOpening and copy_url_to_clipboard; renderer/generic.zig and
// terminal/render.zig linkCells for the underline.
import CoreGraphics
import Foundation
import GhosttyVt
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
        let host = try HostFixture("sleep 60", settings: HostFixture.settings { change(&$0.input) })
        let pane = try #require(host.pane.start())
        pane.writeOutput(output)
        return (host, pane)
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
        try move(host, 6, 0, mods: 0)
        #expect(!click(host, mods: 0))
        #expect(hovers(host) == [])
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
        #expect(try underlines(2) == "111000000000000000000000")
        try move(host, 1, 1, mods: 0)
        #expect(try rows(3) == plain)
    }
}
