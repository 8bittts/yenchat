import AppKit

@MainActor
final class WallpaperControls {
    private let wallpaperManager: WallpaperManager
    private var picker: PhotosPickerController?
    private var active = true
    private var cleanup: Task<Void, Never>?

    init(defaults: UserDefaults = .standard) {
        wallpaperManager = WallpaperManager(persistenceStore: WallpaperPersistenceStore(userDefaults: defaults))
        let protected = wallpaperManager.referencedLocalPaths
        let start = Date()
        cleanup = Task.detached(priority: .background) {
            CacheJanitor.removeRetiredYouTubeFiles()
            guard !Task.isCancelled else { return }
            CacheJanitor.pruneUnreferencedPhotosCaches(referencedPaths: protected, modifiedBefore: start)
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

    // Each source applies to the current desktop of every display in Per
    // Desktop mode, and to every desktop otherwise.

    func playDemo() { wallpaperManager.playDemo() }
    func chooseFile(sheetFor window: NSWindow) { wallpaperManager.selectFile(sheetFor: window) }
    func shufflePhotos() { wallpaperManager.shuffleFromPhotos() }
    func choosePhotos() { presentPhotosPicker(for: nil) }
    func remove() { wallpaperManager.clearCurrentWallpaper() }
    func togglePause() { wallpaperManager.togglePause() }
    func toggleMute() { wallpaperManager.toggleMute() }
    func togglePerDesktop() { wallpaperManager.togglePerDesktop() }

    /// Run the Photos picker and assign the pick (nil display = all).
    /// One picker at a time: a second request while one is open does nothing.
    private func presentPhotosPicker(for displayID: CGDirectDisplayID?) {
        guard picker == nil, active else { return }
        let controller = PhotosPickerController()
        picker = controller
        Task { [weak self] in
            let url = await controller.run()
            guard let self, self.active else { return }
            self.picker = nil
            guard let url else { return }
            self.wallpaperManager.setWallpaper(url: url, for: displayID)
        }
    }
}
