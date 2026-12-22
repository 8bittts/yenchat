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

    // MARK: - Window border

    @Test func everyWindowBorderKeyIsDeclaredOnceAndRegistered() {
        let table = WindowBorderPreferences.table
        #expect(table.keys.count == 12)
        #expect(Set(table.keys).count == table.keys.count)
        #expect(Set(table.registeredDefaults.keys) == Set(table.keys))
        #expect(table.keys.allSatisfy { $0.hasPrefix("com.yenchat.yen.windowBorder.") })
    }

    @Test func aWindowBorderStateRoundTripsThroughTheTable() throws {
        let (defaults, suite) = try makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }

        // Every field differs from the default, so a field the table missed fails.
        let state = WindowBorderPreferenceState(
            enabled: true,
            scope: .focusedSplit,
            width: 4.5,
            radius: 17,
            colorMode: .matchTheme,
            focusedPalette: WindowBorderPalette.allCases.last!,
            unfocusedPalette: WindowBorderPalette.allCases.first!,
            effects: WindowBorderEffects(
                sparkEnabled: true,
                auraEnabled: true,
                auraColorHex: "#00AAFF",
                auraPulse: .fast,
                sparkSpeed: .superSlow
            )
        )
        let defaultState = WindowBorderPreferences.defaultState
        #expect(state.enabled != defaultState.enabled)
        #expect(state.scope != defaultState.scope)
        #expect(state.width != defaultState.width)
        #expect(state.radius != defaultState.radius)
        #expect(state.colorMode != defaultState.colorMode)
        #expect(state.focusedPalette != defaultState.focusedPalette)
        #expect(state.unfocusedPalette != defaultState.unfocusedPalette)
        #expect(state.effects.sparkEnabled != defaultState.effects.sparkEnabled)
        #expect(state.effects.auraEnabled != defaultState.effects.auraEnabled)
        #expect(state.effects.auraColorHex != defaultState.effects.auraColorHex)
        #expect(state.effects.auraPulse != defaultState.effects.auraPulse)
        #expect(state.effects.sparkSpeed != defaultState.effects.sparkSpeed)

        WindowBorderPreferences.store(state, in: defaults)

        #expect(WindowBorderPreferences.state(from: defaults) == state)
        for key in WindowBorderPreferences.table.keys {
            #expect(defaults.object(forKey: key) != nil, "\(key) was not written")
        }
    }

    @Test func anEmptyDomainReadsAsTheWindowBorderDefaults() throws {
        let (defaults, suite) = try makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }

        WindowBorderPreferences.registerDefaults(in: defaults)

        #expect(WindowBorderPreferences.state(from: defaults) == WindowBorderPreferences.defaultState)
    }

    @Test func storingOneWindowBorderFieldWritesOnlyItsKey() throws {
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

    @Test func aFieldWithNoPreferenceIsNotStored() throws {
        let (defaults, suite) = try makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }

        // `effects` as a whole has no key; only its five members do.
        #expect(!WindowBorderPreferences.table.store(\.effects, of: WindowBorderPreferences.defaultState, in: defaults))
        #expect(defaults.persistentDomain(forName: suite)?.isEmpty ?? true)
    }

    // MARK: - Workspace

    @Test func everyWorkspaceKeyIsDeclaredOnce() {
        let table = WorkspacePreferences.table
        #expect(table.keys.count == 8)
        #expect(Set(table.keys).count == table.keys.count)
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
        #expect(state.tabSidebarPresentationMode != defaultState.tabSidebarPresentationMode)
        #expect(state.paneStyle != defaultState.paneStyle)
        #expect(state.backgroundImageScope != defaultState.backgroundImageScope)

        WorkspacePreferences.store(state, in: defaults)

        #expect(WorkspacePreferences.state(from: defaults) == state)
    }

    @Test func anEmptyDomainReadsAsTheWorkspaceDefaults() throws {
        let (defaults, suite) = try makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }

        #expect(WorkspacePreferences.state(from: defaults) == WorkspacePreferences.defaultState)
    }

    @Test func storingOneWorkspaceFieldWritesOnlyItsKey() throws {
        let (defaults, suite) = try makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }

        var state = WorkspacePreferences.defaultState
        state.paneStyle = .compact
        state.scratchpadEnabled = false

        #expect(WorkspacePreferences.table.store(\.paneStyle, of: state, in: defaults))

        let written = Set(defaults.persistentDomain(forName: suite)?.keys.map { $0 } ?? [])
        #expect(written == [PaneStyle.preferenceKey])
        #expect(defaults.string(forKey: PaneStyle.preferenceKey) == "compact")
    }
}
