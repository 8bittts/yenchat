import AppKit
import Foundation
import Testing
@testable import YEN

private struct SavedValue: TerminalRestorable, Equatable {
    static var version: Int { 5 }

    let value: Int

    init(value: Int) {
        self.value = value
    }

    init(copy other: SavedValue) {
        self.value = other.value
    }
}

@MainActor
@Suite(.serialized)
struct TerminalRestorableVersionTests {
    // Closing a live window in a test can restart the test host.
    private static var retainedController: TerminalController?

    /// State saved without a version reads as version 0.
    @Test(arguments: [(0, false), (1, true), (4, true), (5, true), (6, false)])
    func stateOfThisVersionOrAnOlderOneIsRestored(codedVersion: Int, isRestored: Bool) {
        let state = SavedValue(value: 42)
        #expect(decode(state, codedVersion: codedVersion) == (isRestored ? state : nil))
    }

    @Test func theQuickTerminalKeepsItsLabelsAndItsSizePerDisplay() throws {
        let display = UUID()
        let frame = NSRect(x: 0, y: 800, width: 1800, height: 400)
        let state = QuickTerminalRestorableState(
            focusedSurface: nil,
            surfaceTree: .init(),
            screenStateEntries: [display: .init(
                frame: frame, screenSize: CGSize(width: 1800, height: 1200), scale: 2, lastSeen: Date()
            )],
            splitPaneLabels: ["pane": "Scratch"]
        )
        let restored = try #require(decode(state, codedVersion: QuickTerminalRestorableState.version - 1))

        #expect(restored.splitPaneLabels == ["pane": "Scratch"])
        #expect(restored.screenStateEntries[display]?.frame == frame)
        #expect(restored.baseConfig?.environmentVariables["YEN_QUICK_TERMINAL"] == "1")
    }

    @Test func aWindowKeepsItsLabelsItsTitleAndTheRoomForTheDockedSidebar() throws {
        let app = try #require(NSApp.delegate as? AppDelegate)
        var config = YEN.SurfaceConfiguration()
        config.command = "/bin/sleep 600"
        let controller = TerminalController(app.yen, withBaseConfig: config)
        Self.retainedController = controller
        let pane = try #require(controller.surfaceTree.first)
        let room = DockedSidebarWindowExpansion(widthDelta: 300, originShift: 120)
        pane.splitPaneLabelState.setLabel("Scratch")
        controller.titleOverride = "Build Logs"
        try #require(controller.terminalViewContainer).dockedSidebarWindowExpansion = room

        let restored = try savedAndReadWithoutPanes(TerminalRestorableState(from: controller))

        #expect(restored.splitPaneLabels == [pane.id.uuidString: "Scratch"])
        #expect(restored.titleOverride == "Build Logs")
        #expect(restored.dockedSidebarExpansion == room)
    }

    /// Reading a pane tree starts every pane in it with the login shell, and with persistent
    /// sessions on it reattaches their sessions, so this reads the state with an empty tree.
    private func savedAndReadWithoutPanes(_ state: TerminalRestorableState) throws -> TerminalRestorableState {
        let saved = try JSONSerialization.jsonObject(with: JSONEncoder().encode(state))
        var fields = try #require(saved as? [String: Any])
        let noPanes = try JSONEncoder().encode(SplitTree<YEN.SurfaceView>())
        fields["surfaceTree"] = try JSONSerialization.jsonObject(with: noPanes)
        let read = try JSONDecoder().decode(
            TerminalRestorableState.self, from: JSONSerialization.data(withJSONObject: fields)
        )
        return TerminalRestorableState(copy: read)
    }

    private func decode<Restorable: TerminalRestorable>(
        _ payload: Restorable,
        codedVersion: Int
    ) -> Restorable? {
        let archiver = NSKeyedArchiver(requiringSecureCoding: true)
        archiver.encode(codedVersion, forKey: Restorable.versionKey)
        archiver.encode(CodableBridge(payload), forKey: Restorable.selfKey)
        archiver.finishEncoding()

        guard let unarchiver = try? NSKeyedUnarchiver(forReadingFrom: archiver.encodedData) else {
            return nil
        }
        defer { unarchiver.finishDecoding() }
        unarchiver.requiresSecureCoding = true
        return Restorable(coder: unarchiver)
    }
}
