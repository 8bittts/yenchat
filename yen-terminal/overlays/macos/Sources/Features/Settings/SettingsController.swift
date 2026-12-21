import Foundation
import Cocoa
import SwiftUI
import CoreText
import ServiceManagement
import UniformTypeIdentifiers
import UserNotifications
import YENKit
import Translation

/// Native settings panel controller for YEN Terminal.
/// Replaces the Go TUI with a SwiftUI panel triggered by Cmd+,.
@MainActor
@Observable
final class SettingsController: PermissionRefreshing {
    static let shared = SettingsController()
    private static var cachedMonospaceFonts: [String]?
    nonisolated private static let commonTerminalFonts = [
        "JetBrains Mono",
        "SF Mono",
        "Menlo",
        "Monaco",
        "Courier New",
        "Fira Code",
        "Source Code Pro",
        "Cascadia Code",
        "IBM Plex Mono",
        "Hack",
        "Inconsolata"
    ]
#if DEBUG
    nonisolated(unsafe) private static var testConfigPathOverride: String?
#endif
    nonisolated private static let wholeWindowBackgroundRuntimeConfigFilename =
        ".yen-whole-window-background-runtime.yen"
    nonisolated private static func defaultConfigPath() -> String {
#if DEBUG
        if let override = testConfigPathOverride {
            return override
        }
#endif
        return resolveConfigPath(
            environment: ProcessInfo.processInfo.environment,
            homeDirectory: FileManager.default.homeDirectoryForCurrentUser.path
        )
    }

    // `YEN_CONFIG_PATH` is the file the terminal itself loads (AppDelegate hands it
    // to `YEN.App`), so the Settings panel must read and write that same file.
    // The xcodebuild test plan sets it to a /tmp path; without this the test host
    // persisted its in-memory defaults into the operator's real config.yen on
    // every release build.
    nonisolated static func resolveConfigPath(
        environment: [String: String],
        homeDirectory: String,
        bundleIdentifier: String = Bundle.main.bundleIdentifier ?? "com.yenchat.yen"
    ) -> String {
        if let envPath = environment["YEN_CONFIG_PATH"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
            !envPath.isEmpty
        {
            return envPath
        }
        return "\(homeDirectory)/Library/Application Support/\(bundleIdentifier)/config.yen"
    }
    nonisolated private static func wholeWindowBackgroundRuntimeConfigPath(
        for configPath: String
    ) -> String {
        let configDirectory = (configPath as NSString).deletingLastPathComponent
        return (configDirectory as NSString).appendingPathComponent(
            wholeWindowBackgroundRuntimeConfigFilename
        )
    }
    nonisolated private static func removeWholeWindowBackgroundRuntimeConfigIfPresent(
        at path: String
    ) {
        guard FileManager.default.fileExists(atPath: path) else { return }
        try? FileManager.default.removeItem(atPath: path)
    }
    private static func activeConfigLine(_ line: String) -> String? {
        ManagedConfigDocument.activeConfigLine(line)
    }

    static func configEntry(from line: String) -> ManagedConfigDocument.Entry? {
        ManagedConfigDocument.entry(from: line)
    }

    static func configKey(from line: String) -> String? {
        ManagedConfigDocument.key(from: line)
    }
    private let dictationTranslationAssetPreparer = DictationTranslationAssetPreparer()
    @ObservationIgnored private lazy var layoutApplier = SettingsLayoutApplier(showStatus: { [weak self] message, severity, duration, window in
        self?.showLayoutStatus(message, severity: severity, duration: duration, targetWindow: window)
    })
    private let presentationCoordinator = SettingsPresentationCoordinator()

    /// Owns the window. The model starts a visible session when the window
    /// comes forward and ends it when the window closes.
    @ObservationIgnored private lazy var windowController: SettingsWindowController = {
        let controller = SettingsWindowController()
        controller.makeContentView = { [weak self] in
            guard let self else { return NSView() }
            return NSHostingView(rootView: SettingsPanel(controller: self))
        }
        controller.title = { [weak self] in
            guard let self else { return SettingsWindowFactory.defaultTitle }
            return SettingsWindowFactory.title(for: self.selectedSettingsPane)
        }
        controller.windowSessionWillEnd = { [weak self] in
            self?.endVisibleSession()
        }
        return controller
    }()

    /// The Settings window, when one exists.
    var window: NSWindow? { windowController.window }

    private enum SettingsNotificationTopic: Hashable {
        case terminalPresentation
        case splitPaneLabel

        func post(from controller: SettingsController) {
            switch self {
            case .terminalPresentation:
                NotificationCenter.default.post(
                    name: .yenTerminalPresentationSettingsDidChange,
                    object: controller
                )
            case .splitPaneLabel:
                NotificationCenter.default.post(
                    name: .yenSplitPaneLabelSettingsDidChange,
                    object: controller
                )
            }
        }
    }

    @ObservationIgnored private var settingsNotificationCoalescingDepth = 0
    @ObservationIgnored private var pendingSettingsNotificationTopics: [SettingsNotificationTopic] = []
    @ObservationIgnored private var pendingSettingsNotificationTopicSet: Set<SettingsNotificationTopic> = []

    // MARK: - Property Canonicalization

    /// Re-normalizes a stored setting in place from its own `didSet`. Returns `true` when
    /// the value was off-canonical and has been rewritten — the caller must then `return` so the
    /// re-entrant `didSet` (fired by the keyPath write below) runs the sync/notify tail exactly
    /// once after the value reaches a fixed point. This preserves the hand-written
    /// `let n = normalize(x); if n != x { x = n; return }` shape (same stored-property write,
    /// same re-entry, same equality gate). `normalize` must converge; some path cleanup inputs
    /// intentionally require more than one pass. A floating-point `normalize` must map nan to
    /// a number: nan never equals itself, so the write would repeat until the stack ran out.
    @discardableResult
    private func canonicalizeIfNeeded<T: Equatable>(
        _ keyPath: ReferenceWritableKeyPath<SettingsController, T>,
        normalize: (T) -> T
    ) -> Bool {
        let current = self[keyPath: keyPath]
        let normalized = normalize(current)
        guard normalized != current else { return false }
        self[keyPath: keyPath] = normalized
        return true
    }

    // MARK: - Observed Settings (read and bound by the panes)

    var fontFamily: String = ManagedConfigCodec.defaultFontFamily {
        didSet {
            guard fontFamily != oldValue else { return }
            refreshAvailableFontsForCurrentSelectionIfNeeded()
            scheduleRealTimeConfigSyncIfNeeded(oldValue: oldValue, newValue: fontFamily)
        }
    }
    var fontSize: Double = ManagedConfigCodec.defaultFontSize {
        didSet {
            if canonicalizeIfNeeded(\.fontSize, normalize: ManagedConfigCodec.normalizedFontSize) { return }
            scheduleRealTimeConfigSyncIfNeeded(oldValue: oldValue, newValue: fontSize)
        }
    }
    var cursorStyle: TerminalCursorStyle = ManagedConfigCodec.defaultCursorStyle {
        didSet {
            scheduleRealTimeConfigSyncIfNeeded(oldValue: oldValue, newValue: cursorStyle)
        }
    }
    var cursorBlink: Bool = ManagedConfigCodec.defaultCursorBlink {
        didSet {
            scheduleRealTimeConfigSyncIfNeeded(oldValue: oldValue, newValue: cursorBlink)
        }
    }
    var copyOnSelect: Bool = ManagedConfigCodec.defaultCopyOnSelect {
        didSet {
            scheduleRealTimeConfigSyncIfNeeded(oldValue: oldValue, newValue: copyOnSelect)
        }
    }
    /// Persistent sessions are an app preference, not a config key; new panes
    /// read it when they are created (PersistentSessions.prepare).
    var persistentSessionsEnabled: Bool {
        get {
            access(keyPath: \.persistentSessionsEnabled)
            return PersistentSessions.isEnabled
        }
        set { setPersistentSessionsPreference(newValue) }
    }

    /// The Updates switch. Sparkle stores the choice; `auto-update` in config.yen
    /// locks it, and the model then ignores a write.
    var automaticUpdateChecks: Bool {
        get { AppDelegate.shared?.updateController.settingsModel.automaticChecks ?? true }
        set { AppDelegate.shared?.updateController.settingsModel.setAutomaticChecks(newValue) }
    }

    /// Stores the Keep Sessions Running choice. `nil` removes it, so the build
    /// default applies again; that is what a reset does.
    private func setPersistentSessionsPreference(_ value: Bool?) {
        withMutation(keyPath: \.persistentSessionsEnabled) {
            SettingsConfigurationReset.storePersistentSessionsPreference(value)
        }
    }

    var scrollbarVisibility: TerminalScrollbarVisibility = ManagedConfigCodec.defaultScrollbarVisibility {
        didSet {
            scheduleRealTimeConfigSyncIfNeeded(oldValue: oldValue, newValue: scrollbarVisibility)
        }
    }
    var notifyOnCommandFinish: CommandFinishNotificationMode = ManagedConfigCodec.defaultNotifyOnCommandFinish {
        didSet {
            scheduleRealTimeConfigSyncIfNeeded(oldValue: oldValue, newValue: notifyOnCommandFinish)
        }
    }
    var notifyOnCommandFinishActionBell: Bool = ManagedConfigCodec.defaultNotifyOnCommandFinishActionBell {
        didSet {
            scheduleRealTimeConfigSyncIfNeeded(
                oldValue: oldValue,
                newValue: notifyOnCommandFinishActionBell
            )
        }
    }
    var notifyOnCommandFinishActionNotify: Bool = ManagedConfigCodec.defaultNotifyOnCommandFinishActionNotify {
        didSet {
            scheduleRealTimeConfigSyncIfNeeded(
                oldValue: oldValue,
                newValue: notifyOnCommandFinishActionNotify
            )
        }
    }
    var notifyOnCommandFinishAfterSeconds: Int = ManagedConfigCodec.defaultNotifyOnCommandFinishAfterSeconds {
        didSet {
            if canonicalizeIfNeeded(
                \.notifyOnCommandFinishAfterSeconds,
                normalize: ManagedConfigCodec.clampedNotifyOnCommandFinishAfterSeconds
            ) { return }
            if !preserveNotifyOnCommandFinishAfterConfigValue {
                notifyOnCommandFinishAfterConfigValue = ManagedConfigCodec.notifyOnCommandFinishAfterValue(
                    notifyOnCommandFinishAfterSeconds
                )
            }
            scheduleRealTimeConfigSyncIfNeeded(
                oldValue: oldValue,
                newValue: notifyOnCommandFinishAfterSeconds
            )
        }
    }
    // Preserve imported Ghostty duration syntax until the user rewrites it
    // through the whole-second Settings control.
    @ObservationIgnored private var notifyOnCommandFinishAfterConfigValue =
        "\(ManagedConfigCodec.defaultNotifyOnCommandFinishAfterSeconds)s"
    @ObservationIgnored private var preserveNotifyOnCommandFinishAfterConfigValue = false
    var backgroundOpacity: Double = ManagedConfigCodec.defaultBackgroundOpacity {
        didSet {
            if canonicalizeIfNeeded(\.backgroundOpacity, normalize: ManagedConfigCodec.normalizedBackgroundOpacity) { return }
            scheduleRealTimeConfigSyncIfNeeded(oldValue: oldValue, newValue: backgroundOpacity)
            notifyTerminalPresentationObservers()
        }
    }
    var backgroundImagePath: String = "" {
        didSet {
            if canonicalizeIfNeeded(\.backgroundImagePath, normalize: TerminalBackgroundImageStore.normalizedConfigPath) { return }
            refreshBackgroundImagePresentationState()
            scheduleRealTimeConfigSyncIfNeeded(oldValue: oldValue, newValue: backgroundImagePath)
            notifyTerminalPresentationObservers()
        }
    }
    // Reads the PERSISTED value, not the hardcoded default. `didSet` does not fire for
    // an initial value, so nothing is re-persisted here. Matches the sibling workspace
    // prefs (`TabSidebarPreferences.enabled()` and friends), which all hydrate at
    // declaration.
    var backgroundImageScope: BackgroundImageScope = BackgroundImageScopePreferences.scope() {
        didSet {
            if canonicalizeIfNeeded(\.backgroundImageScope, normalize: {
                BackgroundImageScope.normalized(
                    rawValue: $0.rawValue,
                    fallback: BackgroundImageScopePreferences.defaultScope
                )
            }) { return }
            guard backgroundImageScope != oldValue else { return }
            if !suppressWorkspacePreferencePersistence {
                storeWorkspacePreference(\.backgroundImageScope)
                scheduleRealTimeConfigSyncIfNeeded(
                    oldValue: oldValue.rawValue,
                    newValue: backgroundImageScope.rawValue
                )
            }
            notifyTerminalPresentationObservers()
        }
    }
    private(set) var backgroundImagePreview: NSImage?
    private(set) var backgroundImageIssueDescription: String = ""
    private(set) var backgroundImagePreviewVersion: Int = 0
    var selectedTheme: String = "" {
        didSet {
            guard selectedTheme != oldValue else { return }
            refreshResolvedActiveThemeInfo()
        }
    }
    /// Owns the theme catalog, its loads and the resolved active theme. See
    /// `SettingsThemeCatalogStore`.
    let themeCatalog = SettingsThemeCatalogStore()
    var availableThemes: [ThemeInfo] {
        get { themeCatalog.availableThemes }
        set { themeCatalog.availableThemes = newValue }
    }
    var isThemeCatalogLoading: Bool { themeCatalog.isLoading }
    var windowPaddingX: Int = ManagedConfigCodec.defaultWindowPaddingX {
        didSet {
            if canonicalizeIfNeeded(\.windowPaddingX, normalize: ManagedConfigCodec.clampedWindowPadding) { return }
            scheduleRealTimeConfigSyncIfNeeded(oldValue: oldValue, newValue: windowPaddingX)
        }
    }
    var windowPaddingY: Int = ManagedConfigCodec.defaultWindowPaddingY {
        didSet {
            if canonicalizeIfNeeded(\.windowPaddingY, normalize: ManagedConfigCodec.clampedWindowPadding) { return }
            scheduleRealTimeConfigSyncIfNeeded(oldValue: oldValue, newValue: windowPaddingY)
        }
    }
    var availableFonts: [String] = []
    var hasBackgroundImage: Bool {
        !backgroundImagePath.isEmpty
    }
    var backgroundImageDisplayTitle: String {
        guard hasBackgroundImage else { return "None" }
        if TerminalBackgroundImageStore.isManagedBackgroundImagePath(backgroundImagePath) {
            return "Imported image"
        }
        let displayName = TerminalBackgroundImageStore.displayName(for: backgroundImagePath)
        return displayName.isEmpty ? "Custom Background Image" : displayName
    }
    var wholeWindowBackgroundImageEnabled: Bool {
        backgroundImageScope == .wholeWindow && hasBackgroundImage
    }
    /// Where the last shown pane is kept. The test host keeps it nowhere, so a
    /// test run never changes the pane a Debug copy opens on; a test that
    /// covers the preference sets its own store.
    @ObservationIgnored var lastPaneDefaults: UserDefaults? = SettingsController.initialLastPaneDefaults
    private static var initialLastPaneDefaults: UserDefaults? {
        isRunningUnderXCTest() ? nil : .standard
    }

    /// Starts on the pane the window last showed, in this launch or an earlier one.
    var selectedSettingsPane: SettingsPane =
        SettingsPane.lastShown(defaults: SettingsController.initialLastPaneDefaults)
    {
        didSet {
            if selectedSettingsPane != oldValue {
                selectedSettingsPane.rememberAsLastShown(defaults: lastPaneDefaults)
            }
            window?.title = SettingsWindowFactory.title(for: selectedSettingsPane)
            handleSelectedSettingsPaneChange(from: oldValue, to: selectedSettingsPane)
            if consumePendingKeybindReloadIfReady(isSettingsVisible: window?.isVisible == true) {
                scheduleKeybindReload()
            }
        }
    }
    var windowBorderEnabled: Bool = WindowBorderPreferences.defaultState.enabled {
        didSet {
            guard windowBorderEnabled != oldValue else { return }
            storeWindowBorderPreference(\.enabled)
            notifyTerminalPresentationObservers()
        }
    }
    var windowBorderScope: WindowBorderScope = WindowBorderPreferences.defaultState.scope {
        didSet {
            guard windowBorderScope != oldValue else { return }
            storeWindowBorderPreference(\.scope)
            notifyTerminalPresentationObservers()
        }
    }
    var windowBorderWidth: Double = WindowBorderPreferences.defaultState.width {
        didSet {
            if canonicalizeIfNeeded(\.windowBorderWidth, normalize: WindowBorderPreferences.normalizedWidth) { return }
            guard windowBorderWidth != oldValue else { return }
            storeWindowBorderPreference(\.width)
            notifyTerminalPresentationObservers()
        }
    }
    var windowBorderRadius: Double = WindowBorderPreferences.defaultState.radius {
        didSet {
            if canonicalizeIfNeeded(\.windowBorderRadius, normalize: WindowBorderPreferences.normalizedRadius) { return }
            guard windowBorderRadius != oldValue else { return }
            storeWindowBorderPreference(\.radius)
            notifyTerminalPresentationObservers()
        }
    }
    var windowBorderColorMode: WindowBorderColorMode = WindowBorderPreferences.defaultState.colorMode {
        didSet {
            guard windowBorderColorMode != oldValue else { return }
            storeWindowBorderPreference(\.colorMode)
            if windowBorderColorMode == .matchTheme {
                refreshResolvedActiveThemeInfo()
            }
            notifyTerminalPresentationObservers()
        }
    }
    var windowBorderFocusedPalette: WindowBorderPalette = WindowBorderPreferences.defaultState.focusedPalette {
        didSet {
            guard windowBorderFocusedPalette != oldValue else { return }
            storeWindowBorderPreference(\.focusedPalette)
            notifyTerminalPresentationObservers()
        }
    }
    var windowBorderUnfocusedPalette: WindowBorderPalette = WindowBorderPreferences.defaultState.unfocusedPalette {
        didSet {
            guard windowBorderUnfocusedPalette != oldValue else { return }
            storeWindowBorderPreference(\.unfocusedPalette)
            notifyTerminalPresentationObservers()
        }
    }
    var windowBorderSparkEnabled: Bool = WindowBorderPreferences.defaultState.effects.sparkEnabled {
        didSet {
            guard windowBorderSparkEnabled != oldValue else { return }
            storeWindowBorderPreference(\.effects.sparkEnabled)
            notifyTerminalPresentationObservers()
        }
    }
    var windowBorderAuraEnabled: Bool = WindowBorderPreferences.defaultState.effects.auraEnabled {
        didSet {
            guard windowBorderAuraEnabled != oldValue else { return }
            storeWindowBorderPreference(\.effects.auraEnabled)
            notifyTerminalPresentationObservers()
        }
    }
    var windowBorderAuraColorHex: String = WindowBorderPreferences.defaultState.effects.auraColorHex {
        didSet {
            if canonicalizeIfNeeded(
                \.windowBorderAuraColorHex,
                normalize: WindowBorderPreferences.normalizedAuraColorHex
            ) { return }
            guard windowBorderAuraColorHex != oldValue else { return }
            storeWindowBorderPreference(\.effects.auraColorHex)
            notifyTerminalPresentationObservers()
        }
    }
    var windowBorderAuraPulse: WindowBorderAuraPulse = WindowBorderPreferences.defaultState.effects.auraPulse {
        didSet {
            guard windowBorderAuraPulse != oldValue else { return }
            storeWindowBorderPreference(\.effects.auraPulse)
            notifyTerminalPresentationObservers()
        }
    }
    var windowBorderSparkSpeed: WindowBorderSparkSpeed = WindowBorderPreferences.defaultState.effects.sparkSpeed {
        didSet {
            guard windowBorderSparkSpeed != oldValue else { return }
            storeWindowBorderPreference(\.effects.sparkSpeed)
            notifyTerminalPresentationObservers()
        }
    }
    var windowBorderEffects: WindowBorderEffects {
        WindowBorderEffects(
            sparkEnabled: windowBorderSparkEnabled,
            auraEnabled: windowBorderAuraEnabled,
            auraColorHex: windowBorderAuraColorHex,
            auraPulse: windowBorderAuraPulse,
            sparkSpeed: windowBorderSparkSpeed
        )
    }

    var windowBorderFocusedGradient: WindowBorderGradient {
        windowBorderGradient(isFocused: true)
    }

    var windowBorderUnfocusedGradient: WindowBorderGradient {
        windowBorderGradient(isFocused: false)
    }

    var windowBorderResolvedThemeName: String? {
        activeThemeInfo?.displayName
    }

    var windowBorderMatchThemeUsesManualFallback: Bool {
        windowBorderColorMode == .matchTheme && activeThemeInfo == nil
    }

    var windowBorderMatchThemeStatusMessage: String {
        if let theme = activeThemeInfo {
            return "Following theme \(theme.displayName)."
        }
        let requestedTheme = Self.normalizedThemeName(selectedTheme)
        guard !requestedTheme.isEmpty else {
            return "No active theme; using Manual palettes."
        }
        return "Theme \"\(requestedTheme)\" unavailable; using Manual palettes."
    }

    /// Whether the tab sidebar can be toggled (Cmd + Shift + B).
    /// Stored in UserDefaults to avoid unknown-key diagnostics from config.yen.
    var tabSidebarEnabled: Bool = TabSidebarPreferences.enabled() {
        didSet {
            guard tabSidebarEnabled != oldValue else { return }
            if !suppressWorkspacePreferencePersistence {
                let previousState = WorkspacePreferenceState(
                    tabSidebarEnabled: oldValue,
                    tabSidebarPresentationMode: tabSidebarPresentationMode,
                    tabSidebarPersistentVisible: TabSidebarController.persistentVisible,
                    paneStyle: paneStyle,
                    splitPaneLabelsEnabled: splitPaneLabelsEnabled,
                    splitPaneWorktreeNamingEnabled: splitPaneWorktreeNamingEnabled,
                    scratchpadEnabled: scratchpadEnabled,
                    backgroundImageScope: backgroundImageScope
                )
                storeWorkspacePreference(\.tabSidebarEnabled)
                TabSidebarController.shared.applyWorkspacePreferenceStateTransition(
                    from: previousState,
                    to: captureWorkspacePreferenceState()
                )
            }
        }
    }

    /// Whether the tab sidebar is transient or persistently docked in terminal windows.
    /// Stored in UserDefaults to avoid unknown-key diagnostics from config.yen.
    var tabSidebarPresentationMode: TabSidebarPresentationMode = TabSidebarPreferences.presentationMode() {
        didSet {
            guard tabSidebarPresentationMode != oldValue else { return }
            if !suppressWorkspacePreferencePersistence {
                TabSidebarController.shared.setPresentationMode(tabSidebarPresentationMode)
            }
        }
    }

    var paneStyle: PaneStyle = .stored() {
        didSet {
            guard paneStyle != oldValue else { return }
            if !suppressWorkspacePreferencePersistence {
                storeWorkspacePreference(\.paneStyle)
            }
            notifySplitPaneLabelObservers()
        }
    }

    /// Whether split panes show a header with an optional custom title.
    /// Stored in UserDefaults to avoid unknown-key diagnostics from config.yen.
    var splitPaneLabelsEnabled: Bool = SplitPaneLabelsPreferences.enabled() {
        didSet {
            guard splitPaneLabelsEnabled != oldValue else { return }
            if !suppressWorkspacePreferencePersistence {
                storeWorkspacePreference(\.splitPaneLabelsEnabled)
            }
            notifySplitPaneLabelObservers()
        }
    }

    /// Whether a split pane with no hand-typed label names itself after the git worktree its
    /// working directory sits in. Only takes effect while `splitPaneLabelsEnabled` is on.
    /// Stored in UserDefaults to avoid unknown-key diagnostics from config.yen.
    var splitPaneWorktreeNamingEnabled: Bool = SplitPaneLabelsPreferences.worktreeNamingEnabled() {
        didSet {
            guard splitPaneWorktreeNamingEnabled != oldValue else { return }
            if !suppressWorkspacePreferencePersistence {
                storeWorkspacePreference(\.splitPaneWorktreeNamingEnabled)
            }
            notifySplitPaneLabelObservers()
        }
    }

    /// Whether the scratchpad can be toggled (Cmd + Shift + J).
    /// Stored in UserDefaults to avoid unknown-key diagnostics from config.yen.
    var scratchpadEnabled: Bool = ScratchpadController.scratchpadEnabled {
        didSet {
            guard scratchpadEnabled != oldValue else { return }
            if !suppressWorkspacePreferencePersistence {
                storeWorkspacePreference(\.scratchpadEnabled)
                if !scratchpadEnabled && ScratchpadController.shared.visible {
                    ScratchpadController.shared.toggle()
                }
            }
        }
    }

    // MARK: - Notification Sounds (stored in UserDefaults, not config.yen)

    /// The alert sound every notification and the bell play.
    var notificationSoundSelection: String = NotificationSoundManager.shared.soundName() {
        didSet {
            soundStore.syncSoundNamePreference(notificationSoundSelection, oldValue: oldValue)
        }
    }

    var soundWhenFocused: Bool = NotificationSoundManager.shared.soundWhenFocused {
        didSet {
            soundStore.syncSoundFocusBehaviorPreference(
                soundWhenFocused,
                oldValue: oldValue,
                keyPath: \.soundWhenFocused
            )
        }
    }

    var bannerWhenFocused: Bool = NotificationSoundManager.shared.bannerWhenFocused {
        didSet {
            soundStore.syncSoundFocusBehaviorPreference(
                bannerWhenFocused,
                oldValue: oldValue,
                keyPath: \.bannerWhenFocused
            )
        }
    }

    var availableSystemSounds: [NotificationSoundOption] = []

    /// Mirrors alert sound and focus-toggle changes into `NotificationSoundManager`.
    private let soundStore = NotificationSoundStore()

    /// Raw shell-integration-features value from config. We preserve user tokens
    /// (sudo, ssh-env, etc.) and ensure `no-cursor` is always present on save.
    @ObservationIgnored private var shellIntegrationFeatures: String = ManagedConfigCodec.defaultShellIntegrationFeatures

    private func windowBorderGradient(isFocused: Bool) -> WindowBorderGradient {
        WindowBorderGradientResolver.gradient(
            isFocused: isFocused,
            colorMode: windowBorderColorMode,
            activeThemeInfo: activeThemeInfo,
            focusedPalette: windowBorderFocusedPalette,
            unfocusedPalette: windowBorderUnfocusedPalette
        )
    }

    private var activeThemeInfo: ThemeInfo? { themeCatalog.activeThemeInfo }

    // Permissions and system status, refreshed while a pane that shows them is visible.
    /// Empty until the Dictation pane first reads macOS with Dictation on.
    var dictationPermissionRows: [DictationPermissionRow] = []
    var notificationAuthorizationStatus: UNAuthorizationStatus = .notDetermined
    var dictationLocalServiceIssueDetail = ""

    /// Dictation is opt-in, and the choice is an app preference, not a config
    /// key. The getter reads the stored choice only, so a render makes no
    /// system call; the setter starts or stops Dictation in the running app.
    var dictationEnabled: Bool {
        get {
            access(keyPath: \.dictationEnabled)
            return DictationEnablement.isEnabled
        }
        set {
            withMutation(keyPath: \.dictationEnabled) {
                DictationController.shared.setEnabled(newValue)
            }
            refreshDictationPermissionRowsIfShown()
        }
    }

    /// Reset removes the stored choice, so the default (off) applies, and
    /// stops Dictation in the running app.
    private func resetDictationChoice() {
        withMutation(keyPath: \.dictationEnabled) {
            DictationController.shared.stop()
            DictationEnablement.removeChoice()
        }
    }

    var dictationLiveTranscriptPreviewEnabled: Bool = DictationPreviewPreferences.liveTranscriptEnabled {
        didSet {
            DictationPreviewPreferences.liveTranscriptEnabled = dictationLiveTranscriptPreviewEnabled
        }
    }

    /// Selected microphone, as a picker identifier. Empty string means System Default.
    /// Writes straight through to `DictationAudioDeviceStore`, so the binder picks it
    /// up on the next session; a change never disturbs a session already running.
    var dictationSelectedInputDeviceIdentifier: String =
        DictationInputDeviceOptionsBuilder.selectedIdentifier(for: DictationAudioDeviceStore.selectedUID())
    {
        didSet {
            guard oldValue != dictationSelectedInputDeviceIdentifier else { return }
            DictationAudioDeviceStore.setSelectedUID(dictationSelectedInputDeviceIdentifier)
            refreshDictationInputDeviceOptions()
        }
    }

    /// Populated eagerly rather than left empty until the picker appears.
    ///
    /// It used to start `[]` and fill only from the row's own `.onAppear`, which
    /// made the row's content depend on the row having already been laid out. Build
    /// the list up front so the picker always has rows to draw on its first render.
    private(set) var dictationInputDeviceOptions: [DictationInputDeviceOption] =
        SettingsController.makeDictationInputDeviceOptions()

    /// Reads the HAL and builds the picker rows. Static so it can seed the stored
    /// property above before `self` exists.
    static func makeDictationInputDeviceOptions() -> [DictationInputDeviceOption] {
        let devices = (try? DictationAudioDeviceResolver.inputDevices()) ?? []
        let defaultName = (try? DictationAudioDeviceResolver.defaultInputDeviceID())
            .flatMap { id in devices.first(where: { $0.objectID == id })?.name }
        return DictationInputDeviceOptionsBuilder.makeOptions(
            devices: devices,
            selectedUID: DictationAudioDeviceStore.selectedUID(),
            defaultDeviceName: defaultName
        )
    }

    /// Why the last dictation session did not use the selected microphone, if it
    /// did not. Phase 2 records this on the recognizer; showing it is the only
    /// thing that makes a fallback visible to the user rather than silent.
    private(set) var dictationInputDeviceFallbackReason: String?

    /// Watches for hot-plug and default-device changes while Settings is open.
    /// Held here so it is torn down with the controller; the monitor unregisters
    /// its HAL listeners on deinit.
    @ObservationIgnored private var dictationAudioDeviceMonitor: DictationAudioDeviceMonitor?

    func startDictationInputDeviceMonitoring() {
        refreshDictationInputDeviceOptions()
        guard dictationAudioDeviceMonitor == nil else { return }
        let monitor = DictationAudioDeviceMonitor { [weak self] _ in
            self?.refreshDictationInputDeviceOptions()
        }
        monitor.start()
        dictationAudioDeviceMonitor = monitor
    }

    func stopDictationInputDeviceMonitoring() {
        dictationAudioDeviceMonitor?.stop()
        dictationAudioDeviceMonitor = nil
    }

    /// Re-read the HAL and rebuild the picker rows. Called on Settings open and from
    /// the device monitor, so hot-plug shows up without a relaunch.
    func refreshDictationInputDeviceOptions() {
        let reason = DictationController.shared.lastInputDeviceFallbackReason
        if reason != dictationInputDeviceFallbackReason {
            dictationInputDeviceFallbackReason = reason
        }

        let options = Self.makeDictationInputDeviceOptions()
        guard options != dictationInputDeviceOptions else { return }
        dictationInputDeviceOptions = options
    }
    var translateOnDictateEnabled: Bool = DictationTranslationPreferences.translateOnDictateEnabled {
        didSet {
            if !dictationTranslationSupportedOnThisMac && translateOnDictateEnabled {
                translateOnDictateEnabled = false
                return
            }
            DictationTranslationPreferences.translateOnDictateEnabled = translateOnDictateEnabled
            if translateOnDictateEnabled {
                scheduleDictationTranslationAssetPreparationIfNeeded()
            } else {
                cancelDictationTranslationAssetPreparation()
            }
        }
    }
    var dictationTranslateTargetLanguageIdentifier: String = DictationTranslationPreferences.targetLanguageIdentifier {
        didSet {
            if canonicalizeIfNeeded(
                \.dictationTranslateTargetLanguageIdentifier,
                normalize: Self.normalizeDictationTranslationIdentifier
            ) { return }
            DictationTranslationPreferences.targetLanguageIdentifier = dictationTranslateTargetLanguageIdentifier
            scheduleDictationTranslationAssetPreparationIfNeeded()
        }
    }
    private(set) var dictationTranslationPreparationRequest: DictationTranslationPreparationRequest?
    var availableDictationTargetLanguages: [DictationTranslationLanguageOption] = [
        DictationTranslationLanguageCatalog.option(
            for: DictationTranslationPreferences.targetLanguageIdentifier
        )
    ] {
        didSet {
            handleAvailableDictationTargetLanguagesChange()
        }
    }

    // Keyboard shortcuts
    /// Owns the shortcut list, the recording state and the conflict scan. See
    /// `SettingsKeybindStore`.
    let keybinds = SettingsKeybindStore()
    var keybindEntries: [KeybindEntry] {
        get { keybinds.entries }
        set { keybinds.entries = newValue }
    }
    /// True while the inline key recorder is capturing a shortcut.
    var keyboardRecordingActive: Bool {
        get { keybinds.isRecording }
        set { keybinds.isRecording = newValue }
    }
    /// True when the config file changed while the shortcut list could not reload,
    /// for example during a recording. The Shortcuts pane offers a refresh.
    var keybindReloadPending: Bool { keybinds.reloadPending }
    /// The engine and macOS state behind the Shortcuts pane's Accessibility row,
    /// read in `refreshGlobalShortcutAccessIfShown()`.
    var globalShortcutAccess = GlobalShortcutAccess()
    var globalShortcutSettings: GlobalShortcutSettingsState {
        .make(
            entries: keybindEntries,
            configHasGlobalKeybinds: globalShortcutAccess.configHasGlobalKeybinds,
            isAccessibilityTrusted: globalShortcutAccess.isAccessibilityTrusted
        )
    }

    // Status
    var statusMessage: String = ""
    var statusSeverity: SettingsStatusSeverity = .success
    @ObservationIgnored private var statusClearWorkItem: DispatchWorkItem?
    @ObservationIgnored private var statusClearGeneration: UInt64 = 0
    @ObservationIgnored private var statusClearActiveGeneration: UInt64?

    /// Open YEN at Login is the app's login item, not a config key. A test
    /// replaces the service so it never registers the test host.
    @ObservationIgnored var loginItemService: LoginItemService = SystemLoginItemService() {
        didSet { refreshLoginItemStatus() }
    }

    /// The login item status as the system last reported it.
    ///
    /// The read is a synchronous system call, measured at about 160 ms, and
    /// SwiftUI reads a toggle's value several times for one render. The panes
    /// read this copy, and `refreshLoginItemStatus` is the only reader of the
    /// system: when the General pane comes on screen, when the app becomes
    /// active with it showing, and after a write.
    private(set) var loginItemStatus: SMAppService.Status = .notRegistered

    /// Reads the login item status from the system.
    ///
    /// After a write the readers are told even when the status did not change,
    /// so a toggle the system refused goes back to the real state.
    func refreshLoginItemStatus(afterWrite: Bool = false) {
        let status = loginItemService.status
        if status != loginItemStatus {
            loginItemStatus = status
        } else if afterWrite {
            withMutation(keyPath: \.loginItemStatus) {}
        }
    }

    /// Getter duplicated in DictationController.backgroundModeActive for AppDelegate use.
    var launchAtLoginNeedsApproval: Bool {
        loginItemStatus == .requiresApproval
    }

    var dictationLocalSpeechServiceReady: Bool {
        dictationLocalServiceIssueDetail.isEmpty
    }

    static func localSpeechStatusDetail(
        for issue: DictationController.LocalServiceIssue?
    ) -> String {
        guard let issue else { return "" }
        return DictationController.localServiceRecoveryBody(for: issue)
    }

    var notificationAuthorizationAllowsDelivery: Bool {
        NotificationAuthorizationStatusPolicy.allowsDelivery(notificationAuthorizationStatus)
    }

    var notificationAuthorizationStatusLabel: String {
        NotificationAuthorizationStatusPolicy.statusLabel(for: notificationAuthorizationStatus)
    }

    var notificationAuthorizationActionTitle: String {
        NotificationAuthorizationStatusPolicy.actionTitle(for: notificationAuthorizationStatus)
    }

    var notificationAuthorizationActionHint: String {
        NotificationAuthorizationStatusPolicy.actionHint(for: notificationAuthorizationStatus)
    }

    var notificationAuthorizationDetailLine: String {
        NotificationAuthorizationStatusPolicy.detailLine(for: notificationAuthorizationStatus)
    }

    var launchAtLogin: Bool {
        get {
            switch loginItemStatus {
            case .enabled, .requiresApproval:
                return true
            case .notRegistered, .notFound:
                return false
            @unknown default:
                return false
            }
        }
        set {
            defer { DictationController.shared.updateIdlePresence() }
            do {
                if newValue {
                    try loginItemService.register()
                } else {
                    try loginItemService.unregister()
                }
            } catch {
                refreshLoginItemStatus(afterWrite: true)
                YEN.logger.error("SettingsController: Launch at login failed: \(error)")
                showStatus("Launch at Login failed: \(error.localizedDescription)", severity: .error, duration: 4)
                return
            }
            refreshLoginItemStatus(afterWrite: true)

            if newValue && launchAtLoginNeedsApproval {
                showStatus("Approve Launch at Login in System Settings", severity: .warning, duration: 4)
            } else if !newValue && launchAtLogin {
                showStatus("Launch at Login still active in System Settings", severity: .warning, duration: 4)
            }
        }
    }

    var dictationTranslationSupportedOnThisMac: Bool {
        DictationTranslationRuntime.supportsInstalledTranslationSession()
    }

    private func enforceDictationTranslationAvailability() {
        guard !dictationTranslationSupportedOnThisMac else { return }
        if translateOnDictateEnabled {
            translateOnDictateEnabled = false
        } else {
            DictationTranslationPreferences.translateOnDictateEnabled = false
        }
    }

    /// Owns the window-session permission-polling timer. See
    /// `SettingsPermissionPollingController`.
    private let permissionPolling = SettingsPermissionPollingController()
    // The deferred font catalog load of a window session: a generation-guarded
    // single-slot task (cancel/yield/re-check). See `GenerationalMainActorTask`.
    private let deferredFontLoadTask = GenerationalMainActorTask()
    @ObservationIgnored private var dictationTranslationPreparationTaskGeneration: UInt64 = 0
    @ObservationIgnored private var hasLoadedNotificationSoundStateForVisibleSession = false
    @ObservationIgnored private var suppressWorkspacePreferencePersistence = false

    /// Owns the theme live-preview lifecycle (debounce, snapshot/revert,
    /// auto-commit). See `ThemePreviewCoordinator`.
    @ObservationIgnored private lazy var themePreview = ThemePreviewCoordinator(host: self)

    /// Theme name loaded from disk when settings opened — baseline for revert.
    @ObservationIgnored private var originalThemeName: String = ""

    /// Debounce work item for sound previews so popover teardown can't stack plays.
    /// Owns the debounced notification-sound live preview. See
    /// `NotificationSoundPreviewCoordinator`.
    private let soundPreview = NotificationSoundPreviewCoordinator()
    /// Debounce work item for real-time config sync from General/Keyboard controls.
    @ObservationIgnored private var realTimeConfigSyncWork: DispatchWorkItem?
    /// Suppresses auto-sync while controller is hydrating state from disk.
    @ObservationIgnored private var suppressRealTimeConfigSync = false
    /// True only while `init()` hydrates config-backed state. Gates Settings-only derived
    /// state (currently the background-image preview decode) off the launch path.
    @ObservationIgnored private var isHydratingConfigAtLaunch = false
    /// Suppresses UserDefaults writes while hydrating border settings.
    @ObservationIgnored private var suppressWindowBorderPersistence = false
    /// Skips controller-side reload handling for config notifications emitted by Settings itself.
    @ObservationIgnored private var pendingSelfInitiatedConfigReloadNotifications = 0
    @ObservationIgnored private var configReloadObserver: NSObjectProtocol?
    /// Observes key-window changes so layout actions target the terminal that was
    /// focused before the Settings panel stole key, not an arbitrary tab.
    @ObservationIgnored private var keyWindowObserver: NSObjectProtocol?
    /// Re-reads system-owned state when YEN becomes active again, so a Login Items
    /// approval made in System Settings shows without another edit in the panel.
    @ObservationIgnored private var appActivationObserver: NSObjectProtocol?
#if DEBUG
    /// Test hook used by unit tests to simulate external theme reloads without touching disk.
    @ObservationIgnored var testThemeNameOnConfigReload: (() -> String?)?
#endif
    /// False while a test supplies the theme name a config reload reads.
    private var configReloadReadsThemeFromDisk: Bool {
#if DEBUG
        testThemeNameOnConfigReload == nil
#else
        true
#endif
    }
    /// Single in-flight refresh task for translation language options.
    @ObservationIgnored private var dictationLanguageRefreshTask: Task<Void, Never>?
    /// Single in-flight asset preparation task for the selected translation pair.
    @ObservationIgnored private var dictationTranslationPreparationTask: Task<Void, Never>?

    /// Canonical home is `ManagedConfigDocument`; aliased here so the many
    /// `Self.themeColorKeys` / `backgroundImageManagedKeys` refs keep compiling.
    static let themeColorKeys = ManagedConfigDocument.themeColorKeys
    private static let backgroundImageManagedKeys = ManagedConfigDocument.backgroundImageManagedKeys

    static func normalizeDictationTranslationIdentifier(_ identifier: String) -> String {
        DictationTranslationPreferences.normalizeLanguageIdentifier(identifier)
    }

    static func validatedDictationTargetIdentifier(
        currentIdentifier: String,
        supportedIdentifiers: [String],
        preferredIdentifier: String
    ) -> String {
        DictationTranslationPreferences.validatedTargetIdentifier(
            currentIdentifier: currentIdentifier,
            supportedIdentifiers: supportedIdentifiers,
            preferredIdentifier: preferredIdentifier
        )
    }

    // MARK: - Private Properties

    private var configPath: String {
        Self.defaultConfigPath()
    }

    // MARK: - Initialization

    private init() {
        keybinds.host = self
        themeCatalog.host = self
        TabSidebarPreferences.registerDefaults()
        SplitPaneLabelsPreferences.registerDefaults()
        WindowBorderPreferences.registerDefaults()
        BackgroundImageScopePreferences.registerDefaults()
        removeWholeWindowBackgroundRuntimeConfigIfPresent()
        loadWindowBorderPreferences()
        // Hydrate the config-backed state. Without this, values like
        // `copyOnSelect` and `backgroundImagePath` kept their hardcoded in-memory
        // defaults until the Settings window was opened for the first time — so
        // `copy-on-select = false` was ignored by the Scratchpad and the Git-drawer
        // diff, and a saved "Whole Window" background scope rendered per-split.
        //
        // `suppressRealTimeConfigSync` is required, not cosmetic: with `window == nil`,
        // `scheduleRealTimeConfigSync()` takes the not-visible branch and calls
        // `persistConfig` SYNCHRONOUSLY, so every key differing from its in-memory
        // default would trigger a full parse-merge-write of config.yen on the main
        // thread during launch.
        suppressRealTimeConfigSync = true
        isHydratingConfigAtLaunch = true
        loadConfig()
        isHydratingConfigAtLaunch = false
        suppressRealTimeConfigSync = false
        configReloadObserver = NotificationCenter.default.addObserver(
            forName: .yenConfigDidReload,
            object: nil,
            queue: .main
        ) { _ in
            // WindowBorderPreferencesTests depends on config reload settling synchronously.
            MainActor.assumeIsolated { [weak self] in
                self?.handleConfigReloadNotification()
            }
        }
        keyWindowObserver = NotificationCenter.default.addObserver(
            forName: NSWindow.didBecomeKeyNotification,
            object: nil,
            queue: .main
        ) { notification in
            MainActor.assumeIsolated { [weak self] in
                self?.recordKeyTerminalController(from: notification)
            }
        }
        appActivationObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.didBecomeActiveNotification,
            object: nil,
            queue: .main
        ) { _ in
            MainActor.assumeIsolated { [weak self] in
                self?.refreshSystemOwnedStateAfterActivation()
            }
        }
        enforceDictationTranslationAvailability()
    }

    /// `SMAppService` status and the Dictation permissions have no change
    /// notification, so each is read again when its pane comes on screen and
    /// when the app becomes active with it showing: a grant made in System
    /// Settings ends with the user back in YEN.
    private func refreshSystemOwnedStateAfterActivation() {
        guard window?.isVisible == true else { return }
        if selectedSettingsPane == .general {
            refreshLoginItemStatus()
        }
        refreshDictationPermissionRowsIfShown()
        refreshGlobalShortcutAccessIfShown()
    }

    /// The Accessibility row reads the engine and macOS only while the Shortcuts
    /// pane is on screen. A grant ends with the user back in YEN, which reads it
    /// again on activation; nothing polls.
    func refreshGlobalShortcutAccessIfShown() {
        guard window?.isVisible == true, selectedSettingsPane == .shortcuts else { return }
        let access = GlobalShortcutAccess.live()
        if globalShortcutAccess != access {
            globalShortcutAccess = access
        }
    }

    /// The Shortcuts pane's Accessibility row: the macOS trust prompt, then the
    /// Accessibility page in System Settings.
    func performAccessibilityPermissionAction() {
        DictationController.requestAccessibilityThenOpenSettings()
    }

    /// The Dictation permission rows read macOS only while they are on screen:
    /// Settings visible, on the Dictation pane, with Dictation on.
    static func readsDictationPermissions(
        windowVisible: Bool,
        selectedPane: SettingsPane,
        dictationEnabled: Bool
    ) -> Bool {
        windowVisible && selectedPane == .dictation && dictationEnabled
    }

    /// Whether turning Dictation on must bring Settings up on the Dictation
    /// pane, because the pane is not on screen already.
    static func needsDictationPaneShown(windowVisible: Bool, selectedPane: SettingsPane) -> Bool {
        !(windowVisible && selectedPane == .dictation)
    }

    func refreshDictationPermissionRowsIfShown() {
        guard Self.readsDictationPermissions(
            windowVisible: window?.isVisible == true,
            selectedPane: selectedSettingsPane,
            dictationEnabled: dictationEnabled
        ) else { return }
        refreshPermissions()
        refreshDictationLocalSpeechServiceStatus()
    }

    /// Runs a permission row's action. macOS answers a request through its
    /// completion, which reads the rows again.
    func performDictationPermissionAction(for destination: DictationController.PrivacyDestination) {
        DictationController.shared.openSettings(for: destination) { [weak self] in
            self?.refreshDictationPermissionRowsIfShown()
        }
    }

    /// Shows Settings on the Dictation pane, whose rows say what Dictation
    /// still needs. Turning Dictation on with a permission missing calls this
    /// in place of opening a window of its own.
    func showDictationPaneIfHidden() {
        guard Self.needsDictationPaneShown(
            windowVisible: window?.isVisible == true,
            selectedPane: selectedSettingsPane
        ) else {
            refreshDictationPermissionRowsIfShown()
            return
        }
        show(pane: .dictation)
    }

    /// Opens System Settings at Login Items, where a pending approval is granted.
    func openLoginItemsSettings() {
        SMAppService.openSystemSettingsLoginItems()
    }

    /// Records the terminal controller behind a newly key window so it can be
    /// preferred as the layout target. Ignores the Settings panel itself and any
    /// non-terminal utility window so the last real terminal focus is preserved.
    private func recordKeyTerminalController(from notification: Notification) {
        guard let keyWindow = notification.object as? NSWindow else { return }
        guard keyWindow !== window else { return }
        guard let controller = keyWindow.windowController as? BaseTerminalController else { return }
        layoutApplier.recordFocusedTerminalController(controller)
    }

    deinit {
        if let configReloadObserver {
            NotificationCenter.default.removeObserver(configReloadObserver)
        }
        if let keyWindowObserver {
            NotificationCenter.default.removeObserver(keyWindowObserver)
        }
        if let appActivationObserver {
            NotificationCenter.default.removeObserver(appActivationObserver)
        }
        Self.removeWholeWindowBackgroundRuntimeConfigIfPresent(
            at: Self.wholeWindowBackgroundRuntimeConfigPath(for: Self.defaultConfigPath())
        )
        let presentationCoordinator = presentationCoordinator
        // GenerationalMainActorTask.cancel() is @MainActor-isolated; hop through a
        // MainActor Task (the helpers are reference types, so capturing them keeps
        // them alive past self's teardown). Raw Task.cancel() below is nonisolated.
        let themeCatalog = themeCatalog
        let deferredFontLoadTask = deferredFontLoadTask
        let keybinds = keybinds
        Task { @MainActor in
            presentationCoordinator.cancelRefresh()
            themeCatalog.cancelLoads()
            deferredFontLoadTask.cancel()
            keybinds.cancelScheduledReload()
        }
        dictationLanguageRefreshTask?.cancel()
        dictationTranslationPreparationTask?.cancel()
        dictationTranslationPreparationTask = nil
    }

    // MARK: - Window Management

    func show() {
        show(pane: nil)
    }

    func toggleVisibility() {
        if window?.isVisible == true {
            hide()
            return
        }
        show()
    }

    @MainActor
    func showNotificationSettings() {
        show(pane: .notifications)
    }

    func show(pane: SettingsPane?) {
        enforceDictationTranslationAvailability()
        let windowWasVisible = window?.isVisible == true
        if let pane {
            selectedSettingsPane = pane
        }
        if !windowWasVisible, selectedSettingsPane == .general {
            // A pane change in a visible window reads it in `handleSelectedSettingsPaneChange`.
            refreshLoginItemStatus()
        }
        let createdWindow = windowController.ensureWindow()
        themeCatalog.loadIfNeeded()

        prepareForPresentation()

        windowController.bringToFront(restoringStoredFrame: createdWindow)

        let reason = presentationCoordinator.presentationReason(
            createdWindow: createdWindow,
            windowWasVisible: windowWasVisible,
            requestedPane: pane
        )
        presentationCoordinator.scheduleRefreshIfNeeded(
            for: reason,
            isWindowVisible: { [weak self] in
                self?.window?.isVisible == true
            },
            refresh: { [weak self] in
                self?.performVisibleSessionRefresh()
            }
        )
    }

    func hide() {
        window?.close()
    }

    /// Panes that show system permission state, which has no change notification.
    private static let permissionPanes: Set<SettingsPane> = [.notifications, .dictation]
    /// The Dictation pane reads its permissions on activation and after a
    /// request instead, so only the Notifications pane polls.
    private static let permissionPollingPanes: Set<SettingsPane> = [.notifications]

    private func startPermissionPolling() {
        guard Self.permissionPollingPanes.contains(selectedSettingsPane), window?.isVisible == true else {
            stopPermissionPolling()
            return
        }
        permissionPolling.start { [weak self] in
            self?.refreshNotificationAuthorizationStatus()
        }
    }

    private func stopPermissionPolling() {
        permissionPolling.stop()
    }

    private func handleSelectedSettingsPaneChange(from oldPane: SettingsPane, to newPane: SettingsPane) {
        guard oldPane != newPane else { return }
        guard window?.isVisible == true else {
            stopPermissionPolling()
            return
        }

        switch newPane {
        case .appearance:
            refreshThemeDependentPresentationState()
            scheduleFontCatalogLoadIfNeeded()
        case .general:
            refreshSystemOwnedStateAfterActivation()
        case .notifications, .dictation:
            ensureNotificationSoundStateLoadedForVisibleSession()
            refreshVisibleSoundsState()
        case .shortcuts:
            // Belt-and-suspenders alongside `selectedSettingsPane`'s `didSet`, which already
            // consumes a pending reload on pane change: force a load here too if the entry
            // list is still empty (e.g. first-ever open landed on Shortcuts with no prior
            // pending flag set), so the pane never renders a silently empty shortcut list.
            if keybindEntries.isEmpty || consumePendingKeybindReloadIfReady(isSettingsVisible: true) {
                scheduleKeybindReload()
            }
            refreshGlobalShortcutAccessIfShown()
        }

        updatePermissionPollingForCurrentPane()
    }

    private func updatePermissionPollingForCurrentPane() {
        if Self.permissionPollingPanes.contains(selectedSettingsPane) {
            startPermissionPolling()
        } else {
            stopPermissionPolling()
        }
    }

    private func prepareForPresentation() {
        // If Settings is already open, flush pending debounced edits first so
        // deep links/re-open calls don't discard the user's latest changes.
        commitPendingThemeSelectionIfNeeded()
        flushPendingRealTimeConfigSyncIfNeeded()

        // Revert any in-flight preview before reloading.
        themePreview.cancelPendingPreview()
        realTimeConfigSyncWork?.cancel()
        realTimeConfigSyncWork = nil
        revertThemePreview()
    }

    private func performVisibleSessionRefresh() {
        suppressRealTimeConfigSync = true
        defer { suppressRealTimeConfigSync = false }

        hasLoadedNotificationSoundStateForVisibleSession = false
        loadConfig()
        loadWorkspacePreferences()
        loadWindowBorderPreferences()
        refreshThemeDependentPresentationState()

        if selectedSettingsPane == .appearance || availableFonts.isEmpty {
            scheduleFontCatalogLoadIfNeeded()
        }

        if Self.permissionPanes.contains(selectedSettingsPane) {
            ensureNotificationSoundStateLoadedForVisibleSession()
        }

        keybinds.beginVisibleSession()
        refreshGlobalShortcutAccessIfShown()

        // Capture baseline theme for preview revert.
        originalThemeName = selectedTheme

        if Self.permissionPanes.contains(selectedSettingsPane) {
            refreshVisibleSoundsState()
        }
        updatePermissionPollingForCurrentPane()
    }

    /// The live preview shows the theme in every pane, so the catalog and the
    /// resolved theme stay current whichever pane is selected.
    private func refreshThemeDependentPresentationState() {
        scheduleThemeReloadIfNeeded()
        refreshResolvedActiveThemeInfo()
    }

    private func refreshVisibleSoundsState() {
        refreshDictationPermissionRowsIfShown()
        refreshNotificationAuthorizationStatus()
        refreshDictationLocalSpeechServiceStatus()
        refreshDictationTranslationLanguageOptions()
    }

    private func ensureNotificationSoundStateLoadedForVisibleSession() {
        guard window?.isVisible == true else { return }
        guard !hasLoadedNotificationSoundStateForVisibleSession else { return }
        loadNotificationSoundState()
        hasLoadedNotificationSoundStateForVisibleSession = true
    }

    private func scheduleThemeReloadIfNeeded(force: Bool = false) {
        themeCatalog.scheduleReloadIfNeeded(force: force)
    }

    private func scheduleFontCatalogLoadIfNeeded() {
        deferredFontLoadTask.cancel()
        if let cached = Self.cachedMonospaceFonts {
            availableFonts = Self.fontCatalogIncludingCurrentFont(
                cached,
                currentFontFamily: fontFamily
            )
            return
        }
        deferredFontLoadTask.run(
            shouldProceed: { [weak self] in self?.window?.isVisible == true }
        ) { [weak self] isStillCurrent in
            guard let self else { return }
            let currentFontFamily = self.fontFamily
            let fontSnapshotTask = Task.detached(priority: .utility) {
                Self.buildMonospaceFontCatalog()
            }
            let fonts = await withTaskCancellationHandler(operation: {
                await fontSnapshotTask.value
            }, onCancel: {
                fontSnapshotTask.cancel()
            })

            guard isStillCurrent() else { return }

            Self.cachedMonospaceFonts = fonts
            self.availableFonts = Self.fontCatalogIncludingCurrentFont(
                fonts,
                currentFontFamily: currentFontFamily
            )
        }
    }

    private func scheduleKeybindReload() {
        keybinds.scheduleReload()
    }

    // MARK: - Visible Session

    /// Ends the work that only a visible window needs, and saves what the user
    /// left pending. Runs while the window closes, before its views are released.
    private func endVisibleSession() {
        stopPermissionPolling()
        presentationCoordinator.cancelRefresh()
        themeCatalog.cancelLoads()
        deferredFontLoadTask.cancel()
        keybinds.cancelScheduledReload()
        dictationLanguageRefreshTask?.cancel()
        dictationLanguageRefreshTask = nil
        cancelDictationTranslationAssetPreparation()
        // Reset the status BEFORE the close-time flushes below. Those flushes can produce
        // a genuine "Apply failed: ..." that the user must still see on the next open;
        // clearing afterwards would erase the very failure this close just discovered.
        // Clearing here still kills a stale toast frozen by the cancelled timer.
        statusClearActiveGeneration = nil
        statusMessage = ""
        statusSeverity = .success
        commitPendingThemeSelectionIfNeeded()
        flushPendingRealTimeConfigSyncIfNeeded()
        revertThemePreview()
        hasLoadedNotificationSoundStateForVisibleSession = false
        keybinds.endVisibleSession()
        soundPreview.cancelAndStop()
        // The work item scheduled by `showStatus` is the ONLY production clearer of
        // `statusMessage`, so cancelling it without clearing the message froze the footer
        // badge into the next open. The reset itself happens ABOVE, before the close-time
        // flushes, so a failure those flushes report is preserved.
        statusClearWorkItem?.cancel()
        statusClearWorkItem = nil
    }

    func refreshDictationLocalSpeechServiceStatus() {
        let issueDetail = Self.localSpeechStatusDetail(
            for: DictationController.shared.currentLocalServiceIssue
        )
        if dictationLocalServiceIssueDetail != issueDetail {
            dictationLocalServiceIssueDetail = issueDetail
        }
    }

    func refreshNotificationAuthorizationStatus() {
        UNUserNotificationCenter.current().getNotificationSettings { [weak self] settings in
            Task { @MainActor [weak self] in
                guard let self else { return }
                let authorizationStatus = settings.authorizationStatus
                if self.notificationAuthorizationStatus != authorizationStatus {
                    self.notificationAuthorizationStatus = authorizationStatus
                }
            }
        }
    }

    func handleNotificationAuthorizationAction() {
        UNUserNotificationCenter.current().getNotificationSettings { [weak self] settings in
            Task { @MainActor [weak self] in
                guard let self else { return }
                let authorizationStatus = settings.authorizationStatus
                if self.notificationAuthorizationStatus != authorizationStatus {
                    self.notificationAuthorizationStatus = authorizationStatus
                }

                switch authorizationStatus {
                case .notDetermined:
                    AppDelegate.requestNotificationAuthorizationIfNeeded()
                    self.showStatus("Requesting notification permission", severity: .info, duration: 3)
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
                        self?.refreshNotificationAuthorizationStatus()
                    }
                case .authorized, .provisional, .ephemeral, .denied:
                    AppDelegate.openNotificationSystemSettings()
                    self.showStatus("Opening Notification settings", severity: .info, duration: 3)
                @unknown default:
                    AppDelegate.openNotificationSystemSettings()
                    self.showStatus("Opening Notification settings", severity: .info, duration: 3)
                }
            }
        }
    }

    func validateDictationTranslationSelectionInBackground() {
        refreshDictationTranslationLanguageOptions()
    }

    private func refreshDictationTranslationLanguageOptions() {
        dictationLanguageRefreshTask?.cancel()
        dictationLanguageRefreshTask = Task { @MainActor [weak self] in
            guard let self else { return }
            guard !Task.isCancelled else { return }

            let options = await DictationTranslationLanguageCatalog.supportedLanguageOptions(
                sourceLocaleIdentifier: self.currentDictationTranslationSourceLocaleIdentifier()
            )
            guard !Task.isCancelled else { return }
            if options.isEmpty {
                self.availableDictationTargetLanguages = []
                return
            }

            self.availableDictationTargetLanguages = options
        }
    }

    private func handleAvailableDictationTargetLanguagesChange() {
        if availableDictationTargetLanguages.isEmpty {
            if translateOnDictateEnabled {
                translateOnDictateEnabled = false
            } else {
                DictationTranslationPreferences.translateOnDictateEnabled = false
            }
            return
        }

        let validated = Self.validatedDictationTargetIdentifier(
            currentIdentifier: dictationTranslateTargetLanguageIdentifier,
            supportedIdentifiers: availableDictationTargetLanguages.map(\.identifier),
            preferredIdentifier: DictationTranslationPreferences.preferredTargetLanguageIdentifier
        )
        if validated != dictationTranslateTargetLanguageIdentifier {
            dictationTranslateTargetLanguageIdentifier = validated
        }
        scheduleDictationTranslationAssetPreparationIfNeeded()
    }

    private func cancelDictationTranslationAssetPreparation() {
        dictationTranslationPreparationTask?.cancel()
        dictationTranslationPreparationTask = nil
        dictationTranslationPreparationRequest = nil
        dictationTranslationPreparationTaskGeneration &+= 1
    }

    private func scheduleDictationTranslationAssetPreparationIfNeeded() {
        cancelDictationTranslationAssetPreparation()
        guard dictationTranslationSupportedOnThisMac else { return }
        guard translateOnDictateEnabled else { return }
        guard window?.isVisible == true else { return }
        guard !availableDictationTargetLanguages.isEmpty else { return }

        let sourceLocaleIdentifier = currentDictationTranslationSourceLocaleIdentifier()
        let targetLanguageIdentifier = dictationTranslateTargetLanguageIdentifier
        let generation = dictationTranslationPreparationTaskGeneration
        dictationTranslationPreparationTask = Task { @MainActor [weak self] in
            guard let self else { return }
            defer {
                if self.dictationTranslationPreparationTaskGeneration == generation {
                    self.dictationTranslationPreparationTask = nil
                }
            }
            guard !Task.isCancelled,
                  self.dictationTranslationPreparationTaskGeneration == generation else { return }

            let plan = await self.dictationTranslationAssetPreparer.preparationPlan(
                sourceLocaleIdentifier: sourceLocaleIdentifier,
                targetLanguageIdentifier: targetLanguageIdentifier,
                isAppActive: { NSApp.isActive }
            )
            guard !Task.isCancelled,
                  self.dictationTranslationPreparationTaskGeneration == generation else { return }

            switch plan {
            case .terminal(let outcome):
                self.dictationTranslationPreparationRequest = nil
                self.handleDictationTranslationPreparationOutcome(
                    outcome,
                    sourceLocaleIdentifier: sourceLocaleIdentifier,
                    targetLanguageIdentifier: targetLanguageIdentifier
                )
            case .request(let request):
                self.dictationTranslationPreparationRequest = request
            }
        }
    }

    private func currentDictationTranslationSourceLocaleIdentifier() -> String {
        DictationController.shared.currentTranslationSourceLocaleIdentifier()
    }

    private func handleDictationTranslationPreparationOutcome(
        _ outcome: DictationTranslationAssetPreparationOutcome,
        sourceLocaleIdentifier: String,
        targetLanguageIdentifier: String
    ) {
        let source = Self.normalizeDictationTranslationIdentifier(sourceLocaleIdentifier)
        let target = Self.normalizeDictationTranslationIdentifier(targetLanguageIdentifier)
        YEN.logger.info(
            "SettingsController: dictation_translation_preparation outcome=\(String(describing: outcome)) source=\(source) target=\(target)"
        )

        switch outcome {
        case .prepared:
            let targetLabel = DictationTranslationLanguageCatalog.option(for: target).displayName
            showStatus("Translation ready: \(targetLabel)", severity: .success, duration: 3)
        case .failed:
            showStatus(
                "Translation download failed; keeping original transcript.",
                severity: .warning,
                duration: 4
            )
        case .unsupportedPair:
            showStatus(
                "Unsupported language pair for this locale.",
                severity: .warning,
                duration: 4
            )
        case .sameLanguage:
            showStatus(
                "Target matches source; translation off.",
                severity: .info,
                duration: 3
            )
        case .unsupportedOS, .alreadyInstalled, .inactiveApp:
            break
        }
    }

    func prepareDictationTranslationAssets(
        with session: TranslationSession,
        requestID: UUID
    ) async {
        guard let request = dictationTranslationPreparationRequest,
              request.id == requestID else { return }

        do {
            try await withTaskCancellationHandler(operation: {
                try await session.prepareTranslation()
            }, onCancel: {
                session.cancel()
            })
            guard let currentRequest = dictationTranslationPreparationRequest,
                  currentRequest.id == requestID else { return }
            dictationTranslationPreparationRequest = nil
            handleDictationTranslationPreparationOutcome(
                .prepared,
                sourceLocaleIdentifier: currentRequest.sourceLocaleIdentifier,
                targetLanguageIdentifier: currentRequest.targetLanguageIdentifier
            )
        } catch {
            if error is CancellationError {
                return
            }
            guard let currentRequest = dictationTranslationPreparationRequest,
                  currentRequest.id == requestID else { return }
            dictationTranslationPreparationRequest = nil
            handleDictationTranslationPreparationOutcome(
                .failed,
                sourceLocaleIdentifier: currentRequest.sourceLocaleIdentifier,
                targetLanguageIdentifier: currentRequest.targetLanguageIdentifier
            )
        }
    }

    // MARK: - Config Management

    /// Says what Reset All touches. It also deletes the stored background
    /// image, which the alert names when there is one.
    static func resetAllAlertMessage(hasBackgroundImage: Bool) -> String {
        var message = "This restores every setting and shortcut to its default."
        if hasBackgroundImage {
            message += " It also removes the stored background image."
        }
        return message + " You cannot undo this."
    }

    func confirmResetAllSettings() {
        presentSettingsConfirmationAlert(
            title: "Reset All Settings?",
            message: Self.resetAllAlertMessage(hasBackgroundImage: hasBackgroundImage),
            confirmButtonTitle: "Reset All"
        ) { [weak self] in
            self?.resetAllSettingsToDefaults()
        }
    }

    func confirmEndAllPersistentSessions(count: Int, onEnded: @escaping () -> Void) {
        presentSettingsConfirmationAlert(
            title: count == 1 ? "End 1 Session?" : "End All \(count) Sessions?",
            message: "Every pane's shell and the programs running in it stop, including panes open now. You cannot undo this.",
            confirmButtonTitle: "End Sessions"
        ) {
            PersistentSessions.endAllSessions()
            onEnded()
        }
    }

    func confirmRestoreDefaultShortcuts() {
        presentSettingsConfirmationAlert(
            title: "Restore Default Shortcuts?",
            message: "This restores every shortcut to its default. You cannot undo this.",
            confirmButtonTitle: "Restore"
        ) { [weak self] in
            self?.restoreDefaultShortcuts()
        }
    }

    private func presentSettingsConfirmationAlert(
        title: String,
        message: String = "",
        confirmButtonTitle: String,
        onConfirm: @escaping () -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = title
        if !message.isEmpty {
            alert.informativeText = message
        }
        alert.alertStyle = .warning
        let confirmButton = alert.addButton(withTitle: confirmButtonTitle)
        confirmButton.hasDestructiveAction = true
        alert.addButton(withTitle: "Cancel")

        if let window {
            alert.beginSheetModal(for: window) { response in
                guard response == .alertFirstButtonReturn else { return }
                onConfirm()
            }
        } else if alert.runModal() == .alertFirstButtonReturn {
            onConfirm()
        }
    }

    /// Show a layout status where the user can actually see it.
    ///
    /// `showStatus` only renders in the Settings footer. Layouts are applied from the
    /// File menu, a hotkey, and the command palette, so with Settings closed every
    /// message — "Layout applied", "Already a single pane", "Open a terminal window
    /// first", "No focused terminal pane", "Layout failed", and the destructive
    /// single-pane confirmation — was invisible. Mirror it onto the terminal toast
    /// stack when the Settings window is not on screen.
    func showLayoutStatus(
        _ message: String,
        severity: SettingsStatusSeverity = .success,
        duration: TimeInterval = 2,
        targetWindow: NSWindow? = nil
    ) {
        showStatus(message, severity: severity, duration: duration)
        guard window?.isVisible != true else { return }
        // Prefer the window `applyLayout` already resolved. `NSApp.keyWindow` is nil in
        // the branch the layout routing explicitly supports — no key window, main window
        // is a terminal — and returning there dropped the toast in exactly the case this
        // exists for.
        guard let windowNumber = (targetWindow ?? NSApp.keyWindow ?? NSApp.mainWindow)?.windowNumber else { return }
        NotificationCenter.default.post(
            name: .yenLayoutStatusToast,
            object: nil,
            userInfo: [
                Notification.Name.yenLayoutStatusMessageKey: message,
                Notification.Name.yenLayoutStatusWindowNumberKey: windowNumber,
                Notification.Name.yenLayoutStatusSeverityKey: Self.layoutStatusSeverityRawValue(for: severity),
            ]
        )
    }

    private static func layoutStatusSeverityRawValue(for severity: SettingsStatusSeverity) -> String {
        switch severity {
        case .success: return "success"
        case .info: return "info"
        case .warning: return "warning"
        case .error: return "error"
        }
    }

    /// The theme a reset selects: the default theme when this build ships it,
    /// otherwise none. Removing the `theme` key instead would leave the terminal
    /// on the engine's built-in colors with no tile selected.
    private var defaultThemeSelection: String {
        SettingsThemeCatalog.resolveThemeInfo(
            named: ThemeConfigRepair.defaultThemeName,
            in: themeCatalog.currentSnapshot()
        )?.configReference ?? ""
    }

    private func restoreDefaultShortcuts() {
        withCoalescedSettingsNotifications {
            restoreDefaultShortcutsTransaction()
        }
    }

    private func restoreDefaultShortcutsTransaction() {
        performManagedConfigResetTransaction(successMessage: "Default shortcuts restored") {
            keybinds.restoreDefaults()
        }
    }

    private func resetAllSettingsToDefaults() {
        withCoalescedSettingsNotifications {
            performConfigurationResetTransaction(
                successMessage: "All settings reset to defaults",
                postSuccess: {
                    DesktopExtras.shared.setUsage(false)
                    TokenMenuDisplay.reset()
                    TokenPlanConnection.reset()
                    TokenLimitAlerts.reset()
                    DesktopExtras.shared.setWallpaper(false)
                    try? TerminalBackgroundImageStore.cleanupManagedImages()
                    // The login item is system state, so it changes only after
                    // the save succeeded and is not part of the rollback.
                    self.refreshLoginItemStatus()
                    if self.launchAtLogin {
                        self.launchAtLogin = false
                    }
                    self.resetDictationChoice()
                    self.automaticUpdateChecks = true
                }
            ) {
                suppressRealTimeConfigSync = true
                resetManagedConfigSettings()
                backgroundImageScope = BackgroundImageScopePreferences.defaultScope
                selectedTheme = defaultThemeSelection
                keybinds.restoreDefaults()
                suppressRealTimeConfigSync = false

                applyWindowBorderDefaults()
                applyWorkspacePreferenceState(WorkspacePreferences.defaultState, persist: true)
                setPersistentSessionsPreference(nil)
                dictationLiveTranscriptPreviewEnabled = false
                translateOnDictateEnabled = false
                dictationTranslateTargetLanguageIdentifier = Self.normalizeDictationTranslationIdentifier(
                    DictationTranslationPreferences.preferredTargetLanguageIdentifier
                )
                dictationSelectedInputDeviceIdentifier = ""
                resetNotificationPreferencesToDefaults()
                loadNotificationSoundState()
            }
        }
    }

    private func performManagedConfigResetTransaction(
        successMessage: String,
        postSuccess: (() -> Void)? = nil,
        mutation: () -> Void
    ) {
        performConfigurationResetTransaction(successMessage: successMessage, postSuccess: postSuccess) {
            suppressRealTimeConfigSync = true
            mutation()
            suppressRealTimeConfigSync = false
        }
    }

    private func performConfigurationResetTransaction(
        successMessage: String,
        postSuccess: (() -> Void)? = nil,
        mutation: () -> Void
    ) {
        guard SettingsConfigurationReset.reset(
            captureRollback: captureConfigurationRollbackState,
            mutate: mutation,
            persist: {
                persistConfig(
                    postReloadNotification: true,
                    successMessage: successMessage,
                    failurePrefix: "Reset failed"
                )
            },
            restore: restoreConfigurationRollbackState
        ) else {
            showStatus("Reset failed: restored previous settings.", severity: .error, duration: 4)
            return
        }
        postSuccess?()
    }

    private func applyWindowBorderDefaults() {
        WindowBorderPreferences.store(WindowBorderPreferences.defaultState)
        loadWindowBorderPreferences()
    }

    private func resetNotificationPreferencesToDefaults() {
        SettingsConfigurationReset.resetNotificationPreferencesToDefaults()
    }

    private var rollbackDictationState: SettingsConfigurationRollbackState.DictationState {
        .init(
            liveTranscriptPreviewEnabled: dictationLiveTranscriptPreviewEnabled,
            translateOnDictateEnabled: translateOnDictateEnabled,
            targetLanguageIdentifier: dictationTranslateTargetLanguageIdentifier,
            inputDeviceIdentifier: dictationSelectedInputDeviceIdentifier
        )
    }

    private func captureConfigurationRollbackState() -> SettingsConfigurationRollbackState {
        SettingsConfigurationReset.captureRollbackState(
            configPath: configPath,
            workspace: captureWorkspacePreferenceState(),
            dictation: rollbackDictationState
        )
    }

    private func restoreConfigurationRollbackState(_ rollback: SettingsConfigurationRollbackState) {
        SettingsConfigurationReset.restoreRollbackState(
            rollback,
            configPath: configPath,
            writeConfigFile: { try writeConfigFile($0) },
            restoreWorkspacePreferenceState: restoreWorkspacePreferenceState,
            restoreDictation: { dictation in
                dictationLiveTranscriptPreviewEnabled = dictation.liveTranscriptPreviewEnabled
                translateOnDictateEnabled = dictation.translateOnDictateEnabled
                dictationTranslateTargetLanguageIdentifier = dictation.targetLanguageIdentifier
                dictationSelectedInputDeviceIdentifier = dictation.inputDeviceIdentifier
            }
        )
        suppressRealTimeConfigSync = true
        reloadSettingsAfterRollback()
        suppressRealTimeConfigSync = false
        // Keep Sessions Running is read from the preference, so say it changed.
        withMutation(keyPath: \.persistentSessionsEnabled) {}
        reloadTerminalConfigSilently()
    }

    private func reloadSettingsAfterRollback() {
        loadConfig()
        loadThemes()
        loadWindowBorderPreferences()
        loadNotificationSoundState()
        keybinds.load()
        keybinds.isRecording = false
    }

    /// A managed key whose hand-written value Settings normalized on load.
    private struct LoadedRawManagedValue {
        /// The value exactly as written in `config.yen`.
        let raw: String
        /// The value Settings would write for it after normalization.
        let managed: String
    }

    /// Every `config.yen` key Settings manages, declared once, in the order the
    /// writer emits them. The reset, the reader, the writer and the list of
    /// keys kept in the file's own spelling all come from this list.
    ///
    /// `theme` is not in it: a reset picks a default theme by appearance, so
    /// the reader, the writer and both resets name it themselves.
    private static let managedConfigSettings: [ManagedConfigSetting] = [
        // FIRST occurrence wins, matching the writer. `font-family` is repeatable
        // (a fallback chain) and `ManagedConfigDocument.merged` replaces only the
        // FIRST occurrence with the managed value. A last-wins reader would load
        // the final fallback, typically a symbol or emoji font, and the next
        // Settings write would then stamp that over the user's primary family.
        .value(
            "font-family", \.fontFamily, default: ManagedConfigCodec.defaultFontFamily,
            preservesFileSpelling: false, firstOccurrenceWins: true,
            parse: { $0 }, format: { $0 }
        ),
        .value(
            "font-size", \.fontSize, default: ManagedConfigCodec.defaultFontSize,
            parse: { Double($0) ?? ManagedConfigCodec.defaultFontSize },
            format: { String(Int(ManagedConfigCodec.normalizedFontSize($0))) }
        ),
        .value(
            "cursor-style", \.cursorStyle, default: ManagedConfigCodec.defaultCursorStyle,
            parse: { TerminalCursorStyle(configValue: $0) }, format: { $0.rawValue }
        ),
        .value(
            "cursor-style-blink", \.cursorBlink, default: ManagedConfigCodec.defaultCursorBlink,
            parse: { ManagedConfigCodec.parsedBoolean($0) ?? ManagedConfigCodec.defaultCursorBlink },
            format: { $0 ? "true" : "false" }
        ),
        .value(
            "copy-on-select", \.copyOnSelect, default: ManagedConfigCodec.defaultCopyOnSelect,
            parse: { ManagedConfigCodec.parsedCopyOnSelect($0) ?? false },
            format: { $0 ? "both" : "false" }
        ),
        .value(
            "scrollbar", \.scrollbarVisibility, default: ManagedConfigCodec.defaultScrollbarVisibility,
            parse: { TerminalScrollbarVisibility(configValue: $0) }, format: { $0.rawValue }
        ),
        .value(
            "notify-on-command-finish", \.notifyOnCommandFinish,
            default: ManagedConfigCodec.defaultNotifyOnCommandFinish,
            parse: { CommandFinishNotificationMode(configValue: $0) }, format: { $0.rawValue }
        ),
        // One key, two switches.
        ManagedConfigSetting(
            key: "notify-on-command-finish-action",
            preservesFileSpelling: true,
            reset: {
                $0.notifyOnCommandFinishActionBell = ManagedConfigCodec.defaultNotifyOnCommandFinishActionBell
                $0.notifyOnCommandFinishActionNotify = ManagedConfigCodec.defaultNotifyOnCommandFinishActionNotify
            },
            read: { controller, value in
                let parsed = ManagedConfigCodec.parsedNotifyOnCommandFinishAction(value)
                controller.notifyOnCommandFinishActionBell =
                    parsed?.bell ?? ManagedConfigCodec.defaultNotifyOnCommandFinishActionBell
                controller.notifyOnCommandFinishActionNotify =
                    parsed?.notify ?? ManagedConfigCodec.defaultNotifyOnCommandFinishActionNotify
            },
            write: { controller in
                [(
                    "notify-on-command-finish-action",
                    ManagedConfigCodec.notifyOnCommandFinishActionValue(
                        bell: controller.notifyOnCommandFinishActionBell,
                        notify: controller.notifyOnCommandFinishActionNotify
                    )
                )]
            }
        ),
        // Keeps an imported duration such as `1m30s` through its own path.
        ManagedConfigSetting(
            key: "notify-on-command-finish-after",
            reset: { $0.resetNotifyOnCommandFinishAfterToDefault() },
            read: { controller, value in
                if let parsed = ManagedConfigCodec.parsedNotifyOnCommandFinishAfter(value) {
                    controller.applyNotifyOnCommandFinishAfter(
                        configValue: parsed.configValue,
                        displaySeconds: parsed.displaySeconds
                    )
                } else {
                    controller.resetNotifyOnCommandFinishAfterToDefault()
                }
            },
            write: { [("notify-on-command-finish-after", $0.notifyOnCommandFinishAfterConfigValue)] }
        ),
        ManagedConfigSetting(
            key: "shell-integration-features",
            reset: { $0.shellIntegrationFeatures = ManagedConfigCodec.defaultShellIntegrationFeatures },
            read: { $0.shellIntegrationFeatures = $1 },
            write: { [("shell-integration-features", $0.shellIntegrationFeaturesWithNoCursor())] }
        ),
        .value(
            "background-opacity", \.backgroundOpacity, default: ManagedConfigCodec.defaultBackgroundOpacity,
            parse: { value in
                guard let parsed = Double(value), parsed.isFinite else {
                    return ManagedConfigCodec.defaultBackgroundOpacity
                }
                return parsed
            },
            format: { String(format: "%.2f", ManagedConfigCodec.normalizedBackgroundOpacity($0)) }
        ),
        .value(
            "window-padding-x", \.windowPaddingX, default: ManagedConfigCodec.defaultWindowPaddingX,
            parse: { Int($0) ?? ManagedConfigCodec.defaultWindowPaddingX }, format: { String($0) }
        ),
        .value(
            "window-padding-y", \.windowPaddingY, default: ManagedConfigCodec.defaultWindowPaddingY,
            parse: { Int($0) ?? ManagedConfigCodec.defaultWindowPaddingY }, format: { String($0) }
        ),
        // Always written and never read: sessions restore whatever the file says.
        ManagedConfigSetting(
            key: "window-save-state",
            reset: { _ in },
            read: { _, _ in },
            write: { _ in [("window-save-state", "always")] }
        ),
        // Written with its three fixed companions, and only while an image is set.
        ManagedConfigSetting(
            key: "background-image",
            reset: { $0.backgroundImagePath = "" },
            read: { $0.backgroundImagePath = TerminalBackgroundImageStore.normalizedConfigPath($1) },
            write: { controller in
                guard !controller.backgroundImagePath.isEmpty else { return [] }
                return [
                    (
                        "background-image",
                        TerminalBackgroundImageStore.quotedConfigPath(controller.backgroundImagePath)
                    ),
                    ("background-image-fit", "cover"),
                    ("background-image-opacity", "1.0"),
                    ("background-image-repeat", "false"),
                ]
            }
        ),
    ]

    private static let managedConfigSettingsByKey = Dictionary(
        uniqueKeysWithValues: managedConfigSettings.map { ($0.key, $0) }
    )

    /// Keys whose file value is kept verbatim while the panel has not changed them.
    ///
    /// Every write emits the whole managed list, so an unrelated edit used to
    /// rewrite each of these with its normalized form: `font-size = 13.5` became
    /// `14`, `window-padding-x = 2,4` became `2`, `cursor-style = block_hollow`
    /// became `block`.
    static let rawPreservableConfigKeys = Set(
        managedConfigSettings.filter(\.preservesFileSpelling).map(\.key)
    )

    @ObservationIgnored private var loadedRawManagedValues: [String: LoadedRawManagedValue] = [:]

    /// Record the file values that differ from what Settings would write for them.
    /// A key that appears more than once is skipped: the reader takes the last
    /// occurrence and the merge keeps the first, so no single line is "the" value.
    private func recordLoadedRawManagedValues(from contents: String) {
        var rawValues: [String: [String]] = [:]
        for line in contents.components(separatedBy: .newlines) {
            guard let entry = Self.configEntry(from: line),
                  Self.rawPreservableConfigKeys.contains(entry.key) else { continue }
            rawValues[entry.key, default: []].append(entry.value)
        }

        var recorded: [String: LoadedRawManagedValue] = [:]
        for (key, managed) in buildSettingsList() {
            guard let values = rawValues[key], values.count == 1, values[0] != managed else { continue }
            recorded[key] = LoadedRawManagedValue(raw: values[0], managed: managed)
        }
        loadedRawManagedValues = recorded
    }

    /// Swap a managed value back to the file's own spelling when the panel has
    /// not changed that setting since it was loaded and the line is still there.
    private func settingsListPreservingLoadedRawValues(
        _ settings: [(String, String)],
        existingLines: [String]
    ) -> [(String, String)] {
        guard !loadedRawManagedValues.isEmpty else { return settings }

        var existingValues: [String: [String]] = [:]
        for line in existingLines {
            guard let entry = Self.configEntry(from: line),
                  loadedRawManagedValues[entry.key] != nil else { continue }
            existingValues[entry.key, default: []].append(entry.value)
        }

        return settings.map { key, value in
            guard let loaded = loadedRawManagedValues[key],
                  loaded.managed == value,
                  existingValues[key] == [loaded.raw] else {
                return (key, value)
            }
            return (key, loaded.raw)
        }
    }

    func loadConfig() {
        withCoalescedSettingsNotifications {
            resetManagedConfigState()

            guard FileManager.default.fileExists(atPath: configPath) else {
                // Use defaults if no config exists
                return
            }

            guard let contents = try? String(contentsOfFile: configPath, encoding: .utf8) else {
                return
            }

            applyConfigContents(contents, resetManagedState: false)
            recordLoadedRawManagedValues(from: contents)
        }
    }

    private func applyConfigContents(_ contents: String, resetManagedState: Bool = true) {
        if resetManagedState {
            resetManagedConfigState()
        }

        var seenKeys: Set<String> = []
        for line in contents.components(separatedBy: .newlines) {
            guard let entry = Self.configEntry(from: line) else { continue }
            if entry.key == "theme" {
                selectedTheme = Self.normalizedThemeName(entry.value)
                continue
            }
            guard let setting = Self.managedConfigSettingsByKey[entry.key] else { continue }
            if setting.firstOccurrenceWins, !seenKeys.insert(entry.key).inserted { continue }
            setting.read(self, entry.value)
        }
    }

    /// Returns every managed key except `theme` to its default.
    private func resetManagedConfigSettings() {
        loadedRawManagedValues.removeAll()
        for setting in Self.managedConfigSettings {
            setting.reset(self)
        }
    }

    private func resetManagedConfigState() {
        resetManagedConfigSettings()
        selectedTheme = ""
    }

    private func refreshBackgroundImagePresentationState() {
        backgroundImagePreviewVersion &+= 1
        let normalizedPath = TerminalBackgroundImageStore.normalizedConfigPath(backgroundImagePath)
        guard !normalizedPath.isEmpty else {
            backgroundImagePreview = nil
            backgroundImageIssueDescription = ""
            return
        }

        guard FileManager.default.fileExists(atPath: normalizedPath) else {
            backgroundImagePreview = nil
            backgroundImageIssueDescription = "File missing. Replace or remove it."
            return
        }

        // Skip the DECODE during launch-time hydration ONLY. It reads and decodes the
        // image at full resolution and keeps the NSImage resident, so running it from
        // `init()` put that cost on the launch path — and held the image for the whole
        // session — for a user who never opens Settings. Scoped to the init window rather
        // than a persistent "has presented" flag so every other path, including tests,
        // behaves exactly as before; `performVisibleSessionRefresh` builds it on present.
        guard !isHydratingConfigAtLaunch else {
            backgroundImagePreview = nil
            backgroundImageIssueDescription = ""
            return
        }

        guard let preview = TerminalBackgroundImageStore.previewImage(for: normalizedPath) else {
            backgroundImagePreview = nil
            backgroundImageIssueDescription = "Can't decode image. Replace or remove it."
            return
        }

        backgroundImagePreview = preview
        backgroundImageIssueDescription =
            TerminalBackgroundImageStore.isSupportedRenderableImage(at: normalizedPath)
                ? ""
                : "Unsupported format; use PNG or JPEG."
    }

    private func applyNotifyOnCommandFinishAfter(
        configValue: String,
        displaySeconds: Int
    ) {
        preserveNotifyOnCommandFinishAfterConfigValue = true
        notifyOnCommandFinishAfterConfigValue = configValue
        notifyOnCommandFinishAfterSeconds = displaySeconds
        preserveNotifyOnCommandFinishAfterConfigValue = false
    }

    private func resetNotifyOnCommandFinishAfterToDefault() {
        applyNotifyOnCommandFinishAfter(
            configValue: ManagedConfigCodec.notifyOnCommandFinishAfterValue(
                ManagedConfigCodec.defaultNotifyOnCommandFinishAfterSeconds
            ),
            displaySeconds: ManagedConfigCodec.defaultNotifyOnCommandFinishAfterSeconds
        )
    }

    private func handleConfigReloadNotification() {
        if pendingSelfInitiatedConfigReloadNotifications > 0 {
            pendingSelfInitiatedConfigReloadNotifications -= 1
            return
        }

        handleExternalConfigReload()
        if consumeConfigReloadForKeybinds(isSettingsVisible: window?.isVisible == true) {
            scheduleKeybindReload()
        }
        refreshGlobalShortcutAccessIfShown()
    }

    private func handleExternalConfigReload() {
        guard window?.isVisible == true else {
            refreshThemeContextFromDisk(
                reloadThemeCatalog: windowBorderColorMode == .matchTheme
                    && configReloadReadsThemeFromDisk
            )
            return
        }

        // A Settings edit waits out a short debounce before it is written. Write
        // it now: the re-read below would replace it with the value on disk, and
        // the debounced write would then store that old value. The write merges
        // the managed keys into the file: an external change to any other line
        // is kept, and for a managed key the value in Settings wins.
        flushPendingRealTimeConfigSyncIfNeeded()

        suppressRealTimeConfigSync = true
        defer { suppressRealTimeConfigSync = false }
        loadConfig()
        // Re-read the active theme from disk even when the Settings window is
        // open so config reload notifications keep Match Theme state in sync.
        refreshSelectedThemeFromConfig()

        // The live preview shows the theme in every pane, so the resolved theme
        // and the catalog both follow an external edit.
        refreshResolvedActiveThemeInfo(forceRefreshSnapshot: configReloadReadsThemeFromDisk)
        if configReloadReadsThemeFromDisk {
            scheduleThemeReloadIfNeeded(force: true)
        }

        if !themePreview.isPreviewActive {
            originalThemeName = selectedTheme
        }
    }

    private func refreshThemeContextFromDisk(reloadThemeCatalog: Bool = true) {
#if DEBUG
        if let testThemeNameOnConfigReload {
            selectedTheme = testThemeNameOnConfigReload() ?? ""
            return
        }
#endif

        if reloadThemeCatalog {
            loadThemes()
        }
        refreshSelectedThemeFromConfig()
    }

    private func refreshSelectedThemeFromConfig() {
#if DEBUG
        if let testThemeNameOnConfigReload {
            selectedTheme = testThemeNameOnConfigReload() ?? ""
            return
        }
#endif
        guard FileManager.default.fileExists(atPath: configPath) else {
            selectedTheme = ""
            return
        }
        guard let contents = try? String(contentsOfFile: configPath, encoding: .utf8) else {
            selectedTheme = ""
            return
        }
        selectedTheme = Self.extractThemeName(from: contents)
    }

    func loadWorkspacePreferences() {
        applyWorkspacePreferenceState(
            WorkspacePreferences.state(),
            persist: false,
            preserveTransientSidebar: true
        )
    }

    func captureWorkspacePreferenceState() -> WorkspacePreferenceState {
        WorkspacePreferenceState(
            tabSidebarEnabled: tabSidebarEnabled,
            tabSidebarPresentationMode: tabSidebarPresentationMode,
            tabSidebarPersistentVisible: TabSidebarController.persistentVisible,
            paneStyle: paneStyle,
            splitPaneLabelsEnabled: splitPaneLabelsEnabled,
            splitPaneWorktreeNamingEnabled: splitPaneWorktreeNamingEnabled,
            scratchpadEnabled: scratchpadEnabled,
            backgroundImageScope: backgroundImageScope
        )
    }

    func restoreWorkspacePreferenceState(_ state: WorkspacePreferenceState) {
        applyWorkspacePreferenceState(state, persist: true)
    }

    /// Stores one workspace preference under the key `WorkspacePreferences.table` names for it.
    private func storeWorkspacePreference<Value>(_ field: KeyPath<WorkspacePreferenceState, Value>) {
        WorkspacePreferences.table.store(field, of: captureWorkspacePreferenceState(), in: .standard)
    }

    private func applyWorkspacePreferenceState(
        _ state: WorkspacePreferenceState,
        persist: Bool,
        preserveTransientSidebar: Bool = false
    ) {
        let previousState = captureWorkspacePreferenceState()
        if persist {
            WorkspacePreferences.store(state)
        }

        let previousSuppression = suppressWorkspacePreferencePersistence
        suppressWorkspacePreferencePersistence = true
        tabSidebarEnabled = state.tabSidebarEnabled
        tabSidebarPresentationMode = state.tabSidebarPresentationMode
        paneStyle = state.paneStyle
        splitPaneLabelsEnabled = state.splitPaneLabelsEnabled
        splitPaneWorktreeNamingEnabled = state.splitPaneWorktreeNamingEnabled
        scratchpadEnabled = state.scratchpadEnabled
        backgroundImageScope = state.backgroundImageScope
        suppressWorkspacePreferencePersistence = previousSuppression

        TabSidebarController.shared.applyWorkspacePreferenceStateTransition(
            from: previousState,
            to: state,
            preserveTransientVisibility: preserveTransientSidebar
        )
        if !state.scratchpadEnabled && ScratchpadController.shared.visible {
            ScratchpadController.shared.toggle()
        }
    }

    /// The border settings as one value, in the shape `WindowBorderPreferences` stores.
    var windowBorderState: WindowBorderPreferenceState {
        WindowBorderPreferenceState(
            enabled: windowBorderEnabled,
            scope: windowBorderScope,
            width: windowBorderWidth,
            radius: windowBorderRadius,
            colorMode: windowBorderColorMode,
            focusedPalette: windowBorderFocusedPalette,
            unfocusedPalette: windowBorderUnfocusedPalette,
            effects: windowBorderEffects
        )
    }

    /// Stores one border setting under the key `WindowBorderPreferences.table`
    /// names for it, unless the settings are being loaded.
    private func storeWindowBorderPreference<Value>(_ field: KeyPath<WindowBorderPreferenceState, Value>) {
        guard !suppressWindowBorderPersistence else { return }
        WindowBorderPreferences.table.store(field, of: windowBorderState, in: .standard)
    }

    func loadWindowBorderPreferences() {
        let state = WindowBorderPreferences.state()
        suppressWindowBorderPersistence = true
        defer { suppressWindowBorderPersistence = false }

        windowBorderEnabled = state.enabled
        windowBorderScope = state.scope
        windowBorderWidth = state.width
        windowBorderRadius = state.radius
        windowBorderColorMode = state.colorMode
        windowBorderFocusedPalette = state.focusedPalette
        windowBorderUnfocusedPalette = state.unfocusedPalette
        windowBorderSparkEnabled = state.effects.sparkEnabled
        windowBorderAuraEnabled = state.effects.auraEnabled
        windowBorderAuraColorHex = state.effects.auraColorHex
        windowBorderAuraPulse = state.effects.auraPulse
        windowBorderSparkSpeed = state.effects.sparkSpeed
        if state.colorMode == .matchTheme {
            refreshResolvedActiveThemeInfo()
        }
    }

    func toggleWindowBorderEnabled() {
        windowBorderEnabled.toggle()
    }

    func toggleWindowBorderScope() {
        windowBorderScope = windowBorderScope == .window ? .focusedSplit : .window
    }

    @discardableResult
    func cycleWindowBorderFocusedPalette() -> Bool {
        guard windowBorderColorMode == .manual else { return false }
        windowBorderFocusedPalette = nextWindowBorderPalette(after: windowBorderFocusedPalette)
        return true
    }

    @discardableResult
    func cycleWindowBorderUnfocusedPalette() -> Bool {
        guard windowBorderColorMode == .manual else { return false }
        windowBorderUnfocusedPalette = nextWindowBorderPalette(after: windowBorderUnfocusedPalette)
        return true
    }

    private func nextWindowBorderPalette(after palette: WindowBorderPalette) -> WindowBorderPalette {
        let palettes = WindowBorderPalette.allCases
        guard !palettes.isEmpty, let currentIndex = palettes.firstIndex(of: palette) else {
            return palette
        }
        let nextIndex = (currentIndex + 1) % palettes.count
        return palettes[nextIndex]
    }

    private func refreshAvailableFontsForCurrentSelectionIfNeeded() {
        guard !availableFonts.isEmpty || Self.cachedMonospaceFonts != nil else { return }
        loadAvailableFonts()
    }

    private func loadAvailableFonts() {
        if let cached = Self.cachedMonospaceFonts {
            availableFonts = Self.fontCatalogIncludingCurrentFont(
                cached,
                currentFontFamily: fontFamily
            )
        } else {
            let fonts = Self.buildMonospaceFontCatalog()
            Self.cachedMonospaceFonts = fonts
            availableFonts = Self.fontCatalogIncludingCurrentFont(
                fonts,
                currentFontFamily: fontFamily
            )
        }
    }

    // MARK: - Config Helpers

    private func scheduleRealTimeConfigSyncIfNeeded<T: Equatable>(oldValue: T, newValue: T) {
        guard oldValue != newValue else { return }
        scheduleRealTimeConfigSync()
    }

    private func scheduleRealTimeConfigSync() {
        guard !suppressRealTimeConfigSync else { return }
        guard window?.isVisible == true else {
            realTimeConfigSyncWork?.cancel()
            realTimeConfigSyncWork = nil
            _ = persistConfig(
                postReloadNotification: false,
                successMessage: nil,
                failurePrefix: "Apply failed"
            )
            return
        }

        realTimeConfigSyncWork?.cancel()
        var work: DispatchWorkItem?
        work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            defer {
                if let work, self.realTimeConfigSyncWork === work {
                    self.realTimeConfigSyncWork = nil
                }
            }
            _ = self.persistConfig(postReloadNotification: false, successMessage: nil, failurePrefix: "Apply failed")
        }
        realTimeConfigSyncWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.18, execute: work!)
    }

    private func flushPendingRealTimeConfigSyncIfNeeded() {
        guard realTimeConfigSyncWork != nil else { return }
        realTimeConfigSyncWork?.cancel()
        realTimeConfigSyncWork = nil
        _ = persistConfig(postReloadNotification: false, successMessage: nil, failurePrefix: "Apply failed")
    }

    /// Flush BOTH debounced writers before the process exits.
    ///
    /// The theme selection has its own 150 ms debounce, separate from the real-time
    /// config sync. Flushing only the latter lost a theme click made within that
    /// window when no other config edit was pending — the tile showed as selected and
    /// the choice was gone on relaunch. Order matches `windowWillClose`: theme first,
    /// so `persistConfig`'s `buildSettingsList()` sees the committed selection.
    func flushPendingRealTimeConfigSyncForApplicationTermination() {
        commitPendingThemeSelectionIfNeeded()
        flushPendingRealTimeConfigSyncIfNeeded()
    }

    @discardableResult
    private func persistConfig(
        postReloadNotification: Bool,
        successMessage: String?,
        failurePrefix: String
    ) -> Bool {
        // Restore original config before reading so color keys stripped
        // during preview are not permanently lost.
        themePreview.cancelAndRestore()

        let contents = currentManagedConfigContents()

        do {
            try writeConfigFile(contents)
        } catch {
            showStatus("\(failurePrefix): \(error.localizedDescription)", severity: .error, duration: 4)
            return false
        }

        if postReloadNotification {
            reloadTerminalConfig()
        } else {
            reloadTerminalConfigSilently()
        }
        refreshGlobalShortcutAccessIfShown()
        if let successMessage {
            showStatus(successMessage)
        }
        return true
    }

    /// The config file contents Settings would write now: the managed keys and
    /// the shortcut overrides merged into the lines already on disk. A value
    /// Settings normalized on load stays as the user wrote it until the panel
    /// changes it.
    private func currentManagedConfigContents() -> String {
        let existingLines = readExistingConfigLines()
        let managedLines = managedConfigDocument(preservingLoadedRawValuesIn: existingLines)
            .merged(intoExistingLines: existingLines)
        return KeybindConfigMerger.mergingKeybindOverrides(into: managedLines, entries: keybindEntries)
            .joined(separator: "\n")
    }

    private func surfaceBackgroundRuntimeConfigContents(
        useWholeWindowOverride: Bool
    ) -> String {
        let contents = currentManagedConfigContents()
        guard useWholeWindowOverride else { return contents }
        return Self.configByApplyingKeyOverrides(
            [
                // Make surfaces transparent so the SwiftUI WholeWindowBackgroundView
                // behind them is visible. That view provides the background color
                // tint at the user's configured opacity.
                ("background-opacity", "0.0"),
                ("background-image-opacity", "0.0"),
            ],
            to: contents
        )
    }

#if DEBUG
    func wholeWindowBackgroundRuntimeConfigContents() -> String {
        surfaceBackgroundRuntimeConfigContents(useWholeWindowOverride: true)
    }

    func currentManagedSurfaceConfigContents() -> String {
        surfaceBackgroundRuntimeConfigContents(useWholeWindowOverride: false)
    }
#endif

    @discardableResult
    func writeSurfaceBackgroundRuntimeConfig(useWholeWindowOverride: Bool) throws -> String {
        let path = wholeWindowBackgroundRuntimeConfigPath
        try writeConfigFile(
            surfaceBackgroundRuntimeConfigContents(useWholeWindowOverride: useWholeWindowOverride),
            to: path
        )
        return path
    }

#if DEBUG
    @discardableResult
    func writeWholeWindowBackgroundRuntimeConfig() throws -> String {
        try writeSurfaceBackgroundRuntimeConfig(useWholeWindowOverride: true)
    }

    @discardableResult
    func writeCurrentManagedSurfaceConfig() throws -> String {
        try writeSurfaceBackgroundRuntimeConfig(useWholeWindowOverride: false)
    }
#endif

    var wholeWindowBackgroundRuntimeConfigPath: String {
        Self.wholeWindowBackgroundRuntimeConfigPath(for: configPath)
    }

    func removeWholeWindowBackgroundRuntimeConfigIfPresent() {
        Self.removeWholeWindowBackgroundRuntimeConfigIfPresent(
            at: wholeWindowBackgroundRuntimeConfigPath
        )
    }

    private func readExistingConfigLines() -> [String] {
        guard let contents = try? String(contentsOfFile: configPath, encoding: .utf8) else {
            return []
        }
        return contents.components(separatedBy: .newlines)
    }

    /// Build the list of managed settings key-value pairs from current state.
    private func buildSettingsList() -> [(String, String)] {
        var settings = Self.managedConfigSettings.flatMap { $0.write(self) }
        if !selectedTheme.isEmpty {
            settings.append(("theme", selectedTheme))
        }
        return settings
    }

    /// Snapshot the managed config as a pure `ManagedConfigDocument` value. The
    /// merge algorithm itself lives on that value type (directly unit-testable).
    private func managedConfigDocument(
        preservingLoadedRawValuesIn existingLines: [String]? = nil
    ) -> ManagedConfigDocument {
        var settings = buildSettingsList()
        if let existingLines {
            settings = settingsListPreservingLoadedRawValues(settings, existingLines: existingLines)
        }
        return ManagedConfigDocument(
            settings: settings.map { ManagedConfigDocument.Entry(key: $0.0, value: $0.1) },
            hasSelectedTheme: !selectedTheme.isEmpty,
            hasBackgroundImage: !backgroundImagePath.isEmpty
        )
    }

    /// Write content to config.yen with secure permissions (0600).
    private func writeConfigFile(_ content: String, to path: String? = nil) throws {
        let targetPath = path ?? configPath
        let configDir = (targetPath as NSString).deletingLastPathComponent
        try FileManager.default.createDirectory(
            atPath: configDir,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        try content.write(toFile: targetPath, atomically: true, encoding: .utf8)
        // Restrict config to owner-only read/write
        try FileManager.default.setAttributes(
            [.posixPermissions: 0o600],
            ofItemAtPath: targetPath
        )
    }

    /// Show a temporary status message that auto-clears after the given duration.
    private func showStatus(
        _ message: String,
        severity: SettingsStatusSeverity = .success,
        duration: TimeInterval = 2
    ) {
        statusClearWorkItem?.cancel()
        statusClearWorkItem = nil
        statusClearActiveGeneration = nil
        statusMessage = message
        statusSeverity = severity
        announceStatus(message, severity: severity)
        // An error stays until it is dismissed or replaced. A failure that vanished
        // after four seconds was easy to miss, and impossible to read at a slow pace.
        guard severity != .error else { return }
        statusClearGeneration &+= 1
        let generation = statusClearGeneration
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            if self.statusMessage == message, self.statusSeverity == severity {
                self.statusMessage = ""
            }
            if self.statusClearActiveGeneration == generation {
                self.statusClearActiveGeneration = nil
            }
            self.statusClearWorkItem = nil
        }
        statusClearWorkItem = work
        statusClearActiveGeneration = generation
        DispatchQueue.main.asyncAfter(deadline: .now() + duration, execute: work)
    }

    /// Clears the status notice. The inspector shows a dismiss button for errors.
    func dismissStatus() {
        statusClearWorkItem?.cancel()
        statusClearWorkItem = nil
        statusClearActiveGeneration = nil
        statusMessage = ""
    }

    /// The status notice is visual only, so VoiceOver gets the same text as an
    /// announcement. Without it a failed save or a rejected shortcut was silent.
    private func announceStatus(_ message: String, severity: SettingsStatusSeverity) {
        guard !message.isEmpty else { return }
#if DEBUG
        testStatusAnnouncementHandler?(message)
#endif
        guard let window, window.isVisible else { return }
        let priority: NSAccessibilityPriorityLevel =
            (severity == .error || severity == .warning) ? .high : .medium
        NSAccessibility.post(
            element: window,
            notification: .announcementRequested,
            userInfo: [
                .announcement: message,
                .priority: priority.rawValue,
            ]
        )
    }

#if DEBUG
    /// Receives every footer status that would be announced to VoiceOver.
    @ObservationIgnored var testStatusAnnouncementHandler: ((String) -> Void)?
#endif

    private nonisolated static func buildMonospaceFontCatalog() -> [String] {
        guard let familyNames = CTFontManagerCopyAvailableFontFamilyNames() as? [String] else {
            return []
        }

        let availableFamilies = Set(familyNames)
        var fonts: Set<String> = []

        for family in availableFamilies {
            if Task.isCancelled { break }

            let descriptor = CTFontDescriptorCreateWithAttributes([
                kCTFontFamilyNameAttribute: family
            ] as CFDictionary)
            guard let matches = CTFontDescriptorCreateMatchingFontDescriptors(descriptor, nil) as? [CTFontDescriptor] else {
                continue
            }

            for match in matches {
                if Task.isCancelled { break }
                guard let traits = CTFontDescriptorCopyAttribute(match, kCTFontTraitsAttribute) as? [CFString: Any],
                      let symbolicTraitsValue = (traits[kCTFontSymbolicTrait] as? NSNumber)?.uint32Value else {
                    continue
                }
                let symbolicTraits = CTFontSymbolicTraits(rawValue: symbolicTraitsValue)
                if symbolicTraits.contains(.traitMonoSpace) {
                    fonts.insert(family)
                    break
                }
            }
        }

        for font in Self.commonTerminalFonts where availableFamilies.contains(font) {
            fonts.insert(font)
        }

        return fonts.sorted()
    }

    private nonisolated static func fontCatalogIncludingCurrentFont(
        _ fonts: [String],
        currentFontFamily: String
    ) -> [String] {
        guard !currentFontFamily.isEmpty else { return fonts }
        if fonts.contains(currentFontFamily) {
            return fonts
        }
        return [currentFontFamily] + fonts
    }

    private func withCoalescedSettingsNotifications(_ operation: () -> Void) {
        settingsNotificationCoalescingDepth += 1
        defer {
            settingsNotificationCoalescingDepth -= 1
            if settingsNotificationCoalescingDepth == 0 {
                flushCoalescedSettingsNotifications()
            }
        }
        operation()
    }

    private func enqueueOrPostSettingsNotification(_ topic: SettingsNotificationTopic) {
        guard settingsNotificationCoalescingDepth > 0 else {
            topic.post(from: self)
            return
        }

        if pendingSettingsNotificationTopicSet.insert(topic).inserted {
            pendingSettingsNotificationTopics.append(topic)
        }
    }

    private func flushCoalescedSettingsNotifications() {
        let topics = pendingSettingsNotificationTopics
        pendingSettingsNotificationTopics.removeAll(keepingCapacity: true)
        pendingSettingsNotificationTopicSet.removeAll(keepingCapacity: true)

        for topic in topics {
            topic.post(from: self)
        }
    }

    private func notifyTerminalPresentationObservers() {
        enqueueOrPostSettingsNotification(.terminalPresentation)
    }

    private func notifySplitPaneLabelObservers() {
        enqueueOrPostSettingsNotification(.splitPaneLabel)
    }

    func loadThemes() {
        themeCatalog.load()
    }

#if DEBUG
    func loadThemesAsync() {
        themeCatalog.loadAsync()
    }
#endif

    /// The catalog lists every theme file. Only an open Settings window and a
    /// border that follows the theme read the resolved theme, so the first
    /// window and a config reload while Settings is closed list no theme folder.
    private var themeCatalogIsNeeded: Bool {
        window?.isVisible == true || windowBorderColorMode == .matchTheme
    }

    private func refreshResolvedActiveThemeInfo(forceRefreshSnapshot: Bool = false) {
        guard themeCatalogIsNeeded else { return }
        themeCatalog.refreshResolvedActiveThemeInfo(forceRefreshSnapshot: forceRefreshSnapshot)
    }

    func applyTheme(_ theme: ThemeInfo) {
        themePreview.applyTheme(theme)
    }

    // MARK: - Theme Preview

    /// Flush a debounced-but-unwritten theme selection (deep-link reopen,
    /// window close). Delegates to `ThemePreviewCoordinator`.
    private func commitPendingThemeSelectionIfNeeded() {
        themePreview.commitPendingIfNeeded()
    }

    /// Revert config.yen to its pre-preview state and reload. Delegates to
    /// `ThemePreviewCoordinator`.
    private func revertThemePreview() {
        themePreview.revert()
    }

    /// Reload terminal config without posting the `.yenConfigDidReload` notification,
    /// suppressing the "Configuration reloaded" toast during preview.
    private func reloadTerminalConfigSilently() {
        guard let appDelegate = AppDelegate.shared else { return }
        appDelegate.yen.reloadConfig()
    }

    /// Preserve user's shell-integration-features while ensuring `no-cursor` is present.
    /// Prevents shell integration from overriding cursor-style set in Settings.
    private func shellIntegrationFeaturesWithNoCursor() -> String {
        var tokens = shellIntegrationFeatures
            .split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { $0 != "cursor" }  // Remove explicit "cursor" (conflicts with no-cursor)

        if !tokens.contains("no-cursor") {
            tokens.append("no-cursor")
        }

        return tokens.joined(separator: ",")
    }

    private func reloadTerminalConfig() {
        guard let appDelegate = AppDelegate.shared else { return }
        pendingSelfInitiatedConfigReloadNotifications += 1
        appDelegate.yen.reloadConfig()
        NotificationCenter.default.post(name: .yenConfigDidReload, object: nil)
    }

    // MARK: - Background Image

    func importBackgroundImage() {
        guard let window else { return }

        let panel = NSOpenPanel()
        panel.title = "Choose Background Image"
        panel.allowedContentTypes = TerminalBackgroundImageStore.supportedContentTypes
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        // Ensure iCloud files are downloaded before the panel returns the URL.
        // Default is true on macOS 10.10+, but explicit for clarity.
        panel.canDownloadUbiquitousContents = true

        panel.beginSheetModal(for: window) { [weak self] response in
            guard response == .OK, let sourceURL = panel.url, let self else { return }
            _ = self.importBackgroundImage(from: sourceURL)
        }
    }

    func removeBackgroundImage() {
        _ = removeBackgroundImage(fileManager: .default, appSupportRootOverride: nil)
    }

    @discardableResult
    private func importBackgroundImage(
        from sourceURL: URL,
        fileManager: FileManager = .default,
        appSupportRootOverride: URL? = nil
    ) -> Bool {
        let previousPath = backgroundImagePath

        do {
            let importedURL = try TerminalBackgroundImageStore.importImage(
                from: sourceURL,
                fileManager: fileManager,
                appSupportRootOverride: appSupportRootOverride
            )
            setBackgroundImagePathWithoutRealTimeSync(importedURL.path)

            guard persistConfig(
                postReloadNotification: true,
                successMessage: "Imported background image",
                failurePrefix: "Import failed"
            ) else {
                setBackgroundImagePathWithoutRealTimeSync(previousPath)
                cleanupManagedBackgroundImages(
                    fileManager: fileManager,
                    appSupportRootOverride: appSupportRootOverride,
                    retaining: retainedBackgroundImagePaths(previousPath)
                )
                return false
            }

            cleanupManagedBackgroundImages(
                fileManager: fileManager,
                appSupportRootOverride: appSupportRootOverride,
                retaining: retainedBackgroundImagePaths(backgroundImagePath)
            )
            return true
        } catch {
            showStatus("Import failed: \(error.localizedDescription)", severity: .error, duration: 4)
            return false
        }
    }

    @discardableResult
    private func removeBackgroundImage(
        fileManager: FileManager = .default,
        appSupportRootOverride: URL? = nil
    ) -> Bool {
        guard hasBackgroundImage else { return false }

        let previousPath = backgroundImagePath
        setBackgroundImagePathWithoutRealTimeSync("")

        guard persistConfig(
            postReloadNotification: true,
            successMessage: "Removed background image",
            failurePrefix: "Remove failed"
        ) else {
            setBackgroundImagePathWithoutRealTimeSync(previousPath)
            return false
        }

        cleanupManagedBackgroundImages(
            fileManager: fileManager,
            appSupportRootOverride: appSupportRootOverride
        )
        return true
    }

    private func setBackgroundImagePathWithoutRealTimeSync(_ path: String) {
        let previousSuppressRealTimeConfigSync = suppressRealTimeConfigSync
        suppressRealTimeConfigSync = true
        backgroundImagePath = path
        suppressRealTimeConfigSync = previousSuppressRealTimeConfigSync
    }

    private func cleanupManagedBackgroundImages(
        fileManager: FileManager = .default,
        appSupportRootOverride: URL? = nil,
        retaining retainedPaths: Set<String> = []
    ) {
        try? TerminalBackgroundImageStore.cleanupManagedImages(
            fileManager: fileManager,
            appSupportRootOverride: appSupportRootOverride,
            retaining: retainedPaths
        )
    }

    private func retainedBackgroundImagePaths(_ path: String) -> Set<String> {
        let normalizedPath = TerminalBackgroundImageStore.normalizedConfigPath(path)
        guard !normalizedPath.isEmpty else { return [] }
        return [normalizedPath]
    }

    // MARK: - Notification Sounds

    private func loadNotificationSoundState() {
        let manager = NotificationSoundManager.shared
        soundStore.suppressSoundManagerSync = true
        defer { soundStore.suppressSoundManagerSync = false }
        availableSystemSounds = manager.systemSounds

        notificationSoundSelection = manager.soundName()

        // Load focus behavior toggles
        soundWhenFocused = manager.soundWhenFocused
        bannerWhenFocused = manager.bannerWhenFocused
        hasLoadedNotificationSoundStateForVisibleSession = window?.isVisible == true
    }

    func previewSound(_ name: String) {
        soundPreview.preview(name)
    }

    func displaySoundSelection(_ selectionID: String) -> String {
        NotificationSoundManager.shared.displayName(for: selectionID)
    }

    // MARK: - Keybind Management

    func showKeyboardRecorderRejectedStatus(_ rejection: KeyRecorderRejection) {
        showStatus(rejection.visibleMessage, severity: .warning, duration: 3)
    }

    func showKeyboardRecorderStoppedForPaneSwitchStatus() {
        showStatus("Shortcut recording stopped.", severity: .info, duration: 3)
    }

    /// Decide whether a config reload should refresh keybind entries immediately or be deferred.
    /// Returns true when the caller should invoke `loadKeybinds()` now.
    @discardableResult
    func consumeConfigReloadForKeybinds(isSettingsVisible: Bool) -> Bool {
        keybinds.consumeConfigReload(isSettingsVisible: isSettingsVisible)
    }

    /// Consume a deferred keybind reload when the Shortcuts pane is visible and recorder is idle.
    /// Returns true when the caller should invoke `loadKeybinds()` now.
    @discardableResult
    func consumePendingKeybindReloadIfReady(isSettingsVisible: Bool) -> Bool {
        keybinds.consumePendingReloadIfReady(isSettingsVisible: isSettingsVisible)
    }

    /// Load keybind entries from static catalog, applying any user overrides from config.yen.
    func loadKeybinds() {
        keybinds.load()
    }

    /// Update a keybind to a new trigger, identified by stableId. Re-runs conflict detection.
    @discardableResult
    func updateKeybind(stableId: String, trigger: KeyTrigger) -> KeyRecorderRecordResult {
        keybinds.update(stableId: stableId, trigger: trigger)
    }

    /// Reset a keybind to its default trigger, identified by stableId. Re-runs conflict detection.
    func resetKeybind(stableId: String) {
        keybinds.reset(stableId: stableId)
    }

    /// The Shortcuts pane's toggle: writes the Quick Terminal shortcut with the
    /// `global:` prefix, or without it.
    func setQuickTerminalOpensFromAnyApp(_ isOn: Bool) {
        keybinds.setGlobal(isOn, action: GlobalShortcutSettingsState.quickTerminalAction)
    }

    // MARK: - Layout Application

    func applyLayout(_ layout: LayoutTemplate, controller targetController: BaseTerminalController? = nil) {
        layoutApplier.apply(layout, controller: targetController)
    }

}

// MARK: - ThemePreviewHost

extension SettingsController: ThemePreviewHost {
    var themePreviewConfigPath: String { configPath }

    var themePreviewSelectedTheme: String {
        get { selectedTheme }
        set { selectedTheme = newValue }
    }

    var themePreviewOriginalThemeName: String {
        get { originalThemeName }
        set { originalThemeName = newValue }
    }

    var themePreviewIsCatalogLoading: Bool { isThemeCatalogLoading }

    func themePreviewWriteConfig(_ contents: String) throws {
        try writeConfigFile(contents)
    }

    func themePreviewRemoveConfig() {
        try? FileManager.default.removeItem(atPath: configPath)
    }

    func themePreviewReloadSilently() {
        reloadTerminalConfigSilently()
    }

    func themePreviewRefreshSelectedThemeFromConfig() {
        refreshSelectedThemeFromConfig()
    }

    func themePreviewShowApplyFailure(_ message: String) {
        showStatus(message, severity: .error, duration: 4)
    }
}

// MARK: - SettingsThemeCatalogHost

extension SettingsController: SettingsThemeCatalogHost {
    var themeCatalogSelectedTheme: String { selectedTheme }

    var themeCatalogSettingsWindowIsVisible: Bool { window?.isVisible == true }

    func themeCatalogDidChangePresentation() {
        notifyTerminalPresentationObservers()
    }
}

// MARK: - SettingsKeybindHost

extension SettingsController: SettingsKeybindHost {
    var keybindConfigPath: String { configPath }

    var keybindShortcutsPaneIsSelected: Bool { selectedSettingsPane == .shortcuts }

    var keybindSettingsWindowIsVisible: Bool { window?.isVisible == true }

    func keybindShowStatus(_ message: String, severity: SettingsStatusSeverity, duration: TimeInterval) {
        showStatus(message, severity: severity, duration: duration)
    }

    func keybindEntriesDidChange() {
        scheduleRealTimeConfigSync()
    }
}

// MARK: - Test Hooks

#if DEBUG
extension SettingsController {
    /// Test hook for status notice behavior.
    func _testShowStatus(
        _ message: String,
        severity: SettingsStatusSeverity = .success,
        duration: TimeInterval
    ) {
        showStatus(message, severity: severity, duration: duration)
    }

    /// Test hook to reset footer status state and cancel auto-clear.
    func _testResetStatusState() {
        statusClearWorkItem?.cancel()
        statusClearWorkItem = nil
        statusClearActiveGeneration = nil
        presentationCoordinator.cancelRefresh()
        themeCatalog.cancelScheduledReload()
        deferredFontLoadTask.cancel()
        keybinds.cancelScheduledReload()
        permissionPolling.stop()
        statusMessage = ""
        statusSeverity = .success
    }

    /// Test hook for checking whether showStatus replaced the clear timer.
    var _testStatusClearWorkItemIdentifier: UInt64? {
        statusClearActiveGeneration
    }

    var _testPermissionPollingActive: Bool {
        permissionPolling.isActive
    }

    var _testHasWindow: Bool {
        window != nil
    }

    var _testSettingsPaneScrollView: NSScrollView? {
        settingsPaneScrollViewForTesting()
    }

    var _testStoredWindowFrame: NSRect? {
        windowController.storedFrame
    }

    var _testHasShowRefreshTask: Bool {
        presentationCoordinator.hasRefreshTask
    }

    var _testShowRefreshScheduleCount: Int {
        presentationCoordinator.scheduledRefreshCount
    }

    var _testHasDeferredThemeLoadTask: Bool {
        themeCatalog.hasScheduledReload
    }

    var _testHasThemeCatalogLoadTask: Bool {
        themeCatalog.hasLoadTask
    }

    var _testHasDeferredFontLoadTask: Bool {
        deferredFontLoadTask.isScheduled
    }

    var _testHasDeferredKeybindReloadTask: Bool {
        keybinds.hasScheduledReload
    }

    var _testHasPendingRealTimeConfigSync: Bool {
        realTimeConfigSyncWork != nil
    }

    var _testHasPendingThemeSelectionCommit: Bool {
        themePreview.hasPendingCommit
    }

    var _testHasPendingNotificationPreview: Bool {
        soundPreview.hasPendingPreview
    }

    var _testResolvedActiveThemePath: String? {
        activeThemeInfo?.path
    }

    func _testSetThemeCatalogPaths(
        userThemesDirectory: String,
        themesDirectory: String,
        bundledThemeManifestPath: String = "",
        bundledThemeTagsPath: String = ""
    ) {
        themeCatalog._testSetPaths(
            ThemeCatalogPaths(
                userThemesDirectory: userThemesDirectory,
                themesDirectory: themesDirectory,
                bundledThemeManifestPath: bundledThemeManifestPath,
                bundledThemeTagsPath: bundledThemeTagsPath
            )
        )
    }

    func _testClearThemeCatalogPaths() {
        themeCatalog._testSetPaths(nil)
    }

    static func _testSetCachedMonospaceFonts(_ fonts: [String]?) {
        cachedMonospaceFonts = fonts
    }

    func commitPendingThemeSelectionForTesting() {
        commitPendingThemeSelectionIfNeeded()
    }

    func applyConfigContentsForTesting(_ contents: String) {
        realTimeConfigSyncWork?.cancel()
        realTimeConfigSyncWork = nil
        let previousSuppressRealTimeConfigSync = suppressRealTimeConfigSync
        suppressRealTimeConfigSync = true
        defer { suppressRealTimeConfigSync = previousSuppressRealTimeConfigSync }
        applyConfigContents(contents)
    }

    func loadConfigForTesting() {
        realTimeConfigSyncWork?.cancel()
        realTimeConfigSyncWork = nil
        let previousSuppressRealTimeConfigSync = suppressRealTimeConfigSync
        suppressRealTimeConfigSync = true
        defer { suppressRealTimeConfigSync = previousSuppressRealTimeConfigSync }
        loadConfig()
    }

    func managedSettingsListForTesting() -> [(String, String)] {
        buildSettingsList()
    }

    func wholeWindowBackgroundRuntimeConfigContentsForTesting() -> String {
        wholeWindowBackgroundRuntimeConfigContents()
    }

    func currentManagedSurfaceConfigContentsForTesting() -> String {
        currentManagedSurfaceConfigContents()
    }

    @discardableResult
    func _testImportBackgroundImage(
        from sourceURL: URL,
        appSupportRootOverride: URL? = nil
    ) -> Bool {
        importBackgroundImage(from: sourceURL, appSupportRootOverride: appSupportRootOverride)
    }

    @discardableResult
    func _testRemoveBackgroundImage(appSupportRootOverride: URL? = nil) -> Bool {
        removeBackgroundImage(appSupportRootOverride: appSupportRootOverride)
    }

    func restoreDefaultShortcutsForTesting() {
        restoreDefaultShortcuts()
    }

    /// Captures everything a reset can change, so a test can put it back.
    func captureSettingsStateForTesting() -> SettingsConfigurationRollbackState {
        captureConfigurationRollbackState()
    }

    func restoreSettingsStateForTesting(_ state: SettingsConfigurationRollbackState) {
        restoreConfigurationRollbackState(state)
    }

    func resetAllSettingsToDefaultsForTesting() {
        resetAllSettingsToDefaults()
    }

    static func configEntryForTesting(_ line: String) -> (key: String, value: String)? {
        guard let entry = Self.configEntry(from: line) else { return nil }
        return (key: entry.key, value: entry.value)
    }

    static func configKeyForTesting(_ line: String) -> String? {
        Self.configKey(from: line)
    }

    func refreshResolvedActiveThemeInfoForTesting() {
        themeCatalog.refreshResolvedActiveThemeInfo()
    }

    func mergedManagedConfigForTesting(existingContents: String) -> String {
        let existingLines = existingContents.components(separatedBy: .newlines)
        return managedConfigDocument().merged(intoExistingLines: existingLines)
            .joined(separator: "\n")
    }

    func resetKeybindReloadStateForTesting() {
        keybinds.endVisibleSession()
        keybinds.cancelScheduledReload()
    }

    func _testResetWindowState() {
        presentationCoordinator.cancelRefresh()
        presentationCoordinator._testResetMetrics()
        windowController._testReset()
    }

    func _testSetConflictShortcutCache(_ cache: ConflictDetector.CachedShortcuts?) {
        keybinds._testSetConflictShortcutCache(cache)
    }

    func _testInvalidateConflictShortcutCache() {
        keybinds._testSetConflictShortcutCache(nil)
    }

    @discardableResult
    func _testLoadCurrentConflictShortcutCache() -> ConflictDetector.CachedShortcuts {
        keybinds._testLoadCurrentConflictShortcutCache()
    }

    static func _testSetConfigPathOverride(_ path: String?) {
        testConfigPathOverride = path
    }

    private func settingsPaneScrollViewForTesting() -> NSScrollView? {
        window?.contentView?.layoutSubtreeIfNeeded()
        guard let rootView = window?.contentView else { return nil }
        let scrollViews = Self.descendantScrollViews(in: rootView)
        return scrollViews.max { lhs, rhs in
            lhs.frame.width < rhs.frame.width
        }
    }

    private static func descendantScrollViews(in rootView: NSView) -> [NSScrollView] {
        var found: [NSScrollView] = []

        func walk(_ view: NSView) {
            if let scrollView = view as? NSScrollView {
                found.append(scrollView)
            }
            for subview in view.subviews {
                walk(subview)
            }
        }

        walk(rootView)
        return found
    }
}
#endif
