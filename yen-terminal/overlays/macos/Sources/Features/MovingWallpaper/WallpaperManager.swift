import AppKit

/// Central coordinator: manages per-screen wallpaper windows, file selection,
/// playback state, sound, space tracking, and power-aware pause/resume.
@MainActor
final class WallpaperManager {

    // MARK: - State

    /// Wallpaper assignments, playback positions, and saved Space positions.
    private var state = WallpaperState()
    /// Whether all desktops share one wallpaper or each gets its own.
    private var mode = WallpaperMode.allDesktops
    /// User-initiated pause (distinct from system pause).
    private var isPaused = false
    private var isMuted = true
    /// Pause imposed by Low Power Mode or thermal pressure.
    private var systemPaused = false
    /// Set by `tearDown`, for good. A file panel, a Demo download or a Photos export
    /// can finish after the switch went off; its result may be saved, but it
    /// must not put a window back on the desktop.
    private var isStopped = false
    /// Kept current in Per Desktop mode, the only one that reads it.
    private var spaces = ManagedDisplaySpacesSnapshot()
    /// What the Settings row shows while a request runs, and after a failure.
    private var activity: WallpaperActivity?
    private var issue: WallpaperIssue?

    // MARK: - Collaborators

    private let router = WallpaperWindowRouter()
    private let requestCoordinator = WallpaperRequestCoordinator()
    private let persistenceStore: WallpaperPersistenceStore
    /// The system's Spaces per display; tests hand in their own.
    private let spacesSnapshot: @MainActor () -> ManagedDisplaySpacesSnapshot
    /// The screen that shows the Settings window, if it is open.
    private let settingsScreen: @MainActor () -> NSScreen?
    private var powerMonitor: PowerStateMonitor?
    private var screenObserver: Any?
    private var spaceObserver: Any?
    private var windowObserver: Any?
    /// Called after anything the Settings controls show may have changed.
    var onChange: (() -> Void)?

    init(
        persistenceStore: WallpaperPersistenceStore = WallpaperPersistenceStore(),
        spacesSnapshot: @escaping @MainActor () -> ManagedDisplaySpacesSnapshot = { ManagedDisplaySpacesSnapshot.current() },
        settingsScreen: @escaping @MainActor () -> NSScreen? = { nil }
    ) {
        self.persistenceStore = persistenceStore
        self.spacesSnapshot = spacesSnapshot
        self.settingsScreen = settingsScreen
        router.onPlaybackFailure = { [weak self] url, message in
            self?.handlePlaybackFailure(url: url, message: message)
        }
        spaces = spacesSnapshot()
        restoreState()
        observeScreenChanges()
        observeSpaceChanges()
        observeWindowMoves()
        observePowerState()
    }

    func tearDown() {
        isStopped = true
        cancelRequest()
        tearDownWindows()
        if let screenObserver {
            NotificationCenter.default.removeObserver(screenObserver)
        }
        if let spaceObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(spaceObserver)
        }
        if let windowObserver {
            NotificationCenter.default.removeObserver(windowObserver)
        }
        screenObserver = nil
        windowObserver = nil
        spaceObserver = nil
        powerMonitor?.stop()
        powerMonitor = nil
    }

    // MARK: - Displays and Spaces

    /// A display that reports no UUID keeps no Per Desktop wallpaper.
    private var connectedDisplays: [UUID] {
        NSScreen.screens.compactMap(\.displayUUID)
    }

    /// Move Per Desktop assignments onto a display's new Space ids
    /// (`WallpaperState.followSpaces`). Returns whether there is something to save.
    private func followLiveSpaces() -> Bool {
        state.followSpaces(spaces.orderedSpaces) { [self] display in currentSpaceID(for: display) }
    }

    /// The display whose current desktop the controls name and change in Per
    /// Desktop mode: the one that shows Settings, or the main display.
    var controlsDisplay: UUID? {
        (settingsScreen() ?? NSScreen.screens.first)?.displayUUID
    }

    private func currentSpaceID(for display: UUID) -> UInt64 {
        spaces.activeSpaces[display] ?? ManagedDisplaySpacesSnapshot.activeGlobalSpaceID()
    }

    /// The DesktopKey for a display on the current space, respecting mode.
    private func desktopKey(for display: UUID) -> DesktopKey {
        switch mode {
        case .allDesktops:
            DesktopKey(display: display)
        case .perDesktop:
            DesktopKey(display: display, spaceID: currentSpaceID(for: display))
        }
    }

    // MARK: - Controls

    var controlsState: WallpaperControlsState {
        WallpaperControlsState(
            perDesktop: mode == .perDesktop,
            isMuted: isMuted,
            isPaused: isPaused,
            hasAnyWallpaper: !state.isEmpty,
            fileName: currentEntry?.localURL.lastPathComponent,
            activity: activity,
            issue: issue
        )
    }

    /// Local file paths currently referenced by live wallpaper assignments.
    /// Used to protect in-use Photos cache files from `CacheJanitor`.
    var referencedLocalPaths: Set<String> {
        Set(state.entries.values.map { $0.localURL.path(percentEncoded: false) })
    }

    // MARK: - Request Cancellation

    /// Cancel the in-flight request and clear the state it showed.
    private func cancelRequest() {
        requestCoordinator.cancel()
        setActivity(nil)
    }

    private func setActivity(_ newActivity: WallpaperActivity?) {
        guard activity != newActivity else { return }
        activity = newActivity
        if let newActivity { WallpaperPresentation.announce(newActivity.message) }
        onChange?()
    }

    /// Keeps a failure for the Settings row. Only a request the user started
    /// speaks, so a playback failure behind closed Settings stays quiet.
    private func report(_ newIssue: WallpaperIssue?, announce: Bool = false) {
        guard issue != newIssue else { return }
        issue = newIssue
        if announce, let newIssue { WallpaperPresentation.announce(newIssue.text) }
        onChange?()
    }

    /// The wallpaper that the controls replace and Remove clears.
    private var currentEntry: WallpaperEntry? {
        if mode == .allDesktops { return state.canonicalEntry }
        return controlsDisplay.flatMap { state.entries[desktopKey(for: $0)] }
    }

    // MARK: - Sources

    /// Open the file chooser as a sheet on `window` and assign the result.
    func selectFile(sheetFor window: NSWindow) {
        let panel = NSOpenPanel()
        // Exactly the types `WallpaperFileType` plays; `.movie` would admit
        // formats such as AVI that the app then rejects.
        panel.allowedContentTypes = WallpaperFileType.allowedContentTypes
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.message = "Choose a GIF or video file to use as your wallpaper."

        panel.beginSheetModal(for: window) { [weak self] response in
            guard response == .OK, let url = panel.url, let self else { return }
            self.setWallpaper(url: url)
        }
    }

    /// Assign a wallpaper file: cancel the in-flight request, then apply the
    /// wallpaper synchronously.
    func setWallpaper(url: URL) {
        cancelRequest()
        applyWallpaper(url: url, on: nil)
    }

    /// Pick a random video from the entire Photos library and set it as wallpaper.
    func shuffleFromPhotos() {
        setFromPhotos(.shufflingPhotos, on: controlsDisplay) { await PhotosService.shuffle() }
    }

    /// Set the video the user picked. `display` is the `controlsDisplay` of the time the picker opened.
    func setPhotosPick(_ pick: NSItemProvider, on display: UUID?) {
        setFromPhotos(.copyingVideo, on: display) { await PhotosService.copy(pick) }
    }

    private func setFromPhotos(
        _ activity: WallpaperActivity,
        on display: UUID?,
        _ video: @escaping @MainActor () async -> PhotosOutcome
    ) {
        report(nil)
        let desktop = display.map(desktopKey(for:))
        requestCoordinator.start { [weak self] token in
            guard let self else { return }
            setActivity(activity)
            let outcome = await video()
            guard requestCoordinator.isCurrent(token) else { return }
            setActivity(nil)

            switch outcome {
            case .video(let url):
                applyWallpaper(url: url, on: desktop)
            case .failed(let failure):
                report(.photos(failure), announce: true)
            }
        }
    }

    /// Set a random demo clip other than the one showing. A clip downloads from
    /// yen.chat the first time it is picked and plays from the cache after that.
    func playDemo() {
        var generator = SystemRandomNumberGenerator()
        let name = DemoWallpapers.next(after: currentEntry?.localURL.lastPathComponent, using: &generator)
        if let cached = DemoWallpapers.cachedURL(name) {
            setWallpaper(url: cached)
            return
        }
        report(nil)
        let desktop = controlsDisplay.map(desktopKey(for:))
        requestCoordinator.start { [weak self] token in
            guard let self else { return }
            setActivity(.loadingDemo)
            let outcome = await DemoWallpapers.download(name)
            guard requestCoordinator.isCurrent(token) else { return }
            setActivity(nil)

            switch outcome {
            case .video(let url):
                applyWallpaper(url: url, on: desktop)
            case .failed(let message):
                report(.demoUnavailable(message), announce: true)
            }
        }
    }

    private func applyWallpaper(url: URL, on desktop: DesktopKey?) {
        guard WallpaperFileType.detect(for: url) != nil else {
            report(.unsupportedFile, announce: true)
            return
        }

        isPaused = false
        issue = nil
        let entry = WallpaperEntry(localURL: url)
        switch mode {
        case .allDesktops:
            state.applyShared(entry: entry, across: connectedDisplays)
        case .perDesktop:
            // The desktop or its display can leave while the request runs.
            let connected = connectedDisplays.first { $0 == desktop?.display }
            if let desktop, connected != nil,
               spaces.orderedSpaces[desktop.display]?.contains(desktop.spaceID) != false {
                state.setEntry(entry, for: desktop)
            } else if let target = connected ?? controlsDisplay {
                state.setEntry(entry, for: desktopKey(for: target))
            }
        }
        _ = followLiveSpaces()

        saveState()
        rebuildAllWindows()
    }

    private func handlePlaybackFailure(url: URL, message: String) {
        let path = url.path(percentEncoded: false)
        // The full path names the user's folders, so only the file name is public.
        WallpaperLog.playback.error("Playback failed for \(url.lastPathComponent, privacy: .public) (\(path, privacy: .private(mask: .hash))): \(message, privacy: .public)")
        report(.playbackFailed(fileName: url.lastPathComponent, reason: message))
    }

    // MARK: - Removal, Mode, Playback

    /// Remove what the controls show: every wallpaper in All Desktops mode, or
    /// the wallpaper beside the Settings window in Per Desktop mode.
    func clearCurrentWallpaper() {
        guard mode == .perDesktop else {
            clearAllWallpapers()
            return
        }
        cancelRequest()
        issue = nil
        if let controlsDisplay { state.clearEntry(for: desktopKey(for: controlsDisplay)) }
        saveState()
        rebuildAllWindows()
    }

    /// Remove all wallpapers.
    func clearAllWallpapers() {
        cancelRequest()
        // Close the windows first: closing saves their playback positions,
        // which must not outlive the wallpapers they belong to.
        tearDownWindows()
        state = WallpaperState()
        issue = nil
        saveState()
    }

    /// Switch modes.
    func setMode(_ newMode: WallpaperMode) {
        guard newMode != mode else { return }
        cancelRequest()

        switch newMode {
        case .allDesktops:
            if let shared = currentEntry ?? state.canonicalEntry {
                state.applyShared(entry: shared, across: connectedDisplays)
            }
        case .perDesktop:
            spaces = spacesSnapshot()
            state.migrateToPerDesktop { [self] display in currentSpaceID(for: display) }
            _ = followLiveSpaces()
        }

        mode = newMode
        saveState()
        rebuildAllWindows()
    }

    func togglePerDesktop() {
        setMode(mode == .perDesktop ? .allDesktops : .perDesktop)
    }

    func togglePause() {
        isPaused.toggle()
        if isPaused {
            cancelRequest()
            tearDownWindows()
        } else {
            rebuildAllWindows()
        }
    }

    func toggleMute() {
        isMuted.toggle()
        saveState()
        router.setMuted(isMuted)
    }

    // MARK: - Persistence

    private func saveState() {
        persistenceStore.save(
            mode: mode,
            isMuted: isMuted,
            state: state
        )
        onChange?()
    }

    private func restoreState() {
        let persisted = persistenceStore.load()
        mode = persisted.mode
        isMuted = persisted.isMuted
        state = persisted.state
        // A display's Space ids can change while the app is not running too.
        let followed = followLiveSpaces()

        // The displays can change while the app is not running, and no screen
        // notification reports that.
        if followed {
            saveState()
        }
        reconcileAllDesktopsIfNeeded()
        if !state.isEmpty {
            rebuildAllWindows()
        }
    }

    private func reconcileAllDesktopsIfNeeded() {
        if mode == .allDesktops, state.reconcileAllDesktops(connectedDisplays: connectedDisplays) {
            saveState()
        }
    }

    // MARK: - Window Lifecycle

    private func rebuildAllWindows() {
        guard !isStopped, !isPaused else {
            tearDownWindows()
            return
        }

        // A file that still cannot play reports it again.
        if case .playbackFailed = issue { issue = nil }
        router.setMuted(isMuted)
        router.reconcile(screens: NSScreen.screens) { [self] screen in
            let key = screen.displayUUID.map(desktopKey(for:))
            guard let url = mode == .allDesktops ? state.sharedLocalURL : key.flatMap(state.localURL(for:)),
                  let type = WallpaperFileType.detect(for: url) else { return nil }
            return WallpaperWindowRouter.Plan(
                url: url,
                type: type,
                resumeTime: key.flatMap { state.playbackPositions[$0] }
            )
        }
        router.setPlaybackSuspended(systemPaused)
        onChange?()
    }

    private func tearDownWindows() {
        savePlaybackPositions()
        router.closeAll()
        onChange?()
    }

    private func savePlaybackPositions() {
        let times = router.currentPlaybackTimes()
        for screen in NSScreen.screens {
            guard let time = screen.displayID.flatMap({ times[$0] }), let display = screen.displayUUID else { continue }
            state.playbackPositions[desktopKey(for: display)] = time
        }
    }

    // MARK: - System Observers

    private func observeScreenChanges() {
        screenObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.handleScreenChange()
            }
        }
    }

    private func handleScreenChange() {
        spaces = spacesSnapshot()
        if followLiveSpaces() {
            saveState()
        }
        reconcileAllDesktopsIfNeeded()
        rebuildAllWindows()
    }

    private func observeSpaceChanges() {
        spaceObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.activeSpaceDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.handleSpaceChange()
            }
        }
    }

    /// The Settings window can move to a display with another wallpaper.
    private func observeWindowMoves() {
        windowObserver = NotificationCenter.default.addObserver(
            forName: NSWindow.didChangeScreenNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.onChange?()
            }
        }
    }

    private func handleSpaceChange() {
        // The panels are on every Space, so one wallpaper for all needs nothing here.
        guard mode == .perDesktop else { return }
        // Positions belong to the Space being left, so save them before the
        // active-Space table moves on.
        savePlaybackPositions()
        spaces = spacesSnapshot()
        if followLiveSpaces() {
            saveState()
        }
        rebuildAllWindows()
    }

    private func observePowerState() {
        let monitor = PowerStateMonitor { [weak self] shouldPause in
            self?.applyPowerVerdict(shouldPause: shouldPause)
        }
        powerMonitor = monitor
        monitor.start()
    }

    private func applyPowerVerdict(shouldPause: Bool) {
        guard shouldPause != systemPaused else { return }
        systemPaused = shouldPause
        guard !isPaused else { return }
        if shouldPause {
            router.setPlaybackSuspended(true)
        } else {
            rebuildAllWindows()
        }
    }
}
