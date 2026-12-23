import Foundation

/// What the shortcut list needs from the settings model.
@MainActor
protocol SettingsKeybindHost: AnyObject {
    var keybindConfigPath: String { get }
    var keybindShortcutsPaneIsSelected: Bool { get }
    var keybindSettingsWindowIsVisible: Bool { get }

    func keybindShowStatus(_ message: String, severity: SettingsStatusSeverity, duration: TimeInterval)
    /// A shortcut changed in the panel and must reach `config.yen`.
    func keybindEntriesDidChange()
}

/// The shortcut list Settings shows: every `KeybindRegistry` entry with the
/// user's overrides from `config.yen`, the recording state, the conflict scan
/// the rows share, and the reload that waits while a recording is in progress.
@MainActor
@Observable
final class SettingsKeybindStore {
    @ObservationIgnored weak var host: SettingsKeybindHost?

    var entries: [KeybindEntry] = []
    /// True while the inline key recorder is capturing a shortcut.
    var isRecording = false {
        didSet {
            if consumePendingReloadIfReady(isSettingsVisible: host?.keybindSettingsWindowIsVisible == true) {
                scheduleReload()
            }
        }
    }
    /// True when the config file changed while the list could not reload, for
    /// example during a recording. The Shortcuts pane offers a refresh.
    private(set) var reloadPending = false

    /// Cached conflict detection results for keybind conflict checks.
    /// Reused within the active Settings session and invalidated on close/install-state change.
    @ObservationIgnored private var cachedConflictShortcuts: ConflictDetector.CachedShortcuts?
    @ObservationIgnored private let deferredReloadTask = GenerationalMainActorTask()

    // MARK: - Session

    /// The Settings window came on screen: scan conflicts again and reload when
    /// the Shortcuts pane is showing.
    func beginVisibleSession() {
        cachedConflictShortcuts = nil
        setReloadPending(true)
        isRecording = false
        if consumePendingReloadIfReady(isSettingsVisible: true) {
            scheduleReload()
        }
    }

    /// The Settings window closed: stop recording and drop the conflict scan.
    func endVisibleSession() {
        setReloadPending(false)
        isRecording = false
        cachedConflictShortcuts = nil
    }

    // MARK: - Reload

    var hasScheduledReload: Bool { deferredReloadTask.isScheduled }

    func scheduleReload() {
        deferredReloadTask.run(
            shouldProceed: { [weak self] in self?.host?.keybindSettingsWindowIsVisible == true }
        ) { [weak self] _ in
            self?.load()
        }
    }

    func cancelScheduledReload() {
        deferredReloadTask.cancel()
    }

    private func setReloadPending(_ isPending: Bool) {
        guard reloadPending != isPending else { return }
        reloadPending = isPending
    }

    /// Decide whether a config reload should refresh the entries immediately or be deferred.
    /// Returns true when the caller should invoke `load()` now.
    @discardableResult
    func consumeConfigReload(isSettingsVisible: Bool) -> Bool {
        guard isSettingsVisible else { return false }
        let shortcutsPaneIsSelected = host?.keybindShortcutsPaneIsSelected == true
        if shortcutsPaneIsSelected && !isRecording {
            setReloadPending(false)
            return true
        }
        let wasPending = reloadPending
        setReloadPending(true)
        if shortcutsPaneIsSelected && isRecording && !wasPending {
            host?.keybindShowStatus(
                "Config changed; list refreshes after recording.",
                severity: .info,
                duration: 3
            )
        }
        return false
    }

    /// Consume a deferred reload when the Shortcuts pane is visible and the recorder is idle.
    /// Returns true when the caller should invoke `load()` now.
    @discardableResult
    func consumePendingReloadIfReady(isSettingsVisible: Bool) -> Bool {
        guard reloadPending else { return false }
        guard isSettingsVisible, host?.keybindShortcutsPaneIsSelected == true, !isRecording else {
            return false
        }
        setReloadPending(false)
        return true
    }

    // MARK: - Entries

    /// Load the entries from the static catalog, applying any user overrides from config.yen.
    func load() {
        setReloadPending(false)
        var loaded = KeybindRegistry.defaults

        // Parse user overrides from config.yen
        let contents = host.flatMap { try? ManagedConfigFile.read($0.keybindConfigPath) } ?? ""

        // Collect all keybind = ... lines
        var userOverrides: [(trigger: KeyTrigger, action: String, isGlobal: Bool)] = []
        var engineLines: [(trigger: String, action: String)] = []
        for line in ManagedConfigDocument.lines(of: contents) {
            guard let entry = ManagedConfigDocument.entry(from: line), entry.key == "keybind" else { continue }
            if let written = KeybindConfigMerger.splitKeybindValue(entry.value),
               let trigger = KeybindRegistry.engineTriggerName(written.trigger) {
                engineLines.append((trigger, written.action))
            }
            if let parsed = KeybindRegistry.parseConfigLine(entry.value) {
                userOverrides.append(parsed)
            }
        }

        // Apply overrides: for duplicate actions, prefer matching by action + default trigger.
        // This ensures "keybind = super+shift+y=undo" maps to the right "undo" entry.
        for override in userOverrides {
            let candidates = loaded.indices.filter { loaded[$0].action == override.action && loaded[$0].isEditable }

            // Prefer the entry whose default trigger matches the override trigger
            // `isGlobal` is OR-ed in, never cleared: upstream documents `global:` as valid
            // on any binding, so a hand-written global bind for a Settings-managed action
            // must keep its prefix when Settings next rewrites the file. Without this, an
            // unrelated slider drag silently demoted it to app-local.
            if let exactIndex = candidates.first(where: { loaded[$0].defaultTrigger == override.trigger }) {
                loaded[exactIndex].currentTrigger = override.trigger
                loaded[exactIndex].isUserOverride = false  // trigger == default
                loaded[exactIndex].isGlobal = loaded[exactIndex].isGlobal || override.isGlobal
            } else if let firstIndex = candidates.first {
                loaded[firstIndex].currentTrigger = override.trigger
                loaded[firstIndex].isUserOverride = (override.trigger != loaded[firstIndex].defaultTrigger)
                loaded[firstIndex].isGlobal = loaded[firstIndex].isGlobal || override.isGlobal
            }
            // If no editable candidate, the line is preserved in config but not applied to any entry
        }

        // As in the engine, the last line decides. One that gives the keys to another action
        // does not bring back a shortcut that the file unbinds.
        for index in loaded.indices
        where loaded[index].isEditable && loaded[index].currentTrigger == loaded[index].defaultTrigger {
            let shortcut = loaded[index]
            let triggers = [shortcut.defaultTrigger.configString, shortcut.defaultTrigger.physicalDigitConfigString]
            loaded[index].hasKeys = triggers.compactMap { $0 }.contains { trigger in
                engineLines.last {
                    $0.trigger == trigger && ($0.action == "unbind" || $0.action == shortcut.action)
                }?.action != "unbind"
            }
        }

        YEN.logger.info("SettingsKeybindStore: loaded \(userOverrides.count) keybind override(s) from config.yen")

        // Detect conflicts with system and app shortcuts
        let cache = currentConflictShortcutCache()
        ConflictDetector.applyConflicts(to: &loaded, using: cache)

        entries = loaded
        markSaved()
    }

    /// Every shortcut back at its default, with conflicts scanned again. The next
    /// save counts each one as changed, so it also removes a remap added outside.
    func restoreDefaults() {
        isRecording = false
        setReloadPending(false)
        var defaults = KeybindRegistry.defaults
        let cache = refreshConflictShortcutCache()
        ConflictDetector.applyConflicts(to: &defaults, using: cache)
        entries = defaults
        saved = [:]
    }

    /// Update a keybind to a new trigger, identified by stableId. Re-runs conflict detection.
    @discardableResult
    func update(stableId: String, trigger: KeyTrigger) -> KeyRecorderRecordResult {
        guard let index = entries.firstIndex(where: { $0.stableId == stableId }) else {
            return .rejected(.unavailableKeybind)
        }
        guard entries[index].isEditable else {
            return .rejected(.unavailableKeybind)
        }

        if let validationError = KeybindRegistry.validationError(for: trigger) {
            switch validationError {
            case .missingRequiredModifier:
                host?.keybindShowStatus(KeybindRegistry.missingRequiredModifierValidationMessage, severity: .warning, duration: 3)
                return .rejected(.missingRequiredModifier)
            case .reservedFixedShortcut:
                host?.keybindShowStatus(
                    KeybindRegistry.reservedFixedShortcutValidationMessage,
                    severity: .warning,
                    duration: 3
                )
                return .rejected(.reservedFixedShortcut)
            }
        }

        var entry = entries[index]
        entry.currentTrigger = trigger
        // Default keys that the file unbinds need a line of their own.
        entry.isUserOverride = trigger != entry.defaultTrigger || !entry.hasKeys
        entry.hasKeys = true

        // Re-run conflict detection for the edited row using cached shortcuts.
        let cache = currentConflictShortcutCache()
        ConflictDetector.applyConflicts(to: &entry, using: cache)
        entries[index] = entry

        host?.keybindEntriesDidChange()
        // A duplicate stays allowed, because swapping two shortcuts passes through
        // one, but it is reported the moment it is recorded.
        if let duplicate = Self.duplicateEntry(of: entry, in: entries) {
            host?.keybindShowStatus(
                "\(trigger.displayString) is also assigned to \(duplicate.displayName).",
                severity: .warning,
                duration: 5
            )
        }
        return .recorded
    }

    /// Makes an action's shortcut work while another app is active, or only in YEN.
    /// The merger writes the `global:` prefix from `isGlobal`.
    func setGlobal(_ isGlobal: Bool, action: String) {
        var changed = false
        for index in entries.indices
        where entries[index].action == action && entries[index].isEditable && entries[index].isGlobal != isGlobal {
            entries[index].isGlobal = isGlobal
            if isGlobal { entries[index].hasKeys = true }
            changed = true
        }
        if changed {
            host?.keybindEntriesDidChange()
        }
    }

    /// The first other entry bound to the same trigger, by key text or key code.
    static func duplicateEntry(of entry: KeybindEntry, in entries: [KeybindEntry]) -> KeybindEntry? {
        entries.first {
            $0.hasKeys && $0.stableId != entry.stableId && $0.currentTrigger.conflicts(with: entry.currentTrigger)
        }
    }

    /// Reset a keybind to its default trigger, identified by stableId. Re-runs conflict detection.
    func reset(stableId: String) {
        guard let index = entries.firstIndex(where: { $0.stableId == stableId }) else { return }
        guard entries[index].isEditable else { return }
        var entry = entries[index]
        entry.currentTrigger = entry.defaultTrigger
        entry.isUserOverride = false

        // Re-run conflict detection for the edited row using cached shortcuts.
        let cache = currentConflictShortcutCache()
        ConflictDetector.applyConflicts(to: &entry, using: cache)
        entries[index] = entry

        host?.keybindEntriesDidChange()
    }

    // MARK: - Saving

    private struct SavedShortcut: Equatable {
        let trigger: String
        let hasKeys: Bool
        let isGlobal: Bool

        init(_ entry: KeybindEntry) {
            trigger = entry.currentTrigger.configString
            hasKeys = entry.hasKeys
            isGlobal = entry.isGlobal
        }
    }

    /// The shortcuts as last read from, or written to, the config file.
    @ObservationIgnored private var saved: [String: SavedShortcut] = [:]

    /// The config lines with the shortcuts the panel changed since then.
    func merged(into lines: [String]) -> [String] {
        let changed = entries.filter { saved[$0.stableId] != SavedShortcut($0) }.map(\.stableId)
        return KeybindConfigMerger.mergingKeybindOverrides(into: lines, entries: entries, changed: Set(changed))
    }

    func markSaved() {
        saved = Dictionary(entries.map { ($0.stableId, SavedShortcut($0)) }, uniquingKeysWith: { first, _ in first })
    }

    // MARK: - Conflict Scan

    private func refreshConflictShortcutCache() -> ConflictDetector.CachedShortcuts {
        let scanned = ConflictDetector.scanShortcuts()
        cachedConflictShortcuts = scanned
        return scanned
    }

    private func currentConflictShortcutCache() -> ConflictDetector.CachedShortcuts {
        if let cached = cachedConflictShortcuts {
            guard ConflictDetector.cacheMatchesCurrentInstallState(cached) else {
                return refreshConflictShortcutCache()
            }
            return cached
        }

        return refreshConflictShortcutCache()
    }

#if DEBUG
    func _testSetConflictShortcutCache(_ cache: ConflictDetector.CachedShortcuts?) {
        cachedConflictShortcuts = cache
    }

    @discardableResult
    func _testLoadCurrentConflictShortcutCache() -> ConflictDetector.CachedShortcuts {
        currentConflictShortcutCache()
    }
#endif
}
