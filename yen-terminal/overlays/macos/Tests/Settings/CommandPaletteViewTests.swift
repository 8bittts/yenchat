import AppKit
import Combine
import SwiftUI
import Testing
@testable import YEN

struct CommandPaletteViewTests {
    @Test func escapeAndAClickOutsideDismissThePalette() {
        #expect(CommandPaletteView.shouldDismissForKeyDown(keyCode: 0x35))
        #expect(!CommandPaletteView.shouldDismissForKeyDown(keyCode: 0x24))

        let inside = NSPoint(x: 250, y: 100)
        let outside = NSPoint(x: -1, y: 100)
        let inAnotherWindow: NSPoint? = nil
        for (event, location, dismisses) in [
            (NSEvent.EventType.leftMouseDown, outside, true),
            (.leftMouseDown, inside, false),
            (.mouseMoved, outside, false),
            (.leftMouseDown, inAnotherWindow, true),
        ] as [(NSEvent.EventType, NSPoint?, Bool)] {
            #expect(CommandPaletteView.shouldDismissForMouseDown(
                eventType: event, locationInPalette: location,
                paletteBounds: NSRect(x: 0, y: 0, width: 500, height: 260)
            ) == dismisses, "\(event.rawValue) \(String(describing: location))")
        }
    }

    @MainActor
    @Test func applicationFocusLossDismissesThePalette() throws {
        let feed = CommandPaletteFeed(ran: { _ in }) { _ in [] }
        let palette = try PaletteHarness(feed: feed)
        defer { palette.close() }

        NotificationCenter.default.post(name: NSApplication.didResignActiveNotification, object: NSApp)
        palette.spin()

        #expect(!feed.isPresented)
        #expect(feed.dismissCount == 1)
    }

    /// Rows can follow the keystroke that asked for them. Measured in the app:
    /// "hosts" plus Return ran the top row for "host", another action, while
    /// Hosts rows were on screen.
    @MainActor
    @Test func returnRunsTheTopRowOfTheTypedQuery() throws {
        var ran: [String] = []
        let feed = CommandPaletteFeed(ran: { ran.append($0) }) { query in
            switch query {
            case "host": ["other:host-action", "hosts:session"]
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

    /// An arrow key chose the third row, and the text typed next kept that row number, so
    /// Return ran the third match and not the best one.
    @MainActor
    @Test func aNewSearchStartsAtItsFirstRow() throws {
        var ran: [String] = []
        let feed = CommandPaletteFeed(ran: { ran.append($0) }) { query in
            query == "pane" ? ["pane:best", "pane:second", "pane:third"] : ["all:a", "all:b", "all:c"]
        }
        let palette = try PaletteHarness(feed: feed)
        defer { palette.close() }

        feed.show(["all:a", "all:b", "all:c"])
        palette.spin()
        for _ in 0..<3 { palette.moveDown() }
        palette.type("pane")
        palette.pressReturn()

        #expect(ran == ["pane:best"])
    }

    /// Without a text no row is chosen, so Return only closes the palette.
    @MainActor
    @Test func clearingTheSearchChoosesNoRow() throws {
        var ran: [String] = []
        let feed = CommandPaletteFeed(ran: { ran.append($0) }) { query in
            query == "p" ? ["pane:best", "pane:second", "pane:third"] : ["all:a", "all:b", "all:c"]
        }
        let palette = try PaletteHarness(feed: feed)
        defer { palette.close() }

        palette.type("p")
        for _ in 0..<2 { palette.moveDown() }
        palette.deleteBackward()
        palette.pressReturn()

        #expect(ran.isEmpty)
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
}

/// Stands in for TerminalCommandPaletteView: the query and the rows are
/// published separately, and a query's rows are published after the
/// keystroke's own update, as the rows of a Hosts answer are.
@MainActor
private final class CommandPaletteFeed: ObservableObject {
    @Published var query = ""
    @Published var isPresented = true
    var dismissCount = 0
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
            isPresented: $feed.isPresented,
            query: $feed.query,
            options: feed.displayed,
            onDismiss: { feed.dismissCount += 1 }
        )
        .onChange(of: feed.query) { feed.queryDidChange(feed.query) }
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
