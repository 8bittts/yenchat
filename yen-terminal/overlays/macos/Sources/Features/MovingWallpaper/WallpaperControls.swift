import AppKit

@MainActor
final class WallpaperControls {
    private let wallpaperManager: WallpaperManager
    private var picker: PhotosPickerController?
    private var active = true
    private var cleanup: Task<Void, Never>?

    init(defaults: UserDefaults, photosCaches: [URL]) {
        wallpaperManager = WallpaperManager(
            persistenceStore: WallpaperPersistenceStore(userDefaults: defaults),
            settingsScreen: { NSApp.windows.first { $0 is SettingsWindow && $0.isVisible }?.screen }
        )
        let protected = wallpaperManager.referencedLocalPaths
        let start = Date()
        cleanup = Task.detached(priority: .background) {
            for cache in photosCaches where !Task.isCancelled {
                CacheJanitor.pruneUnreferenced(directory: cache, referencedPaths: protected, modifiedBefore: start)
            }
        }
    }

    func stop() {
        active = false
        cleanup?.cancel()
        picker?.cancel()
        wallpaperManager.tearDown()
    }

    /// The state the Settings buttons show. `onChange` reports each change.
    var state: WallpaperControlsState { wallpaperManager.controlsState }

    var onChange: (() -> Void)? {
        get { wallpaperManager.onChange }
        set { wallpaperManager.onChange = newValue }
    }

    // MARK: - Actions

    // Each source applies to the current desktop of the display that shows
    // Settings in Per Desktop mode, and to every desktop otherwise.

    func playDemo() { wallpaperManager.playDemo() }
    func chooseFile(sheetFor window: NSWindow) { wallpaperManager.selectFile(sheetFor: window) }
    func shufflePhotos() { wallpaperManager.shuffleFromPhotos() }
    func choosePhotos() { presentPhotosPicker() }
    func remove() { wallpaperManager.clearCurrentWallpaper() }
    func togglePause() { wallpaperManager.togglePause() }
    func toggleMute() { wallpaperManager.toggleMute() }
    func togglePerDesktop() { wallpaperManager.togglePerDesktop() }

    /// Run the Photos picker and assign the pick.
    /// One picker at a time: a second request while one is open does nothing.
    private func presentPhotosPicker() {
        guard picker == nil, active else { return }
        let display = wallpaperManager.controlsDisplay
        let controller = PhotosPickerController()
        picker = controller
        Task { [weak self] in
            let url = await controller.run()
            guard let self, self.active else { return }
            self.picker = nil
            guard let url else { return }
            self.wallpaperManager.setWallpaper(url: url, on: display)
        }
    }
}
