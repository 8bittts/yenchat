import Combine
import Foundation
import Testing
@testable import YEN

@Suite(.serialized)
@MainActor
struct TerminalPresentationSettingsTests {
    @Test func runtimeCacheInvalidatesGenerationSettingsPathAndMode() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("yen-runtime-keys-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let cache = TerminalBackgroundRuntimeConfigCache()
        let firstGeneration = YEN.Config(config: nil)
        let secondGeneration = YEN.Config(config: nil)
        let baseline = TerminalPresentationSettings.Snapshot.capture(from: .shared)
        let changed = TerminalPresentationSettings.Snapshot(
            backgroundImagePath: baseline.backgroundImagePath, backgroundImageScope: baseline.backgroundImageScope,
            backgroundOpacity: baseline.backgroundOpacity == 0.5 ? 0.7 : 0.5,
            wholeWindowBackgroundImageEnabled: baseline.wholeWindowBackgroundImageEnabled,
            windowBorderEnabled: baseline.windowBorderEnabled, windowBorderScope: baseline.windowBorderScope,
            windowBorderWidth: baseline.windowBorderWidth, windowBorderRadius: baseline.windowBorderRadius,
            windowBorderFocusedGradient: baseline.windowBorderFocusedGradient,
            windowBorderUnfocusedGradient: baseline.windowBorderUnfocusedGradient)
        var loads = 0
        func resolve(_ generation: YEN.Config, _ snapshot: TerminalPresentationSettings.Snapshot,
                     _ name: String, _ whole: Bool) throws -> YEN.Config {
            let path = root.appendingPathComponent(name)
            return try cache.resolve(sourceConfig: generation, snapshot: snapshot, runtimePath: path.path,
                useWholeWindowOverride: whole) {
                loads += 1
                try "background-opacity = \(whole ? 0 : snapshot.backgroundOpacity)\n"
                    .write(to: path, atomically: true, encoding: .utf8)
                return YEN.Config(at: path.path)
            }
        }
        let first = try resolve(firstGeneration, baseline, "a.yen", true)
        #expect(first === (try resolve(firstGeneration, baseline, "a.yen", true)))
        #expect(loads == 1)
        _ = try resolve(secondGeneration, baseline, "a.yen", true)
        #expect(loads == 2)
        _ = try resolve(secondGeneration, changed, "a.yen", true)
        #expect(loads == 3)
        _ = try resolve(secondGeneration, changed, "b.yen", true)
        #expect(loads == 4)
        let restored = try resolve(secondGeneration, changed, "b.yen", false)
        #expect(restored.loaded)
        #expect(loads == 5)
        // The restoring window removes the transient file after applying it.
        try FileManager.default.removeItem(at: root.appendingPathComponent("b.yen"))
        #expect(restored === (try resolve(secondGeneration, changed, "b.yen", false)))
        #expect(loads == 5)
    }

    @Test func runtimeCacheRetriesFailedLoadsAndReleasesOldGenerations() throws {
        enum Failure: Error { case write }
        let cache = TerminalBackgroundRuntimeConfigCache()
        let snapshot = TerminalPresentationSettings.Snapshot.capture(from: .shared)
        var generation: YEN.Config? = YEN.Config(config: nil)
        weak let previousGeneration = generation
        var loads = 0
        for _ in 0..<2 {
            let failed = cache.resolve(sourceConfig: generation!, snapshot: snapshot, runtimePath: "/fixture",
                useWholeWindowOverride: true) {
                loads += 1
                return YEN.Config(config: nil)
            }
            #expect(!failed.loaded)
        }
        #expect(loads == 2)
        #expect(throws: Failure.self) {
            try cache.resolve(sourceConfig: generation!, snapshot: snapshot, runtimePath: "/fixture",
                useWholeWindowOverride: true) { throw Failure.write }
        }
        let path = FileManager.default.temporaryDirectory.appendingPathComponent("yen-runtime-retry-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: path) }
        try "background-opacity = 0.0\n".write(to: path, atomically: true, encoding: .utf8)
        let loaded = cache.resolve(sourceConfig: generation!, snapshot: snapshot, runtimePath: "/fixture",
            useWholeWindowOverride: true) {
            loads += 1
            return YEN.Config(at: path.path)
        }
        #expect(loaded.loaded)
        #expect(loads == 3)
        generation = nil
        #expect(previousGeneration != nil)
        _ = cache.resolve(sourceConfig: YEN.Config(config: nil), snapshot: snapshot, runtimePath: "/fixture",
            useWholeWindowOverride: true) { loaded }
        #expect(previousGeneration == nil)
    }

    /// Counts how often an observer tells its views to redraw.
    private final class Redraws {
        private(set) var count = 0
        private var subscription: AnyCancellable?

        init(of observer: some ObservableObject) {
            subscription = observer.objectWillChange.sink { [weak self] _ in self?.count += 1 }
        }
    }

    @Test func aPaneSwitchRedrawsNoTerminal() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let terminals = TerminalPresentationSettings(settingsController: settings.controller)
        let paneLabels = SplitPaneLabelSettings(settingsController: settings.controller)
        let redraws = [Redraws(of: terminals), Redraws(of: paneLabels)]

        settings.controller.selectedSettingsPane = .shortcuts
        drainMainRunLoop()

        #expect(redraws.map(\.count) == [0, 0])
    }

    @Test func everyBorderChangeReachesTheTerminals() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        let terminals = TerminalPresentationSettings(settingsController: controller)
        func redraws(after change: () -> Void) -> Int {
            let redraws = Redraws(of: terminals)
            change()
            drainMainRunLoop()
            return redraws.count
        }

        #expect(redraws { controller.windowBorderEnabled = true } == 1)
        #expect(terminals.snapshot.windowBorderEnabled)
        #expect(redraws { controller.windowBorderFocusedPalette = .ocean } == 1)
        #expect(rgb(terminals.snapshot.windowBorderFocusedGradient.startColor) == [14, 165, 233])
        #expect(redraws { controller.windowBorderSparkEnabled = true } == 1)
        #expect(redraws { controller.windowBorderAuraEnabled = true } == 1)
        #expect(redraws { controller.windowBorderAuraColorHex = "#22C55E" } == 1)
        #expect(terminals.snapshot.windowBorderEffects == WindowBorderEffects(
            sparkEnabled: true,
            auraEnabled: true,
            auraColorHex: "#22C55E"
        ))
    }

    @Test func worktreeNamingStaysOffWhileSplitLabelsAreOff() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        controller.splitPaneLabelsEnabled = false
        controller.splitPaneWorktreeNamingEnabled = true
        let paneLabels = SplitPaneLabelSettings(settingsController: controller)

        // The stored preference is on, but the parent toggle gates it.
        #expect(!paneLabels.isEnabled)
        #expect(!paneLabels.isWorktreeNamingEnabled)

        controller.splitPaneLabelsEnabled = true
        drainMainRunLoop()

        #expect(paneLabels.isEnabled)
        #expect(paneLabels.isWorktreeNamingEnabled)
    }
}
