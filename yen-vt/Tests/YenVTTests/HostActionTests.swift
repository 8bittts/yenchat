// Actions a pane runs itself. Expected results come from the pinned engine: Surface.zig performBindingAction,
// copySelectionToClipboards and writeScreenFile, termio/Termio.zig clearScreen, terminal/formatter.zig.
import CoreGraphics
import Foundation
import GhosttyVt
import Testing
@testable import YenVT

private let esc = "\u{1b}"

@MainActor
struct HostActionTests {
    private func quiet(_ output: String = "", _ settings: HostSettings? = nil) throws -> (HostFixture, Pane) {
        try HostFixture.quiet(output, settings: settings)
    }

    private func rows(_ count: Int) -> String { (0..<count).map { "row \($0)" }.joined(separator: "\r\n") }

    private func select(_ pane: Pane, _ start: (UInt16, UInt32), _ end: (UInt16, UInt32)) throws {
        try pane.core.perform { _ in
            try pane.core.setSelection(GhosttySelection(start: pane.core.gridRef(x: start.0, y: start.1),
                                                        end: pane.core.gridRef(x: end.0, y: end.1), rectangle: false))
        }
    }

    private func copied(_ host: HostFixture) -> [HostClipboard: [String: String]] {
        var result: [HostClipboard: [String: String]] = [:]
        for case .copy(let contents, let clipboard) in host.recorder.actions {
            result[clipboard] = Dictionary(uniqueKeysWithValues: contents.map {
                ($0.mime, String(decoding: $0.data, as: UTF8.self))
            })
        }
        return result
    }

    // MARK: Bytes for the program

    @Test func sequencesAndTextReachTheProgramAsWritten() async throws {
        let host = try await HostFixture.typing()
        defer { host.pane.close() }
        for action in ["csi:17~", "esc:d", #"text:a\x15\u{e9}\\"#, #"text:\q"#] {
            #expect(host.pane.perform(action: action), "\(action)")
        }
        #expect(!host.pane.perform(action: "csi:" + String(repeating: "1", count: 127)))
        #expect(try await host.received() == #"^[[17~^[da^Ué\"#)
    }

    @Test func sentBytesShowTheNewestRowsAgain() throws {
        for action in ["csi:A", "esc:d", "text:x"] {
            let (host, pane) = try quiet(rows(200))
            defer { host.pane.close() }
            try pane.scrollToTop()
            #expect(host.pane.perform(action: action))
            #expect(try pane.core.flag(GHOSTTY_TERMINAL_DATA_VIEWPORT_ACTIVE) == true, "\(action)")
        }
    }

    // MARK: Screen

    @Test func resetClearsTheTerminal() throws {
        let (host, pane) = try quiet("text\(esc)[?7l")
        defer { host.pane.close() }
        #expect(host.pane.perform(action: "reset"))
        #expect(try pane.screenText().isEmpty)
        #expect(try pane.mode(7))
    }

    @Test func clearKeepsTheRowsFromTheCursorDown() throws {
        let (host, pane) = try quiet(rows(200) + "\r\n\r\nbelow\(esc)[A\rnow")
        defer { host.pane.close() }
        #expect(host.pane.perform(action: "clear_screen"))
        #expect(try pane.screenText() == "now\nbelow")
        #expect(try pane.scrollbackRows() == 0)
        pane.writeOutput("!")
        #expect(try pane.screenText() == "now!\nbelow")
    }

    /// PageList.zig eraseActive removes whole rows, whatever the margins, origin mode and color are.
    @Test(arguments: ["\(esc)[3;6r", "\(esc)[3;6r\(esc)[?6h\(esc)[?6l", "\(esc)[?69h\(esc)[3;5s", "\(esc)[?69h\(esc)[2;4r\(esc)[3;5s",
                      "\(esc)[44m"])
    func clearRemovesTheRowsAboveWhateverTheProgramSet(_ state: String) throws {
        let (host, pane) = try quiet(rows(8) + "\r\nnow" + state + "\(esc)[9;1H")
        defer { host.pane.close() }
        #expect(host.pane.perform(action: "clear_screen"))
        #expect(try pane.screenText() == "now")
        #expect(try pane.scrollbackRows() == 0)
        #expect(try pane.capture().lines.allSatisfy { $0.cells.allSatisfy { $0.background == nil } })
    }

    @Test func clearKeepsTheMarginsOriginColorAndPendingWrap() throws {
        let (host, pane) = try quiet(rows(8) + "\(esc)[?69h\(esc)[2;4r\(esc)[3;20s\(esc)[?6h\(esc)[44m\(esc)[3;1H")
        defer { host.pane.close() }
        #expect(host.pane.perform(action: "clear_screen"))
        pane.writeOutput("a")
        // The cursor stays in its column of its row, which is the first now.
        #expect(try pane.capture().text[0] == "roa 3")
        #expect(try pane.capture().lines[0].cells[2].background != nil)
        #expect(try pane.mode(6) && pane.mode(69))
        pane.writeOutput("\(esc)[2J\(esc)[1;1Hx\(esc)[3;1Hy\nz")
        #expect(try Array(pane.capture().text.prefix(4)) == ["", "", "  y", "   z"])

        let (wrapping, full) = try quiet()
        defer { wrapping.pane.close() }
        let line = String(repeating: "x", count: Int(full.geometry.cols))
        full.writeOutput("above\r\n" + line)
        #expect(wrapping.pane.perform(action: "clear_screen"))
        full.writeOutput("!")
        #expect(try full.screenText() == line + "\n!")
    }

    @Test func clearAtAPromptEmptiesTheScreenAndAsksTheShellToRedraw() async throws {
        let host = try await HostFixture.typing()
        defer { host.pane.close() }
        let pane = try #require(host.pane.pane)
        pane.writeOutput("\r\n" + rows(200) + "\r\n\(esc)]133;A\(esc)\\$ \(esc)]133;B\(esc)\\")
        #expect(host.pane.perform(action: "clear_screen"))
        #expect(try pane.scrollbackRows() == 0)
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("^L") })
        #expect(!host.pane.text(visibleOnly: false).contains("row"))
    }

    @Test func clearLeavesTheAlternateScreen() throws {
        let (host, pane) = try quiet("\(esc)[?1049hmenu")
        defer { host.pane.close() }
        #expect(!host.pane.perform(action: "clear_screen"))
        #expect(try pane.screenText().contains("menu"))
    }

    @Test func clearWaitsForTheEndOfASequence() throws {
        let (host, pane) = try quiet("one\r\ntwo\(esc)]2;ti")
        defer { host.pane.close() }
        #expect(host.pane.perform(action: "clear_screen"))
        pane.writeOutput("tle\u{7}")
        #expect(pane.title == "title")
        #expect(try pane.screenText() == "two")
    }

    // MARK: Scrolling

    /// renderer/generic.zig updateFrame: a frame after a new row shows it, but one without a new row stays.
    @Test func newRowsAreShownOnlyWithTheirSetting() throws {
        for follows in [false, true] {
            let (host, pane) = try quiet(rows(200), HostFixture.settings { $0.input.scrollsToBottomOnOutput = follows })
            defer { host.pane.close() }
            _ = try pane.capture()
            try pane.scrollToTop()
            pane.writeOutput("!\rno new row")
            #expect(try pane.capture().text[0] == "row 0")
            pane.writeOutput("\r\nnew")
            #expect(try pane.capture().text[0] == (follows ? "row \(201 - Int(pane.geometry.rows))" : "row 0"))
        }
    }

    @Test func theViewportMovesByRowsPagesAndPrompts() throws {
        let (host, pane) = try quiet((0..<200).map {
            ($0 % 50 == 0 ? "\(esc)]133;A\(esc)\\" : "\(esc)]133;C\(esc)\\") + "row \($0)"
        }.joined(separator: "\r\n"))
        defer { host.pane.close() }
        let page = Int(pane.geometry.rows)
        func first(_ action: String) throws -> String {
            #expect(host.pane.perform(action: action), "\(action)")
            return try pane.capture().text[0]
        }
        #expect(try first("scroll_to_top") == "row 0")
        #expect(try first("scroll_to_row:5") == "row 5")
        #expect(try first("scroll_page_down") == "row \(5 + page)")
        #expect(try first("scroll_page_lines:-3") == "row \(2 + page)")
        #expect(try first("scroll_page_up") == "row 2")
        #expect(try first("scroll_page_fractional:0.5") == "row \(2 + page / 2)")
        #expect(try first("scroll_to_row:60") == "row 60")
        #expect(try first("jump_to_prompt:-1") == "row 50")
        #expect(try first("jump_to_prompt:-1") == "row 0")
        #expect(try first("scroll_to_bottom") == "row \(200 - page)")
    }

    // MARK: Selection

    /// The engine's own conversions have no defined result out of range, so these stop at the end of the history.
    @Test(arguments: ["scroll_page_fractional:1e30", "scroll_page_fractional:inf", "scroll_to_row:18446744073709551615"])
    func aScrollPastEveryNumberStopsAtTheNewestRow(_ action: String) throws {
        let (host, pane) = try quiet(rows(200))
        defer { host.pane.close() }
        try pane.scrollToTop()
        #expect(host.pane.perform(action: action))
        #expect(try pane.capture().text.last == "row 199")
        #expect(host.pane.perform(action: "scroll_page_fractional:nan"))
        #expect(try pane.capture().text.last == "row 199")
        #expect(host.pane.perform(action: "scroll_page_fractional:-1e30"))
        #expect(try pane.capture().text[0] == "row 0")
    }

    @Test func theSelectionIsShownAdjustedAndLeftAloneWhenThereIsNone() throws {
        let (host, pane) = try quiet(rows(200))
        defer { host.pane.close() }
        for action in ["scroll_to_selection", "adjust_selection:right", "copy_to_clipboard"] {
            #expect(!host.pane.perform(action: action), "\(action)")
        }
        try pane.scrollToTop()
        try select(pane, (0, 3), (1, 3))
        try pane.scrollToBottom()
        #expect(host.pane.perform(action: "scroll_to_selection"))
        #expect(try pane.capture().text[0] == "row 3")
        #expect(host.pane.perform(action: "adjust_selection:right"))
        #expect(try pane.selectionText() == "row")
        try pane.scrollToBottom()
        #expect(host.pane.perform(action: "adjust_selection:down"))
        #expect(try pane.capture().text[0] == "row 4")
        for _ in 0..<pane.geometry.rows { #expect(host.pane.perform(action: "adjust_selection:down")) }
        #expect(try pane.capture().text[0] == "row 5")
    }

    @Test func selectAllCopiesToBothClipboards() throws {
        let (host, _) = try quiet("one  \r\ntwo")
        defer { host.pane.close() }
        #expect(host.pane.perform(action: "select_all"))
        #expect(try host.pane.pane?.selectionText() == "one\ntwo")
        #expect(copied(host).mapValues { $0["text/plain"] } == [.standard: "one\ntwo", .selection: "one\ntwo"])
    }

    @Test func copyOnSelectFollowsItsSetting() throws {
        let cases: [(InputSettings.CopyOnSelect, Set<HostClipboard>)] = [
            (.none, []), (.primary, [.selection]), (.clipboard, [.standard]), (.both, [.standard, .selection]),
        ]
        for (setting, clipboards) in cases {
            let (host, _) = try quiet("one", HostFixture.settings { $0.input.copyOnSelect = setting })
            defer { host.pane.close() }
            #expect(host.pane.perform(action: "select_all"))
            #expect(Set(copied(host).keys) == clipboards)
        }
    }

    // MARK: Clipboard

    private let colors = "\(esc)]10;#102030\u{7}\(esc)]11;#405060\u{7}\(esc)]4;1;#0a0b0c\u{7}"

    @Test func aCopyHasEachRepresentationOfItsFormat() throws {
        let (host, pane) = try quiet(colors + "\(esc)[31mred\(esc)[0m <b>")
        defer { host.pane.close() }
        try select(pane, (0, 0), (9, 0))
        func copy(_ format: String) -> [String: String]? {
            host.recorder.actions = []
            #expect(host.pane.perform(action: "copy_to_clipboard" + format))
            #expect(host.recorder.actions.count == 1)
            return copied(host)[.standard]
        }
        let open = #"<div style="font-family: monospace; white-space: pre;"#
        let body = #""><div style="display: inline;color: rgb(10, 11, 12);">red</div> &lt;b&gt;</div>"#
        #expect(copy(":plain") == ["text/plain": "red <b>"])
        #expect(copy(":html") == ["text/html": open + "background-color: #405060;color: #102030;" + body])
        #expect(copy("") == ["text/plain": "red <b>", "text/html": open + body])
        let vt = try #require(copy(":vt")?["text/plain"])
        #expect(vt.hasPrefix("\(esc)]10;rgb:10/20/30\(esc)\\\(esc)]11;rgb:40/50/60\(esc)\\\(esc)[0m\(esc)[38;2;10;11;12mred"))
        #expect(try pane.selectionText() == "red <b>")
    }

    /// The formatter escapes neither of these, so text on the screen can look like a color of the style around it.
    @Test(arguments: [1, 999]) func aCopyKeepsTextThatLooksLikeAColorName(index: Int) throws {
        let text = "x: var(--vt-palette-\(index));"
        let (host, pane) = try quiet(colors + "\(esc)[31m" + text)
        defer { host.pane.close() }
        try select(pane, (0, 0), (UInt16(text.count) - 1, 0))
        #expect(host.pane.perform(action: "copy_to_clipboard"))
        let copy = try #require(copied(host)[.standard])
        #expect(copy["text/plain"] == text)
        #expect(copy["text/html"]?.hasSuffix(#"<div style="display: inline;color: rgb(10, 11, 12);">"# + text + "</div></div>") == true)
    }

    /// Surface.zig copySelectionToClipboards gives the map to each format, and terminal/formatter.zig
    /// writeCodepointWithReplacement reads it from its end. A trimmed copy counts spaces as blank, which nothing replaces.
    @Test func aCopyReplacesItsCodepointsInEachFormat() throws {
        let (host, pane) = try quiet("\(esc)[31mm─é\(esc)[0m Σ<", HostFixture.settings {
            $0.input.copiedCodepoints = [
                .init(range: 0x2500...0x257F, text: "?"), .init(range: 0x2500...0x2500, text: "-"),
                .init(range: 0x3A3...0x3A3, text: "S&M"), .init(range: 0x6D...0x6D, text: "é"),
                .init(range: 0x3C...0x3C, text: ""), .init(range: 0x20...0x20, text: "_"),
            ]
        })
        defer { host.pane.close() }
        try select(pane, (0, 0), (5, 0))
        func copy(_ format: String) throws -> [String: String] {
            host.recorder.actions = []
            #expect(host.pane.perform(action: "copy_to_clipboard" + format))
            return try #require(copied(host)[.standard])
        }
        #expect(try copy(":plain") == ["text/plain": "é-é S&M"])
        let html = try #require(copy("")["text/html"])
        #expect(html.hasSuffix(#";">&#233;-&#233;</div>_S&amp;M</div>"#) && html.hasPrefix(#"<div style="font-family: monospace;"#))
        let vt = try #require(copy(":vt")["text/plain"])
        #expect(vt.contains("mé-é") && vt.contains("_S&M") && vt.contains("\(esc)[38;2;"))
        // Only the clipboard gets the replacements (writeScreenFile and the selection's text have no map).
        #expect(try pane.selectionText() == "m─é Σ<")
    }

    /// A blank cell is not a space, so nothing replaces it (terminal/formatter.zig, writeCell and splatByteAll).
    @Test(arguments: [true, false]) func aCopyReplacesOnlyWrittenSpaces(trims: Bool) throws {
        // Written: "a b", "c" and "d e". Blank: column 4, a cell with only a background, and columns 7 to 9.
        let (host, pane) = try quiet("a b\(esc)[5Gc\(esc)[41m\(esc)[X\(esc)[0m\(esc)[10Gd e", HostFixture.settings {
            $0.input.trimsCopiedSpaces = trims
            $0.input.copiedCodepoints = [.init(range: 0x20...0x20, text: "_")]
        })
        defer { host.pane.close() }
        try select(pane, (0, 0), (11, 0))
        func copy(_ format: String, _ type: String) throws -> String {
            host.recorder.actions = []
            #expect(host.pane.perform(action: "copy_to_clipboard:" + format))
            return try #require(copied(host)[.standard]?[type])
        }
        #expect(try copy("plain", "text/plain") == (trims ? "a b c    d e" : "a_b c    d_e"))
        let html = try copy("html", "text/html").replacing(/<[^>]*>/, with: "")
        #expect(html == "a_b c    d_e")
        let vt = try copy("vt", "text/plain").replacing(/\u{1b}\][^\u{1b}]*\u{1b}\\/, with: "")
        #expect(vt.hasPrefix("a_b\(esc)[1Cc") && vt.hasSuffix("d_e") && !vt.contains(" "))
    }

    @Test func aCopyFollowsItsSettings() throws {
        let (host, pane) = try quiet("one   \r\ntwo", HostFixture.settings {
            $0.input.trimsCopiedSpaces = false
            $0.input.clearsSelectionOnCopy = true
        })
        defer { host.pane.close() }
        try select(pane, (0, 0), (2, 1))
        #expect(host.pane.perform(action: "copy_to_clipboard:plain"))
        #expect(copied(host)[.standard] == ["text/plain": "one   \ntwo"])
        #expect(try pane.selectionText() == nil)
    }

    @Test func aPasteAnswersWhetherTheAppStartedIt() throws {
        let (host, _) = try quiet()
        defer { host.pane.close() }
        #expect(host.pane.perform(action: "paste_from_clipboard"))
        host.recorder.performs = false
        #expect(!host.pane.perform(action: "paste_from_selection"))
        #expect(host.recorder.actions == [.paste(.standard), .paste(.selection)])
    }

    // MARK: Files

    @Test func aWrittenFileIsPrivateAndHoldsItsPartOfTheScreen() throws {
        let (host, pane) = try quiet(rows(200))
        defer { host.pane.close() }
        let shown = 200 - Int(pane.geometry.rows)
        try select(pane, (0, 0), (2, 0))
        func written(_ action: String) throws -> (name: String, text: String) {
            host.recorder.actions = []
            #expect(host.pane.perform(action: action))
            let path = try #require(copied(host)[.standard]?["text/plain"])
            let mode = try FileManager.default.attributesOfItem(atPath: path)[.posixPermissions] as? Int
            #expect(mode == 0o600)
            return ((path as NSString).lastPathComponent, try String(contentsOfFile: path, encoding: .utf8))
        }
        let screen = try written("write_screen_file:copy")
        #expect(screen.name == "screen.txt")
        #expect(screen.text == (0..<200).map { "row \($0)" }.joined(separator: "\n"))
        let history = try written("write_scrollback_file:copy")
        #expect(history.name == "history.txt")
        #expect(history.text == (0..<shown).map { "row \($0)" }.joined(separator: "\n"))
        #expect(try written("write_selection_file:copy,vt").name == "selection.txt")
        let html = try written("write_selection_file:copy,html")
        #expect(html.name == "selection.html")
        #expect(html.text.contains(">row</div>"))
    }

    @Test func aWrittenFileIsOpenedOrItsPathTyped() async throws {
        let host = try await HostFixture.typing()
        defer { host.pane.close() }
        #expect(host.pane.perform(action: "write_screen_file:open,html"))
        #expect(host.recorder.events.contains {
            if case .openURL(let path, .html) = $0 { path.hasSuffix("/screen.html") } else { false }
        })
        #expect(host.pane.perform(action: "write_screen_file:paste"))
        let path = try await host.received().filter { !$0.isNewline }
        #expect(path.hasPrefix("/") && path.hasSuffix("/screen.txt"))
    }

    @Test func aFileWithNothingToHoldIsNotWritten() throws {
        let (host, _) = try quiet("one")
        defer { host.pane.close() }
        for part in ["selection", "scrollback"] { #expect(host.pane.perform(action: "write_\(part)_file:copy")) }
        #expect(host.recorder.actions.isEmpty)
    }

    // MARK: Font

    @Test func theFontSizeChangesWithinTheEngineLimitsAndGoesBack() throws {
        let (host, pane) = try quiet()
        defer { host.pane.close() }
        _ = host.pane.resize(to: CGSize(width: 800, height: 600), scale: 2)
        let before = pane.geometry
        func size(_ action: String) -> CGFloat? {
            #expect(host.pane.perform(action: action))
            return host.pane.fontSize
        }
        #expect(host.pane.fontSize == 13)
        #expect(size("increase_font_size:2.5") == 15.5)
        #expect(pane.geometry.cellWidth > before.cellWidth && pane.geometry.cols < before.cols)
        #expect(host.recorder.events.last == .cellSize(width: pane.geometry.cellWidth, height: pane.geometry.cellHeight))
        #expect(size("decrease_font_size:1") == 14.5)
        #expect(size("increase_font_size:-5") == 14.5)
        #expect(size("set_font_size:0") == 1)
        #expect(size("decrease_font_size:1") == 1)
        #expect(size("set_font_size:300") == 255)
        #expect(size("reset_font_size") == 13)
        #expect(pane.geometry.cellWidth == before.cellWidth && pane.geometry.cols == before.cols)
    }

    // MARK: State

    @Test func aReadOnlyPaneSendsNothingThePersonDoes() async throws {
        let host = try await HostFixture.typing()
        defer { host.pane.close() }
        #expect(host.pane.perform(action: "toggle_readonly"))
        #expect(host.pane.send(.letter("a")))
        host.pane.send(text: "b")
        #expect(host.pane.perform(action: "csi:1~"))
        #expect(host.pane.perform(action: "toggle_readonly"))
        #expect(host.recorder.events.filter { $0 == .readOnly(true) || $0 == .readOnly(false) }
            == [.readOnly(true), .readOnly(false)])
        #expect(try await host.received() == "")
    }

    @Test func aReadOnlyPaneAlwaysAsksBeforeItCloses() throws {
        let (host, pane) = try quiet("\(esc)]133;A\u{7}> \(esc)]133;B\u{7}")
        defer { host.pane.close() }
        #expect(!host.pane.needsConfirmQuit)
        pane.readOnly = true
        #expect(host.pane.needsConfirmQuit)
    }

    @Test func aReadOnlyPaneStillAnswersItsProgram() async throws {
        let host = try HostFixture(#"stty raw -echo; printf READY; dd bs=1 count=1 2>/dev/null; printf '\033[5n'; dd bs=1 count=4 2>/dev/null | cat -v"#)
        defer { host.pane.close() }
        let pane = try #require(host.pane.start())
        try #require(await host.until { host.pane.text(visibleOnly: false).contains("READY") })
        pane.write([0x78])
        #expect(host.pane.perform(action: "toggle_readonly"))
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("^[[0n") })
    }

    @Test func mouseReportingIsToggled() throws {
        let (host, pane) = try quiet()
        defer { host.pane.close() }
        #expect(host.pane.perform(action: "toggle_mouse_reporting"))
        #expect(!pane.inputSettings.reportsMouse)
        #expect(host.pane.perform(action: "toggle_mouse_reporting"))
        #expect(pane.inputSettings.reportsMouse)
    }

    // MARK: Search

    @Test func theSearchActionsAnswerWhetherASearchRuns() async throws {
        let (host, _) = try quiet("cat cat")
        defer { host.pane.close() }
        for action in ["search:", "navigate_search:next", "navigate_search:previous", "end_search"] {
            #expect(!host.pane.perform(action: action), "\(action)")
        }
        #expect(host.pane.perform(action: "search:cat"))
        #expect(await host.until { host.recorder.events.contains(.searchTotal(2)) })
        #expect(host.pane.perform(action: "navigate_search:next"))
        #expect(await host.until { host.recorder.events.contains(.searchSelected(0)) })
        #expect(host.pane.perform(action: "navigate_search:previous"))
        #expect(await host.until { host.recorder.events.contains(.searchSelected(1)) })
        #expect(host.pane.perform(action: "end_search"))
        #expect(!host.pane.perform(action: "end_search"))
    }

    @Test func aSearchStartsEmptyOrWithTheSelection() throws {
        let (host, pane) = try quiet("one two")
        defer { host.pane.close() }
        #expect(!host.pane.perform(action: "search_selection"))
        #expect(host.pane.perform(action: "start_search"))
        try select(pane, (4, 0), (6, 0))
        #expect(host.pane.perform(action: "search_selection"))
        #expect(host.recorder.events.filter { if case .searchStarted = $0 { true } else { false } }
            == [.searchStarted(needle: ""), .searchStarted(needle: "two")])
        #expect(!host.pane.perform(action: "end_search"))
        #expect(host.recorder.events.last == .searchEnded)
    }
}
