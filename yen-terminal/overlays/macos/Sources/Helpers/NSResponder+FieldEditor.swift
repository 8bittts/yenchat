import AppKit

extension NSResponder {
    /// Whether this is a window's field editor, which holds the keyboard while a text field is edited.
    /// Event monitors ask outside the main actor's type checking, on the main thread.
    nonisolated var editsTextField: Bool {
        guard let textView = self as? NSTextView else { return false }
        return MainActor.assumeIsolated { textView.isFieldEditor }
    }
}
