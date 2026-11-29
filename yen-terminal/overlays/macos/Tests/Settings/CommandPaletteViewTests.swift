import AppKit
import Combine
import SwiftUI
import Testing
@testable import YEN

struct CommandPaletteViewTests {
    @Test func externalDisplayedOptionsOverrideLocalFiltering() {
        let options = [
            option(id: "action:settings", title: "Settings"),
            option(id: "action:update", title: "Update"),
        ]
        let displayed = [
            option(id: "search:file:verify-guide.md", title: "verify-guide.md", badge: "file"),
            option(id: "search:content:notes.txt:2", title: "notes.txt:2", badge: "content"),
        ]

        let filtered = CommandPaletteView.filteredOptionsForTesting(
            options: options,
            displayedOptions: displayed
        )

        #expect(filtered.map(\.id) == displayed.map(\.id))
        #expect(filtered.map(\.badge) == ["file", "content"])
    }

    @Test func nilDisplayedOptionsReturnsUnfilteredOptions() {
        let options = [
            option(id: "action:update", title: "Update"),
            option(id: "action:settings", title: "Settings"),
            option(id: "action:reload", title: "Reload"),
        ]

        let filtered = CommandPaletteView.filteredOptionsForTesting(
            options: options
        )

        #expect(filtered.map(\.id) == options.map(\.id))
    }

    @Test func escapeDismissesEvenWhenTheQueryFieldDoesNotHaveFocus() {
        #expect(CommandPaletteView.shouldDismissForKeyDown(keyCode: 0x35))
        #expect(!CommandPaletteView.shouldDismissForKeyDown(keyCode: 0x24))
    }

    @Test func mouseDownOutsidePaletteDismissesWithoutConsumingInsideClicks() {
        let bounds = NSRect(x: 0, y: 0, width: 500, height: 260)

        #expect(
            CommandPaletteView.shouldDismissForMouseDown(
                eventType: .leftMouseDown,
                eventWindowMatchesPalette: true,
                locationInPalette: NSPoint(x: -1, y: 100),
                paletteBounds: bounds
            )
        )
        #expect(
            !CommandPaletteView.shouldDismissForMouseDown(
                eventType: .leftMouseDown,
                eventWindowMatchesPalette: true,
                locationInPalette: NSPoint(x: 250, y: 100),
                paletteBounds: bounds
            )
        )
        #expect(
            !CommandPaletteView.shouldDismissForMouseDown(
                eventType: .mouseMoved,
                eventWindowMatchesPalette: true,
                locationInPalette: NSPoint(x: -1, y: 100),
                paletteBounds: bounds
            )
        )
        #expect(
            CommandPaletteView.shouldDismissForMouseDown(
                eventType: .leftMouseDown,
                eventWindowMatchesPalette: false,
                locationInPalette: nil,
                paletteBounds: bounds
            )
        )
    }

    @MainActor
    @Test func applicationFocusLossDismissesPresentedPalette() {
        let state = CommandPalettePresentationState()
        let host = NSHostingView(
            rootView: CommandPaletteView(
                isPresented: Binding(
                    get: { state.isPresented },
                    set: { state.isPresented = $0 }
                ),
                options: [option(id: "action:test", title: "Test")],
                onDismiss: { state.dismissCount += 1 }
            )
        )
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 600, height: 400),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.contentView = host
        window.orderFront(nil)
        defer { window.orderOut(nil) }

        RunLoop.main.run(until: Date().addingTimeInterval(0.02))
        NotificationCenter.default.post(
            name: NSApplication.didResignActiveNotification,
            object: NSApp
        )
        RunLoop.main.run(until: Date().addingTimeInterval(0.02))

        #expect(!state.isPresented)
        #expect(state.dismissCount == 1)
    }

    /// The palette's search publishes a query's rows after the keystroke that
    /// changed it. Measured in the app: "hosts" plus Return ran the IDE share
    /// row, the top row for "host", while Hosts rows were on screen.
    @MainActor
    @Test func returnRunsTheTopRowOfTheTypedQuery() throws {
        var ran: [String] = []
        let feed = CommandPaletteFeed(ran: { ran.append($0) }) { query in
            switch query {
            case "host": ["ide:share-host-read-only", "hosts:session"]
            case "hosts": ["hosts:session", "hosts:refresh"]
            default: []
            }
        }
        let palette = try PaletteHarness(feed: feed)
        defer { palette.close() }

        palette.type("host")
        palette.type("s")
        #expect(feed.displayed.map(\.id) == ["hosts:session", "hosts:refresh"])
        palette.pressReturn()

        #expect(ran == ["hosts:session"])
    }

    /// Hosts rows arrive while the query stays the same. Return must run the
    /// row on screen then, not the top row from the last keystroke.
    @MainActor
    @Test func returnRunsTheTopRowAfterRowsArriveWithoutTyping() throws {
        var ran: [String] = []
        let feed = CommandPaletteFeed(ran: { ran.append($0) }) { query in
            query == "hosts" ? ["hosts:loading"] : []
        }
        let palette = try PaletteHarness(feed: feed)
        defer { palette.close() }

        palette.type("hosts")
        feed.show(["hosts:session", "hosts:loading"])
        palette.spin()
        palette.pressReturn()

        #expect(ran == ["hosts:session"])
    }

    /// Measured in the app: after "hostss" (no rows) and Backspace, the Hosts
    /// rows showed with none highlighted, and Return ran nothing.
    @MainActor
    @Test func returnRunsTheFirstRowWhenRowsFollowAnEmptyList() throws {
        var ran: [String] = []
        let feed = CommandPaletteFeed(ran: { ran.append($0) }) { query in
            query == "hosts" ? ["hosts:session", "hosts:refresh"] : []
        }
        let palette = try PaletteHarness(feed: feed)
        defer { palette.close() }

        palette.type("hostss")
        palette.deleteBackward()
        #expect(feed.displayed.map(\.id) == ["hosts:session", "hosts:refresh"])
        palette.pressReturn()

        #expect(ran == ["hosts:session"])
    }

    /// The arrow keys move through the rows on screen, including rows that
    /// arrived after the last keystroke.
    @MainActor
    @Test func downArrowReachesRowsThatArrivedWithoutTyping() throws {
        var ran: [String] = []
        let feed = CommandPaletteFeed(ran: { ran.append($0) }) { query in
            query == "hosts" ? ["hosts:loading"] : []
        }
        let palette = try PaletteHarness(feed: feed)
        defer { palette.close() }

        palette.type("hosts")
        feed.show(["hosts:a", "hosts:b", "hosts:c"])
        palette.spin()
        palette.moveDown()
        palette.moveDown()
        palette.pressReturn()

        #expect(ran == ["hosts:c"])
    }

    private func option(
        id: String,
        title: String,
        badge: String? = nil
    ) -> CommandOption {
        CommandOption(
            id: id,
            title: title,
            badge: badge
        ) {}
    }
}

@MainActor
private final class CommandPalettePresentationState {
    var isPresented = true
    var dismissCount = 0
}

/// Stands in for TerminalCommandPaletteView and its search model: the query
/// and the rows are published separately, and a query's rows are published
/// from the query-change callback, after the keystroke's own update.
@MainActor
private final class CommandPaletteFeed: ObservableObject {
    @Published var query = ""
    @Published private(set) var displayed: [CommandOption] = []
    private let ran: (String) -> Void
    private let rows: (String) -> [String]

    init(ran: @escaping (String) -> Void, rows: @escaping (String) -> [String]) {
        self.ran = ran
        self.rows = rows
    }

    func queryDidChange(_ query: String) {
        show(rows(query))
    }

    func show(_ ids: [String]) {
        displayed = ids.map { id in
            CommandOption(id: id, title: id) { [ran] in ran(id) }
        }
    }
}

private struct CommandPaletteFeedView: View {
    @ObservedObject var feed: CommandPaletteFeed

    var body: some View {
        CommandPaletteView(
            isPresented: .constant(true),
            options: [],
            externalQuery: $feed.query,
            displayedOptions: feed.displayed,
            onQueryChange: { feed.queryDidChange($0) }
        )
    }
}

/// A palette in a key window, driven through its query field's editor the way
/// key presses reach it.
@MainActor
private struct PaletteHarness {
    let window: NSWindow
    let field: NSTextField

    init(feed: CommandPaletteFeed) throws {
        let host = NSHostingView(rootView: CommandPaletteFeedView(feed: feed))
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 600, height: 400),
            styleMask: [.titled],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        Self.spin()
        field = try #require(Self.queryField(in: host))
        window.makeFirstResponder(field)
        Self.spin()
        _ = try #require(field.currentEditor() as? NSTextView)
    }

    private var editor: NSTextView? {
        field.currentEditor() as? NSTextView
    }

    /// One character per update, as a person types.
    func type(_ text: String) {
        for character in text {
            editor?.insertText(String(character), replacementRange: NSRange(location: NSNotFound, length: 0))
            spin()
        }
    }

    func pressReturn() {
        editor?.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        spin()
    }

    /// A Down Arrow key press. The palette takes arrows as key equivalents
    /// (hidden `.keyboardShortcut(.downArrow)` buttons), not as the field
    /// editor's moveDown: command, so send the key event itself.
    func moveDown() {
        let down = String(Character(UnicodeScalar(UInt16(NSDownArrowFunctionKey))!))
        guard let event = NSEvent.keyEvent(
            with: .keyDown,
            location: .zero,
            modifierFlags: [.numericPad, .function],
            timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber,
            context: nil,
            characters: down,
            charactersIgnoringModifiers: down,
            isARepeat: false,
            keyCode: 0x7D
        ) else { return }
        _ = window.performKeyEquivalent(with: event)
        spin()
    }

    func deleteBackward() {
        editor?.doCommand(by: #selector(NSResponder.deleteBackward(_:)))
        spin()
    }

    func spin() {
        Self.spin()
    }

    func close() {
        window.orderOut(nil)
    }

    private static func spin() {
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))
    }

    private static func queryField(in view: NSView) -> NSTextField? {
        if let field = view as? NSTextField, field.isEditable { return field }
        for subview in view.subviews {
            if let field = queryField(in: subview) { return field }
        }
        return nil
    }
}
