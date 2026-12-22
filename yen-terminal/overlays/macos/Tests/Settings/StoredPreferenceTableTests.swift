import Foundation
import Testing
@testable import YEN

/// The window border and workspace preferences are each declared in one table.
/// These tests hold the table to the contract its four users rely on.
struct StoredPreferenceTableTests {
    /// Each test has its own suite, because macOS keeps a file for each name and these tests can run at the same time.
    private func makeDefaults(_ test: String = #function) throws -> (defaults: UserDefaults, suite: String) {
        let suite = "com.yenchat.yen.tests.storedPreference.\(test.prefix { $0 != "(" })"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        return (defaults, suite)
    }

    /// The fields that hold the same value in both states. A field the table missed
    /// reads as its default, so a round trip proves something only without them.
    private func sameFields<State>(_ lhs: State, _ rhs: State) -> [String] {
        zip(Mirror(reflecting: lhs).children, Mirror(reflecting: rhs).children)
            .filter { String(describing: $0.value) == String(describing: $1.value) }
            .compactMap(\.0.label)
    }

    @Test func everyKeyIsDeclaredOnceAndEveryBorderKeyIsRegistered() {
        let border = WindowBorderPreferences.table
        let keys = border.keys + WorkspacePreferences.table.keys
        #expect(Set(keys).count == keys.count)
        #expect(Set(border.registeredDefaults.keys) == Set(border.keys))
    }

    @Test func aWindowBorderStateRoundTripsThroughTheTable() throws {
        let (defaults, suite) = try makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }

        let state = WindowBorderPreferenceState(
            enabled: true,
            scope: .focusedSplit,
            width: 4.5,
            radius: 17,
            colorMode: .matchTheme,
            focusedPalette: .graphite,
            unfocusedPalette: .sunrise,
            effects: WindowBorderEffects(
                sparkEnabled: true,
                auraEnabled: true,
                auraColorHex: "#00AAFF",
                auraPulse: .fast,
                sparkSpeed: .superSlow
            )
        )
        #expect(sameFields(state, WindowBorderPreferences.defaultState) == [])
        #expect(sameFields(state.effects, WindowBorderPreferences.defaultState.effects) == [])

        WindowBorderPreferences.store(state, in: defaults)

        #expect(WindowBorderPreferences.state(from: defaults) == state)
    }

    @Test func aWorkspaceStateRoundTripsThroughTheTable() throws {
        let (defaults, suite) = try makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }

        let defaultState = WorkspacePreferences.defaultState
        let state = WorkspacePreferenceState(
            tabSidebarEnabled: !defaultState.tabSidebarEnabled,
            tabSidebarPresentationMode: .persistent,
            tabSidebarPersistentVisible: !defaultState.tabSidebarPersistentVisible,
            paneStyle: .compact,
            splitPaneLabelsEnabled: !defaultState.splitPaneLabelsEnabled,
            splitPaneWorktreeNamingEnabled: !defaultState.splitPaneWorktreeNamingEnabled,
            scratchpadEnabled: !defaultState.scratchpadEnabled,
            backgroundImageScope: .wholeWindow
        )
        #expect(sameFields(state, defaultState) == [])

        WorkspacePreferences.store(state, in: defaults)

        #expect(WorkspacePreferences.state(from: defaults) == state)
    }

    @Test func anEmptyDomainReadsAsTheDefaults() throws {
        let (defaults, suite) = try makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }

        #expect(WorkspacePreferences.state(from: defaults) == WorkspacePreferences.defaultState)
        WindowBorderPreferences.registerDefaults(in: defaults)
        #expect(WindowBorderPreferences.state(from: defaults) == WindowBorderPreferences.defaultState)
    }

    @Test func aValueNoBuildWroteReadsAsTheDefaultOrTheNearestStep() throws {
        let (defaults, suite) = try makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        for key in WindowBorderPreferences.table.keys + WorkspacePreferences.table.keys {
            defaults.set("not-a-choice", forKey: key)
        }
        defaults.set(-99.0, forKey: WindowBorderPreferences.widthPreferenceKey)
        defaults.set(12.6, forKey: WindowBorderPreferences.radiusPreferenceKey)

        var border = WindowBorderPreferences.defaultState
        border.width = 1
        border.radius = 13
        #expect(WindowBorderPreferences.state(from: defaults) == border)
        #expect(WorkspacePreferences.state(from: defaults) == WorkspacePreferences.defaultState)
    }

    @Test func storingOneFieldWritesOnlyItsKey() throws {
        let (defaults, suite) = try makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }

        var state = WindowBorderPreferences.defaultState
        state.effects.sparkSpeed = .fast
        state.width = 6

        #expect(WindowBorderPreferences.table.store(\.effects.sparkSpeed, of: state, in: defaults))

        let written = Set(defaults.persistentDomain(forName: suite)?.keys.map { $0 } ?? [])
        #expect(written == [WindowBorderPreferences.sparkSpeedPreferenceKey])
        #expect(defaults.string(forKey: WindowBorderPreferences.sparkSpeedPreferenceKey) == "fast")
    }
}
