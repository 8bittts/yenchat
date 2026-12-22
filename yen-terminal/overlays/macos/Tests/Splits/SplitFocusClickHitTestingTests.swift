import AppKit
import Testing
@testable import YEN

@MainActor
struct SplitFocusClickHitTestingTests {
    @Test func aClickBelongsToThePaneUnderItAndNotToAViewThatCoversIt() {
        let content = NSView(frame: CGRect(x: 0, y: 0, width: 800, height: 600))
        let left = NSView(frame: CGRect(x: 0, y: 0, width: 400, height: 600))
        let right = NSView(frame: CGRect(x: 400, y: 0, width: 400, height: 600))
        let insideRight = NSView(frame: CGRect(x: 40, y: 30, width: 80, height: 60))
        let coversRight = NSView(frame: CGRect(x: 600, y: 400, width: 100, height: 100))
        right.addSubview(insideRight)
        for view in [left, right, coversRight] { content.addSubview(view) }

        let clicks: [(name: String, point: NSPoint, owner: NSView?)] = [
            ("left pane", NSPoint(x: 100, y: 240), left),
            ("right pane", NSPoint(x: 650, y: 240), right),
            ("view inside the right pane", NSPoint(x: 480, y: 60), right),
            ("view over the right pane", NSPoint(x: 650, y: 450), nil),
        ]
        for click in clicks {
            for pane in [left, right] {
                #expect(
                    SplitFocusClickHitTesting.surfaceOwnsContentViewHit(
                        surfaceView: pane, contentView: content, locationInContentView: click.point
                    ) == (pane === click.owner),
                    "\(click.name)"
                )
            }
        }
    }
}
