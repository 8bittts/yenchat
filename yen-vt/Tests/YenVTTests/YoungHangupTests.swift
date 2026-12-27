import Dispatch
import Foundation
import Testing
@testable import YenVT

struct YoungHangupTests {
    // src/termio/Exec.zig killCommand repeats SIGHUP every 10 ms until the child
    // is gone, so a child that misses the first one still ends by a hangup.
    @Test func aChildClosedRightAfterLaunchEndsByHangup() throws {
        var endings: [ProcessExit?] = []
        for index in 0..<40 {
            let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 30"))
            usleep(UInt32(index % 8) * 3_000)
            endings.append(pane.close())
        }
        // 126 is a launch that was canceled before the program started.
        #expect(endings.allSatisfy { $0?.signal == SIGHUP || $0?.code == 126 }, "\(endings)")
        #expect(endings.contains { $0?.signal == SIGHUP })
    }
}
