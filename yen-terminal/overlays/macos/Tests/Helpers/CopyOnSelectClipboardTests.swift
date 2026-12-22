import AppKit
import Testing
@testable import YEN

@MainActor
struct CopyOnSelectClipboardTests {
    /// What another app can paste after this selection in the Scratchpad.
    private func clipboard(afterSelecting range: NSRange, enabled: Bool = true) -> [String?] {
        let pasteboard = NSPasteboard(name: .init("com.yenchat.yen.tests.copyOnSelect"))
        defer { pasteboard.releaseGlobally() }
        pasteboard.clearContents()
        pasteboard.setString("earlier", forType: .string)
        pasteboard.setString("<b>earlier</b>", forType: .html)
        let textView = NSTextView(frame: NSRect(x: 0, y: 0, width: 240, height: 80))
        textView.string = "hello 👋🏽 world"
        textView.setSelectedRange(range)
        CopyOnSelectClipboard.copyIfEnabled(textView, enabled: enabled, to: pasteboard)
        return [pasteboard.string(forType: .string), pasteboard.string(forType: .html)]
    }

    @Test func onlyASelectionWithTextReplacesTheClipboard() {
        #expect(clipboard(afterSelecting: NSRange(location: 0, length: 10)) == ["hello 👋🏽", nil])
        // A click ends the selection, and the copy of before must stay.
        let earlier = ["earlier", "<b>earlier</b>"]
        #expect(clipboard(afterSelecting: NSRange(location: 3, length: 0)) == earlier)
        #expect(clipboard(afterSelecting: NSRange(location: 0, length: 5), enabled: false) == earlier)
    }

    @Test func aSelectionPastTheEndOfTheTextCopiesNothing() {
        let pasteboard = NSPasteboard(name: .init("com.yenchat.yen.tests.copyOnSelect.range"))
        defer { pasteboard.releaseGlobally() }
        let copied = CopyOnSelectClipboard.copySelectedPlainText(
            string: "alpha", selection: NSRange(location: 20, length: 4), to: pasteboard
        )
        #expect(!copied)
    }
}
