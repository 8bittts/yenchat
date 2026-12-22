import AppKit
import Testing
@testable import YEN

@MainActor
struct LayoutPresetTests {
    @Test func eachPresetArrangesItsPanesInShortcutOrder() {
        // F is the focused pane, N0 to N3 are new ones, and H and V split at the ratio after them.
        let presets: [(layout: LayoutTemplate, arrangement: String?)] = [
            (.singlePane, nil),
            (.threeColumns, "H0.3333(F,H0.5000(N0,N1))"),
            (.rightStack, "H0.5000(F,V0.5000(N0,N1))"),
            (.bottomStack, "V0.5000(F,H0.5000(N0,N1))"),
            (.quad, "H0.5000(V0.5000(F,N1),V0.5000(N0,N2))"),
            (.eastward13, "H0.5000(F,V0.3333(N0,V0.5000(N1,N2)))"),
            (.eastward21, "H0.5000(V0.5000(F,N0),N1)"),
            (.eastward23, "H0.5000(V0.5000(F,N0),V0.3333(N1,V0.5000(N2,N3)))"),
            (.centerStage, "H0.3333(F,H0.5000(V0.5000(N0,N1),N2))"),
            (.threeColumnBottom, "V0.5000(F,H0.3333(N0,H0.5000(N1,N2)))"),
        ]

        #expect(LayoutTemplate.allCases == presets.map(\.layout))
        for (layout, arrangement) in presets {
            #expect(layout.nodeSpec.map(describe) == arrangement, "\(layout)")
            #expect(layout.newSurfaceCount == arrangement?.count(where: { $0 == "N" }) ?? 0, "\(layout)")
        }
    }

    private func describe(_ spec: LayoutTemplate.NodeSpec) -> String {
        switch spec {
        case .focused:
            return "F"
        case .new(let index):
            return "N\(index)"
        case .split(let direction, let ratio, let left, let right):
            let axis = direction == .horizontal ? "H" : "V"
            return String(format: "%@%.4f(%@,%@)", axis, ratio, describe(left), describe(right))
        }
    }

    @Test func theTopDigitKeysChooseALayoutByTheirPositionOnTheKeyboard() {
        // kVK_ANSI_1 to kVK_ANSI_9, then kVK_ANSI_0.
        for (index, keyCode) in [UInt16(18), 19, 20, 21, 23, 22, 26, 28, 25, 29].enumerated() {
            #expect(PhysicalDigitRowKeyCodes.layoutIndex(forKeyCode: keyCode) == index)
            #expect(PhysicalDigitRowKeyCodes.keyCode(forDisplayDigit: (index + 1) % 10) == keyCode)
        }
        for other in [UInt16(17), 24, 27, 30] {
            #expect(PhysicalDigitRowKeyCodes.layoutIndex(forKeyCode: other) == nil)
        }
        #expect(PhysicalDigitRowKeyCodes.keyCode(forDisplayDigit: 10) == nil)
    }

    /// A settings window, a dialog or a text field in front keeps the keys it gets.
    @Test func aLayoutShortcutReachesOnlyATerminalInFront() {
        func routes(
            key: Bool = true, keyIsTerminal: Bool = true, modal: Bool = false,
            keySheet: Bool = false, mainSheet: Bool = false, paneHasFocus: Bool = true, mainIsTerminal: Bool = true
        ) -> Bool {
            LayoutShortcutController.shouldRouteShortcutToTerminal(
                hasKeyWindow: key,
                keyWindowIsTerminal: key && keyIsTerminal,
                mainWindowIsTerminal: mainIsTerminal,
                hasModalWindow: modal,
                keyWindowHasAttachedSheet: keySheet,
                mainWindowHasAttachedSheet: mainSheet,
                keyWindowOwnsFocusedTerminalResponder: key && paneHasFocus
            )
        }

        #expect(routes())
        #expect(!routes(keyIsTerminal: false))
        #expect(!routes(modal: true))
        #expect(!routes(keySheet: true))
        #expect(!routes(paneHasFocus: false))
        #expect(routes(mainSheet: true))

        #expect(routes(key: false))
        #expect(!routes(key: false, modal: true))
        #expect(!routes(key: false, mainSheet: true))
        #expect(!routes(key: false, mainIsTerminal: false))
    }

    @Test func singlePaneAsksAgainForAnotherPaneAndUndoBringsThePanesBack() throws {
        try withSplitWindow { controller, undoManager, focused, sibling in
            let settings = SettingsController.shared
            focused.splitPaneLabelState.setLabel("Editor")
            sibling.splitPaneLabelState.setLabel("Logs")

            settings.applyLayout(.singlePane, controller: controller)
            controller.focusedSurface = sibling
            settings.applyLayout(.singlePane, controller: controller)
            controller.focusedSurface = focused
            settings.applyLayout(.singlePane, controller: controller)
            #expect(controller.surfaceTree.map(\.id) == [focused.id, sibling.id])

            performUndoableAction(undoManager) {
                settings.applyLayout(.singlePane, controller: controller)
            }
            #expect(controller.surfaceTree.map(\.id) == [focused.id])

            undoManager.undo()
            #expect(controller.surfaceTree.map(\.id) == [focused.id, sibling.id])
            #expect(controller.surfaceTree.map(\.splitPaneLabel) == ["Editor", "Logs"])

            undoManager.redo()
            #expect(controller.surfaceTree.map(\.id) == [focused.id])
        }
    }

    @Test func aLayoutKeepsTheZoomAndPassesOnTheFocusedPanesSettings() throws {
        var config = paneConfig
        config.fontSize = 17
        config.workingDirectory = "/tmp"
        try withSplitWindow(config) { controller, undoManager, focused, _ in
            let focusedNode = try #require(controller.surfaceTree.root?.node(view: focused))
            controller.surfaceTree = SplitTree(root: controller.surfaceTree.root, zoomed: focusedNode)
            var inherited: [YEN.SurfaceConfiguration?] = []
            let applier = SettingsLayoutApplier(showStatus: { _, _, _, _ in }, makeSurface: { app, config in
                inherited.append(config)
                return YEN.SurfaceView(app, baseConfig: self.paneConfig)
            })

            performUndoableAction(undoManager) {
                applier.apply(.rightStack, controller: controller)
            }

            let zoomed = try #require(controller.surfaceTree.zoomed)
            #expect(zoomed.contains { $0.id == focused.id })
            #expect(controller.surfaceTree.count == 4)
            #expect(inherited.map { $0?.fontSize } == [17, 17])
            #expect(inherited.map { $0?.workingDirectory } == ["/tmp", "/tmp"])
        }
    }

    @Test func aFocusedPaneOfAnotherWindowIsRefusedBeforeAnyPaneStarts() throws {
        try withSplitWindow { controller, undoManager, focused, sibling in
            let other = TerminalController(controller.yen, withBaseConfig: paneConfig)
            defer { close(other) }
            var statuses: [String] = []
            var created = 0
            let applier = SettingsLayoutApplier(
                showStatus: { message, _, _, _ in statuses.append(message) },
                makeSurface: { app, _ in
                    created += 1
                    return YEN.SurfaceView(app, baseConfig: self.paneConfig)
                }
            )
            applier.apply(.singlePane, controller: controller)

            let stranger = try #require(other.surfaceTree.first)
            controller.focusedSurface = stranger
            statuses = []
            applier.apply(.rightStack, controller: controller)
            applier.apply(.singlePane, controller: controller)
            #expect(statuses == ["Layout failed", "Layout failed"])
            #expect(created == 0)

            // The refusal also ends the question the first Single Pane asked.
            controller.focusedSurface = focused
            performUndoableAction(undoManager) {
                applier.apply(.singlePane, controller: controller)
            }
            #expect(controller.surfaceTree.map(\.id) == [focused.id, sibling.id])
        }
    }

    /// A pane without a command runs the login shell, and with persistent sessions
    /// on it would start one in the session folder of whoever runs the tests.
    private var paneConfig: YEN.SurfaceConfiguration {
        var config = YEN.SurfaceConfiguration()
        config.command = "/bin/sleep 600"
        return config
    }

    /// A window with 2 panes side by side, focused on the first.
    private func withSplitWindow(
        _ config: YEN.SurfaceConfiguration? = nil,
        _ body: (TerminalController, UndoManager, YEN.SurfaceView, YEN.SurfaceView) throws -> Void
    ) throws {
        let app = try #require(NSApp.delegate as? AppDelegate)
        let controller = TerminalController(app.yen, withBaseConfig: config ?? paneConfig)
        defer { close(controller) }

        let undoManager = try #require(controller.undoManager)
        let originalGroupsByEvent = undoManager.groupsByEvent
        undoManager.groupsByEvent = false
        defer { undoManager.groupsByEvent = originalGroupsByEvent }
        closeOpenUndoGroup(of: undoManager)

        let focused = try #require(controller.surfaceTree.first)
        controller.focusedSurface = focused
        let sibling = try #require(performUndoableAction(undoManager) {
            controller.newSplit(at: focused, direction: .right, baseConfig: paneConfig)
        })
        controller.focusedSurface = focused
        try body(controller, undoManager, focused, sibling)
    }

    /// All windows share one undo manager. Foundation opens a group per event, and in the test
    /// host nothing closes it, so a suite that closed a pane leaves its group open. One undo
    /// would then take back every step of this test.
    private func closeOpenUndoGroup(of undoManager: UndoManager) {
        while undoManager.groupingLevel > 0 { undoManager.endUndoGrouping() }
        undoManager.removeAllActions()
    }

    private func performUndoableAction<T>(_ undoManager: UndoManager, _ body: () -> T) -> T {
        undoManager.beginUndoGrouping()
        defer { undoManager.endUndoGrouping() }
        return body()
    }

    private func close(_ controller: TerminalController) {
        controller.window?.close()
        RunLoop.main.run(until: Date().addingTimeInterval(0.02))
    }
}
