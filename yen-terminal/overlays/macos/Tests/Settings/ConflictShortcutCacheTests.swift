import Foundation
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct ConflictShortcutCacheTests {
    private let controller = SettingsController.shared

    private func shortcut(_ app: String, _ action: String, _ trigger: KeyTrigger) -> ConflictDetector.AppShortcut {
        ConflictDetector.AppShortcut(appName: app, actionName: action, trigger: trigger)
    }

    /// Runs `body` as if this Mac had only `apps`, and then forgets the scan.
    private func withInstalledApps(_ apps: Set<String>, _ body: () throws -> Void) rethrows {
        ConflictDetector._testSetInstalledKnownAppBundleIDs(apps)
        defer {
            ConflictDetector._testSetInstalledKnownAppBundleIDs(nil)
            controller._testInvalidateConflictShortcutCache()
        }
        try body()
    }

    @Test func aScanIsKeptUntilTheInstalledAppsChange() {
        withInstalledApps(["dev.yen.before"]) {
            controller._testSetConflictShortcutCache(ConflictDetector.CachedShortcuts(
                systemShortcuts: [],
                appShortcuts: [shortcut("Kept App", "Copy", KeyTrigger(modifiers: KeyModifiers(cmd: true), key: "c"))],
                installedKnownAppBundleIDs: ["dev.yen.before"]
            ))
            #expect(controller._testLoadCurrentConflictShortcutCache().appShortcuts.map(\.appName) == ["Kept App"])

            ConflictDetector._testSetInstalledKnownAppBundleIDs(["dev.yen.after"])
            let scanned = controller._testLoadCurrentConflictShortcutCache()
            #expect(scanned.appShortcuts.isEmpty)
            #expect(scanned.installedKnownAppBundleIDs == ["dev.yen.after"])
        }
    }

    @Test func aConflictHasTheSameModifiersAndTheSameKeyOrPhysicalKey() {
        let command = KeyModifiers(cmd: true)
        let control = KeyModifiers(ctrl: true)
        let cache = ConflictDetector.CachedShortcuts(
            systemShortcuts: [
                .init(name: "Same Physical", trigger: KeyTrigger(modifiers: command, key: "q", keyCode: 0)),
                .init(name: "Other Physical", trigger: KeyTrigger(modifiers: command, key: "b", keyCode: 11)),
                .init(name: "Other Modifier", trigger: KeyTrigger(modifiers: control, key: "a", keyCode: 0)),
            ],
            appShortcuts: [
                shortcut("Match App", "Match Action", KeyTrigger(modifiers: command, key: "a")),
                shortcut("Control App", "Control Action", KeyTrigger(modifiers: control, key: "a")),
            ],
            installedKnownAppBundleIDs: []
        )

        let target = KeyTrigger(modifiers: command, key: "a", keyCode: 0)
        #expect(ConflictDetector.conflicts(for: target, using: cache).map(\.description) == [
            "macOS: Same Physical uses Cmd + Q",
            "Match App: Match Action uses Cmd + A",
        ])
    }

    @Test func aChangedOrResetShortcutShowsTheConflictsOfItsNewKeys() throws {
        try withSettingsConfigFile { _ in
            try withInstalledApps(["dev.yen.clipboard"]) {
                controller.keybindEntries = KeybindRegistry.defaults
                defer { controller.resetKeybindReloadStateForTesting() }
                let paste = try #require(KeybindRegistry.defaults.first { $0.action == "paste_from_clipboard" && $0.isEditable })
                let replacement = KeyTrigger(modifiers: KeyModifiers(cmd: true, option: true), key: "c")
                controller._testSetConflictShortcutCache(ConflictDetector.CachedShortcuts(
                    systemShortcuts: [],
                    appShortcuts: [
                        shortcut("Clipboard App", "History", replacement),
                        shortcut("Clipboard App", "Paste", paste.defaultTrigger),
                    ],
                    installedKnownAppBundleIDs: ["dev.yen.clipboard"]
                ))
                @MainActor func shown() -> KeybindEntry? {
                    controller.keybindEntries.first { $0.stableId == paste.stableId }
                }

                #expect(controller.updateKeybind(stableId: paste.stableId, trigger: replacement) == .recorded)
                #expect(shown()?.conflicts.map(\.description) == ["Clipboard App: History uses Cmd + Option + C"])

                controller.resetKeybind(stableId: paste.stableId)
                #expect(shown()?.currentTrigger == paste.defaultTrigger)
                #expect(shown()?.isUserOverride == false)
                #expect(shown()?.conflicts.map(\.description) == ["Clipboard App: Paste uses Cmd + V"])
            }
        }
    }
}
