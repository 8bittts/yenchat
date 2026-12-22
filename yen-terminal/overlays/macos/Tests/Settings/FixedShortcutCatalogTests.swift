import Foundation
import Testing
@testable import YEN

@MainActor
struct FixedShortcutCatalogTests {
    private let fixed = KeybindRegistry.defaults.filter(\.isReservedFixed)

    @Test func tabSidebarShortcutLabelsMatchMacTabBehavior() {
        #expect(TabSidebarController.shortcutLabel(for: 0, totalTabs: 1) == "1")
        #expect(TabSidebarController.shortcutLabel(for: 7, totalTabs: 12) == "8")
        #expect(TabSidebarController.shortcutLabel(for: 8, totalTabs: 9) == "9")
        #expect(TabSidebarController.shortcutLabel(for: 8, totalTabs: 12) == nil)
        #expect(TabSidebarController.shortcutLabel(for: 11, totalTabs: 12) == "9")
        #expect(TabSidebarController.shortcutLabel(for: 12, totalTabs: 12) == nil)
        #expect(TabSidebarController.shortcutLabel(for: -1, totalTabs: 12) == nil)
    }

    @Test func theFixedShortcutsAreLockedAndSayWhy() {
        let layouts = fixed.filter { $0.action.hasPrefix("layout:") }
        let others = fixed.filter { !$0.action.hasPrefix("layout:") }

        #expect(others.map { "\($0.action) \($0.defaultTrigger.displayString)" } == [
            "yen_show_settings Cmd + ,",
            "yen_toggle_tab_sidebar Cmd + Shift + B",
            "yen_toggle_scratchpad Cmd + Shift + J",
            "yen_open_file_browser Cmd + Shift + O",
            "yen_dictation_push_to_talk Option + Space",
        ])
        #expect(layouts.map(\.action) == (1...10).map { "layout:\($0)" })
        // The keys 1 to 9 and 0 above the letters, on every keyboard layout.
        #expect(layouts.map(\.defaultTrigger.keyCode) == [18, 19, 20, 21, 23, 22, 26, 28, 25, 29])
        #expect(layouts.allSatisfy { $0.defaultTrigger.modifiers == KeyModifiers(cmd: true, option: true) })
        #expect(fixed.allSatisfy { !$0.isEditable && $0.lockDescription?.isEmpty == false })
    }

    @Test func noTwoDefaultsShareAShortcut() {
        let byTrigger = Dictionary(grouping: KeybindRegistry.defaults, by: \.defaultTrigger)
        #expect(byTrigger.values.filter { $0.count > 1 }.map { $0.map(\.action) } == [])
    }

    @Test func theRecorderRefusesTheFixedShortcutsAndFreesOptionSpaceWithoutDictation() {
        for entry in fixed {
            let withoutDictation: KeybindValidationError? =
                entry.action == "yen_dictation_push_to_talk" ? nil : .reservedFixedShortcut
            #expect(KeybindRegistry.validationError(for: entry.defaultTrigger, dictationEnabled: true)
                == .reservedFixedShortcut, "\(entry.action)")
            #expect(KeybindRegistry.validationError(for: entry.defaultTrigger, dictationEnabled: false)
                == withoutDictation, "\(entry.action)")
        }

        // A layout key is refused by its place, whatever character it types.
        let ampersand = KeyTrigger(modifiers: KeyModifiers(cmd: true, option: true), key: "&", keyCode: 18)
        #expect(KeybindRegistry.validationError(for: ampersand) == .reservedFixedShortcut)
        let shiftOnly = KeyTrigger(modifiers: KeyModifiers(shift: true), key: "j")
        #expect(KeybindRegistry.validationError(for: shiftOnly) == .missingRequiredModifier)
        let free = KeyTrigger(modifiers: KeyModifiers(cmd: true), key: "y")
        #expect(KeybindRegistry.validationError(for: free) == nil)
    }

    @Test(arguments: ["_docs/12-commands.md", "_docs/13-desktop-features.md"])
    func theDocumentNamesEachFixedShortcut(_ path: String) throws {
        let root = ProcessInfo.processInfo.environment["YEN_NATIVE_TEST_SOURCE_ROOT"].map { URL(fileURLWithPath: $0) }
            ?? URL(fileURLWithPath: #filePath + "/../../../../../..").standardizedFileURL
        let document = try String(contentsOf: root.appendingPathComponent(path), encoding: .utf8)
        let shortcuts = fixed.filter { !$0.action.hasPrefix("layout:") }.map(\.defaultTrigger.displayString)

        #expect((shortcuts + ["Cmd + Option + 1-0"]).filter { !document.contains($0) } == [])
    }
}
