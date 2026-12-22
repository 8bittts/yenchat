import Foundation
import Testing
@testable import YEN

/// `SettingsConfigMergeTests` holds the table of what each control reads and writes.
@MainActor
@Suite(.serialized)
struct SettingsAppearanceControlsTests {
    private let controller = SettingsController.shared

    @Test func aControlKeepsItsValueOnAStepAndInItsRange() throws {
        try withSettingsConfigFile { _ in
            controller.backgroundOpacity = 0.104
            #expect(controller.backgroundOpacity == 0.1)
            controller.backgroundOpacity = 0.876
            #expect(controller.backgroundOpacity == 0.9)
            controller.fontSize = 17.5
            #expect(controller.fontSize == 18)
            controller.fontSize = 33
            #expect(controller.fontSize == 32)
            controller.windowPaddingX = -4
            #expect(controller.windowPaddingX == 0)
            controller.windowPaddingY = 72
            #expect(controller.windowPaddingY == 50)
        }
    }

    @Test func theFontPickerListsTheFontInUse() {
        controller._testSetMonospaceFonts(["Menlo", "SF Mono"])
        defer {
            controller._testSetMonospaceFonts([])
            controller.loadConfigForTesting()
        }

        controller.applyConfigContentsForTesting("font-family = Custom Mono")
        #expect(controller.availableFonts == ["Custom Mono", "Menlo", "SF Mono"])
        controller.applyConfigContentsForTesting("font-family = Menlo")
        #expect(controller.availableFonts == ["Menlo", "SF Mono"])
    }

    /// The catalog takes a moment to build. A font set in the config file
    /// meanwhile must still be the picker's selection when the list appears.
    @Test func aFontReadWhileTheCatalogLoadsIsInThePicker() async throws {
        controller._testSetMonospaceFonts([])
        defer {
            controller.hide()
            controller.loadConfigForTesting()
        }

        controller.show(pane: .appearance)
        let deadline = Date().addingTimeInterval(30)
        while !controller._testHasDeferredFontLoadTask, Date() < deadline {
            try await Task.sleep(for: .milliseconds(2))
        }
        // The load reads the font list off the main thread; it has not come back yet.
        controller.applyConfigContentsForTesting("font-family = No Such Mono\n")
        #expect(controller.availableFonts.isEmpty)
        while controller.availableFonts.isEmpty, Date() < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }

        #expect(controller.availableFonts.first == "No Such Mono")
        #expect(controller.availableFonts.contains("Menlo"))
    }
}
