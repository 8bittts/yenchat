import Foundation
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct SettingsLoadConfigNotificationTests {
    private let controller = SettingsController.shared

    /// A notification, with the values that its receiver reads from Settings.
    private struct Event: Equatable {
        let name: Notification.Name
        let fontSize: Double
        let notify: CommandFinishNotificationMode
        let opacity: Double
        let theme: String
        let shortcuts: Int
    }

    @MainActor private final class Log {
        var events: [Event] = []
    }

    private func events(of change: () -> Void) -> [Event] {
        let controller = controller
        let log = Log()
        let observers = [Notification.Name.yenTerminalPresentationSettingsDidChange, .yenSplitPaneLabelSettingsDidChange].map { name in
            NotificationCenter.default.addObserver(forName: name, object: controller, queue: nil) { _ in
                MainActor.assumeIsolated {
                    log.events.append(Event(
                        name: name, fontSize: controller.fontSize, notify: controller.notifyOnCommandFinish,
                        opacity: controller.backgroundOpacity, theme: controller.selectedTheme,
                        shortcuts: controller.keybindEntries.count
                    ))
                }
            }
        }
        defer { observers.forEach(NotificationCenter.default.removeObserver) }
        change()
        return log.events
    }

    private let otherValues = """
        font-size = 19
        notify-on-command-finish = always
        background-opacity = 0.35
        theme = Initial Theme
        """

    @Test func loadConfigTellsTheTerminalOnceWithTheLoadedValues() throws {
        try withSettingsConfigFile("""
            font-size = 17
            notify-on-command-finish = unfocused
            background-opacity = 0.65
            theme = Config Theme
            """) { _ in
            controller.applyConfigContentsForTesting(otherValues)

            #expect(events { controller.loadConfigForTesting() } == [Event(
                name: .yenTerminalPresentationSettingsDidChange, fontSize: 17, notify: .unfocused, opacity: 0.65,
                theme: "Config Theme", shortcuts: controller.keybindEntries.count
            )])
        }
    }

    @Test func resetAllSettingsTellsTheTerminalOnceWithTheDefaults() throws {
        try withSettingsConfigFile { _ in
            let original = controller.captureSettingsStateForTesting()
            defer { controller.restoreSettingsStateForTesting(original) }
            // The first reset leaves only the values below to change.
            controller.resetAllSettingsToDefaultsForTesting()
            controller.applyConfigContentsForTesting(otherValues)
            controller.keybindEntries = []

            #expect(events { controller.resetAllSettingsToDefaultsForTesting() } == [Event(
                name: .yenTerminalPresentationSettingsDidChange, fontSize: 13, notify: .never, opacity: 1,
                theme: resetThemeSelection(controller), shortcuts: KeybindRegistry.defaults.count
            )])
        }
    }
}
