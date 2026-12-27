// A click that moves the shell's cursor. The cases and counts come from the pinned engine: Surface.zig
// maybePromptClick, terminal/Screen.zig "promptClickMove" tests and terminal/osc/parsers/semantic_prompt.zig.
import CoreGraphics
import GhosttyVt
import Testing
@testable import YenVT

private let esc = "\u{1b}"
private let left = "^[[D", right = "^[[C"

@MainActor
struct PromptClickTests {
    /// Clicks at 0-based cells and answers what the program read.
    private func clicks(_ cells: [(Int, Int)], after output: [String], _ change: (inout InputSettings) -> Void = { _ in },
                        before: (HostFixture) throws -> Void = { _ in }) async throws -> String {
        let script = #"stty raw -echo; printf '\033[2J\033[HREADY'; IFS= read -r -d '!' keys; "#
            + #"printf '\033[?1000l\033[2J\033[H\033]133;C\007GOT'; printf '%s!' "$keys" | cat -v; sleep 60"#
        let host = try HostFixture(script, settings: HostFixture.settings { change(&$0.input) })
        defer { host.pane.close() }
        let pane = try #require(host.pane.start())
        try #require(await host.until { host.pane.text(visibleOnly: false).contains("READY") })
        pane.writeOutput("\r\(esc)[K")
        for part in output { pane.writeOutput(part) }
        try before(host)
        let grid = pane.geometry
        for (column, row) in cells {
            host.pane.movePointer(to: CGPoint(x: 2 + (Double(column) + 0.5) * Double(grid.cellWidth) / 2,
                                              y: 2 + (Double(row) + 0.5) * Double(grid.cellHeight) / 2), mods: 0)
            _ = host.pane.press(.left, down: true, mods: 0)
            _ = host.pane.press(.left, down: false, mods: 0)
        }
        pane.write([0x21])
        func got() -> String { host.pane.text(visibleOnly: false).filter { !$0.isNewline } }
        try #require(await host.until { got().contains("GOT") && got().hasSuffix("!") })
        return String(got().split(separator: "GOT", maxSplits: 1).last?.dropLast() ?? "")
    }

    /// "> " and then text the person typed.
    private func prompt(_ typed: String, _ options: String = ";cl=line") -> String {
        "\(esc)]133;A\(options)\u{7}> \(esc)]133;B\u{7}\(typed)"
    }

    /// Put the cursor on a 1-based column of the first row.
    private func at(_ column: Int) -> String { "\(esc)[1;\(column)H" }

    @Test func aClickInTheLineSendsArrows() async throws {
        #expect(try await clicks([(4, 0)], after: [prompt("hello") + at(3)]) == right + right)
        #expect(try await clicks([(4, 0)], after: [prompt("hello")]) == left + left + left)
        #expect(try await clicks([(2, 0)], after: [prompt("hello") + at(3)]) == "")
        #expect(try await clicks([(4, 0)], after: [prompt("hello") + at(3) + "\(esc)[?1h"]) == "^[OC^[OC")
    }

    @Test func aClickPastTheTextGoesToItsEnd() async throws {
        for cell in [(15, 0), (5, 1)] {
            #expect(try await clicks([cell], after: [prompt("hello") + at(3)]) == String(repeating: right, count: 5))
            #expect(try await clicks([cell], after: [prompt("hello")]) == "")
            #expect(try await clicks([cell], after: [prompt("hello") + at(7)]) == right)
        }
    }

    @Test func aWideCharacterTakesOneArrow() async throws {
        let line = prompt("a\u{6F22}b")
        #expect(try await clicks([(5, 0)], after: [line + at(3)]) == right + right)
        #expect(try await clicks([(3, 0)], after: [line + at(3)]) == right)
        #expect(try await clicks([(4, 0)], after: [line + at(3)]) == right)
        #expect(try await clicks([(2, 0)], after: [line]) == left + left + left)
    }

    @Test func onlyTypedCellsCount() async throws {
        let line = prompt("h") + "\(esc)]133;C\u{7}X\(esc)]133;B\u{7}llo"
        #expect(try await clicks([(5, 0)], after: [line + at(3)]) == right + right)
        #expect(try await clicks([(2, 0)], after: [line + at(6)]) == left + left)
    }

    @Test func aWrappedLineIsOneLine() async throws {
        let columns = 49
        let line = prompt(String(repeating: "a", count: columns - 2) + "bc")
        #expect(try await clicks([(columns - 1, 0)], after: [line]) == left + left + left)
        #expect(try await clicks([(1, 1)], after: [line + "\(esc)[1;\(columns)H"]) == right + right)
        // A wide character that does not fit leaves a cell that stands for it.
        let wide = prompt(String(repeating: "a", count: columns - 3) + "\u{6F22}d")
        #expect(try await clicks([(columns - 2, 0)], after: [wide]) == left + left + left)
        #expect(try await clicks([(columns - 1, 0)], after: [wide + "\(esc)[1;\(columns - 1)H"]) == right)
    }

    @Test func aShellThatAsksForClicksGetsTheCell() async throws {
        let above = "output\r\n"
        #expect(try await clicks([(4, 1)], after: [above + prompt("hello", ";click_events=1")]) == "^[[<0;5;2M")
        #expect(try await clicks([(4, 1)], after: [above + prompt("hello", ";cl=line;click_events=2")]) == "^[[<0;5;1M")
        #expect(try await clicks([(9, 2)], after: [above + prompt("hello", ";click_events=2")]) == "^[[<0;10;2M")
        #expect(try await clicks([(4, 0)], after: [above + prompt("hello", ";click_events=1")]) == "")
    }

    @Test func theLastPromptThatNamesAWayCounts() async throws {
        #expect(try await clicks([(2, 0)], after: [prompt("ab", "")]) == "")
        #expect(try await clicks([(2, 0)], after: [prompt("ab", ";cl=other")]) == "")
        #expect(try await clicks([(2, 0)], after: [prompt("ab", ";click_events=0;cl=m")]) == left + left)
        #expect(try await clicks([(2, 1)], after: [prompt("x") + "\r\n", prompt("ab", "")]) == left + left)
        #expect(try await clicks([(2, 1)], after: [prompt("x", ";click_events=1") + "\r\n" + prompt("ab")]) == left + left)
    }

    @Test func aPromptMarkCanArriveInPieces() async throws {
        let pieces = ["\(esc)", "]133;A;c", "l=li", "ne\u{7}> \(esc)]133;B\u{7}hello"]
        #expect(try await clicks([(4, 0)], after: pieces) == left + left + left)
    }

    @Test func otherClicksSendNothing() async throws {
        let line = prompt("hello") + at(3)
        #expect(try await clicks([(4, 0)], after: [line]) { $0.movesCursorOnClick = false } == "")
        #expect(try await clicks([(4, 0)], after: [prompt("hello") + "\r\n\(esc)]133;C\u{7}out"]) == "")
        #expect(try await clicks([(4, 0)], after: [line + "\(esc)[?1049h"]) == "")
        // A drag selects.
        #expect(try await clicks([], after: [line], before: { host in
            let cell = { (column: Double) in CGPoint(x: 2 + column * 8, y: 10) }
            host.pane.movePointer(to: cell(3.5), mods: 0)
            _ = host.pane.press(.left, down: true, mods: 0)
            host.pane.movePointer(to: cell(6.5), mods: 0)
            _ = host.pane.press(.left, down: false, mods: 0)
        }) == "")
        // The program reads the mouse: it gets the press and its release, and no arrows.
        #expect(try await clicks([(4, 0)], after: [line + "\(esc)[?1000h\(esc)[?1006h"]) == "^[[<0;5;1M^[[<0;5;1m")
    }
}
