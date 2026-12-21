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
    private var activeSpaceIDs: [CGDirectDisplayID: UInt64] = [:]
    /// Each listed display's Spaces in the system's order, from the last snapshot.
    private var orderedSpaceIDs: [CGDirectDisplayID: [UInt64]] = [:]
    /// What the Settings row shows while a request runs, and after a failure.
    private var activity: WallpaperActivity?
    private var issue: WallpaperIssue?

    // MARK: - Collaborators

    private let router = WallpaperWindowRouter()
    private let requestCoordinator = WallpaperRequestCoordinator()
    private let persistenceStore: WallpaperPersistenceStore
    /// The system's Spaces per display; tests hand in their own.
    private let spacesSnapshot: @MainActor () -> ManagedDisplaySpacesSnapshot
    private var powerMonitor: PowerStateMonitor?
    private var screenObserver: Any?
    private var spaceObserver: Any?
    /// Called after anything the Settings controls show may have changed.
    var onChange: (() -> Void)?

    init(
        persistenceStore: WallpaperPersistenceStore = WallpaperPersistenceStore(),
        spacesSnapshot: @escaping @MainActor () -> ManagedDisplaySpacesSnapshot = { ManagedDisplaySpacesSnapshot.current() }
    ) {
        self.persistenceStore = persistenceStore
        self.spacesSnapshot = spacesSnapshot
        router.onPlaybackFailure = { [weak self] url, message in
            self?.handlePlaybackFailure(url: url, message: message)
        }
        refreshManagedDisplaySpaces()
        restoreState()
        observeScreenChanges()
        observeSpaceChanges()
        observePowerState()
    }

    func tearDown() {
        isStopped = true
        cancelAllRequests()
        tearDownWindows()
        if let screenObserver {
            NotificationCenter.default.removeObserver(screenObserver)
        }
        if let spaceObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(spaceObserver)
        }
        screenObserver = nil
        spaceObserver = nil
        powerMonitor?.stop()
        powerMonitor = nil
    }

    // MARK: - Displays and Spaces

    private var connectedDisplayIDs: [CGDirectDisplayID] {
        NSScreen.screens.compactMap(\.displayID)
    }

    private func refreshManagedDisplaySpaces() {
        let snapshot = spacesSnapshot()
        activeSpaceIDs = snapshot.activeSpaceByDisplayID
        orderedSpaceIDs = snapshot.orderedSpacesByDisplayID
    }

    /// Move Per Desktop assignments onto a display's new Space ids
    /// (`WallpaperState.followSpaces`). Returns whether there is something to save.
    private func followLiveSpaces() -> Bool {
        state.followSpaces(orderedSpaceIDs) { [self] displayID in currentSpaceID(for: displayID) }
    }

    private func currentSpaceID(for displayID: CGDirectDisplayID) -> UInt64 {
        activeSpaceIDs[displayID] ?? ManagedDisplaySpacesSnapshot.activeGlobalSpaceID()
    }

    /// The DesktopKey for a display on the current space, respecting mode.
    private func desktopKey(for displayID: CGDirectDisplayID) -> DesktopKey {
        switch mode {
        case .allDesktops:
            DesktopKey(displayID: displayID)
        case .perDesktop:
            DesktopKey(displayID: displayID, spaceID: currentSpaceID(for: displayID))
        }
    }

    // MARK: - Controls

    var controlsState: WallpaperControlsState {
        WallpaperControlsState(
            perDesktop: mode == .perDesktop,
            isMuted: isMuted,
            isPaused: isPaused,
            hasAnyWallpaper: !state.isEmpty,
            fileName: currentFileName,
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

    private func assignmentTarget(for displayID: CGDirectDisplayID?) -> WallpaperAssignmentTarget {
        displayID.map { .desktop(desktopKey(for: $0)) } ?? .allDesktops
    }

    /// Cancel the in-flight request for one target and clear the state it showed.
    private func cancelAssignment(for target: WallpaperAssignmentTarget) {
        requestCoordinator.cancel(target)
        setActivity(nil)
    }

    /// Cancel every in-flight request.
    private func cancelAllRequests() {
        requestCoordinator.cancelAll()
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

    /// A file that Remove would clear. A secondary display can have the only
    /// wallpaper on its current desktop.
    private var currentFileName: String? {
        if mode == .allDesktops { return state.sharedLocalURL?.lastPathComponent }
        return state.firstAssignedFile(on: connectedDisplayIDs.map(desktopKey(for:)))?.lastPathComponent
    }

    // MARK: - Sources

    /// Open the file chooser as a sheet on `window` and assign the result.
    func selectFile(sheetFor window: NSWindow, for displayID: CGDirectDisplayID? = nil) {
        let panel = NSOpenPanel()
        // Exactly the types `WallpaperFileType` plays; `.movie` would admit
        // formats such as AVI that the app then rejects.
        panel.allowedContentTypes = WallpaperFileType.allowedContentTypes
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.message = "Choose a GIF or video file to use as your wallpaper."

        panel.beginSheetModal(for: window) { [weak self] response in
            guard response == .OK, let url = panel.url, let self else { return }
            self.setWallpaper(url: url, for: displayID)
        }
    }

    /// Assign a wallpaper file: cancel the in-flight assignment for the target,
    /// then apply the wallpaper synchronously on the current space.
    func setWallpaper(url: URL, for displayID: CGDirectDisplayID? = nil) {
        cancelAssignment(for: assignmentTarget(for: displayID))
        applyWallpaper(url: url, for: displayID)
    }

    /// Pick a random video from the entire Photos library and set it as wallpaper.
    func shuffleFromPhotos(for displayID: CGDirectDisplayID? = nil) {
        let target = assignmentTarget(for: displayID)
        let originSpaceID = displayID.map { currentSpaceID(for: $0) }
        report(nil)
        requestCoordinator.start(for: target) { [weak self] token in
            guard let self else { return }
            setActivity(.shufflingPhotos)
            let outcome = await PhotosService.shuffle()
            guard requestCoordinator.isCurrent(token, for: target) else { return }
            setActivity(nil)

            switch outcome {
            case .video(let url):
                applyWallpaper(url: url, for: displayID, spaceID: originSpaceID)
            case .failed(let failure):
                report(.photos(failure), announce: true)
            }
        }
    }

    /// Set a random demo clip other than the one showing. A clip downloads from
    /// yen.chat the first time it is picked and plays from the cache after that.
    func playDemo(for displayID: CGDirectDisplayID? = nil) {
        var generator = SystemRandomNumberGenerator()
        let name = DemoWallpapers.next(after: currentFileName, using: &generator)
        if let cached = DemoWallpapers.cachedURL(name) {
            setWallpaper(url: cached, for: displayID)
            return
        }
        let target = assignmentTarget(for: displayID)
        let originSpaceID = displayID.map { currentSpaceID(for: $0) }
        report(nil)
        requestCoordinator.start(for: target) { [weak self] token in
            guard let self else { return }
            setActivity(.loadingDemo)
            let outcome = await DemoWallpapers.download(name)
            guard requestCoordinator.isCurrent(token, for: target) else { return }
            setActivity(nil)

            switch outcome {
            case .video(let url):
                applyWallpaper(url: url, for: displayID, spaceID: originSpaceID)
            case .failed(let message):
                report(.demoUnavailable(message), announce: true)
            }
        }
    }

    private func applyWallpaper(
        url: URL,
        for displayID: CGDirectDisplayID?,
        spaceID: UInt64? = nil
    ) {
        guard WallpaperFileType.detect(for: url) != nil else {
            report(.unsupportedFile, announce: true)
            return
        }

        isPaused = false
        issue = nil
        state.assign(
            WallpaperEntry(localURL: url),
            mode: mode,
            displayID: displayID,
            spaceID: spaceID,
            connectedDisplayIDs: connectedDisplayIDs,
            currentSpaceID: { [self] displayID in currentSpaceID(for: displayID) }
        )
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
    /// the current desktop's wallpaper on each display in Per Desktop mode.
    func clearCurrentWallpaper() {
        guard mode == .perDesktop else {
            clearAllWallpapers()
            return
        }
        // Settings starts one request for every display together. Cancel it
        // before clearing individual desktops so a late result stays discarded.
        cancelAssignment(for: .allDesktops)
        issue = nil
        for displayID in connectedDisplayIDs {
            let key = desktopKey(for: displayID)
            requestCoordinator.cancel(.desktop(key))
            state.clearEntry(for: key)
            router.closeController(for: displayID)
        }
        saveState()
    }

    /// Remove all wallpapers.
    func clearAllWallpapers() {
        cancelAllRequests()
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
        cancelAllRequests()

        switch newMode {
        case .allDesktops:
            if let shared = state.canonicalEntry {
                state.applyShared(entry: shared, across: connectedDisplayIDs)
            }
        case .perDesktop:
            state.migrateToPerDesktop { [self] displayID in currentSpaceID(for: displayID) }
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
            cancelAllRequests()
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
        if mode == .allDesktops, state.reconcileAllDesktops(connectedDisplayIDs: connectedDisplayIDs) {
            saveState()
        }
    }

    // MARK: - Window Lifecycle

    private func rebuildAllWindows() {
        guard !isStopped, !isPaused else {
            tearDownWindows()
            return
        }

        router.setMuted(isMuted)
        router.reconcile(screens: NSScreen.screens) { [self] displayID in
            let key = desktopKey(for: displayID)
            guard let url = state.localURL(for: key),
                  let type = WallpaperFileType.detect(for: url) else { return nil }
            return WallpaperWindowRouter.Plan(
                url: url,
                type: type,
                resumeTime: state.playbackPositions[key]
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
        for (displayID, time) in router.currentPlaybackTimes() {
            state.playbackPositions[desktopKey(for: displayID)] = time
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
        refreshManagedDisplaySpaces()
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

    private func handleSpaceChange() {
        // Positions belong to the Space being left, so save them before the
        // active-Space table moves on.
        savePlaybackPositions()
        refreshManagedDisplaySpaces()
        if followLiveSpaces() {
            saveState()
        }
        // In allDesktops mode the panels have .canJoinAllSpaces — no rebuild needed.
        if mode == .perDesktop {
            rebuildAllWindows()
        }
        onChange?()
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
