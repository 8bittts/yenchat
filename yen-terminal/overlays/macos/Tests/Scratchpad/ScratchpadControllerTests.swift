import AppKit
import Testing
@testable import YEN

private final class TerminalAuxiliaryAnchorTestIdentity {}

@MainActor
struct ScratchpadControllerTests {
    @Test func terminateFlushPreservesUnreadableExistingFile() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }

        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let fileURL = root.appendingPathComponent("scratchpad.txt", isDirectory: false)
        let originalData = Data([0xFF, 0xFE])
        try originalData.write(to: fileURL)

        let controller = ScratchpadController(storage: ScratchpadStorage(fileURL: fileURL))
        controller.loadPersistedText()
        controller.applicationWillTerminate(Notification(name: NSApplication.willTerminateNotification))

        #expect(try Data(contentsOf: fileURL) == originalData)
    }

    @Test func editingAfterLoadFailureAllowsReplacementToPersist() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }

        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let fileURL = root.appendingPathComponent("scratchpad.txt", isDirectory: false)
        try Data([0xFF, 0xFE]).write(to: fileURL)

        let controller = ScratchpadController(storage: ScratchpadStorage(fileURL: fileURL))
        controller.loadPersistedText()
        controller.text = "replacement"
        controller.applicationWillTerminate(Notification(name: NSApplication.willTerminateNotification))

        #expect(try String(contentsOf: fileURL, encoding: .utf8) == "replacement")
        let kept = root.appendingPathComponent("scratchpad-unreadable.txt", isDirectory: false)
        #expect(try Data(contentsOf: kept) == Data([0xFF, 0xFE]))
    }

    @Test func notesLoadWhenThePanelIsFirstBuilt() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let fileURL = root.appendingPathComponent("scratchpad.txt", isDirectory: false)
        try "my notes".write(to: fileURL, atomically: true, encoding: .utf8)

        let controller = ScratchpadController(storage: ScratchpadStorage(fileURL: fileURL))
        #expect(controller.text.isEmpty)

        let panel = controller.ensurePanel()
        defer { panel.orderOut(nil) }
        #expect(controller.text == "my notes")
    }

    @Test func quitBeforeTheFirstOpenLeavesTheNotesFileUntouched() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let fileURL = root.appendingPathComponent("scratchpad.txt", isDirectory: false)
        try "my notes".write(to: fileURL, atomically: true, encoding: .utf8)

        let controller = ScratchpadController(storage: ScratchpadStorage(fileURL: fileURL))
        controller.flushPendingSave()
        controller.applicationWillTerminate(Notification(name: NSApplication.willTerminateNotification))

        #expect(try String(contentsOf: fileURL, encoding: .utf8) == "my notes")
    }

    @Test func closingWithoutAnEditKeepsAnOutsideChange() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let fileURL = root.appendingPathComponent("scratchpad.txt", isDirectory: false)
        try "my notes".write(to: fileURL, atomically: true, encoding: .utf8)

        let controller = ScratchpadController(storage: ScratchpadStorage(fileURL: fileURL))
        controller.loadPersistedText()
        try "from an editor".write(to: fileURL, atomically: true, encoding: .utf8)
        controller.applicationWillTerminate(Notification(name: NSApplication.willTerminateNotification))

        #expect(try String(contentsOf: fileURL, encoding: .utf8) == "from an editor")
    }

    @Test func windowObserversExistOnlyWhileShown() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let controller = ScratchpadController(
            storage: ScratchpadStorage(fileURL: root.appendingPathComponent("scratchpad.txt"))
        )
        #expect(controller.windowObservers.isEmpty)

        controller.visible = true
        controller.registerScratchpadObservers()
        let shownCount = controller.windowObservers.count
        #expect(shownCount > 0)
        controller.registerScratchpadObservers()
        #expect(controller.windowObservers.count == shownCount)

        controller.dismiss(restoringFocus: false)
        #expect(controller.windowObservers.isEmpty)
    }

    @Test func shouldHandleCommandKeyWhenPanelHasTextViewResponder() {
        let shouldHandle = ScratchpadController.shouldHandleCommandKey(
            panelFirstResponderIsTextView: true,
            windowFirstResponderIsTextView: false
        )

        #expect(shouldHandle)
    }

    @Test func shouldHandleCommandKeyWhenWindowHasTextViewResponder() {
        let shouldHandle = ScratchpadController.shouldHandleCommandKey(
            panelFirstResponderIsTextView: false,
            windowFirstResponderIsTextView: true
        )

        #expect(shouldHandle)
    }

    @Test func escapeGoesToAFieldEditorInAnotherWindowFirst() {
        let fieldEditor = NSTextView()
        fieldEditor.isFieldEditor = true
        let scratchpadText = NSTextView()

        #expect(!ScratchpadController.shouldDismissForEscape(
            eventWindowIsPanel: false,
            eventWindowFirstResponder: fieldEditor
        ))
        #expect(ScratchpadController.shouldDismissForEscape(
            eventWindowIsPanel: true,
            eventWindowFirstResponder: scratchpadText
        ))
        #expect(ScratchpadController.shouldDismissForEscape(
            eventWindowIsPanel: false,
            eventWindowFirstResponder: NSView()
        ))
        #expect(ScratchpadController.shouldDismissForEscape(
            eventWindowIsPanel: false,
            eventWindowFirstResponder: nil
        ))
    }

    @Test func shouldIgnoreCommandKeyWhenScratchpadIsNotResponder() {
        let shouldHandle = ScratchpadController.shouldHandleCommandKey(
            panelFirstResponderIsTextView: false,
            windowFirstResponderIsTextView: false
        )

        #expect(!shouldHandle)
    }

    @Test func clickInsideScratchpadDoesNotRequestClose() {
        let shouldClose = ScratchpadController.shouldCloseForClick(
            panelFrame: NSRect(x: 100, y: 100, width: 360, height: 480),
            screenPoint: NSPoint(x: 180, y: 220)
        )

        #expect(!shouldClose)
    }

    @Test func outsideMouseDownRequestsClose() {
        let shouldClose = ScratchpadController.shouldCloseForMouseDown(
            eventType: .leftMouseDown,
            panelFrame: NSRect(x: 100, y: 100, width: 360, height: 480),
            screenPoint: NSPoint(x: 40, y: 220)
        )

        #expect(shouldClose)
    }

    @Test func outsideMouseUpDoesNotRequestClose() {
        let shouldClose = ScratchpadController.shouldCloseForMouseDown(
            eventType: .leftMouseUp,
            panelFrame: NSRect(x: 100, y: 100, width: 360, height: 480),
            screenPoint: NSPoint(x: 40, y: 220)
        )

        #expect(!shouldClose)
    }

    @Test func floatingPanelCentersAndFitsTheAvailableWindow() {
        let bounds = CGRect(x: 30, y: 60, width: 900, height: 600)
        let center = CGPoint(x: 0.5, y: 0.5)
        let frame = ScratchpadController.panelFrame(in: bounds, preferred: nil, center: center)
        #expect(abs(frame.midX - bounds.midX) <= 1)
        #expect(abs(frame.midY - bounds.midY) <= 1)
        let custom = CGSize(width: 450, height: 290)
        #expect(ScratchpadController.panelFrame(in: bounds, preferred: custom, center: center).size == custom)
        let tiny = CGRect(x: 0, y: 0, width: 180, height: 140)
        #expect(tiny.contains(ScratchpadController.panelFrame(in: tiny, preferred: custom, center: center)))
    }

    @Test func firstLayoutRegistersEditorWithoutChangingFocus() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let controller = ScratchpadController(
            storage: ScratchpadStorage(fileURL: root.appendingPathComponent("scratchpad.txt"))
        )

        controller.visible = true
        defer { controller.visible = false }
        let panel = controller.ensurePanel()
        defer { panel.orderOut(nil) }
        panel.setFrame(NSRect(x: 0, y: 0, width: 520, height: 480), display: false)
        panel.contentView?.layoutSubtreeIfNeeded()

        let textView = try #require(controller.textView)
        #expect(!panel.isVisible)
        #expect(!panel.isKeyWindow)
        #expect(panel.firstResponder !== textView)
    }

    @Test func aCommandKeyInAnotherWindowLeavesTheNotesAlone() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let fileURL = root.appendingPathComponent("scratchpad.txt")
        try "my notes".write(to: fileURL, atomically: true, encoding: .utf8)
        let controller = ScratchpadController(storage: ScratchpadStorage(fileURL: fileURL))
        let panel = controller.ensurePanel()
        defer { panel.orderOut(nil) }
        panel.contentView?.layoutSubtreeIfNeeded()
        let textView = try #require(controller.textView)
        // The panel keeps its first responder while Settings or another window is key.
        #expect(panel.makeFirstResponder(textView))
        textView.setSelectedRange(NSRange(location: 0, length: 0))

        let event = try #require(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: .command, timestamp: 0, windowNumber: 0,
            context: nil, characters: "a", charactersIgnoringModifiers: "a", isARepeat: false, keyCode: 0
        ))
        #expect(!controller.handleScratchpadCommandKey(event, in: panel))
        #expect(textView.selectedRange().length == 0)
    }

    @Test func auxiliaryAnchorPolicySkipsIneligiblePreferredWindowsBeforeFallback() {
        let helperPanel = TerminalAuxiliaryAnchorTestIdentity()
        let staleTerminal = TerminalAuxiliaryAnchorTestIdentity()
        let visibleTerminal = TerminalAuxiliaryAnchorTestIdentity()

        let selected = TerminalAuxiliaryAnchorPolicy.firstEligible(in: [
            TerminalAuxiliaryAnchorPolicy.Candidate(
                identity: ObjectIdentifier(helperPanel),
                window: "helper-panel",
                isEligible: TerminalAuxiliaryAnchorPolicy.canAnchor(
                    windowControllerIsTerminal: false,
                    isQuickTerminal: false,
                    isFullscreen: false,
                    isMiniaturized: false,
                    isVisible: true
                )
            ),
            TerminalAuxiliaryAnchorPolicy.Candidate(
                identity: ObjectIdentifier(staleTerminal),
                window: "stale-terminal",
                isEligible: TerminalAuxiliaryAnchorPolicy.canAnchor(
                    windowControllerIsTerminal: true,
                    isQuickTerminal: false,
                    isFullscreen: false,
                    isMiniaturized: false,
                    isVisible: false
                )
            ),
            TerminalAuxiliaryAnchorPolicy.Candidate(
                identity: ObjectIdentifier(visibleTerminal),
                window: "visible-terminal",
                isEligible: TerminalAuxiliaryAnchorPolicy.canAnchor(
                    windowControllerIsTerminal: true,
                    isQuickTerminal: false,
                    isFullscreen: false,
                    isMiniaturized: false,
                    isVisible: true
                )
            ),
        ])

        #expect(selected == "visible-terminal")
    }

    @Test func auxiliaryAnchorPolicyRejectsQuickTerminalFullscreenAndMiniaturizedWindows() {
        #expect(!TerminalAuxiliaryAnchorPolicy.canAnchor(
            windowControllerIsTerminal: true,
            isQuickTerminal: true,
            isFullscreen: false,
            isMiniaturized: false,
            isVisible: true
        ))
        #expect(!TerminalAuxiliaryAnchorPolicy.canAnchor(
            windowControllerIsTerminal: true,
            isQuickTerminal: false,
            isFullscreen: true,
            isMiniaturized: false,
            isVisible: true
        ))
        #expect(!TerminalAuxiliaryAnchorPolicy.canAnchor(
            windowControllerIsTerminal: true,
            isQuickTerminal: false,
            isFullscreen: false,
            isMiniaturized: true,
            isVisible: true
        ))
    }

    @Test func scratchpadPanelStaysRetainedAfterClose() {
        let panel = ScratchpadPanel()

        #expect(!panel.isReleasedWhenClosed)
    }

    @Test func validatesToggleMenuItemAgainstScratchpadPreference() {
        let key = ScratchpadController.scratchpadEnabledPreferenceKey
        let defaults = UserDefaults.standard
        let originalValue = defaults.object(forKey: key)
        defer {
            if let originalValue {
                defaults.set(originalValue, forKey: key)
            } else {
                defaults.removeObject(forKey: key)
            }
        }

        let item = NSMenuItem(
            title: "Toggle Scratchpad",
            action: #selector(ScratchpadController.toggleAction(_:)),
            keyEquivalent: "j"
        )
        item.target = ScratchpadController.shared

        defaults.set(false, forKey: key)
        #expect(!ScratchpadController.shared.validateMenuItem(item))

        defaults.set(true, forKey: key)
        #expect(ScratchpadController.shared.validateMenuItem(item))
    }
}
