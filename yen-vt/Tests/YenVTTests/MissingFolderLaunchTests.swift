import Foundation
import Testing
@testable import YenVT

struct MissingFolderLaunchTests {
    // The reference starts the child in the inherited folder when the requested
    // one cannot be entered: src/Command.zig (setupWorkingDirectory) ignores the
    // chdir error so that a new window still opens.
    @Test func aDeletedFolderDoesNotStopTheShell() throws {
        let folder = Fixture.scratch.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        try FileManager.default.removeItem(at: folder)
        let pane = try Fixture.pane(Fixture.command("printf started", cwd: folder.path))
        defer { pane.close(grace: 0) }
        try #require(pane.waitForExit(timeout: 10))
        try #require(pane.waitForOutputEnd(timeout: 10))
        #expect(pane.exitStatus?.code == 0)
        #expect(try pane.screenText().contains("started"))
    }
}
