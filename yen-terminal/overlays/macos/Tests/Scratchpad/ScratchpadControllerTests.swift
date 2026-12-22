import AppKit
import Testing
@testable import YEN

@MainActor
struct ScratchpadControllerTests {
    private let folder: TemporaryFolder
    private let notes: URL
    private let controller: ScratchpadController

    init() throws {
        folder = try TemporaryFolder()
        notes = folder.url.appendingPathComponent("scratchpad.txt")
        controller = ScratchpadController(storage: ScratchpadStorage(fileURL: notes))
    }

    private func quit() {
        controller.applicationWillTerminate(Notification(name: NSApplication.willTerminateNotification))
    }

    @Test func aQuitKeepsNotesItCannotReadAndSavesAnEditMadeOverThem() throws {
        let unreadable = Data([0xFF, 0xFE])
        try unreadable.write(to: notes)
        controller.loadPersistedText()
        quit()
        #expect(try Data(contentsOf: notes) == unreadable)

        controller.text = "replacement"
        quit()
        #expect(try String(contentsOf: notes, encoding: .utf8) == "replacement")
        #expect(try Data(contentsOf: folder.url.appendingPathComponent("scratchpad-unreadable.txt")) == unreadable)
    }

    @Test func theFirstLayoutShowsTheNotesWithoutTakingTheFocus() throws {
        try "my notes".write(to: notes, atomically: true, encoding: .utf8)
        #expect(controller.text.isEmpty)
        controller.visible = true

        let panel = controller.ensurePanel()
        panel.setFrame(NSRect(x: 0, y: 0, width: 520, height: 480), display: false)
        panel.contentView?.layoutSubtreeIfNeeded()

        let editor = try #require(controller.textView)
        #expect(editor.string == "my notes")
        #expect(!panel.isVisible)
        #expect(panel.firstResponder !== editor)
    }

    @Test func theCloseButtonHidesThePanelAndStopsFollowingWindows() {
        let panel = controller.ensurePanel()
        controller.visible = true
        controller.registerScratchpadObservers()
        let observers = controller.windowObservers.map(ObjectIdentifier.init)
        #expect(!observers.isEmpty)
        controller.registerScratchpadObservers()
        #expect(controller.windowObservers.map(ObjectIdentifier.init) == observers, "a second set would outlive the panel")

        #expect(!controller.windowShouldClose(panel))

        #expect(!controller.visible)
        #expect(controller.windowObservers.isEmpty)
        #expect(controller.ensurePanel() === panel)
        #expect(!panel.isReleasedWhenClosed)
    }

    /// The panel keeps its first responder while Settings or another window is
    /// key, so a shortcut typed there must not reach the notes.
    @Test func aCommandKeyIsForTheFocusedEditorOfItsOwnPanel() throws {
        let (panel, other) = (Self.panel(), Self.panel())
        let editor = NSTextView()
        editor.string = "my notes"
        panel.contentView?.addSubview(editor)
        controller.registerTextView(editor)

        func selectsAll(_ modifiers: NSEvent.ModifierFlags = .command, in window: NSPanel) throws -> Bool {
            editor.setSelectedRange(NSRange(location: 0, length: 0))
            let event = try #require(NSEvent.keyEvent(
                with: .keyDown, location: .zero, modifierFlags: modifiers, timestamp: 0, windowNumber: window.windowNumber,
                context: nil, characters: "a", charactersIgnoringModifiers: "a", isARepeat: false, keyCode: 0
            ))
            try #require(event.window === window)
            let handled = controller.handleScratchpadCommandKey(event, in: panel)
            #expect(handled == (editor.selectedRange().length > 0))
            return handled
        }

        #expect(try !selectsAll(in: panel), "nothing has the focus")
        #expect(panel.makeFirstResponder(editor))
        #expect(try selectsAll(in: panel))
        #expect(try !selectsAll([.command, .shift], in: panel))
        #expect(try !selectsAll(in: other))
    }

    private static func panel() -> NSPanel {
        NSPanel(contentRect: NSRect(x: 0, y: 0, width: 300, height: 200), styleMask: .titled, backing: .buffered, defer: false)
    }

    /// An inline rename in another window ends with Escape and leaves the panel open.
    @Test func escapeClosesThePanelUnlessAnotherWindowEditsAName() {
        let rename = NSTextView()
        rename.isFieldEditor = true
        for (inPanel, responder, closes) in [
            (true, NSTextView(), true), (true, rename, true), (false, rename, false), (false, NSView(), true), (false, nil, true),
        ] as [(Bool, NSResponder?, Bool)] {
            #expect(ScratchpadController.shouldDismissForEscape(
                eventWindowIsPanel: inPanel, eventWindowFirstResponder: responder
            ) == closes, "in the panel: \(inPanel), \(String(describing: responder))")
        }
    }

    @Test func onlyAPressOutsideThePanelClosesIt() {
        let frame = NSRect(x: 100, y: 100, width: 360, height: 480)
        let (inside, outside) = (NSPoint(x: 180, y: 220), NSPoint(x: 40, y: 220))
        for (event, point, closes) in [
            (.leftMouseDown, outside, true), (.rightMouseDown, outside, true), (.otherMouseDown, outside, true),
            (.leftMouseDown, inside, false), (.leftMouseUp, outside, false), (.keyDown, outside, false),
        ] as [(NSEvent.EventType, NSPoint, Bool)] {
            #expect(ScratchpadController.shouldCloseForMouseDown(eventType: event, panelFrame: frame, screenPoint: point) == closes, "\(event) at \(point)")
        }
    }

    @Test func thePanelStaysInsideItsWindow() {
        let window = CGRect(x: 30, y: 60, width: 900, height: 600)
        let saved = CGSize(width: 450, height: 290)
        let center = CGPoint(x: 0.5, y: 0.5)

        let first = ScratchpadController.panelFrame(in: window, preferred: nil, center: center)
        #expect(abs(first.midX - window.midX) <= 1)
        #expect(abs(first.midY - window.midY) <= 1)
        #expect(window.contains(first))
        // The user dragged it to a corner, or made the window small.
        for corner in [CGPoint(x: 0, y: 0), CGPoint(x: 1, y: 1)] {
            let moved = ScratchpadController.panelFrame(in: window, preferred: saved, center: corner)
            #expect(moved.size == saved)
            #expect(window.contains(moved))
        }
        let small = CGRect(x: 0, y: 0, width: 180, height: 140)
        #expect(small.contains(ScratchpadController.panelFrame(in: small, preferred: saved, center: center)))
    }

    @Test func itOpensOnlyOverATerminalWindowOnTheDesktop() {
        func opens(terminal: Bool = true, quick: Bool = false, full: Bool = false, minimized: Bool = false, visible: Bool = true) -> Bool {
            TerminalAuxiliaryAnchorPolicy.canAnchor(
                windowControllerIsTerminal: terminal, isQuickTerminal: quick, isFullscreen: full, isMiniaturized: minimized, isVisible: visible
            )
        }
        #expect(opens())
        #expect(!opens(terminal: false))
        #expect(!opens(quick: true))
        #expect(!opens(full: true))
        #expect(!opens(minimized: true))
        #expect(!opens(visible: false))
    }

    @Test func theMenuItemFollowsTheScratchpadSwitch() {
        // A launch argument wins over the saved preference, which stays as it is.
        let defaults = UserDefaults.standard
        let arguments = defaults.volatileDomain(forName: UserDefaults.argumentDomain)
        defer { defaults.setVolatileDomain(arguments, forName: UserDefaults.argumentDomain) }
        let item = NSMenuItem(title: "", action: #selector(ScratchpadController.toggleAction(_:)), keyEquivalent: "")

        for enabled in [false, true] {
            let key = ScratchpadController.scratchpadEnabledPreferenceKey
            defaults.setVolatileDomain(arguments.merging([key: enabled]) { $1 }, forName: UserDefaults.argumentDomain)
            #expect(controller.validateMenuItem(item) == enabled)
        }
    }
}
