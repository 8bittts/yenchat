import AppKit
import SwiftUI
import Testing
@testable import YEN

@MainActor
struct SettingsPaneTests {
    @Test func panesRemainStableAndOrdered() {
        #expect(SettingsPane.allCases.map(\.title) == [
            "Appearance", "General", "Notifications", "Dictation", "Shortcuts",
        ])
        // The stored names; changing one forgets every user's last pane.
        #expect(SettingsPane.allCases.map(\.rawValue) == [
            "appearance", "general", "notifications", "dictation", "shortcuts",
        ])
    }

    @Test func lastShownPaneIsRememberedAcrossLaunches() throws {
        let suiteName = "com.yenchat.yen.tests.settings-pane-last-shown"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        defer { defaults.removePersistentDomain(forName: suiteName) }

        // Nothing stored, or a name this build does not know: Appearance.
        #expect(SettingsPane.lastShown(defaults: defaults) == .appearance)
        defaults.set("advanced", forKey: SettingsPane.lastPaneDefaultsKey)
        #expect(SettingsPane.lastShown(defaults: defaults) == .appearance)

        for pane in SettingsPane.allCases {
            pane.rememberAsLastShown(defaults: defaults)
            #expect(SettingsPane.lastShown(defaults: defaults) == pane)
        }
    }

    @Test func choosingAPaneRemembersIt() throws {
        let suiteName = "com.yenchat.yen.tests.settings-pane-choosing"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        let controller = SettingsController.shared
        let originalPane = controller.selectedSettingsPane
        let originalStore = controller.lastPaneDefaults
        defer {
            controller.lastPaneDefaults = originalStore
            controller.selectedSettingsPane = originalPane
            defaults.removePersistentDomain(forName: suiteName)
        }

        controller.lastPaneDefaults = defaults
        let target: SettingsPane = originalPane == .notifications ? .general : .notifications
        controller.selectedSettingsPane = target

        #expect(SettingsPane.lastShown(defaults: defaults) == target)
    }

    @Test func everyPaneAndEverySeverityHasItsOwnSymbol() {
        let severities: [SettingsStatusSeverity] = [.success, .info, .warning, .error]
        let notices = severities.map { SettingsStudioStatusNotice.symbolName(for: $0) }
        for symbols in [SettingsPane.allCases.map(\.symbolName), notices] {
            #expect(Set(symbols).count == symbols.count)
            for symbol in symbols {
                #expect(NSImage(systemSymbolName: symbol, accessibilityDescription: nil) != nil, "\(symbol)")
            }
        }
    }

    @Test func tabSidebarChoiceMapsTheEnabledFlagAndTheMode() {
        #expect(SettingsTabSidebarChoice(enabled: false, mode: .transient) == .off)
        #expect(SettingsTabSidebarChoice(enabled: false, mode: .persistent) == .off)
        #expect(SettingsTabSidebarChoice(enabled: true, mode: .transient) == .floating)
        #expect(SettingsTabSidebarChoice(enabled: true, mode: .persistent) == .docked)
    }

    @Test func borderWeightSnapsAStoredWidthToTheNearestSegment() {
        #expect(SettingsBorderWeight.nearest(to: 1.0) == .thin)
        #expect(SettingsBorderWeight.nearest(to: 2.0) == .regular)
        #expect(SettingsBorderWeight.nearest(to: 4.0) == .thick)
        // Widths an older build could store still select a segment.
        #expect(SettingsBorderWeight.nearest(to: 1.4) == .thin)
        #expect(SettingsBorderWeight.nearest(to: 2.5) == .regular)
        #expect(SettingsBorderWeight.nearest(to: 8.0) == .thick)
        for weight in SettingsBorderWeight.allCases {
            #expect(WindowBorderPreferences.widthRange.contains(weight.rawValue))
        }
    }

    @Test(arguments: [
        (true, false, false, [.color, .scope, .weight, .spark, .aura]),
        (true, true, false, [.color, .scope, .weight, .spark, .sparkSpeed, .aura]),
        (true, false, true, [.color, .scope, .weight, .spark, .aura, .auraColor, .auraPulse]),
        (true, true, true, [.color, .scope, .weight, .spark, .sparkSpeed, .aura, .auraColor, .auraPulse]),
        // A hidden border hides its effects, whatever they are set to.
        (false, true, true, []),
    ] as [(Bool, Bool, Bool, [SettingsBorderRow])])
    func theBorderSectionShowsTheRowsOfWhatIsOn(border: Bool, spark: Bool, aura: Bool, rows: [SettingsBorderRow]) {
        #expect(SettingsAppearancePane.borderRows(enabled: border, sparkEnabled: spark, auraEnabled: aura) == rows)
    }

    @Test func theBorderHintsNameTheScopeAndWhatStopsTheMotion() {
        #expect(SettingsAppearancePane.borderHint(scope: .window).contains("the window"))
        #expect(SettingsAppearancePane.borderHint(scope: .focusedSplit).contains("the focused pane"))
        for hint in [SettingsAppearancePane.sparkHint, SettingsAppearancePane.auraHint] {
            #expect(hint(.reduceMotion).hasPrefix("Reduce Motion is on"))
            #expect(hint(.lowPowerMode).hasPrefix("Low Power Mode is on"))
            #expect(!hint(.none).contains(" is on"))
        }
    }

    @Test func everyPaneSegmentedControlHasTheHeightOfASegmentedPicker() {
        // The Border rows mix SwiftUI segmented pickers (Color, Outline,
        // Weight) with SettingsSegmentedControl (Spark Speed); a pane control
        // must stand exactly as tall as the pickers beside it.
        let picker = NSHostingView(rootView: Picker("Weight", selection: .constant(1)) {
            Text("Thin").tag(0)
            Text("Regular").tag(1)
        }
        .pickerStyle(.segmented)
        .labelsHidden())
        let control = NSHostingView(rootView: SettingsSegmentedControl(
            accessibilityLabel: "Border Spark Speed",
            segments: WindowBorderSparkSpeed.allCases.map { SettingsSegment(value: $0, title: $0.displayName) },
            selection: .constant(WindowBorderSparkSpeed.medium)
        )
        .frame(width: 320))
        #expect(picker.fittingSize.height > 0)
        #expect(control.fittingSize.height == picker.fittingSize.height)
    }

    /// A pane shows both kinds one above the other, so macOS colors the selected segment of both.
    @Test func everySegmentedControlHasTheSelectionColorOfASegmentedPicker() throws {
        func segmentedControl(in view: NSView) -> NSSegmentedControl? {
            view as? NSSegmentedControl ?? view.subviews.lazy.compactMap(segmentedControl).first
        }
        func hosted(_ content: some View) throws -> NSSegmentedControl {
            let host = NSHostingView(rootView: content.frame(width: 320))
            host.frame = NSRect(origin: .zero, size: host.fittingSize)
            host.layoutSubtreeIfNeeded()
            return try #require(segmentedControl(in: host))
        }
        let picker = try hosted(Picker("Pane Style", selection: .constant(1)) {
            Text("Comfortable").tag(1)
            Text("Compact").tag(2)
        }
        .pickerStyle(.segmented))
        let control = try hosted(SettingsSegmentedControl(
            accessibilityLabel: "Settings Pane",
            segments: [SettingsSegment(value: 1, title: "General"), SettingsSegment(value: 2, title: "Shortcuts")],
            selection: .constant(1)
        ))
        #expect(control.selectedSegmentBezelColor == picker.selectedSegmentBezelColor)
    }

    @Test func resetAllAlertNamesTheBackgroundImageOnlyWhenThereIsOne() {
        let plain = SettingsController.resetAllAlertMessage(hasBackgroundImage: false)
        let withImage = SettingsController.resetAllAlertMessage(hasBackgroundImage: true)
        #expect(!plain.contains("background image"))
        #expect(withImage.contains("removes the stored background image"))
        for message in [plain, withImage] {
            #expect(message.contains("cannot undo"))
        }
    }

    @Test func themePaletteParsesTheSixAccentColorsAndKeepsFallbacks() {
        let contents = """
        background = #101010
        palette = 0=#000000
        palette = 1=#ff0000
        palette = 2 = #00ff00
        palette = 6=#00ffff
        palette = 7=#ffffff
        palette = 3=not-a-color
        """
        let colors = SettingsStudioPalette.parse(contents: contents)
        #expect(colors.count == 6)
        #expect(rgb(colors[0]) == [255, 0, 0])
        #expect(rgb(colors[1]) == [0, 255, 0])
        #expect(rgb(colors[5]) == [0, 255, 255])
        // Missing and malformed entries keep the fallback at that position.
        #expect(rgb(colors[2]) == rgb(SettingsStudioPalette.fallback[2]))
        #expect(rgb(colors[3]) == rgb(SettingsStudioPalette.fallback[3]))
        #expect(SettingsStudioPalette.parse(contents: "").map(rgb) == SettingsStudioPalette.fallback.map(rgb))
    }

    @Test func previewThemeFallsBackWhenTheSelectionIsNotInTheCatalog() {
        #expect(SettingsStudioTheme.resolve(selectedTheme: "No Such Theme", in: []) == .fallback)
        #expect(SettingsStudioTheme.resolve(selectedTheme: "", in: []) == .fallback)
    }

    @Test func theEngineAcceptsEveryChoiceSettingsOffers() throws {
        let choices = TerminalCursorStyle.allCases.map { "cursor-style = \($0.rawValue)" }
            + TerminalScrollbarVisibility.allCases.map { "scrollbar = \($0.rawValue)" }
            + CommandFinishNotificationMode.allCases.map { "notify-on-command-finish = \($0.rawValue)" }
        #expect(try TemporaryConfig(choices.joined(separator: "\n")).shownErrors.isEmpty)
        #expect(try TemporaryConfig("cursor-style = sideways").shownErrors.count == 1)
    }

    @Test func commandFinishWarningsShowOnlyWhenAnAlertCannotArrive() {
        // Permission is off and a delivery method is chosen: the alert is silent.
        #expect(CommandFinishNotificationMode.always.needsPermissionWarning(
            notifyDeliveryEnabled: true,
            bellDeliveryEnabled: false,
            notificationAuthorizationAllowsDelivery: false
        ))
        #expect(CommandFinishNotificationMode.unfocused.needsPermissionWarning(
            notifyDeliveryEnabled: false,
            bellDeliveryEnabled: true,
            notificationAuthorizationAllowsDelivery: false
        ))
        #expect(!CommandFinishNotificationMode.always.needsPermissionWarning(
            notifyDeliveryEnabled: true,
            bellDeliveryEnabled: true,
            notificationAuthorizationAllowsDelivery: true
        ))
        #expect(!CommandFinishNotificationMode.never.needsPermissionWarning(
            notifyDeliveryEnabled: true,
            bellDeliveryEnabled: true,
            notificationAuthorizationAllowsDelivery: false
        ))

        // Alerts are on with no delivery method chosen.
        #expect(CommandFinishNotificationMode.always.needsDeliveryWarning(
            bellDeliveryEnabled: false,
            notificationDeliveryEnabled: false
        ))
        #expect(!CommandFinishNotificationMode.always.needsDeliveryWarning(
            bellDeliveryEnabled: true,
            notificationDeliveryEnabled: false
        ))
        #expect(!CommandFinishNotificationMode.never.needsDeliveryWarning(
            bellDeliveryEnabled: false,
            notificationDeliveryEnabled: false
        ))
    }

    /// `tests/415-selection-accent-contrast.test.ts` holds when the outline shows and every contrast ratio.
    @Test func aSelectedRowKeepsItsAccentTintAndGainsAReadableOutline() {
        let plain = OverlayAccentSelection.style(increasedContrast: false, differentiateWithoutColor: false)
        let outlined = OverlayAccentSelection.style(increasedContrast: true, differentiateWithoutColor: false)
        #expect(plain.fill == Color.selectionAccent.opacity(OverlayAccentSelection.fillOpacity))
        #expect(outlined.fill == plain.fill)
        #expect(outlined.outline == Color.selectionAccentText)
    }
}
