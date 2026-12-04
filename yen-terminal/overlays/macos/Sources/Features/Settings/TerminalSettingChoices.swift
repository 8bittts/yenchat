import Foundation

/// A setting with a fixed list of choices that `config.yen` stores by name.
///
/// Settings holds the choice, never the text, so a value the panel does not
/// offer cannot reach a view or the writer.
protocol TerminalSettingChoice: RawRepresentable, CaseIterable, Hashable, Sendable where RawValue == String {
    /// The choice a missing or unknown config value reads as.
    static var fallback: Self { get }
    /// The label the panel shows.
    var title: String { get }
}

extension TerminalSettingChoice {
    /// Reads a config value, ignoring case and outer spaces. A value the panel
    /// does not offer reads as `fallback`.
    init(configValue: String) {
        let normalized = configValue.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        self = Self(rawValue: normalized) ?? Self.fallback
    }
}

/// The cursor shapes the panel offers (`cursor-style`).
enum TerminalCursorStyle: String, TerminalSettingChoice {
    case block
    case bar
    case underline

    static let fallback: TerminalCursorStyle = .block

    var title: String {
        switch self {
        case .block: "Block"
        case .bar: "Bar"
        case .underline: "Underline"
        }
    }
}

/// When the scroll bar shows (`scrollbar`).
enum TerminalScrollbarVisibility: String, TerminalSettingChoice {
    case system
    case never

    static let fallback: TerminalScrollbarVisibility = .system

    var title: String {
        switch self {
        case .system: "Automatic"
        case .never: "Never"
        }
    }
}

/// When a finished command alerts (`notify-on-command-finish`).
enum CommandFinishNotificationMode: String, TerminalSettingChoice {
    case never
    case unfocused
    case always

    static let fallback: CommandFinishNotificationMode = .never

    var title: String {
        switch self {
        case .never: "Never"
        case .unfocused: "When Pane Is Unfocused"
        case .always: "Always"
        }
    }

    /// Whether a command-finish alert is on while notification permission is
    /// off, which silences its banner and its sound.
    func needsPermissionWarning(
        notifyDeliveryEnabled: Bool,
        bellDeliveryEnabled: Bool,
        notificationAuthorizationAllowsDelivery: Bool
    ) -> Bool {
        self != .never
            && (notifyDeliveryEnabled || bellDeliveryEnabled)
            && !notificationAuthorizationAllowsDelivery
    }

    /// Whether command-finish alerts are on with neither delivery method chosen.
    func needsDeliveryWarning(bellDeliveryEnabled: Bool, notificationDeliveryEnabled: Bool) -> Bool {
        self != .never && !bellDeliveryEnabled && !notificationDeliveryEnabled
    }
}
