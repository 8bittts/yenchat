import Dispatch
import Foundation
import Testing
@testable import YenVT

struct YoungHangupTests {
    // src/termio/Exec.zig killCommand repeats SIGHUP every 10 ms until the child
    // is gone, so a child that misses the first one still ends by a hangup.
    @Test func aChildClosedRightAfterLaunchEndsByHangup() throws {
        // Not through zsh, which can turn a hangup during its own start into exit code 1.
        let sleep = LaunchSpec(executable: "/bin/sleep", arguments: ["30"], environment: Fixture.environment(),
                               workingDirectory: Fixture.home)
        var endings: [ProcessExit?] = []
        for index in 0..<40 {
            let pane = try Fixture.pane(sleep)
            usleep(UInt32(index % 8) * 3_000)
            endings.append(pane.close())
        }
        // 126 is a launch that was canceled before the program started.
        #expect(endings.allSatisfy { $0?.signal == SIGHUP || $0?.code == 126 }, "\(endings)")
        #expect(endings.contains { $0?.signal == SIGHUP })
    }
}
