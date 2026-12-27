import Darwin
import Testing
import YenVTPTY
@testable import YenVT

struct PTYLaunchErrorTests {
    @Test func ptyLaunchFailureUsesTheReportedStageAndOriginalErrno() throws {
        let unknown = yen_vt_pty_stage(rawValue: 255)
        for (stage, operation) in [(YEN_VT_PTY_STAGE_PREPARE, "PTY spawn preparation"),
                                   (YEN_VT_PTY_STAGE_FORKPTY, "forkpty"),
                                   (YEN_VT_PTY_STAGE_MASTER, "PTY master setup"),
                                   (YEN_VT_PTY_STAGE_NONE, "PTY spawn"),
                                   (unknown, "PTY spawn")] {
            for code in [ENXIO, EIO] {
                #expect(throws: VTError.host("\(operation) failed: errno \(code)")) {
                    try PTYProcess.checkSpawn(-code, stage: stage)
                }
            }
        }
        try PTYProcess.checkSpawn(1, stage: YEN_VT_PTY_STAGE_NONE)
    }
}
