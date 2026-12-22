import Combine
import Foundation
import Testing
@testable import YEN

@MainActor
struct AgentWorkingDirectoryTests {
    private let surfaceID = UUID()
    private let worktree = "/repos/yenchat/.worktrees/split-labels-7f3a"

    @Test func anAgentsFolderCountsOnlyWhileTheAgentIsInFront() {
        let report = AgentWorkingDirectoryReport(directory: worktree, ownerProcessID: 4242)
        let cases: [(report: AgentWorkingDirectoryReport?, inFront: Int?, folder: String)] = [
            (report, 4242, worktree),
            (report, 1001, "/repos/yenchat"),
            (report, nil, "/repos/yenchat"),
            (nil, 4242, "/repos/yenchat"),
        ]
        for pane in cases {
            #expect(
                AgentWorkingDirectoryRules.effectiveDirectory(
                    report: pane.report, foregroundProcessID: pane.inFront, shellDirectory: "/repos/yenchat"
                ) == pane.folder
            )
        }
    }

    @Test func aReportNamesAFolderThatExistsOrClearsTheLastOne() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("yen-agent-cwd-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appendingPathComponent("file")
        try Data().write(to: file)

        // The temporary folder is behind the /var symlink; the tab sidebar shows the path without it.
        let accepted = decode(directory: folder.path)
        #expect(accepted?.surfaceID == surfaceID)
        #expect(accepted?.change == .report(directory: folder.resolvingSymlinksInPath().path))
        #expect(decode(directory: "")?.change == .clear)
        #expect(decode(directory: nil)?.change == .clear)

        #expect(AgentWorkingDirectoryPayload.decode(userInfo: nil) == nil)
        #expect(decode(directory: folder.path, schema: nil) == nil)
        #expect(decode(directory: folder.path, schema: "2") == nil)
        #expect(decode(directory: folder.path, surfaceID: "pane-7") == nil)
        for path in ["relative/path", "~/Documents", "/no/such/directory/here", file.path] {
            #expect(decode(directory: path) == nil, "\(path)")
        }
    }

    /// Without a process in front nothing could ever end the report, so it is dropped.
    @Test func aReportBelongsToTheProcessInFrontAndEndsWithAClear() {
        let state = AgentWorkingDirectoryState(shellDirectoryReports: Empty().eraseToAnyPublisher())

        AgentWorkingDirectoryReceiver.apply(.report(directory: worktree), to: state, foregroundProcessID: nil)
        #expect(state.report == nil)

        AgentWorkingDirectoryReceiver.apply(.report(directory: worktree), to: state, foregroundProcessID: 4242)
        #expect(state.report == AgentWorkingDirectoryReport(directory: worktree, ownerProcessID: 4242))

        AgentWorkingDirectoryReceiver.apply(.clear, to: state, foregroundProcessID: 4242)
        #expect(state.report == nil)
    }

    /// The shell reports its folder with each prompt, so only after the agent has left. The clear
    /// must not wait for a later turn, where it would drop the report of the next agent.
    @Test func theShellsPromptEndsTheReportAtOnce() async {
        let prompts = PassthroughSubject<Void, Never>()
        let state = AgentWorkingDirectoryState(shellDirectoryReports: prompts.eraseToAnyPublisher())
        state.accept(AgentWorkingDirectoryReport(directory: "/old", ownerProcessID: 4242))

        prompts.send(())
        #expect(state.report == nil)

        state.accept(AgentWorkingDirectoryReport(directory: "/new", ownerProcessID: 4242))
        try? await Task.sleep(for: .milliseconds(20))
        #expect(state.report?.directory == "/new")
    }

    private func decode(
        directory: String?, schema: String? = "1", surfaceID rawSurfaceID: String? = nil
    ) -> AgentWorkingDirectoryPayload? {
        var info: [AnyHashable: Any] = ["surface_id": rawSurfaceID ?? surfaceID.uuidString]
        info["schema_version"] = schema
        info["directory"] = directory
        return AgentWorkingDirectoryPayload.decode(userInfo: info)
    }
}
