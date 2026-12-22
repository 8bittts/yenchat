import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct SettingsAppearanceControlsTests {
    @Test func scrollbarReadsConfigValuesAsSupportedChoices() {
        TestExclusiveLock.withLock(named: "settings-appearance-controls") {
            let controller = SettingsController.shared
            let originalScrollbarVisibility = controller.scrollbarVisibility

            defer {
                controller.scrollbarVisibility = originalScrollbarVisibility
            }

            // Case and outer spaces do not matter; an unknown value is the default.
            #expect(TerminalScrollbarVisibility(configValue: " NEVER ") == .never)
            #expect(TerminalScrollbarVisibility(configValue: "overlay") == .system)
            #expect(TerminalScrollbarVisibility(configValue: "") == .system)

            controller.applyConfigContentsForTesting(
                """
                scrollbar = LEGACY
                """
            )
            #expect(controller.scrollbarVisibility == .system)

            controller.applyConfigContentsForTesting(
                """
                scrollbar = NEVER
                """
            )
            #expect(controller.scrollbarVisibility == .never)
            #expect(
                controller.managedSettingsListForTesting().contains { key, value in
                    key == "scrollbar" && value == "never"
                }
            )
        }
    }

    @Test func backgroundOpacityNormalizesImportedAndProgrammaticValuesToSliderSteps() {
        TestExclusiveLock.withLock(named: "settings-appearance-controls") {
            let controller = SettingsController.shared
            let originalBackgroundOpacity = controller.backgroundOpacity

            defer {
                controller.backgroundOpacity = originalBackgroundOpacity
            }

            controller.applyConfigContentsForTesting(
                """
                background-opacity = 0.625
                """
            )
            #expect(controller.backgroundOpacity == 0.65)
            #expect(
                controller.managedSettingsListForTesting().contains { key, value in
                    key == "background-opacity" && value == "0.65"
                }
            )

            controller.backgroundOpacity = 0.104
            #expect(controller.backgroundOpacity == 0.1)

            controller.backgroundOpacity = 0.876
            #expect(controller.backgroundOpacity == 0.9)
            #expect(
                controller.managedSettingsListForTesting().contains { key, value in
                    key == "background-opacity" && value == "0.90"
                }
            )
        }
    }

    @Test func cursorStyleReadsConfigValuesAsSupportedChoices() {
        TestExclusiveLock.withLock(named: "settings-cursor-controls") {
            let controller = SettingsController.shared
            let originalCursorStyle = controller.cursorStyle
            let originalCursorBlink = controller.cursorBlink

            defer {
                controller.cursorStyle = originalCursorStyle
                controller.cursorBlink = originalCursorBlink
            }

            // Case and outer spaces do not matter; an unknown value is the default.
            #expect(TerminalCursorStyle(configValue: " UnderLine ") == .underline)
            #expect(TerminalCursorStyle(configValue: "beam") == .block)

            controller.applyConfigContentsForTesting("cursor-style = beam")
            #expect(controller.cursorStyle == .block)

            controller.applyConfigContentsForTesting(
                """
                cursor-style = BAR
                cursor-style-blink = true
                """
            )

            #expect(controller.cursorStyle == .bar)
            #expect(
                controller.managedSettingsListForTesting().contains { key, value in
                    key == "cursor-style" && value == "bar"
                }
            )
        }
    }

    @Test func cursorBlinkDefaultsInvalidRawConfigToEnabled() {
        TestExclusiveLock.withLock(named: "settings-cursor-controls") {
            let controller = SettingsController.shared
            let originalCursorStyle = controller.cursorStyle
            let originalCursorBlink = controller.cursorBlink

            defer {
                controller.cursorStyle = originalCursorStyle
                controller.cursorBlink = originalCursorBlink
            }

            controller.cursorBlink = false
            controller.applyConfigContentsForTesting(
                """
                cursor-style = block
                cursor-style-blink = maybe
                """
            )

            #expect(controller.cursorBlink)

            controller.applyConfigContentsForTesting(
                """
                cursor-style = block
                cursor-style-blink = FALSE
                """
            )

            #expect(!controller.cursorBlink)
            #expect(
                controller.managedSettingsListForTesting().contains { key, value in
                    key == "cursor-style-blink" && value == "false"
                }
            )
        }
    }

    @Test func windowPaddingNormalizesProgrammaticAndImportedValuesToSupportedRange() {
        TestExclusiveLock.withLock(named: "settings-padding-controls") {
            let controller = SettingsController.shared
            let originalWindowPaddingX = controller.windowPaddingX
            let originalWindowPaddingY = controller.windowPaddingY

            defer {
                controller.windowPaddingX = originalWindowPaddingX
                controller.windowPaddingY = originalWindowPaddingY
            }

            controller.windowPaddingX = -4
            #expect(controller.windowPaddingX == 0)

            controller.windowPaddingY = 72
            #expect(controller.windowPaddingY == 50)

            controller.applyConfigContentsForTesting(
                """
                window-padding-x = -3
                window-padding-y = 999
                """
            )

            #expect(controller.windowPaddingX == 0)
            #expect(controller.windowPaddingY == 50)
            #expect(
                controller.managedSettingsListForTesting().contains { key, value in
                    key == "window-padding-x" && value == "0"
                }
            )
            #expect(
                controller.managedSettingsListForTesting().contains { key, value in
                    key == "window-padding-y" && value == "50"
                }
            )
        }
    }

    @Test func windowPaddingDefaultsInvalidRawConfigToBaseline() {
        TestExclusiveLock.withLock(named: "settings-padding-controls") {
            let controller = SettingsController.shared
            let originalWindowPaddingX = controller.windowPaddingX
            let originalWindowPaddingY = controller.windowPaddingY

            defer {
                controller.windowPaddingX = originalWindowPaddingX
                controller.windowPaddingY = originalWindowPaddingY
            }

            controller.applyConfigContentsForTesting(
                """
                window-padding-x = nope
                window-padding-y = ???
                """
            )

            #expect(controller.windowPaddingX == 2)
            #expect(controller.windowPaddingY == 2)
        }
    }

    @Test func importedFontFamilyRefreshesPickerCatalogToKeepCurrentSelectionVisible() {
        TestExclusiveLock.withLock(named: "settings-typography") {
            let controller = SettingsController.shared
            let originalFontFamily = controller.fontFamily
            let originalFontSize = controller.fontSize
            let originalAvailableFonts = controller.availableFonts

            defer {
                controller.fontFamily = originalFontFamily
                controller.fontSize = originalFontSize
                controller.availableFonts = originalAvailableFonts
                SettingsController._testSetCachedMonospaceFonts(nil)
            }

            SettingsController._testSetCachedMonospaceFonts(["Menlo", "SF Mono"])
            controller.availableFonts = ["Menlo", "SF Mono"]

            controller.applyConfigContentsForTesting(
                """
                font-family = Custom Mono
                font-size = 14
                """
            )

            #expect(controller.fontFamily == "Custom Mono")
            #expect(controller.availableFonts == ["Custom Mono", "Menlo", "SF Mono"])

            controller.applyConfigContentsForTesting(
                """
                font-family = Menlo
                font-size = 14
                """
            )

            #expect(controller.fontFamily == "Menlo")
            #expect(controller.availableFonts == ["Menlo", "SF Mono"])
        }
    }

    /// The catalog takes a moment to build. A font set in the config file
    /// meanwhile must still be the picker's selection when the list appears.
    @Test func aFontReadWhileTheCatalogLoadsIsInThePicker() throws {
        let controller = SettingsController.shared
        let originalFontFamily = controller.fontFamily
        let originalAvailableFonts = controller.availableFonts
        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("yen-font-catalog-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        let configURL = tempRoot.appendingPathComponent("config.yen", isDirectory: false)
        try "font-family = Menlo\n".write(to: configURL, atomically: true, encoding: .utf8)
        SettingsController._testSetConfigPathOverride(configURL.path)
        SettingsController._testSetCachedMonospaceFonts(nil)
        controller.availableFonts = []
        defer {
            controller.hide()
            SettingsController._testSetConfigPathOverride(nil)
            controller.fontFamily = originalFontFamily
            controller.availableFonts = originalAvailableFonts
            try? FileManager.default.removeItem(at: tempRoot)
        }

        controller.show(pane: .appearance)
        let deadline = Date().addingTimeInterval(30)
        while controller._testHasShowRefreshTask, Date() < deadline {
            RunLoop.main.run(until: Date().addingTimeInterval(0.002))
        }
        RunLoop.main.run(until: Date().addingTimeInterval(0.002))
        controller.applyConfigContentsForTesting("font-family = No Such Mono\n")
        while controller.availableFonts.isEmpty, Date() < deadline {
            RunLoop.main.run(until: Date().addingTimeInterval(0.02))
        }

        #expect(controller.availableFonts.first == "No Such Mono")
        #expect(controller.availableFonts.contains("Menlo"))
    }

    @Test func fontSizeNormalizesImportedAndProgrammaticValuesToWholePointSteps() {
        TestExclusiveLock.withLock(named: "settings-typography") {
            let controller = SettingsController.shared
            let originalFontSize = controller.fontSize

            defer {
                controller.fontSize = originalFontSize
            }

            controller.applyConfigContentsForTesting(
                """
                font-size = 12.5
                """
            )

            #expect(controller.fontSize == 13)
            #expect(
                controller.managedSettingsListForTesting().contains { key, value in
                    key == "font-size" && value == "13"
                }
            )

            controller.fontSize = 17.5

            #expect(controller.fontSize == 18)
            #expect(
                controller.managedSettingsListForTesting().contains { key, value in
                    key == "font-size" && value == "18"
                }
            )
        }
    }
}
