#if os(macOS)
import Cocoa

extension ScratchpadController {
    func installEscapeMonitor() {
        removeEscapeMonitor()
        escapeMonitor = NSEvent.addLocalMonitorForEvents(
            matching: [.keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown]
        ) { [weak self] event in
            guard let self else { return event }
            guard self.visible, let panel = self.panel, panel.isVisible else { return event }

            if event.window !== panel, Self.shouldCloseForMouseDown(
                eventType: event.type,
                panelFrame: panel.frame,
                screenPoint: NSEvent.mouseLocation
            ) {
                self.dismiss(restoringFocus: false)
                return event
            }

            guard event.type == .keyDown else { return event }

            if self.handleScratchpadCommandKey(event, in: panel) {
                return nil
            }

            if event.keyCode == 0x35, self.textView?.hasMarkedText() != true, // Escape
               Self.shouldDismissForEscape(
                    eventWindowIsPanel: event.window === panel,
                    eventWindowFirstResponder: event.window?.firstResponder
               ) {
                self.dismiss()
                return nil
            }
            return event
        }
    }

    /// The monitor sees every key press of the app. An inline rename in another
    /// window (a split header, the docked tab sidebar) holds a field editor
    /// there, and its Escape cancels that edit instead of closing the panel.
    nonisolated static func shouldDismissForEscape(
        eventWindowIsPanel: Bool,
        eventWindowFirstResponder: NSResponder?
    ) -> Bool {
        eventWindowIsPanel || !isActiveFieldEditor(eventWindowFirstResponder)
    }

    private nonisolated static func isActiveFieldEditor(_ responder: NSResponder?) -> Bool {
        guard let textView = responder as? NSTextView else { return false }
        return MainActor.assumeIsolated { textView.isFieldEditor }
    }

    func handleScratchpadCommandKey(_ event: NSEvent, in panel: NSPanel) -> Bool {
        guard let textView else { return false }
        let scratchpadHasFocus = Self.shouldHandleCommandKey(
            panelFirstResponderIsTextView: panel.firstResponder === textView,
            windowFirstResponderIsTextView: textView.window?.firstResponder === textView
        )
        guard scratchpadHasFocus else { return false }

        let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        guard modifiers == [.command] else { return false }
        guard let key = event.charactersIgnoringModifiers?.lowercased() else { return false }

        switch key {
        case "c":
            textView.copy(nil)
            return true
        case "v":
            textView.paste(nil)
            return true
        case "x":
            textView.cut(nil)
            return true
        case "a":
            textView.selectAll(nil)
            return true
        default:
            return false
        }
    }

    nonisolated static func shouldHandleCommandKey(
        panelFirstResponderIsTextView: Bool,
        windowFirstResponderIsTextView: Bool
    ) -> Bool {
        panelFirstResponderIsTextView || windowFirstResponderIsTextView
    }

    nonisolated static func shouldCloseForClick(panelFrame: NSRect, screenPoint: NSPoint) -> Bool {
        !panelFrame.contains(screenPoint)
    }

    nonisolated static func shouldCloseForMouseDown(
        eventType: NSEvent.EventType,
        panelFrame: NSRect,
        screenPoint: NSPoint
    ) -> Bool {
        switch eventType {
        case .leftMouseDown, .rightMouseDown, .otherMouseDown:
            return shouldCloseForClick(panelFrame: panelFrame, screenPoint: screenPoint)
        default:
            return false
        }
    }

    func removeEscapeMonitor() {
        if let monitor = escapeMonitor {
            NSEvent.removeMonitor(monitor)
            escapeMonitor = nil
        }
    }
}
#endif
