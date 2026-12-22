import AppKit
import Combine
import Testing
@testable import YEN

struct TerminalClipboardShortcutTests {
    /// Command+C takes this path too, and it must not read what another app copied.
    @Test func onlyAPasteShortcutReadsItsClipboardAndPastesWhatIsThere() {
        let paste = #selector(YEN.SurfaceView.paste(_:))
        let pasteSelection = #selector(YEN.SurfaceView.pasteSelection(_:))
        let cases: [(action: Selector?, hasContents: Bool, performs: Selector?, reads: [String])] = [
            (paste, true, paste, ["standard"]),
            (paste, false, nil, ["standard"]),
            (pasteSelection, true, pasteSelection, ["selection"]),
            (pasteSelection, false, nil, ["selection"]),
            (#selector(YEN.SurfaceView.copy(_:)), true, nil, []),
            (nil, true, nil, []),
        ]
        for shortcut in cases {
            var reads: [String] = []
            func read(_ name: String) -> Bool {
                reads.append(name)
                return shortcut.hasContents
            }
            let performs = YEN.SurfaceView.performableClipboardSelector(
                menuAction: shortcut.action,
                standardClipboardHasContents: read("standard"),
                selectionClipboardHasContents: read("selection")
            )
            #expect(performs == shortcut.performs, "\(String(describing: shortcut.action))")
            #expect(reads == shortcut.reads, "\(String(describing: shortcut.action))")
        }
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

    /// A program that reads the key, a key sequence and a key table come before the menu.
    @Test func aMenuShortcutRunsBeforeTheTerminalOnlyWhenItsBindingConsumesTheKey() {
        func menuRuns(_ flags: YEN.Input.BindingFlags?, sequence: Bool = false, table: Bool = false) -> Bool {
            YEN.SurfaceView.shouldPerformYENMenuShortcutBeforeTerminalEncoding(
                bindingFlags: flags, keySequenceIsEmpty: !sequence, keyTablesAreEmpty: !table
            )
        }
        #expect(menuRuns([.consumed]))
        #expect(!menuRuns(nil))
        #expect(!menuRuns([]))
        #expect(!menuRuns([.consumed, .performable]))
        #expect(!menuRuns([.consumed], sequence: true))
        #expect(!menuRuns([.consumed], table: true))
    }
}
