import Foundation

/// What the theme catalog needs from the settings model.
@MainActor
protocol SettingsThemeCatalogHost: AnyObject {
    var themeCatalogSelectedTheme: String { get }
    var themeCatalogSettingsWindowIsVisible: Bool { get }

    /// The catalog or the resolved active theme changed what the terminals show.
    func themeCatalogDidChangePresentation()
}

/// The theme catalog Settings shows: the themes on disk, the load that builds
/// them off the main thread, and the theme the selected name resolves to.
@MainActor
@Observable
final class SettingsThemeCatalogStore {
    /// A visible Settings window reloads the catalog at most this often.
    private static let reloadMinimumIntervalSeconds: CFAbsoluteTime = 12.0

    @ObservationIgnored weak var host: SettingsThemeCatalogHost?

    var availableThemes: [ThemeInfo] = [] {
        didSet {
            host?.themeCatalogDidChangePresentation()
        }
    }
    private(set) var isLoading = false
    private var resolvedActiveThemeInfo: ThemeInfo?

    @ObservationIgnored private var snapshot: ThemeCatalogSnapshot = .empty
    /// False until a build applies; while the first load is in flight, it
    /// resolves the selected theme when it applies.
    @ObservationIgnored private var hasSnapshot = false
    @ObservationIgnored private var loadTask: Task<Void, Never>?
    @ObservationIgnored private var loadTaskGeneration: UInt64 = 0
    @ObservationIgnored private var lastReloadAt: CFAbsoluteTime = 0
    @ObservationIgnored private let deferredLoadTask = GenerationalMainActorTask()
#if DEBUG
    @ObservationIgnored private var testPathsOverride: ThemeCatalogPaths?
#endif

    private var paths: ThemeCatalogPaths {
#if DEBUG
        if let testPathsOverride {
            return testPathsOverride
        }
#endif
        return .live()
    }

    /// The theme the selected name stands for: its catalog entry, or the theme
    /// resolved from disk while the catalog does not list it.
    var activeThemeInfo: ThemeInfo? {
        let selectedThemeKey = SettingsController.normalizedThemeLookupKey(host?.themeCatalogSelectedTheme ?? "")
        guard !selectedThemeKey.isEmpty else { return nil }
        if let catalogTheme = availableThemes.first(where: {
            SettingsController.normalizedThemeLookupKey($0.name) == selectedThemeKey
        }) {
            return catalogTheme
        }
        guard let resolvedActiveThemeInfo else { return nil }
        return SettingsController.normalizedThemeLookupKey(resolvedActiveThemeInfo.name) == selectedThemeKey
            ? resolvedActiveThemeInfo
            : nil
    }

    // MARK: - Scheduled Reload

    var hasScheduledReload: Bool { deferredLoadTask.isScheduled }

    private func scheduleReload() {
        deferredLoadTask.run(
            shouldProceed: { [weak self] in self?.host?.themeCatalogSettingsWindowIsVisible == true }
        ) { [weak self] _ in
            self?.loadAsync()
        }
    }

    func scheduleReloadIfNeeded() {
        guard loadTask == nil else { return }
        if availableThemes.isEmpty
            || CFAbsoluteTimeGetCurrent() - lastReloadAt >= Self.reloadMinimumIntervalSeconds {
            scheduleReload()
        }
    }

    func cancelScheduledReload() {
        deferredLoadTask.cancel()
    }

    /// Cancels the scheduled reload and the load in flight.
    func cancelLoads() {
        deferredLoadTask.cancel()
        loadTask?.cancel()
        loadTask = nil
    }

    // MARK: - Load

    /// Starts the first build off the main thread, so an opening Settings window
    /// shows the loading state instead of an empty list.
    func loadIfNeeded() {
        guard !hasSnapshot, loadTask == nil else { return }
        loadAsync()
    }

    func load() {
        loadTask?.cancel()
        loadTask = nil
        loadTaskGeneration &+= 1
        isLoading = false
        apply(SettingsThemeCatalog.buildSnapshot(from: paths))
    }

    func loadAsync() {
        loadTask?.cancel()
        loadTaskGeneration &+= 1
        let generation = loadTaskGeneration
        let paths = paths

        isLoading = true
        loadTask = Task { @MainActor [weak self] in
            guard let self else { return }
            defer {
                if self.loadTaskGeneration == generation {
                    self.loadTask = nil
                    self.isLoading = false
                }
            }

            let snapshotTask = Task.detached(priority: .userInitiated) {
                SettingsThemeCatalog.buildSnapshot(from: paths)
            }
            let built = await withTaskCancellationHandler(operation: {
                await snapshotTask.value
            }, onCancel: {
                snapshotTask.cancel()
            })

            guard !Task.isCancelled,
                  self.loadTaskGeneration == generation else { return }
            self.apply(built)
        }
    }

    private func apply(
        _ newSnapshot: ThemeCatalogSnapshot,
        markReloadAt: Bool = true
    ) {
        snapshot = newSnapshot
        hasSnapshot = true
        resolvedActiveThemeInfo = SettingsThemeCatalog.resolveThemeInfo(
            named: host?.themeCatalogSelectedTheme ?? "",
            in: newSnapshot
        )
        availableThemes = newSnapshot.visibleThemes
        if markReloadAt {
            lastReloadAt = CFAbsoluteTimeGetCurrent()
        }
    }

    var defaultThemeSelection: String {
        let directories = paths
        guard let name = SettingsThemeCatalog.resolveThemeInfo(
            named: ThemeConfigRepair.defaultThemeName,
            in: currentSnapshot()
        )?.configReference else { return "" }
        // Permissions can change without changing the directory timestamp used by the catalog.
        return ThemeConfigRepair.canLoadTheme(
            name,
            userDirectory: directories.userThemesDirectory,
            bundledDirectory: directories.themesDirectory
        ) ? name : ""
    }

    func currentSnapshot() -> ThemeCatalogSnapshot {
        let paths = paths
        if SettingsThemeCatalog.directoryState(of: paths) == snapshot.directoryState {
            return snapshot
        }

        let rebuilt = SettingsThemeCatalog.buildSnapshot(from: paths)
        apply(rebuilt, markReloadAt: false)
        return rebuilt
    }

    // MARK: - Resolved Theme

    func refreshResolvedActiveThemeInfo() {
        if !hasSnapshot, loadTask != nil { return }
        let previousThemeInfo = resolvedActiveThemeInfo
        let selectedThemeName = SettingsController.normalizedThemeName(host?.themeCatalogSelectedTheme ?? "")
        resolvedActiveThemeInfo = selectedThemeName.isEmpty
            ? nil
            : SettingsThemeCatalog.resolveThemeInfo(named: selectedThemeName, in: currentSnapshot())
        if resolvedActiveThemeInfo != previousThemeInfo {
            host?.themeCatalogDidChangePresentation()
        }
    }

#if DEBUG
    /// Points the catalog at test directories, or back at the real ones with nil.
    func _testSetPaths(_ paths: ThemeCatalogPaths?) {
        testPathsOverride = paths
        snapshot = .empty
        hasSnapshot = false
        resolvedActiveThemeInfo = nil
        availableThemes = []
        if paths == nil {
            lastReloadAt = 0
        }
    }
#endif
}
