import Foundation
import Testing
@testable import YenVT

/// The inspector's rows as the view shows them, read from a pane that runs.
/// Labels: src/inspector/widgets/terminal.zig, screen.zig, pagelist.zig.
@MainActor
struct InspectorRowsTests {
    private func value(_ label: String, in sections: [InspectorSection], under title: String? = nil) -> String? {
        sections.filter { title == nil || $0.title == title }.flatMap(\.rows).first { $0.label == label }?.value
    }

    @Test func theTerminalPanelShowsTheGridTheMouseTheColorsAndTheModes() async throws {
        let (host, _) = try HostFixture.quiet("\u{1b}[2;5r\u{1b}[?1002;1006h\u{1b}]11;#102030\u{7}\u{1b}[?2004h")
        defer { host.pane.close() }
        let shown = try #require(await host.pane.inspectTerminal())
        let rows = shown.terminalSections
        #expect(value("Grid", in: rows) == "\(shown.columns)c × \(shown.rows)r")
        #expect(shown.columns > 0 && shown.rows > 5)
        #expect(value("Scroll Region", in: rows) == "T: 1  B: 4  L: 0  R: \(shown.columns - 1)")
        #expect(value("Event Mode", in: rows) == "button")
        #expect(value("Format", in: rows) == "sgr")
        let background = try #require(rows.first { $0.title == "Color" }?.rows.first { $0.label == "Background" })
        #expect(background.value.hasPrefix("#102030") && background.color == RGB(16, 32, 48))
        #expect(rows.first { $0.title == "Modes" }?.rows.first { $0.label == "?2004" }?.value == "bracketed_paste, on")
    }

    @Test func theScreenPanelShowsTheCursorAndItsStyle() async throws {
        let (host, _) = try HostFixture.quiet("ab\u{1b}[1;4;38;5;2mc")
        defer { host.pane.close() }
        let rows = try #require(await host.pane.inspectTerminal()).screenSections
        #expect(value("Position (x, y)", in: rows) == "(3, 0)")
        #expect(value("Foreground", in: rows, under: "Cursor") == "palette 2")
        #expect(value("Attributes", in: rows, under: "Cursor") == "bold")
        #expect(value("Underline", in: rows, under: "Cursor") == "single")
        #expect(value("Pending Wrap", in: rows) == "no")
    }

    @Test func theCellPanelShowsTheCellThatWasAskedFor() async throws {
        let (host, _) = try HostFixture.quiet("a\u{1b}[3me\u{301}")
        defer { host.pane.close() }
        let rows = try #require(await host.pane.inspectCell(.active, x: 1, y: 0)).sections
        #expect(value("Codepoint", in: rows) == "U+0065 e")
        #expect(value("Extra Codepoints", in: rows) == "U+0301")
        #expect(value("Attributes", in: rows) == "italic")
        #expect(value("Width Property", in: rows) == "narrow")
        #expect(await host.pane.inspectCell(.active, x: 0, y: 100_000) == nil)
    }

    @Test func thePagesPanelShowsTheRowsAndTheMemory() async throws {
        let (host, _) = try HostFixture.quiet("a")
        defer { host.pane.close() }
        let pages = try #require(await host.pane.inspectPages()), rows = pages.sections
        #expect(value("Active Grid", in: rows) == "\(pages.columns)c × \(pages.rows)r")
        #expect(value("Total Rows", in: rows) == "\(pages.totalRows)")
        #expect(value("active", in: rows, under: "Regions") == "\(pages.rows) rows")
        #expect(value("Resident Size", in: rows)?.hasSuffix("(\(pages.memory.resident / 1024) KiB)") == true)
    }

    @Test func aPaneThatDidNotStartOrIsClosedHasNoData() async throws {
        let waiting = try HostFixture("sleep 60")
        #expect(await waiting.pane.inspectTerminal() == nil)
        let (host, _) = try HostFixture.quiet("a")
        host.pane.close()
        #expect(await host.until(.seconds(20)) { host.closed == [true] })
        #expect(await host.pane.inspectTerminal() == nil)
        #expect(await host.pane.inspectPages() == nil)
    }
}
