import Foundation

/// Defaults, ranges and text forms of the `config.yen` values Settings manages.
/// Pure functions only: nothing here reads or holds settings state.
enum ManagedConfigCodec {
    static let defaultFontFamily = "JetBrains Mono"
    static let defaultFontSize = 14.0
    static let defaultCursorStyle = TerminalCursorStyle.fallback
    static let defaultCursorBlink = true
    static let defaultCopyOnSelect = true
    static let defaultScrollbarVisibility = TerminalScrollbarVisibility.fallback
    static let defaultNotifyOnCommandFinish = CommandFinishNotificationMode.fallback
    static let defaultNotifyOnCommandFinishActionBell = true
    static let defaultNotifyOnCommandFinishActionNotify = false
    static let defaultNotifyOnCommandFinishAfterSeconds = 5
    static let defaultWindowPaddingX = 2
    static let defaultWindowPaddingY = 2
    static let defaultShellIntegrationFeatures = "no-cursor"
    static let defaultBackgroundOpacity = 1.0
    static let minBackgroundOpacity = 0.1
    static let maxBackgroundOpacity = 1.0

    static func notifyOnCommandFinishActionValue(
        bell: Bool,
        notify: Bool
    ) -> String {
        [
            bell ? "bell" : "no-bell",
            notify ? "notify" : "no-notify",
        ].joined(separator: ",")
    }

    static func parsedNotifyOnCommandFinishAction(
        _ rawValue: String
    ) -> (bell: Bool, notify: Bool)? {
        let tokens = rawValue
            .split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
            .filter { !$0.isEmpty }

        guard !tokens.isEmpty else { return nil }

        var bell = true
        var notify = false

        for token in tokens {
            switch token {
            case "bell":
                bell = true
            case "no-bell":
                bell = false
            case "notify":
                notify = true
            case "no-notify":
                notify = false
            default:
                return nil
            }
        }

        return (bell: bell, notify: notify)
    }

    static func parsedBoolean(_ rawValue: String) -> Bool? {
        switch rawValue.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "true":
            return true
        case "false":
            return false
        default:
            return nil
        }
    }

    static func parsedCopyOnSelect(_ rawValue: String) -> Bool? {
        switch rawValue.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "true", "clipboard", "both":
            return true
        case "false":
            return false
        default:
            return nil
        }
    }

    static func clampedNotifyOnCommandFinishAfterSeconds(_ value: Int) -> Int {
        min(max(value, 0), 999_999)
    }

    static func notifyOnCommandFinishAfterValue(_ seconds: Int) -> String {
        "\(clampedNotifyOnCommandFinishAfterSeconds(seconds))s"
    }

    static func parsedNotifyOnCommandFinishAfter(
        _ rawValue: String
    ) -> (configValue: String, displaySeconds: Int)? {
        let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !trimmed.isEmpty else { return nil }

        if trimmed == "0" {
            return (configValue: "0", displaySeconds: 0)
        }

        let units: [(String, Double)] = [
            ("ms", 0.001),
            ("us", 0.000_001),
            ("µs", 0.000_001),
            ("ns", 0.000_000_001),
            ("y", 31_536_000),
            ("w", 604_800),
            ("d", 86_400),
            ("h", 3_600),
            ("m", 60),
            ("s", 1),
        ]

        var index = trimmed.startIndex
        var totalSeconds = 0.0
        var matched = false
        var normalizedParts: [String] = []

        func skipWhitespace() {
            while index < trimmed.endIndex, trimmed[index].isWhitespace {
                index = trimmed.index(after: index)
            }
        }

        while index < trimmed.endIndex {
            skipWhitespace()
            guard index < trimmed.endIndex else { break }

            let digitsStart = index
            while index < trimmed.endIndex, trimmed[index].isNumber {
                index = trimmed.index(after: index)
            }

            guard digitsStart != index,
                  let amount = Double(trimmed[digitsStart..<index]) else {
                return nil
            }
            let amountToken = String(trimmed[digitsStart..<index])

            skipWhitespace()
            guard index < trimmed.endIndex else { return nil }

            guard let (unit, multiplier) = units.first(where: {
                trimmed[index...].hasPrefix($0.0)
            }) else {
                return nil
            }

            index = trimmed.index(index, offsetBy: unit.count)
            totalSeconds += amount * multiplier
            matched = true
            normalizedParts.append("\(amountToken)\(unit)")
        }

        guard matched, totalSeconds.isFinite, totalSeconds >= 0 else {
            return nil
        }

        return (
            configValue: normalizedParts.joined(),
            displaySeconds: clampedNotifyOnCommandFinishAfterSeconds(
                Int(totalSeconds.rounded(.up))
            )
        )
    }

    static func clampedWindowPadding(_ value: Int) -> Int {
        min(max(value, 0), 50)
    }

    static func clampedBackgroundOpacity(_ backgroundOpacity: Double) -> Double {
        guard backgroundOpacity.isFinite else { return defaultBackgroundOpacity }
        return min(max(backgroundOpacity, minBackgroundOpacity), maxBackgroundOpacity)
    }

    static func normalizedBackgroundOpacity(_ backgroundOpacity: Double) -> Double {
        let clamped = clampedBackgroundOpacity(backgroundOpacity)
        return (clamped * 20).rounded(.toNearestOrAwayFromZero) / 20
    }

    /// `Double("nan")` parses, and `min` and `max` pass nan through. A result
    /// that is not stable makes the size setter assign again without end.
    static func normalizedFontSize(_ value: Double) -> Double {
        guard !value.isNaN else { return defaultFontSize }
        return min(max(value.rounded(.toNearestOrAwayFromZero), 8), 32)
    }
}

/// One `config.yen` key that Settings manages: how it resets, reads and writes.
///
/// `SettingsController.managedConfigSettings` lists every key once.
@MainActor
struct ManagedConfigSetting {
    let key: String
    /// The file's own spelling stays until the panel changes the setting.
    let preservesFileSpelling: Bool
    /// The first line with this key is the value; later lines are ignored.
    let firstOccurrenceWins: Bool
    let reset: (SettingsController) -> Void
    let read: (SettingsController, String) -> Void
    /// The lines to write, in order; empty when the key is not written now.
    let write: (SettingsController) -> [(String, String)]

    init(
        key: String,
        preservesFileSpelling: Bool = false,
        firstOccurrenceWins: Bool = false,
        reset: @escaping (SettingsController) -> Void,
        read: @escaping (SettingsController, String) -> Void,
        write: @escaping (SettingsController) -> [(String, String)]
    ) {
        self.key = key
        self.preservesFileSpelling = preservesFileSpelling
        self.firstOccurrenceWins = firstOccurrenceWins
        self.reset = reset
        self.read = read
        self.write = write
    }

    /// A key that maps to one stored setting.
    static func value<Value>(
        _ key: String,
        _ keyPath: ReferenceWritableKeyPath<SettingsController, Value>,
        default defaultValue: Value,
        preservesFileSpelling: Bool = true,
        firstOccurrenceWins: Bool = false,
        parse: @escaping (String) -> Value,
        format: @escaping (Value) -> String
    ) -> ManagedConfigSetting {
        ManagedConfigSetting(
            key: key,
            preservesFileSpelling: preservesFileSpelling,
            firstOccurrenceWins: firstOccurrenceWins,
            reset: { $0[keyPath: keyPath] = defaultValue },
            read: { $0[keyPath: keyPath] = parse($1) },
            write: { [(key, format($0[keyPath: keyPath]))] }
        )
    }
}
