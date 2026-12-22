import AppKit

/// Shared window routing and text normalization for the terminal toasts.
enum TerminalToastPayload {
    static func message(from notification: Notification, observedWindowNumbers: Set<Int>,
                        windowNumberKey: String, messageKey: String) -> String? {
        guard !observedWindowNumbers.isEmpty else { return nil }
        // Integral NSNumber values bridge to Int. Never truncate a fractional window ID.
        guard let target = notification.userInfo?[windowNumberKey] as? Int,
              observedWindowNumbers.contains(target) else { return nil }
        return (notification.userInfo?[messageKey] as? String)?.trimmedOrNil
    }
}
