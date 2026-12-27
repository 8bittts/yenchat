import AppKit
import Testing
@testable import YenVT

@MainActor
struct ManagedRoutingTests {
    private func arrow(_ type: NSEvent.EventType, repeatKey: Bool = false, command: Bool = false) throws -> NSEvent {
        try #require(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: command ? [.function, .command] : [.function],
            timestamp: 0, windowNumber: 0, context: nil, characters: "\u{f700}",
            charactersIgnoringModifiers: "\u{f700}", isARepeat: repeatKey, keyCode: 126))
    }

    @Test func managedInputRequiresBothOwners() throws {
        let pane = try readyHexPane("")
        defer { pane.close() }
        let view = PaneView(pane: pane)
        view.manageFocus { Issue.record("Input failed") }
        let range = NSRange(location: NSNotFound, length: 0)
        #expect(view.becomeFirstResponder())
        view.keyDown(with: try arrow(.keyDown))
        view.updateFocus(true)
        view.keyDown(with: try arrow(.keyDown))
        view.insertText("a", replacementRange: range)
        view.updateFocus(false)
        view.insertText("b", replacementRange: range)
        view.updateFocus(true)
        #expect(view.resignFirstResponder())
        view.keyDown(with: try arrow(.keyDown))
        view.insertText("c", replacementRange: range)
        try checkBytes(pane, "\u{1b}[Aa")
    }

    @Test func onlyOwnedKeysCanReleaseAcrossFocusChanges() throws {
        let pane = try readyHexPane("\\e[>3u")
        defer { pane.close() }
        let view = PaneView(pane: pane)
        view.manageFocus { Issue.record("Input failed") }
        #expect(view.becomeFirstResponder())
        view.updateFocus(true)
        view.keyUp(with: try arrow(.keyUp))
        view.keyDown(with: try arrow(.keyDown))
        view.updateFocus(false)
        view.keyUp(with: try arrow(.keyUp))
        try checkBytes(pane, "\u{1b}[1;1:1A\u{1b}[1;1:3A\u{1b}[1;1:3A")
    }

    @Test func managedSetupFailureAndRelease() throws {
        var switches = PaneTestSwitches()
        switches.resizeError = { $0.cols == 40 ? EIO : nil }
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 15"), switches: switches)
        defer { pane.close() }
        weak var released: PaneView?
        var failures = 0
        try autoreleasepool {
            let view = try physicalTestView(pane)
            released = view
            view.manageFocus { failures += 1 }
            let original = pane.geometry
            #expect(!view.resizePhysical(columns: 40, rows: 8))
            #expect(failures == 1)
            #expect(pane.geometry == original)
            #expect(view.resizePhysical(columns: 41, rows: 8))
            #expect(failures == 1)
        }
        #expect(released == nil)
    }

    private func checkBytes(_ pane: Pane, _ expected: String) throws {
        try pane.type("!", enter: false)
        try #require(waitUntil { (try? pane.hexScreen().hasSuffix("21")) == true })
        let actual = try pane.hexScreen()
        #expect(actual == hex(expected + "!"))
    }

    @Test func inactivePreeditCannotSuppressNextOwnedPress() throws {
        let pane = try readyHexPane("\\e[>3u")
        defer { pane.close() }
        let view = PaneView(pane: pane)
        view.manageFocus { Issue.record("Input failed") }
        #expect(view.becomeFirstResponder())
        let range = NSRange(location: NSNotFound, length: 0)
        view.setMarkedText("ka", selectedRange: range, replacementRange: range)
        #expect(!view.hasMarkedText())
        view.updateFocus(true)
        view.keyDown(with: try arrow(.keyDown))
        view.keyUp(with: try arrow(.keyUp))
        try checkBytes(pane, "\u{1b}[1;1:1A\u{1b}[1;1:3A")
    }

    @Test func peerReleaseThenComposingPressCannotInheritOldKey() throws {
        let pane = try readyHexPane("\\e[>3u")
        defer { pane.close() }
        let view = PaneView(pane: pane)
        view.manageFocus { Issue.record("Input failed") }
        #expect(view.becomeFirstResponder())
        view.updateFocus(true)
        view.keyDown(with: try arrow(.keyDown))
        view.updateFocus(false)
        #expect(view.resignFirstResponder())
        // The previous release went to the new responder.
        #expect(view.becomeFirstResponder())
        view.updateFocus(true)
        let range = NSRange(location: NSNotFound, length: 0)
        view.setMarkedText("ka", selectedRange: range, replacementRange: range)
        #expect(view.hasMarkedText())
        view.keyDown(with: try arrow(.keyDown))
        view.unmarkText()
        view.keyDown(with: try arrow(.keyDown, repeatKey: true))
        view.keyUp(with: try arrow(.keyUp))
        try checkBytes(pane, "\u{1b}[1;1:1A\u{1b}[1;1:3A")
    }

    private func managed(_ pane: Pane) -> PaneView {
        let view = PaneView(pane: pane)
        view.manageFocus { Issue.record("Managed input failed") }
        view.updateFocus(true)
        #expect(view.becomeFirstResponder())
        return view
    }

    @Test func hostFocusLossClearsMarkedText() throws {
        try ownershipLossDiscardsActivePreedit(resign: false)
    }

    @Test func resigningClearsMarkedText() throws {
        try ownershipLossDiscardsActivePreedit(resign: true)
    }

    private func ownershipLossDiscardsActivePreedit(resign: Bool) throws {
        let pane = try readyHexPane("\\e[>3u")
        defer { pane.close() }
        let view = managed(pane)
        let range = NSRange(location: NSNotFound, length: 0)
        view.setMarkedText("ka", selectedRange: range, replacementRange: range)
        view.updateFocus(true)
        #expect(view.hasMarkedText())
        if resign { #expect(view.resignFirstResponder()) }
        else { view.updateFocus(false) }
        #expect(!view.hasMarkedText())
        if resign { #expect(view.becomeFirstResponder()) }
        else { view.updateFocus(true) }
        view.keyDown(with: try arrow(.keyDown))
        view.keyUp(with: try arrow(.keyUp))
        try checkBytes(pane, "\u{1b}[1;1:1A\u{1b}[1;1:3A")
    }

    @Test func refocusRequiresFreshPressForRepeatButAllowsOneLateRelease() throws {
        let pane = try readyHexPane("\\e[>3u")
        defer { pane.close() }
        let view = managed(pane)
        view.keyDown(with: try arrow(.keyDown))
        #expect(view.resignFirstResponder())
        #expect(view.becomeFirstResponder())
        view.keyDown(with: try arrow(.keyDown, repeatKey: true))
        view.keyUp(with: try arrow(.keyUp))
        view.keyUp(with: try arrow(.keyUp))
        view.keyDown(with: try arrow(.keyDown))
        view.keyDown(with: try arrow(.keyDown, repeatKey: true))
        view.keyUp(with: try arrow(.keyUp))
        try checkBytes(pane, "\u{1b}[1;1:1A\u{1b}[1;1:3A\u{1b}[1;1:3A\u{1b}[1;1:1A\u{1b}[1;1:2A\u{1b}[1;1:3A")
    }

    @Test func unmountDropsStaleResponderAndRelease() throws {
        let pane = try readyHexPane("\\e[>3u")
        defer { pane.close() }
        let view = managed(pane)
        view.keyDown(with: try arrow(.keyDown))
        view.viewWillMove(toWindow: nil)
        view.updateFocus(true)
        #expect(!pane.isFocused)
        view.insertText("x", replacementRange: NSRange(location: NSNotFound, length: 0))
        view.keyUp(with: try arrow(.keyUp))
        #expect(view.becomeFirstResponder())
        view.insertText("y", replacementRange: NSRange(location: NSNotFound, length: 0))
        try checkBytes(pane, "\u{1b}[1;1:1A\u{1b}[1;1:3Ay")
    }

    @Test func closingAnActiveViewRejectsInput() throws {
        try retainedViewAfterCloseCannotSendInput(inactive: false)
    }

    @Test func closingAnInactiveViewRejectsInput() throws {
        try retainedViewAfterCloseCannotSendInput(inactive: true)
    }

    private func retainedViewAfterCloseCannotSendInput(inactive: Bool) throws {
        let pane = try readyHexPane("\\e[>3u")
        defer { pane.close() }
        let view = managed(pane)
        let range = NSRange(location: NSNotFound, length: 0)
        view.keyDown(with: try arrow(.keyDown))
        view.setMarkedText("ka", selectedRange: range, replacementRange: range)
        if inactive { view.updateFocus(false) }
        view.invalidateInput()
        view.removeFromSuperview()
        view.invalidateInput()
        view.keyUp(with: try arrow(.keyUp))
        view.updateFocus(true)
        #expect(!view.becomeFirstResponder())
        #expect(!pane.isFocused)
        #expect(!view.hasMarkedText())
        view.insertText("z", replacementRange: range)
        view.keyDown(with: try arrow(.keyDown))
        view.setMarkedText("n", selectedRange: range, replacementRange: range)
        #expect(!view.hasMarkedText())
        try checkBytes(pane, "\u{1b}[1;1:1A\u{1b}[1;1:3A")
    }

    @Test func ownershipChangeDuringInterpretationDiscardsOnlyOldCommit() throws {
        let pane = try readyHexPane("")
        defer { pane.close() }
        let view = managed(pane)
        let range = NSRange(location: NSNotFound, length: 0)
        let key = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
            timestamp: 0, windowNumber: 0, context: nil, characters: "a",
            charactersIgnoringModifiers: "a", isARepeat: false, keyCode: 0))
        view.routeKey(key) {
            view.insertText("old", replacementRange: range)
            view.updateFocus(false)
            view.updateFocus(true)
            view.routeKey(key) {
                view.insertText("new", replacementRange: range)
            }
        }
        view.insertText("x", replacementRange: range)
        try checkBytes(pane, "newx")
    }

    @Test func staleIMECallbackCannotReplaceNewPreedit() throws {
        let pane = try readyHexPane("")
        defer { pane.close() }
        let view = managed(pane)
        let range = NSRange(location: NSNotFound, length: 0)
        let key = try arrow(.keyDown)
        view.routeKey(key) {
            view.updateFocus(false)
            view.updateFocus(true)
            view.routeKey(key) {
                view.setMarkedText("new", selectedRange: range, replacementRange: range)
            }
            view.insertText("old", replacementRange: range)
            view.setMarkedText("stale", selectedRange: range, replacementRange: range)
            view.unmarkText()
        }
        #expect(view.markedRange() == NSRange(location: 0, length: 3))
        view.insertText("done", replacementRange: range)
        try checkBytes(pane, "done")
    }
}

extension ManagedRoutingTests {
    @Test func commandOwnershipFollowsPressAcrossRepeatsAndBlur() throws {
        let pane = try readyHexPane("\\e[>3u")
        defer { pane.close() }
        let view = managed(pane)
        view.keyDown(with: try arrow(.keyDown, command: true))
        view.keyDown(with: try arrow(.keyDown, repeatKey: true))
        #expect(view.commandWasSent(126))
        view.updateFocus(false)
        view.updateFocus(true)
        view.keyDown(with: try arrow(.keyDown, repeatKey: true))
        #expect(view.commandWasSent(126))
        view.keyUp(with: try arrow(.keyUp))
        #expect(!view.commandWasSent(126))
        view.keyUp(with: try arrow(.keyUp))
        view.keyDown(with: try arrow(.keyDown))
        view.keyDown(with: try arrow(.keyDown, repeatKey: true, command: true))
        #expect(!view.commandWasSent(126))
        view.keyUp(with: try arrow(.keyUp))
        try checkBytes(pane, "\u{1b}[1;9:1A\u{1b}[1;1:2A\u{1b}[1;1:3A\u{1b}[1;1:3A\u{1b}[1;1:1A\u{1b}[1;9:2A\u{1b}[1;1:3A")
    }

    @Test func cancellationDropsRepeatsAndReleasesOnlyForCancelledKeys() throws {
        let pane = try readyHexPane("\\e[>3u")
        defer { pane.close() }
        let view = managed(pane)
        let down = try arrow(.keyDown, command: true)
        view.keyDown(with: down)
        view.discardKey(125)
        #expect(view.commandWasSent(126))
        view.discardKey(126)
        #expect(!view.commandWasSent(126))
        view.keyDown(with: try arrow(.keyDown, repeatKey: true))
        view.keyUp(with: try arrow(.keyUp))
        view.keyDown(with: down)
        #expect(view.commandWasSent(126))
        view.discardKeys()
        #expect(!view.commandWasSent(126))
        view.keyDown(with: try arrow(.keyDown, repeatKey: true, command: true))
        view.keyUp(with: try arrow(.keyUp))
        try checkBytes(pane, "\u{1b}[1;9:1A\u{1b}[1;9:1A")
    }
}
