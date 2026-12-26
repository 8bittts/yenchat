import Darwin
import GhosttyVt
import Testing
@testable import YenVT

struct FrameGeometryTests {
    @Test func snapshotUsesMetricsOfCapturedCells() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 30"), cols: 40, rows: 8)
        defer { pane.close() }
        let old = pane.geometry
        var next = old
        next.cols = 50
        next.cellWidth += 3
        next.cellHeight += 5
        try pane.resize(cols: next.cols, cellWidth: next.cellWidth, cellHeight: next.cellHeight)
        pane.writeOutput("\u{1b}[1;45HX")
        let frame = try pane.capture()
        #expect(frame.cols == 50)
        #expect(frame.text.first?.hasSuffix("X") == true)
        #expect(frame.cellWidth == Int(next.cellWidth))
        #expect(frame.cellHeight == Int(next.cellHeight))
    }

    @Test func frozenCellsKeepTheirOriginalMetrics() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 30"), cols: 40, rows: 8, holdTimeout: 60)
        defer { pane.close() }
        try pane.resize(cellWidth: 13, cellHeight: 25)
        let old = pane.geometry
        pane.writeOutput("before")
        // Drive the callback separately so resize cannot end the hold via mode 2026.
        pane.core.perform { pane.renderer.holdChanged(true, terminal: $0) }
        pane.writeOutput("-after")
        var next = old
        next.cellWidth += 3
        next.cellHeight += 5
        try pane.resize(cols: next.cols, cellWidth: next.cellWidth, cellHeight: next.cellHeight)
        let frozen = try pane.capture()
        #expect(frozen.held)
        #expect(frozen.geometryRevision == old.revision)
        #expect(frozen.text.first == "before")
        #expect(frozen.cellWidth == Int(old.cellWidth))
        #expect(frozen.cellHeight == Int(old.cellHeight))
        pane.core.perform { pane.renderer.holdChanged(false, terminal: $0) }
        let live = try pane.capture()
        #expect(!live.held)
        #expect(live.geometryRevision > frozen.geometryRevision)
        #expect(live.text.first == "before-after")
        #expect(live.cellWidth == Int(next.cellWidth))
        #expect(live.cellHeight == Int(next.cellHeight))
    }

    @Test func physicalPixelsReachChildAndSurviveRejectedChanges() throws {
        var switches = PaneTestSwitches()
        switches.resizeError = { $0.cellWidth == 20 ? EIO : nil }
        switches.resizeTerminal = { core, request in
            var size = request
            if size.cellWidth == 21 { size.cols = 0 }
            try core.resize(size)
        }
        let script = #"""
        stty raw -echo
        printf '\033]2;ready\007'
        while read -rk1 tag; do
            size=$(/usr/bin/perl -e '
                my $s = pack("S4",0,0,0,0);
                ioctl(STDIN,\#(TIOCGWINSZ),$s) or die;
                print join(",", unpack("S4",$s))
            ')
            printf '\033[16t\033[14t'
            IFS= read -r -d t cell
            IFS= read -r -d t area
            printf '\033]2;%s:%s:%s:%s\007' "$tag" "$size" "${cell[5,-1]}" "${area[5,-1]}"
        done
        """#
        let pane = try Fixture.pane(Fixture.command(script), cols: 40, rows: 8, holdTimeout: 60, switches: switches)
        defer { pane.close() }
        try #require(waitUntil { pane.title == "ready" })
        func check(_ tag: String, _ expected: String) throws {
            try pane.type(tag, enter: false)
            try #require(waitUntil { pane.title.hasPrefix(tag + ":") })
            #expect(pane.title == tag + ":" + expected)
        }

        pane.writeOutput("one\u{1b}[?2026h-two")
        let old = try pane.capture()
        try #require(old.held)
        try pane.resize(cellWidth: 19, cellHeight: 33)
        let committed = pane.geometry
        #expect(committed.revision > old.geometryRevision)
        let frame = try pane.capture()
        #expect(!frame.held)
        #expect(frame.text.first == "one-two")
        #expect(frame.geometryRevision == committed.revision)
        try check("a", "8,40,760,264:33;19:264;760")

        #expect(throws: VTError.host("TIOCSWINSZ failed: errno \(EIO)")) {
            try pane.resize(cellWidth: 20, cellHeight: 34)
        }
        #expect(pane.geometry == committed)
        try check("b", "8,40,760,264:33;19:264;760")
        #expect(throws: invalid) { try pane.resize(cellWidth: 21, cellHeight: 35) }
        #expect(pane.geometry == committed)
        #expect(try pane.capture().geometryRevision == committed.revision)
        try check("c", "8,40,760,264:33;19:264;760")
        try pane.resize(cols: 42, rows: 9)
        try check("d", "9,42,798,297:33;19:297;798")
    }

    private let invalid = VTError.result(call: "terminal_resize", code: GHOSTTY_INVALID_VALUE.rawValue)

    @Test func winsizeLimitsApplyBeforeIoctl() throws {
        var switches = PaneTestSwitches()
        switches.resizeError = {
            $0.cellWidth == 257 && $0.cellHeight == 257 && $0.cols == 255 && $0.rows == 255 ? nil : EIO
        }
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 30"), switches: switches)
        defer { pane.close() }
        try pane.resize(cols: 255, rows: 255, cellWidth: 257, cellHeight: 257)
        let limit = pane.geometry
        #expect(limit.widthPixels == 65535)
        #expect(limit.heightPixels == 65535)
        #expect(throws: invalid) { try pane.resize(cols: 256, rows: 255) }
        #expect(throws: invalid) { try pane.resize(cols: 255, rows: 256) }
        #expect(throws: invalid) { try pane.resize(cellWidth: 0, cellHeight: 1) }
        #expect(throws: invalid) { try pane.resize(cellWidth: 1, cellHeight: 0) }
        #expect(throws: invalid) { try pane.resize(cellWidth: .max, cellHeight: 1) }
        #expect(throws: invalid) { try pane.resize(cellWidth: 1, cellHeight: .max) }
        #expect(pane.geometry == limit)
    }
}
