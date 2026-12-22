import AppKit

/// Copy on Select in the Scratchpad editor. The caller is the text view's
/// selection delegate and not a mouse monitor, because the text view's own
/// tracking can hide the mouse-up that ends a selection from a local monitor.
enum CopyOnSelectClipboard {
    /// Writes the current non-empty selection of `textView` to `pasteboard`
    /// when `enabled`. Returns `true` when text was copied.
    ///
    /// Callers pass `enabled` (typically `SettingsController.shared.copyOnSelect`).
    @discardableResult
    @MainActor
    static func copyIfEnabled(
        _ textView: NSTextView,
        enabled: Bool,
        to pasteboard: NSPasteboard = .general
    ) -> Bool {
        guard enabled else { return false }
        return copySelectedPlainText(string: textView.string, selection: textView.selectedRange(), to: pasteboard)
    }

    /// Writes the substring of `string` covered by `selection` to `pasteboard`.
    /// Returns `false` for a not-found, out-of-range, or empty selection
    /// (so a plain click that collapses the selection never clobbers the clipboard).
    @discardableResult
    nonisolated static func copySelectedPlainText(
        string: String,
        selection: NSRange,
        to pasteboard: NSPasteboard = .general
    ) -> Bool {
        guard selection.location != NSNotFound,
              selection.length > 0,
              let range = Range(selection, in: string)
        else {
            return false
        }

        let selectedText = String(string[range])
        guard !selectedText.isEmpty else { return false }
        pasteboard.clearContents()
        return pasteboard.setString(selectedText, forType: .string)
    }
}
