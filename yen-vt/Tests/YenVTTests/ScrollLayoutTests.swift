import Testing
@testable import YenVT

@Suite("VT row layout during scrolling")
struct ScrollLayoutTests {
    @Test func scrollingShapesOnlyTheNewLine() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 40, rows: 8)
        defer { pane.close() }
        pane.writeOutput("\u{1b}[?25l" + (0..<8).map { "line \($0) W金a\u{301}" }.joined(separator: "\r\n"))
        let page = try GlyphPage(font: .systemMonospaced, scale: 2, side: 256)
        var last = try GlyphLayout(pane.capture(), page: page, previous: nil)
        #expect(last.shapedRows == 8)
        for index in 8..<20 {
            pane.writeOutput("\r\nline \(index) W金a\u{301}")
            let frame = try pane.capture()
            let next = try GlyphLayout(frame, page: page, previous: last)
            let full = try GlyphLayout(frame, page: page, previous: nil)
            #expect(next.shapedRows == 1)
            #expect(full.shapedRows == 8)
            let actual = next.batches()
            let expected = full.batches()
            try #require(actual.count == expected.count)
            let identical = zip(actual, expected).allSatisfy { a, b in
                a.rect == b.rect && a.origin == b.origin && a.color == b.color
            }
            #expect(identical)
            last = next
        }
    }

    @Test func fullRefreshDistinguishesExactTextStyleAndSelection() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 12, rows: 4)
        defer { pane.close() }
        let page = try GlyphPage(font: .systemMonospaced, scale: 1, side: 256)
        var frame = try pane.capture()
        try #require(frame.dirty == "full")
        var prior = try GlyphLayout(frame, page: page, previous: nil)
        frame.lines[2].cells[0].text = "é"
        prior = try GlyphLayout(frame, page: page, previous: prior)
        #expect(prior.shapedRows == 1)
        frame.lines[2].cells[0].text = "e\u{301}"
        prior = try GlyphLayout(frame, page: page, previous: prior)
        #expect(prior.shapedRows == 1)
        frame.lines[2].selection = 0...2
        prior = try GlyphLayout(frame, page: page, previous: prior)
        #expect(prior.shapedRows == 1)
        frame.lines[2].cells[1].foreground = RGB(0, 128, 64)
        prior = try GlyphLayout(frame, page: page, previous: prior)
        #expect(prior.shapedRows == 1)
        let idle = try GlyphLayout(frame, page: page, previous: prior)
        #expect(idle.shapedRows == 0)
    }
}
