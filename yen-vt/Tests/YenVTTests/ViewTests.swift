import AppKit
import Testing
@testable import YenVT

@MainActor
struct ViewTests {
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
