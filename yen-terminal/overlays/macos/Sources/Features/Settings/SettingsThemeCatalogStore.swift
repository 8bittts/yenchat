import Foundation

/// What the theme catalog needs from the settings model.
@MainActor
protocol SettingsThemeCatalogHost: AnyObject {
    var themeCatalogSelectedTheme: String { get }
    var themeCatalogSettingsWindowIsVisible: Bool { get }

    /// The catalog or the resolved active theme changed what the terminals show.
    func themeCatalogDidChangePresentation()
}

/// Where the theme catalog reads its themes from.
struct ThemeCatalogPaths: Sendable {
    let userThemesDirectory: String
    let themesDirectory: String
    let bundledThemeManifestPath: String
    let bundledThemeTagsPath: String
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
        let resourcePath = Bundle.main.resourcePath ?? ""
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        return ThemeCatalogPaths(
            userThemesDirectory: "\(home)/.config/yen/themes",
            themesDirectory: "\(resourcePath)/yen/themes",
            bundledThemeManifestPath: "\(resourcePath)/yen/theme-curated-manifest.txt",
            bundledThemeTagsPath: "\(resourcePath)/yen/theme-curated-tags.txt"
        )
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
    var hasLoadTask: Bool { loadTask != nil }

    private func scheduleReload() {
        deferredLoadTask.run(
            shouldProceed: { [weak self] in self?.host?.themeCatalogSettingsWindowIsVisible == true }
        ) { [weak self] _ in
            self?.loadAsync()
        }
    }

    func scheduleReloadIfNeeded(force: Bool = false) {
        if !force, loadTask != nil { return }
        if force || availableThemes.isEmpty {
            scheduleReload()
            return
        }
        let now = CFAbsoluteTimeGetCurrent()
        if (now - lastReloadAt) >= Self.reloadMinimumIntervalSeconds {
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
        let paths = paths
        let directoryState = SettingsThemeCatalog.directoryState(
            userThemesDirectory: paths.userThemesDirectory,
            themesDirectory: paths.themesDirectory
        )
        apply(
            SettingsThemeCatalog.buildSnapshot(
                userThemesDirectory: paths.userThemesDirectory,
                themesDirectory: paths.themesDirectory,
                bundledThemeManifestPath: paths.bundledThemeManifestPath,
                bundledThemeTagsPath: paths.bundledThemeTagsPath,
                directoryState: directoryState
            )
        )
    }

    func loadAsync() {
        loadTask?.cancel()
        loadTaskGeneration &+= 1
        let generation = loadTaskGeneration
        let paths = paths
        let directoryState = SettingsThemeCatalog.directoryState(
            userThemesDirectory: paths.userThemesDirectory,
            themesDirectory: paths.themesDirectory
        )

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
                SettingsThemeCatalog.buildSnapshot(
                    userThemesDirectory: paths.userThemesDirectory,
                    themesDirectory: paths.themesDirectory,
                    bundledThemeManifestPath: paths.bundledThemeManifestPath,
                    bundledThemeTagsPath: paths.bundledThemeTagsPath,
                    directoryState: directoryState
                )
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

    func currentSnapshot(forceRefresh: Bool = false) -> ThemeCatalogSnapshot {
        let paths = paths
        let directoryState = SettingsThemeCatalog.directoryState(
            userThemesDirectory: paths.userThemesDirectory,
            themesDirectory: paths.themesDirectory
        )
        if !forceRefresh,
           SettingsThemeCatalog.isSnapshot(
            snapshot,
            validFor: directoryState
           ) {
            return snapshot
        }

        let rebuilt = SettingsThemeCatalog.buildSnapshot(
            userThemesDirectory: paths.userThemesDirectory,
            themesDirectory: paths.themesDirectory,
            bundledThemeManifestPath: paths.bundledThemeManifestPath,
            bundledThemeTagsPath: paths.bundledThemeTagsPath,
            directoryState: directoryState
        )
        apply(rebuilt, markReloadAt: false)
        return rebuilt
    }

    // MARK: - Resolved Theme

    func refreshResolvedActiveThemeInfo(forceRefreshSnapshot: Bool = false) {
        let previousResolvedThemeInfo = resolvedActiveThemeInfo
        let selectedThemeName = SettingsController.normalizedThemeName(host?.themeCatalogSelectedTheme ?? "")
        guard !selectedThemeName.isEmpty else {
            resolvedActiveThemeInfo = nil
            if forceRefreshSnapshot || previousResolvedThemeInfo != nil {
                host?.themeCatalogDidChangePresentation()
            }
            return
        }
        if !hasSnapshot, loadTask != nil, !forceRefreshSnapshot { return }

        let current = currentSnapshot(forceRefresh: forceRefreshSnapshot)
        resolvedActiveThemeInfo = SettingsThemeCatalog.resolveThemeInfo(
            named: selectedThemeName,
            in: current
        )
        if forceRefreshSnapshot || resolvedActiveThemeInfo != previousResolvedThemeInfo {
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
