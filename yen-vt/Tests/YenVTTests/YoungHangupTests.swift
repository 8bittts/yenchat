import Dispatch
import Foundation
import Testing
@testable import YenVT

struct YoungHangupTests {
    // src/termio/Exec.zig killCommand repeats SIGHUP every 10 ms until the child
    // is gone, so a child that misses the first one still ends by a hangup.
    @Test func aChildClosedRightAfterLaunchEndsByHangup() throws {
        var signals: [Int32?] = []
        for index in 0..<40 {
            let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 30"))
            usleep(UInt32(index % 8) * 3_000)
            signals.append(pane.close()?.signal)
        }
        #expect(signals.filter { $0 != SIGHUP }.count == 0, "\(signals)")
    }
}
