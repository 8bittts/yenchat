import AppKit
import Combine
import Testing
@testable import YEN

struct TerminalClipboardShortcutTests {
    @Test func commandVPrefersStandardClipboardPasteSelector() {
        let selector = YEN.SurfaceView.performableClipboardSelector(
            menuAction: #selector(YEN.SurfaceView.paste(_:)),
            standardClipboardHasContents: true,
            selectionClipboardHasContents: false
        )

        #expect(selector == #selector(YEN.SurfaceView.paste(_:)))
    }

    @Test func commandShiftVPrefersSelectionClipboardPasteSelector() {
        let selector = YEN.SurfaceView.performableClipboardSelector(
            menuAction: #selector(YEN.SurfaceView.pasteSelection(_:)),
            standardClipboardHasContents: false,
            selectionClipboardHasContents: true
        )

        #expect(selector == #selector(YEN.SurfaceView.pasteSelection(_:)))
    }

    @Test func clipboardSelectorBypassStaysClosedWhenShortcutIsNotPasteOrClipboardIsEmpty() {
        let standardPasteWithoutClipboard = YEN.SurfaceView.performableClipboardSelector(
            menuAction: #selector(YEN.SurfaceView.paste(_:)),
            standardClipboardHasContents: false,
            selectionClipboardHasContents: false
        )
        let unrelatedShortcut = YEN.SurfaceView.performableClipboardSelector(
            menuAction: #selector(YEN.SurfaceView.copy(_:)),
            standardClipboardHasContents: true,
            selectionClipboardHasContents: false
        )
        let missingMenuAction = YEN.SurfaceView.performableClipboardSelector(
            menuAction: nil,
            standardClipboardHasContents: true,
            selectionClipboardHasContents: true
        )

        #expect(standardPasteWithoutClipboard == nil)
        #expect(unrelatedShortcut == nil)
        #expect(missingMenuAction == nil)
    }

    /// Command+C takes this path too, and it must not read what another app copied.
    @Test func onlyAPasteShortcutReadsItsClipboard() {
        var reads: [String] = []
        func read(_ name: String) -> Bool {
            reads.append(name)
            return true
        }

        for action in [#selector(YEN.SurfaceView.copy(_:)), nil] {
            _ = YEN.SurfaceView.performableClipboardSelector(
                menuAction: action,
                standardClipboardHasContents: read("standard"),
                selectionClipboardHasContents: read("selection")
            )
        }
        #expect(reads.isEmpty)

        _ = YEN.SurfaceView.performableClipboardSelector(
            menuAction: #selector(YEN.SurfaceView.paste(_:)),
            standardClipboardHasContents: read("standard"),
            selectionClipboardHasContents: read("selection")
        )
        #expect(reads == ["standard"])
    }

    /// Every view that observes the pane updates for each value it publishes, an equal one too.
    @MainActor
    @Test func aKeyPressPublishesTheBellOnlyWhenItRang() throws {
        let app = try #require((NSApp.delegate as? AppDelegate)?.yen.app)
        var config = YEN.SurfaceConfiguration()
        config.command = "/bin/sleep 60"
        let pane = YEN.SurfaceView(app, baseConfig: config)
        let key = try #require(NSEvent.keyEvent(
            with: .keyDown,
            location: .zero,
            modifierFlags: [],
            timestamp: 0,
            windowNumber: 0,
            context: nil,
            characters: "a",
            charactersIgnoringModifiers: "a",
            isARepeat: false,
            keyCode: 0
        ))
        var published: [Bool] = []
        let observation = pane.$bell.dropFirst().sink { published.append($0) }
        defer { observation.cancel() }

        pane.keyDown(with: key)
        #expect(published.isEmpty)

        NotificationCenter.default.post(name: .yenBellDidRing, object: pane)
        pane.keyDown(with: key)
        #expect(published == [true, false])
    }

    @Test func nonFixedMenuShortcutStillRequiresConsumedTerminalBinding() {
        #expect(!YEN.SurfaceView.shouldPerformYENMenuShortcutBeforeTerminalEncoding(
            bindingFlags: nil,
            keySequenceIsEmpty: true,
            keyTablesAreEmpty: true
        ))
        #expect(YEN.SurfaceView.shouldPerformYENMenuShortcutBeforeTerminalEncoding(
            bindingFlags: [.consumed],
            keySequenceIsEmpty: true,
            keyTablesAreEmpty: true
        ))
        #expect(!YEN.SurfaceView.shouldPerformYENMenuShortcutBeforeTerminalEncoding(
            bindingFlags: [.consumed, .performable],
            keySequenceIsEmpty: true,
            keyTablesAreEmpty: true
        ))
    }
}
