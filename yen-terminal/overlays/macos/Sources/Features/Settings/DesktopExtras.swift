import AppKit
import SwiftUI

@MainActor
final class DesktopExtras: ObservableObject {
    static let shared = DesktopExtras()
    static let usageKey = "com.yenchat.yen.showTokenUsage"
    static let wallpaperKey = "com.yenchat.yen.movingWallpaper.enabled"
    @Published private(set) var showsUsage = false
    @Published private(set) var showsWallpaper = false
    @Published private(set) var wallpaperState = WallpaperControlsState()
    private var menu: TokenUsageMenu?
    private var wallpaper: WallpaperControls?
    private let defaults: UserDefaults
    private let photosCaches: [URL]

    /// Starting the wallpaper removes the unused files of `photosCaches`.
    init(defaults: UserDefaults = .standard, photosCaches: [URL] = MovingWallpaperPaths.photosCaches) {
        self.defaults = defaults
        self.photosCaches = photosCaches
    }

    func restore() {
        setUsage(defaults.bool(forKey: Self.usageKey))
        setWallpaper(defaults.bool(forKey: Self.wallpaperKey))
    }

    func setUsage(_ enabled: Bool) {
        guard enabled != showsUsage else { return }
        showsUsage = enabled
        defaults.set(enabled, forKey: Self.usageKey)
        if enabled { menu = TokenUsageMenu() } else { menu?.stop(); menu = nil }
    }

    func setWallpaper(_ enabled: Bool) {
        guard showsWallpaper != enabled else { return }
        showsWallpaper = enabled
        defaults.set(enabled, forKey: Self.wallpaperKey)
        if enabled {
            startWallpaper()
        } else {
            stopWallpaper()
        }
    }

    private func startWallpaper() {
        guard wallpaper == nil else { return }
        let controls = WallpaperControls(defaults: defaults, photosCaches: photosCaches)
        controls.onChange = { [weak self] in self?.refreshWallpaperState() }
        wallpaper = controls
        refreshWallpaperState()
    }

    func refreshWallpaperState() {
        guard let state = wallpaper?.state, state != wallpaperState else { return }
        wallpaperState = state
    }

    /// Runs one Settings wallpaper button against the live engine.
    func wallpaperAction(_ action: (WallpaperControls) -> Void) {
        if let wallpaper { action(wallpaper) }
    }

    /// A click on a plan limit alert opens the token panel.
    func showUsagePanel() { menu?.showPanel() }

    private func stopWallpaper() {
        wallpaper?.stop()
        wallpaper = nil
        wallpaperState = WallpaperControlsState()
    }

    /// Runs when YEN quits.
    func stop() {
        menu?.stop(quitting: true)
        menu = nil
        stopWallpaper()
    }
}

struct TokenUsagePreference: View {
    @ObservedObject private var extras = DesktopExtras.shared
    var body: some View {
        Toggle(isOn: Binding(get: { extras.showsUsage }, set: extras.setUsage)) {
            SettingsStudioLabel(title: "Show Token Usage", hint: "Counts local agent tokens in the menu bar.")
        }
        .accessibilityLabel("Show Token Usage")
        if extras.showsUsage {
            ClaudePlanLimitsPreference()
            LimitAlertsPreference()
        }
    }
}

/// Alerts at 80% and 95% of a plan window, on the Usage notification stream.
struct LimitAlertsPreference: View {
    @AppStorage(TokenLimitAlerts.enabledKey) private var enabled = true
    var body: some View {
        Toggle(isOn: $enabled) {
            SettingsStudioLabel(title: "Limit Alerts",
                                hint: "Notifies at 80% and 95% of a plan limit.", isChild: true)
        }
        .accessibilityLabel("Limit Alerts")
    }
}

/// Lets the token menu ask Claude Code for usage in the background (`TokenClaudeUsage`).
struct ClaudePlanLimitsPreference: View {
    @AppStorage(TokenClaudeUsage.enabledKey) private var enabled = false
    var body: some View {
        Toggle(isOn: $enabled) {
            SettingsStudioLabel(title: "Claude Plan Limits",
                                hint: "Asks Claude Code for your limits in the background.", isChild: true)
        }
        .accessibilityLabel("Claude Plan Limits")
    }
}

struct MovingWallpaperPreference: View {
    @ObservedObject private var extras = DesktopExtras.shared
    var body: some View {
        Toggle(isOn: Binding(get: { extras.showsWallpaper }, set: extras.setWallpaper)) {
            SettingsStudioLabel(title: "Moving Wallpaper", hint: WallpaperRowStatus.hint(for: extras.wallpaperState))
        }
        .accessibilityLabel("Moving Wallpaper")
        if extras.showsWallpaper {
            if let issue = extras.wallpaperState.issue {
                VStack(alignment: .leading, spacing: SettingsSpacing.controlSpacing) {
                    SettingsStudioCaution(text: issue.text)
                    if let action = issue.action {
                        Button(action.title) { SystemSettingsOpener.open(action.pane) }
                            .accessibilityHint(action.accessibilityHint)
                    }
                }
            }
            WallpaperControlRows(state: extras.wallpaperState, run: extras.wallpaperAction)
        }
    }
}

/// The wallpaper commands, shown while Moving Wallpaper is on. Remove sits
/// beside the file it removes, so every grid row holds 2 buttons.
private struct WallpaperControlRows: View {
    let state: WallpaperControlsState
    let run: ((WallpaperControls) -> Void) -> Void

    private let columns = [
        GridItem(.flexible(), spacing: SettingsSpacing.controlSpacing),
        GridItem(.flexible(), spacing: SettingsSpacing.controlSpacing),
    ]

    var body: some View {
        if let fileName = state.fileName {
            LabeledContent {
                HStack(spacing: SettingsSpacing.controlSpacing) {
                    Text(fileName)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .foregroundStyle(.secondary)
                    Button("Remove") { run { $0.remove() } }
                        .help(removeHelp)
                }
            } label: {
                SettingsStudioLabel(title: "Showing", isChild: true)
            }
        }

        LazyVGrid(columns: columns, spacing: SettingsSpacing.controlSpacing) {
            command("Demo", symbol: "sparkles", help: "Play a random sample video from yen.chat.") { $0.playDemo() }
            command("Choose File…", symbol: "folder", help: "Choose a video or GIF on this Mac.") { controls in
                if let window = SettingsController.shared.window { controls.chooseFile(sheetFor: window) }
            }
            command("From Photos…", symbol: "photo.on.rectangle", help: "Choose a video from Photos.") { $0.choosePhotos() }
            command("Shuffle Photos", symbol: "shuffle", help: "Play a random video from Photos.") { $0.shufflePhotos() }
            command(state.isPaused ? "Resume" : "Pause",
                    symbol: state.isPaused ? "play.fill" : "pause.fill",
                    help: "Pause or resume playback.") { $0.togglePause() }
                .disabled(!state.hasAnyWallpaper)
            command(state.isMuted ? "Sound On" : "Sound Off",
                    symbol: state.isMuted ? "speaker.wave.2" : "speaker.slash",
                    help: "Turn the wallpaper’s sound on or off.") { $0.toggleMute() }
        }
        .padding(.leading, SettingsSpacing.childIndent)

        Toggle(isOn: Binding(get: { state.perDesktop }, set: { _ in run { $0.togglePerDesktop() } })) {
            SettingsStudioLabel(title: "Wallpaper per Desktop",
                                hint: "Each desktop keeps its own wallpaper. The buttons change the desktop you are on.",
                                isChild: true)
        }
        .accessibilityLabel("Wallpaper per Desktop")
    }

    private var removeHelp: String {
        state.perDesktop ? "Remove the wallpaper from the desktop you are on." : "Remove the moving wallpaper."
    }

    private func command(
        _ title: String,
        symbol: String,
        help: String,
        action: @escaping (WallpaperControls) -> Void
    ) -> some View {
        Button { run(action) } label: {
            Label(title, systemImage: symbol)
                .lineLimit(1)
                .frame(maxWidth: .infinity)
        }
        .help(help)
    }
}
