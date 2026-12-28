import Synchronization
import AppKit
import Testing
@testable import YenVT

@MainActor
func physicalTestView(_ pane: Pane, scale: Int = 2) throws -> PaneView {
    let size = CGSize(width: 104.25, height: 69.75)
    let data = try Fixture.font()
    return try PaneView(pane: pane, physicalData: data, points: 16, scale: scale, size: size,
                        insets: NSEdgeInsets(top: 3, left: 2, bottom: 3, right: 2))
}

@MainActor
struct PhysicalPaneViewTests {
    @Test func detachedResizeReplacesDeferredLayoutAfterHold() throws {
        for scale in [1, 2] {
            let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), holdTimeout: 60)
            defer { pane.close(grace: 0) }
            let view = try physicalTestView(pane, scale: 1)
            let before = try #require(view.projection)
            pane.writeOutput("\u{1b}[?2026hhold")
            view.setFrameSize(CGSize(width: 410, height: 190))
            try view.fitPhysical(scale: scale)
            #expect(view.projection == before && !view.resizePhysical(columns: 38, rows: 8))
            pane.writeOutput("\u{1b}[?2026l")
            try #require(!pane.renderHoldActive)
            #expect(view.resizePhysical(columns: 38, rows: 8))
            let next = try #require(view.projection)
            #expect(next.scale == scale && next.grid == pane.geometry)
            #expect(next.grid.revision == before.grid.revision + 1)
            #expect(next.grid.cols == 38 && next.grid.rows == 8)
            #expect(view.frame.size == CGSize(width: scale == 1 ? 384 : 365, height: 174))
        }
    }

    @Test func physicalResizeRoundTripsFractionalInsets() throws {
        let data = try Fixture.font()
        let insets = NSEdgeInsets(top: 3.25, left: 6.4, bottom: 3.25, right: 6.4)
        let size = CGSize(width: 22, height: 27)
        let layout = try PhysicalPaneLayout(data: data, points: 16, scale: 1, size: size, insets: insets)
        #expect(layout?.geometry.grid == Geometry(cols: 1, rows: 1, cellWidth: 10, cellHeight: 21))
        let smaller = CGSize(width: size.width.nextDown, height: size.height)
        #expect(try PhysicalPaneLayout(data: data, points: 16, scale: 1, size: smaller, insets: insets) == nil)
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try PaneView(pane: pane, physicalData: data, points: 16, scale: 1,
                                size: CGSize(width: 104, height: 70), insets: insets)
        #expect(view.resizePhysical(columns: 1, rows: 1))
        #expect(view.frame.size == size && view.projection?.grid == pane.geometry)
        #expect(pane.geometry.cols == 1 && pane.geometry.rows == 1)
    }

    @Test func physicalResizeUsesPointsAndCommitsOnce() async throws {
        for (scale, width): (Int, CGFloat) in [(1, 404), (2, 384)] {
            let pane = try Fixture.pane(resizeProbe(), holdTimeout: 60)
            defer { pane.close() }
            try #require(try await waitForResizeTitle { pane.title == "ready" })
            let view = try physicalTestView(pane, scale: scale)
            try await checkChild(pane, "a", scale == 1 ? "3,10,100,63:21;10:63;100" : "3,10,190,126:42;19:126;190")
            let before = try #require(view.projection)
            let frame = view.frame
            pane.writeOutput("\u{1b}[?2026hhold")
            try #require(pane.renderHoldActive)
            #expect(!view.resizePhysical(columns: 40, rows: 8))
            #expect(view.frame == frame && view.projection == before && pane.geometry == before.grid)
            pane.writeOutput("\u{1b}[?2026l")
            #expect(view.resizePhysical(columns: 40, rows: 8))
            #expect(view.frame.size == CGSize(width: width, height: 174))
            let after = try #require(view.projection)
            #expect(after.grid == pane.geometry)
            #expect(after.grid.cols == 40 && after.grid.rows == 8)
            #expect(after.grid.revision == before.grid.revision + 1)
            try await checkChild(pane, "b", scale == 1 ? "8,40,400,168:21;10:168;400" : "8,40,760,336:42;19:336;760")
            #expect(view.resizePhysical(columns: 40, rows: 8))
            #expect(view.projection == after)
        }
    }

    @Test func childSeesResizeQueuedDuringItsReply() async throws {
        let launch = Fixture.command(#"""
        stty raw -echo
        printf '\033]2;ready\007'
        read -rk2 keys || exit 1
        [[ "$keys" == aa ]] || exit 1
        printf '\033]2;a:%s\007' "$(stty size)"
        """#)
        let pane = try Fixture.pane(launch)
        defer { pane.close() }
        try #require(try await waitForResizeTitle { pane.title == "ready" })
        let view = try physicalTestView(pane, scale: 1)
        let resize = Task { @MainActor in
            try Task.checkCancellation()
            try #require(view.resizePhysical(columns: 40, rows: 8))
            try pane.type("a", enter: false)
        }
        defer { resize.cancel() }
        try await checkChild(pane, "a", "8 40")
        try await resize.value
    }

    @Test func physicalResizeFailureKeepsViewAndGrid() throws {
        var switches = PaneTestSwitches()
        switches.resizeError = { $0.cols == 40 ? EIO : nil }
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), switches: switches)
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane)
        let before = try #require(view.projection)
        let frame = view.frame
        for (columns, rows): (UInt16, UInt16) in [(0, 8), (40, 8), (.max, 8), (40, .max)] {
            #expect(!view.resizePhysical(columns: columns, rows: rows))
            #expect(view.frame == frame && view.projection == before && pane.geometry == before.grid)
        }
    }

    @Test func scaleAndSubcellBounds() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane)
        let g = pane.geometry
        #expect(g.cols == 10 && g.rows == 3)
        #expect(g.cellWidth == 19 && g.cellHeight == 42)
        view.setFrameSize(CGSize(width: 13, height: 27))
        #expect(pane.geometry == g)
        #expect(view.projection == nil)
        view.setFrameSize(CGSize(width: 13.5, height: 27))
        #expect(view.projection?.grid == pane.geometry)
        #expect(pane.geometry.cols == 1 && pane.geometry.rows == 1)
    }

    @Test func scaleChangeKeepsTheGridAndItsPlace() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane, scale: 1)
        let single = try #require(view.projection)
        #expect(single.grid == pane.geometry)
        #expect(single.drawableSize == CGSize(width: 100, height: 63))
        try view.fitPhysical(scale: 2)
        let double = try #require(view.projection)
        #expect(double.grid == pane.geometry)
        #expect(double.drawableSize == CGSize(width: 190, height: 126))
        #expect(double.layerFrame == CGRect(x: 2, y: 3, width: 95, height: 63))
    }

    @Test func failedScaleChangeKeepsProjection() throws {
        var switches = PaneTestSwitches()
        switches.resizeError = { $0.cellWidth == 19 ? EIO : nil }
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), switches: switches)
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane, scale: 1)
        let before = try #require(view.projection)
        #expect(throws: VTError.host("TIOCSWINSZ failed: errno \(EIO)")) { try view.fitPhysical(scale: 2) }
        #expect(view.projection == before)
        #expect(pane.geometry == before.grid)
        #expect(view.physical?.font.displayScale == 1)
    }

    @Test func liveCompletionRetriesDeferredOriginWithoutGridChange() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), holdTimeout: 60)
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane)
        let old = try #require(view.projection)
        pane.writeOutput("\u{1b}[?2026hword")
        view.setBoundsOrigin(CGPoint(x: 1.5, y: 4))
        #expect(view.projection == old)
        #expect(pane.renderHoldActive)
        pane.writeOutput("\u{1b}[?2026l")
        view.completed(success: true)
        #expect(view.projection?.layerFrame.origin == CGPoint(x: 3.5, y: 7))
        #expect(pane.geometry == old.grid)
    }

    @Test func heldScaleChangeSurvivesAFailedDraw() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), holdTimeout: 60)
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane, scale: 1)
        let original = try #require(view.projection)
        pane.writeOutput("\u{1b}[?2026hdef")
        try view.fitPhysical(scale: 2)
        #expect(view.projection == original)
        #expect(pane.renderHoldActive)
        pane.writeOutput("\u{1b}[?2026l")
        view.completed(success: false)
        #expect(view.projection?.scale == 2)
        try view.fitPhysical(scale: 1)
        let current = try #require(view.projection)
        #expect(current.grid.revision > original.grid.revision)
    }
}

extension PhysicalPaneViewTests {
    @Test func invalidInsetsCannotCreatePermanentlyUnfittedView() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let before = pane.geometry
        let data = try Fixture.font()
        for right in [CGFloat.nan, CGFloat.infinity] {
            #expect(throws: VTError.self) {
                _ = try PaneView(pane: pane, physicalData: data, points: 16, scale: 2,
                                 size: CGSize(width: 104, height: 70),
                                 insets: NSEdgeInsets(top: 0, left: 0, bottom: 0, right: right))
            }
            #expect(pane.geometry == before)
        }
    }

    private func waitForResizeTitle(_ condition: () -> Bool) async throws -> Bool {
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            if condition() { return true }
            try await Task.sleep(for: .milliseconds(20))
        }
        return condition()
    }

    private func checkChild(_ pane: Pane, _ tag: String, _ expected: String) async throws {
        try pane.type(tag, enter: false)
        try #require(try await waitForResizeTitle { pane.title.hasPrefix(tag + ":") })
        let reply = pane.title
        #expect(reply == tag + ":" + expected, "Child replied \(reply)")
    }

    private func resizeProbe() -> LaunchSpec {
        Fixture.command(#"""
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
        """#)
    }

    @Test func deferredFitSurvivesTransientResizeFailure() async throws {
        let fail = Mutex(true)
        var switches = PaneTestSwitches()
        switches.resizeError = { g in
            guard g.cellWidth == 19 else { return nil }
            return fail.withLock { pending in
                defer { pending = false }
                return pending ? EIO : nil
            }
        }
        let pane = try Fixture.pane(resizeProbe(), holdTimeout: 60, switches: switches)
        defer { pane.close() }
        try #require(try await waitForResizeTitle { pane.title == "ready" })
        let view = try physicalTestView(pane, scale: 1)
        let old = try #require(view.projection)
        var errors = [VTError]()
        view.onError = { if let error = $0 as? VTError { errors.append(error) } }
        func check(_ tag: String, _ expected: String, fitted: Bool = true) async throws {
            try await checkChild(pane, tag, expected)
            if fitted { #expect(view.projection?.grid == pane.geometry) }
        }

        pane.writeOutput("\u{1b}[?2026h")
        try view.fitPhysical(scale: 2)
        view.setFrameSize(CGSize(width: 109, height: 70))
        view.setBoundsOrigin(CGPoint(x: 1.5, y: 4))
        #expect(view.projection == old)
        try #require(pane.renderHoldActive)
        pane.writeOutput("\u{1b}[?2026l")
        view.completed(success: true)
        #expect(errors == [.host("TIOCSWINSZ failed: errno \(EIO)")])
        #expect(view.projection == old)
        try await check("a", "3,10,100,63:21;10:63;100")

        pane.writeOutput("next")
        view.completed(success: true)
        try await check("b", "3,11,209,126:42;19:126;209")
        #expect(view.projection?.scale == 2)
        #expect(view.projection?.layerFrame.origin == CGPoint(x: 3.5, y: 7))
        view.setFrameSize(CGSize(width: 13, height: 27))
        #expect(view.projection == nil)
        try await check("c", "3,11,209,126:42;19:126;209", fitted: false)
        view.setFrameSize(CGSize(width: 13.5, height: 27))
        try await check("d", "1,1,19,42:42;19:42;19")
        #expect(errors.count == 1)
    }
}

extension PhysicalPaneViewTests {
    @Test func translatedOriginKeepsOddPixelGridAligned() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let data = try Fixture.font()
        let view = try PaneView(pane: pane, physicalData: data, points: 11, scale: 2,
                                size: CGSize(width: 74.25, height: 46.5),
                                insets: NSEdgeInsets(top: 0.75, left: 1.25, bottom: 2.25, right: 1.5))
        let parent = NSView(frame: CGRect(x: 0, y: 0, width: 300, height: 250))
        parent.addSubview(view)
        let grid = pane.geometry
        view.setFrameOrigin(CGPoint(x: 10.5, y: 20.5))
        view.translateOrigin(to: CGPoint(x: -3.75, y: 6.25))
        let fit = try #require(view.projection)
        #expect(pane.geometry == grid && fit.grid == grid)
        #expect(fit.drawableSize == CGSize(width: 143, height: 87))
        #expect(view.convert(fit.layerFrame, to: parent) == CGRect(x: 11.5, y: 23, width: 71.5, height: 43.5))
    }
}

extension PhysicalPaneViewTests {
    @Test func aFailedResizeIsReportedOnceAndTheViewIsReleased() throws {
        var switches = PaneTestSwitches()
        switches.resizeError = { $0.cols == 40 ? EIO : nil }
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 15"), switches: switches)
        defer { pane.close() }
        weak var released: PaneView?
        var failures = 0
        try autoreleasepool {
            let view = try physicalTestView(pane)
            released = view
            view.onError = { _ in failures += 1 }
            #expect(!view.resizePhysical(columns: 40, rows: 8))
            #expect(failures == 1)
            #expect(view.resizePhysical(columns: 41, rows: 8))
            #expect(failures == 1)
        }
        #expect(released == nil)
    }
}
