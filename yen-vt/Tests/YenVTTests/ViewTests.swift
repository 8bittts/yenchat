// The view forwards AppKit events to the pane. The events are NSEvent
// values handed straight to the view: nothing is posted to the system, and
// the view is never put in a window or on a screen.
import AppKit
import Testing
@testable import YenVT

@MainActor
@Suite("PaneView without a window")
struct ViewTests {
    @Test func keyDownReachesThePty() throws {
        let pane = try readyHexPane("")
        defer { pane.close() }
        let view = PaneView(pane: pane)
        var failures: [Error] = []
        view.onError = { failures.append($0) }
        let event = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
                                                  windowNumber: 0, context: nil, characters: "y",
                                                  charactersIgnoringModifiers: "y", isARepeat: false, keyCode: 0x10))
        view.keyDown(with: event)
        #expect(failures.isEmpty)
        #expect(waitUntil { (try? pane.hexScreen()) == hex("y") })
    }

    @Test func refreshDrawsIntoTheLayer() throws {
        let pane = try Fixture.pane(Fixture.command("print shown; sleep 5"), cols: 20, rows: 4)
        defer { pane.close() }
        waitUntil { (try? pane.screenText().contains("shown")) ?? false }
        let view = PaneView(pane: pane)
        let frame = try view.refresh()
        #expect(frame.text[0] == "shown")
        #expect(view.layer?.contents != nil)
    }

    @Test func frameSizeResizesTheGrid() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 4)
        defer { pane.close() }
        let view = PaneView(pane: pane)
        let g = pane.geometry
        view.setFrameSize(NSSize(width: Int(g.cellWidth) * 30, height: Int(g.cellHeight) * 6))
        #expect(pane.geometry.cols == 30)
        #expect(pane.geometry.rows == 6)
    }
}
