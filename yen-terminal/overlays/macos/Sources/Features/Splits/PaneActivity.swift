import AppKit
import Combine
import SwiftUI

/// The foreground executable identifies tools that leave the terminal title alone.
/// Interpreters and session wrappers can instead expose the tool through its title.
enum PaneActivity: Hashable {
    case terminal, codex, claude, editor, git, files, ssh, monitor

    private static func known(_ name: String) -> Self? {
        switch name.lowercased() {
        case "codex", "codex-aarch64-apple-darwin", "codex-x86_64-apple-darwin": .codex
        case "claude": .claude
        case "vi", "vim", "nvim", "nano", "micro", "emacs", "hx": .editor
        case "git", "lazygit", "tig": .git
        case "yazi": .files
        case "ssh", "mosh-client": .ssh
        case "top", "htop", "btop": .monitor
        default: nil
        }
    }

    static func resolve(process: String, title: String) -> Self {
        if let activity = known(process) { return activity }
        // Shell titles often start with a directory. Match complete command words,
        // never a tool name embedded in a path, branch, or another command.
        let words = title.split(whereSeparator: \.isWhitespace)
            .drop(while: { $0.allSatisfy { !$0.isLetter && !$0.isNumber } })
        let first = words.first
        if first?.lowercased() == "openai", words.dropFirst().first?.lowercased() == "codex" { return .codex }
        return first.flatMap { known(String($0)) } ?? .terminal
    }

    @MainActor static func current(_ surface: YEN.SurfaceView) -> Self {
        // The local process of a remote pane is the CLI holding ssh open.
        if surface.remotePaneIdentity != nil { return .ssh }
        var name = [CChar](repeating: 0, count: 256)
        if let pid = surface.surfaceModel?.foregroundPID,
           proc_name(Int32(pid), &name, UInt32(name.count)) > 0 {
            let process = name.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }
            return resolve(process: process, title: surface.title)
        }
        return resolve(process: "", title: surface.title)
    }

    var agentName: String? {
        switch self {
        case .codex, .claude: appearance.name
        default: nil
        }
    }

    var appearance: (name: String, symbol: String, tint: Color) {
        switch self {
        case .terminal: ("Terminal", "terminal", .primary)
        case .codex: ("Codex", "command", .teal)
        case .claude: ("Claude Code", "asterisk", .orange)
        case .editor: ("Editor", "pencil", .blue)
        case .git: ("Git", "point.3.connected.trianglepath.dotted", .purple)
        case .files: ("Files", "folder", .yellow)
        case .ssh: ("SSH", "network", .cyan)
        case .monitor: ("Monitor", "waveform.path.ecg", .green)
        }
    }
}

/// When a split header reads its pane's foreground process again.
///
/// The engine reports no foreground-process change to the app. The header reads
/// on each change it does report for the surface (title, working directory,
/// focus, child exit), then twice more while a command that just started
/// finishes `exec`. A program that starts with none of those changes shows on
/// the slow fallback read, which runs only while the app is active and the
/// window is visible, and never for a remote pane.
enum PaneActivityRefresh {
    static let settleDelays: [Duration] = [.milliseconds(500), .seconds(2)]
    static let fallbackInterval: Duration = .seconds(10)

    struct Key: Hashable {
        let title: String
        let workingDirectory: String?
        let focusInstant: ContinuousClock.Instant?
        let childExited: Bool
        let fallback: Bool
    }

    static func runsFallback(appActive: Bool, windowVisible: Bool, remote: Bool) -> Bool {
        appActive && windowVisible && !remote
    }

    /// The wait after read number `read`, counted from 0, or nil when the reads stop.
    static func delay(afterRead read: Int, fallback: Bool) -> Duration? {
        if read < settleDelays.count { return settleDelays[read] }
        return fallback ? fallbackInterval : nil
    }
}

struct PaneActivityReader<Content: View>: View {
    @ObservedObject var surface: YEN.SurfaceView
    @ViewBuilder let content: (PaneActivity) -> Content
    @State private var activity = PaneActivity.terminal
    @State private var appActive = false
    @State private var windowVisible = false

    private var refreshKey: PaneActivityRefresh.Key {
        PaneActivityRefresh.Key(
            title: surface.title,
            workingDirectory: surface.pwd,
            focusInstant: surface.focusInstant,
            childExited: surface.childExitedMessage != nil,
            fallback: PaneActivityRefresh.runsFallback(appActive: appActive, windowVisible: windowVisible,
                                                       remote: surface.remotePaneIdentity != nil)
        )
    }

    var body: some View {
        content(activity)
            .task(id: refreshKey) {
                let fallback = refreshKey.fallback
                for read in 0... {
                    activity = PaneActivity.current(surface)
                    guard let delay = PaneActivityRefresh.delay(afterRead: read, fallback: fallback) else { return }
                    do { try await Task.sleep(for: delay) } catch { return }
                }
            }
            .onAppear(perform: updateFallbackGate)
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
                updateFallbackGate()
            }
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.didResignActiveNotification)) { _ in
                updateFallbackGate()
            }
            .onReceive(NotificationCenter.default.publisher(for: NSWindow.didChangeOcclusionStateNotification)) {
                guard ($0.object as? NSWindow) === surface.window else { return }
                updateFallbackGate()
            }
    }

    /// Reads the live app and window state, never a value an earlier render kept.
    private func updateFallbackGate() {
        appActive = NSApp.isActive
        windowVisible = surface.window?.occlusionState.contains(.visible) ?? false
    }
}

struct PaneActivityIcon: View {
    let activity: PaneActivity

    // Resolve once per launch. Command-line-only installs use the symbol below.
    @MainActor private static let agentImages: [PaneActivity: NSImage] = {
        let bundles: [PaneActivity: String] = [.codex: "com.openai.codex", .claude: "com.anthropic.claudefordesktop"]
        return bundles.compactMapValues { identifier in
            NSWorkspace.shared.urlForApplication(withBundleIdentifier: identifier)
                .map { NSWorkspace.shared.icon(forFile: $0.path) }
        }
    }()

    var body: some View {
        let style = activity.appearance
        let badge = RoundedRectangle(cornerRadius: 4)
        Group {
            if let icon = Self.agentImages[activity] {
                Image(nsImage: icon).resizable().scaledToFit()
            } else {
                Image(systemName: style.symbol)
                    .font(YENTypography.caption.weight(.semibold))
                    .foregroundStyle(style.tint)
                    .frame(width: 20, height: 16)
                    .background(Color(nsColor: .windowBackgroundColor), in: badge)
                    .overlay {
                        badge.strokeBorder(style.tint.opacity(0.45))
                    }
            }
        }
        .frame(width: 20, height: 18)
        .accessibilityLabel(style.name)
    }
}

/// The trailing accessory on a horizontal tab: the pane count alone, in the title's
/// size and the secondary color. A one-pane tab shows no count.
struct PaneTabSplitCount: View {
    let count: Int

    var body: some View {
        if count > 1 {
            Text(count, format: .number)
                .font(YENTypography.body.monospacedDigit())
                .foregroundStyle(.secondary)
                .fixedSize()
                .accessibilityLabel("\(count) panes")
        }
    }
}

/// Hosts the pane count in the native tab's accessory stack. The name predates the
/// count and stays because the engine patch calls `install`. Let mouse clicks
/// through to AppKit so selecting or dragging a tab still works.
final class PaneTabIconAccessory: NSHostingView<PaneTabSplitCount> {
    private var observation: AnyCancellable?

    static func install(for controller: TerminalController, in window: NSWindow) {
        guard let stack = window.tab.accessoryView as? WorkspaceTabAccessory else { return }
        let host = PaneTabIconAccessory(rootView: PaneTabSplitCount(count: 0))
        stack.install(host, for: window)
        // Recomputed when panes are added, removed or moved.
        host.observation = controller.$surfaceTree
            .map { $0.root?.leaves().count ?? 0 }
            .removeDuplicates()
            .sink { [weak host] count in
                host?.rootView = PaneTabSplitCount(count: count)
                (host?.superview as? WorkspaceTabAccessory)?.updateTrailingContent()
            }
    }

    var showsCount: Bool { rootView.count > 1 }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}
