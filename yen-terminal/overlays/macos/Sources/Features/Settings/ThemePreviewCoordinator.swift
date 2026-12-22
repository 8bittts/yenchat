import AppKit

/// What the theme debounce needs from `SettingsController`.
@MainActor
protocol ThemePreviewHost: AnyObject {
    var themePreviewSelectedTheme: String { get set }
    var themePreviewIsCatalogLoading: Bool { get }

    /// Writes the selected theme to config.yen and reloads the terminal silently.
    func themePreviewSaveSelectedTheme() throws
    func themePreviewDidFail(_ error: Error)
}

/// Turns a rapid burst of theme clicks into one config write of the last click.
@MainActor
final class ThemePreviewCoordinator {
    private weak var host: ThemePreviewHost?
    private var debounceWork: DispatchWorkItem?
    private var debounceGeneration = 0
    private var pendingSelection: ThemeInfo?

    init(host: ThemePreviewHost) {
        self.host = host
    }

    /// True while a debounced theme selection is still waiting to be written.
    var hasPendingCommit: Bool {
        debounceWork != nil
    }

    /// Select a theme and schedule its write.
    func applyTheme(_ theme: ThemeInfo) {
        guard let host, !host.themePreviewIsCatalogLoading else { return }
        host.themePreviewSelectedTheme = theme.configReference
        pendingSelection = theme

        debounceWork?.cancel()
        debounceGeneration += 1
        let generation = debounceGeneration
        // Capture only a value-type generation token (never the work item itself):
        // capturing the local `work` box strong-referenced the DispatchWorkItem that
        // owns the block, forming an item -> block -> box -> item cycle that leaked one
        // work item + closure per superseded/fired preview during theme browsing.
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.debounceGeneration == generation else { return }
            self.commitPendingIfNeeded()
        }
        debounceWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15, execute: work)
    }

    /// Write a debounced selection now (the debounce ended, a deep-link reopen,
    /// window close, quit). No-op when nothing is pending.
    func commitPendingIfNeeded() {
        guard debounceWork != nil else { return }
        let selection = pendingSelection
        cancelPending()
        guard let host, let selection else { return }
        // The click is the latest intent. A config reload inside the debounce
        // re-reads `theme` from disk into the host, which dropped the click.
        if host.themePreviewSelectedTheme != selection.configReference {
            host.themePreviewSelectedTheme = selection.configReference
        }
        do {
            try host.themePreviewSaveSelectedTheme()
        } catch {
            host.themePreviewDidFail(error)
        }
    }

    /// Drop a pending write. A full write that follows stores the host's own
    /// selection: a reset that ran after the click is the later intent.
    func cancelPending() {
        debounceWork?.cancel()
        debounceWork = nil
        pendingSelection = nil
        debounceGeneration += 1
    }
}
