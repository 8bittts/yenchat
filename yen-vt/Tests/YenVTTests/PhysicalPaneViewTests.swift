import Synchronization
import AppKit
import Testing
@testable import YenVT

@MainActor
func physicalTestView(_ pane: Pane, scale: Int = 2) throws -> PaneView {
    let size = CGSize(width: 104.25, height: 69.75)
    let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
    let data = try Data(contentsOf: URL(fileURLWithPath: root).appendingPathComponent("JetBrainsMono-Regular.ttf"))
    return try PaneView(pane: pane, physicalData: data, points: 16, scale: scale, size: size,
                        insets: NSEdgeInsets(top: 3, left: 2, bottom: 3, right: 2))
}

@MainActor
struct PhysicalPaneViewTests {
    private func event(_ view: PaneView, _ type: NSEvent.EventType, x: CGFloat, y: CGFloat) throws -> NSEvent {
        let point = view.convert(CGPoint(x: x, y: y), to: nil)
        return try #require(NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: 1,
                                               windowNumber: 0, context: nil, eventNumber: 1, clickCount: 1, pressure: 1))
    }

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
        let path = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let data = try Data(contentsOf: URL(fileURLWithPath: path).appendingPathComponent("JetBrainsMono-Regular.ttf"))
        let insets = NSEdgeInsets(top: 3.25, left: 6.4, bottom: 3.25, right: 6.4)
        let size = CGSize(width: 22.8, height: 27.5)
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
        #expect(candidate(view) == .zero)
        view.setFrameSize(CGSize(width: 13.5, height: 27))
        #expect(view.projection?.grid == pane.geometry)
        #expect(pane.geometry.cols == 1 && pane.geometry.rows == 1)
    }

    @Test func selectionUsesFractionalCells() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane)
        pane.writeOutput("abcde")
        view.mouseDown(with: try event(view, .leftMouseDown, x: 2.5, y: 4))
        view.mouseDragged(with: try event(view, .leftMouseDragged, x: 16.25, y: 4))
        #expect(try pane.selectionText() == "a")
        view.mouseDragged(with: try event(view, .leftMouseDragged, x: 17, y: 4))
        #expect(try pane.selectionText() == "ab")
    }

    @Test func mouseUsesPhysicalPixels() throws {
        let pane = try readyHexPane("")
        defer { pane.close() }
        let view = try physicalTestView(pane)
        pane.writeOutput("\u{1b}[?1002h\u{1b}[?1016h")
        view.mouseDown(with: try event(view, .leftMouseDown, x: 12.5, y: 7.5))
        try #require(waitUntil { (try? pane.hexScreen().hasSuffix("4d")) == true })
        #expect(try pane.hexScreen() == hex("\u{1b}[<0;21;9M"))
    }

    private func candidate(_ view: PaneView) -> CGRect {
        let cell = view.firstRect(forCharacterRange: NSRange(location: 0, length: 1), actualRange: nil)
        let caret = view.firstRect(forCharacterRange: NSRange(location: 0, length: 0), actualRange: nil)
        #expect(caret == CGRect(x: cell.minX, y: cell.minY, width: 0, height: cell.height))
        return cell
    }

    @Test func caretTracksMarkedTextAtBackingScale() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane)
        let grid = try #require(view.projection)
        pane.writeOutput("\u{1b}[2;4H")
        view.completed(try pane.capture(), projection: grid, success: true)
        let none = NSRange(location: NSNotFound, length: 0)
        func check(_ index: Int, _ x: CGFloat) {
            var actual = none
            let wanted = NSRange(location: index, length: 0)
            let rect = view.firstRect(forCharacterRange: wanted, actualRange: &actual)
            #expect(rect == CGRect(x: x, y: 24, width: 0, height: 21))
            #expect(actual == wanted)
        }
        check(0, 30.5)
        view.setMarkedText("ka", selectedRange: NSRange(location: 1, length: 0), replacementRange: none)
        try #require(view.hasMarkedText())
        check(0, 30.5)
        check(1, 40)
        check(2, 49.5)
        view.unmarkText()
        check(0, 30.5)
        try pane.resize(cellWidth: 12, cellHeight: 22)
        #expect(view.firstRect(forCharacterRange: NSRange(location: 0, length: 0), actualRange: nil) == .zero)
    }

    @Test func candidateRangeUsesDrawnCellsAndUTF16Boundaries() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane)
        let grid = try #require(view.projection)
        pane.writeOutput("\u{1b}[2;4H")
        view.completed(try pane.capture(), projection: grid, success: true)
        let none = NSRange(location: NSNotFound, length: 0)
        view.setMarkedText("e\u{301}日\u{1F600}x", selectedRange: NSRange(location: 5, length: 0), replacementRange: none)
        try #require(view.markedRange() == NSRange(location: 0, length: 6))
        func check(_ request: NSRange, _ start: Int, _ count: Int, x: CGFloat, width: CGFloat) {
            var actual = none
            let rect = view.firstRect(forCharacterRange: request, actualRange: &actual)
            #expect(rect == CGRect(x: x, y: 24, width: width, height: 21))
            #expect(actual == NSRange(location: start, length: count))
        }
        check(NSRange(location: 1, length: 0), 0, 0, x: 30.5, width: 0)
        check(NSRange(location: 1, length: 1), 0, 2, x: 30.5, width: 9.5)
        check(NSRange(location: 2, length: 2), 2, 3, x: 40, width: 38)
        check(NSRange(location: 4, length: 0), 3, 0, x: 59, width: 0)
        check(NSRange(location: 5, length: 0), 5, 0, x: 78, width: 0)
        check(NSRange(location: 5, length: Int.max), 5, 1, x: 78, width: 9.5)
    }

    @Test func candidateRangeStopsAtRightEdgeWithoutInventingText() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane)
        let grid = try #require(view.projection)
        try #require(grid.grid.cols == 10 && grid.layerFrame.maxX == 97)
        pane.writeOutput("\u{1b}[2;10H")
        view.completed(try pane.capture(), projection: grid, success: true)
        let none = NSRange(location: NSNotFound, length: 0)
        let first = NSRange(location: 0, length: 1)
        let afterFirst = NSRange(location: 1, length: 0)
        func check(_ requested: NSRange, _ reported: NSRange, x: CGFloat, width: CGFloat) {
            var actual = NSRange(location: 9, length: 1)
            let rect = view.firstRect(forCharacterRange: requested, actualRange: &actual)
            #expect(rect == CGRect(x: x, y: 24, width: width, height: 21))
            #expect(actual == reported)
        }
        for text in ["ka", "日"] {
            let count = text.utf16.count
            view.setMarkedText(text, selectedRange: afterFirst, replacementRange: none)
            check(NSRange(location: 0, length: count), first, x: 87.5, width: 9.5)
            check(NSRange(location: count, length: 0), afterFirst, x: 97, width: 0)
            check(none, none, x: 87.5, width: 0)
        }
        view.unmarkText()
        check(first, first, x: 87.5, width: 9.5)
        check(NSRange(location: NSNotFound, length: 1), none, x: 87.5, width: 0)
    }

    @Test func completedCursorFollowsCommittedScaleOnly() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane, scale: 1)
        let single = try #require(view.projection)
        #expect(single.grid == pane.geometry)
        #expect(single.drawableSize == CGSize(width: 100, height: 63))
        pane.writeOutput("\u{1b}[2;4H")
        let first = try pane.capture()
        view.completed(first, projection: single, success: true)
        #expect(candidate(view) == CGRect(x: 32, y: 24, width: 10, height: 21))
        try view.fitPhysical(scale: 2)
        let double = try #require(view.projection)
        #expect(double.grid == pane.geometry)
        #expect(double.drawableSize == CGSize(width: 190, height: 126))
        #expect(double.layerFrame == CGRect(x: 2, y: 3, width: 95, height: 63))
        #expect(view.lastCursor == nil)
        view.completed(first, projection: single, success: true)
        #expect(candidate(view) == CGRect(x: 2, y: 3, width: 9.5, height: 21))
        pane.writeOutput("\u{1b}[2;4H")
        let latest = try pane.capture()
        view.completed(latest, projection: double, success: true)
        view.completed(first, projection: single, success: true)
        #expect(candidate(view) == CGRect(x: 30.5, y: 24, width: 9.5, height: 21))
        try pane.resize(cellWidth: 12, cellHeight: 22)
        view.completed(latest, projection: double, success: true)
        #expect(candidate(view) == .zero)
        #expect(view.lastCursor == nil)
        view.mouseDown(with: try event(view, .leftMouseDown, x: 4, y: 5))
        #expect(try pane.gestureClickCount() == 0)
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
        let live = try pane.capture()
        view.completed(live, projection: old, success: true)
        #expect(view.projection?.layerFrame.origin == CGPoint(x: 3.5, y: 7))
        #expect(pane.geometry == old.grid)
        #expect(view.lastCursor == nil)
        view.completed(live, projection: view.projection, success: true)
        #expect(candidate(view).origin == CGPoint(x: 41.5, y: 7))
    }

    @Test func heldScaleChangeSurvivesFailedDrawAndRejectsEarlierRevision() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), holdTimeout: 60)
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane, scale: 1)
        let original = try #require(view.projection)
        pane.writeOutput("abc")
        let earlier = try pane.capture()
        pane.writeOutput("\u{1b}[?2026hdef")
        try view.fitPhysical(scale: 2)
        #expect(view.projection == original)
        #expect(pane.renderHoldActive)
        pane.writeOutput("\u{1b}[?2026l")
        view.completed(try pane.capture(), projection: original, success: false)
        #expect(view.projection?.scale == 2)
        #expect(view.lastCursor == nil)
        try view.fitPhysical(scale: 1)
        let current = try #require(view.projection)
        #expect(current.grid.revision > original.grid.revision)
        view.completed(try pane.capture(), projection: current, success: true)
        view.completed(earlier, projection: original, success: true)
        #expect(view.lastCursor?.x == 6)
    }
}

extension PhysicalPaneViewTests {
    @Test func invalidInsetsCannotCreatePermanentlyUnfittedView() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let before = pane.geometry
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let data = try Data(contentsOf: URL(fileURLWithPath: root).appendingPathComponent("JetBrainsMono-Regular.ttf"))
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
        view.completed(try pane.capture(), projection: old, success: true)
        #expect(errors == [.host("TIOCSWINSZ failed: errno \(EIO)")])
        #expect(view.projection == old)
        try await check("a", "3,10,100,63:21;10:63;100")

        pane.writeOutput("next")
        view.completed(try pane.capture(), projection: old, success: true)
        try await check("b", "3,11,209,126:42;19:126;209")
        #expect(view.projection?.scale == 2)
        #expect(candidate(view) == CGRect(x: 3.5, y: 7, width: 9.5, height: 21))
        view.setFrameSize(CGSize(width: 13, height: 27))
        #expect(view.projection == nil)
        #expect(candidate(view) == .zero)
        try await check("c", "3,11,209,126:42;19:126;209", fitted: false)
        view.setFrameSize(CGSize(width: 13.5, height: 27))
        try await check("d", "1,1,19,42:42;19:42;19")
        #expect(errors.count == 1)
    }
}

extension PhysicalPaneViewTests {
    @Test func translatedOriginKeepsOddPixelGridAligned() throws {
        let pane = try readyHexPane("")
        defer { pane.close() }
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let data = try Data(contentsOf: URL(fileURLWithPath: root).appendingPathComponent("JetBrainsMono-Regular.ttf"))
        let view = try PaneView(pane: pane, physicalData: data, points: 11, scale: 2,
                                size: CGSize(width: 74.25, height: 46.5),
                                insets: NSEdgeInsets(top: 0.75, left: 1.25, bottom: 2.25, right: 1.5))
        let parent = NSView(frame: CGRect(x: 0, y: 0, width: 300, height: 250))
        parent.addSubview(view)
        let grid = pane.geometry
        view.setFrameOrigin(CGPoint(x: 10.25, y: 20.75))
        view.translateOrigin(to: CGPoint(x: -3.75, y: 6.25))
        let fit = try #require(view.projection)
        #expect(pane.geometry == grid && fit.grid == grid)
        #expect(fit.drawableSize == CGSize(width: 143, height: 87))
        #expect(view.convert(fit.layerFrame, to: parent) == CGRect(x: 11.5, y: 23, width: 71.5, height: 43.5))

        pane.writeOutput("\u{1b}[2;4H")
        view.completed(try pane.capture(), projection: fit, success: true)
        #expect(view.convert(candidate(view), to: parent) == CGRect(x: 31, y: 37.5, width: 6.5, height: 14.5))

        pane.writeOutput("\u{1b}[H\u{1b}[?1002h\u{1b}[?1016h")
        let location = parent.convert(CGPoint(x: 31.5, y: 51.5), to: nil)
        let click = try #require(NSEvent.mouseEvent(with: .leftMouseDown, location: location, modifierFlags: [],
                                                    timestamp: 1, windowNumber: 0, context: nil, eventNumber: 1,
                                                    clickCount: 1, pressure: 1))
        view.mouseDown(with: click)
        try #require(waitUntil { (try? pane.hexScreen().hasSuffix("4d")) == true })
        #expect(try pane.hexScreen() == hex("\u{1b}[<0;40;30M"))
    }
}

extension PhysicalPaneViewTests {
    @Test func hostedFocusNeedsBothWindowAndFirstResponder() throws {
        let pane = try readyHexPane("")
        defer { pane.close() }
        let view = try physicalTestView(pane)
        try #require(view.resizePhysical(columns: 60, rows: 6))
        pane.writeOutput("\u{1b}[?1004h")
        view.manageFocus { Issue.record("Focus delivery failed") }
        #expect(!pane.isFocused)
        view.updateFocus(true)
        #expect(!pane.isFocused)
        #expect(view.becomeFirstResponder())
        view.updateFocus(true)
        #expect(pane.isFocused)
        view.updateFocus(false)
        #expect(view.resignFirstResponder())
        #expect(view.becomeFirstResponder())
        #expect(!pane.isFocused)
        view.updateFocus(true)
        #expect(view.resignFirstResponder())
        #expect(!pane.isFocused)
        try pane.type("!", enter: false)
        try #require(waitUntil { (try? pane.hexScreen().hasSuffix("21")) == true })
        #expect(try pane.hexScreen() == hex("\u{1b}[O\u{1b}[I\u{1b}[O\u{1b}[I\u{1b}[O!"))
    }

    @Test func activationPressCannotLeaveAnOrphanDragOrRelease() throws {
        let pane = try readyHexPane("")
        defer { pane.close() }
        let view = try physicalTestView(pane)
        try #require(view.resizePhysical(columns: 60, rows: 6))
        pane.writeOutput("\u{1b}[?1002h\u{1b}[?1016h")
        view.manageFocus { Issue.record("Mouse delivery failed") }
        let press = try event(view, .leftMouseDown, x: 12.5, y: 7.5)
        let drag = try event(view, .leftMouseDragged, x: 22, y: 7.5)
        let release = try event(view, .leftMouseUp, x: 22, y: 7.5)
        view.mouseDown(with: press)
        view.updateFocus(true)
        #expect(view.becomeFirstResponder())
        view.mouseDragged(with: drag)
        view.mouseUp(with: release)
        view.mouseDown(with: press)
        view.updateFocus(false)
        view.mouseUp(with: release)
        try pane.type("!", enter: false)
        try #require(waitUntil { (try? pane.hexScreen().hasSuffix("21")) == true })
        #expect(try pane.hexScreen() == hex("\u{1b}[<0;21;9M\u{1b}[<0;40;9m!"))
    }
}
