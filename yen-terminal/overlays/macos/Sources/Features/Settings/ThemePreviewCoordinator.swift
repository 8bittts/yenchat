import Foundation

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
    private let debounce = DebouncedAction()
    private var pendingSelection: ThemeInfo?

    init(host: ThemePreviewHost) {
        self.host = host
    }

    /// True while a debounced theme selection is still waiting to be written.
    var hasPendingCommit: Bool {
        pendingSelection != nil
    }

    /// Select a theme and schedule its write.
    func applyTheme(_ theme: ThemeInfo) {
        guard let host, !host.themePreviewIsCatalogLoading else { return }
        host.themePreviewSelectedTheme = theme.configReference
        pendingSelection = theme
        debounce.schedule(after: 0.15) { [weak self] in
            self?.commitPendingIfNeeded()
        }
    }

    /// Write a debounced selection now (the debounce ended, a deep-link reopen,
    /// window close, quit). No-op when nothing is pending.
    func commitPendingIfNeeded() {
        guard let selection = pendingSelection else { return }
        cancelPending()
        guard let host else { return }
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
        debounce.cancel()
        pendingSelection = nil
    }
}
