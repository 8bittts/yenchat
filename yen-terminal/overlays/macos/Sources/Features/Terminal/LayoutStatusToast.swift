import SwiftUI
import AppKit

/// The terminal toast for a command result: layout-preset feedback (`applyLayout`)
/// while the Settings footer is not on screen, and a failed Make YEN the Default
/// Terminal. It has no action; the severity sets the icon and tint, and an error
/// stays as long as an actionable toast so its reason can be read.
struct LayoutStatusToast: View {
    /// Set to a new `UUID()` each time the toast should appear.
    @Binding var trigger: UUID?
    @Binding var message: String
    /// Mirrors `SettingsStatusSeverity`, carried through the notification so the
    /// terminal toast reads the same as the Settings footer would have.
    @Binding var severity: LayoutStatusSeverity

    var body: some View {
        MessageToast(
            trigger: $trigger,
            message: message,
            iconName: severity.iconName,
            tintColor: severity.tintColor,
            isError: severity == .error
        )
    }
}

/// Severity for a layout status toast. Mirrors the `SettingsStatusSeverity` cases
/// that `applyLayout` actually emits, kept separate so the terminal surface does
/// not need to import the Settings status type.
enum LayoutStatusSeverity: String {
    case success
    case info
    case warning
    case error

    var iconName: String {
        switch self {
        case .success: return "checkmark.circle.fill"
        case .info: return "info.circle.fill"
        case .warning: return "exclamationmark.triangle.fill"
        case .error: return "xmark.octagon.fill"
        }
    }

    var tintColor: Color {
        switch self {
        case .success: return Color(NSColor.systemGreen)
        case .info: return .secondary
        case .warning: return Color(NSColor.systemOrange)
        case .error: return Color(NSColor.systemRed)
        }
    }
}

#Preview {
    LayoutStatusToast(
        trigger: .constant(UUID()),
        message: .constant("Press Single Pane again to close the other panes"),
        severity: .constant(.warning)
    )
        .frame(width: 400, height: 300)
        .background(Color.gray.opacity(0.3))
}
