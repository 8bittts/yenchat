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

    /// Where a pane's foreground program is read.
    enum ForegroundSource: Equatable {
        /// The local process of a remote pane is the CLI holding ssh open.
        case remote
        /// The pane's own pty runs the `zmx attach` client, so the program is
        /// read from the session's inner pty.
        case session
        /// The engine's foreground pid of the pane's pty.
        case surface

        static func of(remote: Bool, session: Bool) -> Self {
            remote ? .remote : session ? .session : .surface
        }
    }

    @MainActor static func current(_ surface: YEN.SurfaceView) async -> Self {
        let source = ForegroundSource.of(
            remote: surface.remotePaneIdentity != nil,
            session: PaneSessionRecords.isLive(surface.id)
        )
        switch source {
        case .remote:
            return .ssh
        case .session:
            let paneID = surface.id
            let process = await Task.detached(priority: .utility) {
                SessionForeground.processName(paneID: paneID)
            }.value
            return resolve(process: process ?? "", title: surface.title)
        case .surface:
            let process = surface.surfaceModel?.foregroundPID
                .flatMap { pid_t(exactly: $0) }
                .flatMap { processName(pid: $0) }
            return resolve(process: process ?? "", title: surface.title)
        }
    }

    nonisolated static func processName(pid: pid_t) -> String? {
        var name = [CChar](repeating: 0, count: 256)
        guard proc_name(pid, &name, UInt32(name.count)) > 0 else { return nil }
        return name.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }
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

/// The foreground program of a persistent-session pane.
///
/// The patched zmx daemon records the session's inner pty path in
/// `<UUID>.tty` (`yen_session.zig`). A terminal's foreground process group can
/// be asked only through its controlling process, so it is read from the
/// kernel's record of a process that has the pty as its controlling terminal.
/// The pty is never opened: holding it open would keep it alive after its
/// shell exits.
enum SessionForeground {
    /// The pty path in a tty record, under the engine's rule (`innerTtyPath`):
    /// trailing newlines dropped, then `/dev/tty` and letters and digits only.
    nonisolated static func innerTTYPath(fromRecord record: String) -> String? {
        var bytes = Array(record.utf8)
        while bytes.last == UInt8(ascii: "\n") { bytes.removeLast() }
        guard bytes.count < 256, bytes.starts(with: Array("/dev/tty".utf8)) else { return nil }
        let isAlphanumeric = { (byte: UInt8) in
            (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(byte)
                || (UInt8(ascii: "A")...UInt8(ascii: "Z")).contains(byte)
                || (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte)
        }
        guard bytes.dropFirst("/dev/".utf8.count).allSatisfy(isAlphanumeric) else { return nil }
        return String(decoding: bytes, as: UTF8.self)
    }

    /// The foreground process group of the terminal `device`, or nil when no
    /// process has it as its controlling terminal.
    nonisolated static func foregroundProcessGroup(ofTTY device: dev_t) -> pid_t? {
        for pid in processes(onTTY: device) {
            var info = proc_bsdinfo()
            let size = Int32(MemoryLayout<proc_bsdinfo>.stride)
            guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,
                  info.e_tdev == UInt32(bitPattern: device), info.e_tpgid > 0 else { continue }
            return pid_t(bitPattern: info.e_tpgid)
        }
        return nil
    }

    /// Whether the session `name` runs on the terminal `device`. A record can
    /// outlive its session, and the system then gives the terminal to another
    /// program. zmx starts a session's first program from a process that has
    /// the session's name as an argument.
    nonisolated static func isTerminal(_ device: dev_t, ofSession name: String) -> Bool {
        processes(onTTY: device).contains { pid in
            var info = proc_bsdshortinfo()
            let size = Int32(MemoryLayout<proc_bsdshortinfo>.stride)
            return getsid(pid) == pid && proc_pidinfo(pid, PROC_PIDT_SHORTBSDINFO, 0, &info, size) == size
                && RemotePanes.arguments(of: pid_t(bitPattern: info.pbsi_ppid)).contains(name)
        }
    }

    nonisolated private static func processes(onTTY device: dev_t) -> [pid_t] {
        let typeInfo = UInt32(bitPattern: device)
        let needed = proc_listpids(UInt32(PROC_TTY_ONLY), typeInfo, nil, 0)
        guard needed > 0 else { return [] }
        // Slack for processes that start between the two calls.
        var pids = [pid_t](repeating: 0, count: Int(needed) / MemoryLayout<pid_t>.stride + 16)
        let filled = pids.withUnsafeMutableBytes { buffer in
            proc_listpids(UInt32(PROC_TTY_ONLY), typeInfo, buffer.baseAddress, Int32(buffer.count))
        }
        guard filled > 0 else { return [] }
        return pids.prefix(Int(filled) / MemoryLayout<pid_t>.stride).filter { $0 > 0 }
    }

    /// The name of the session's foreground program, or nil when the record,
    /// the pty or the group cannot be read; the pane's title then decides.
    nonisolated static func processName(
        paneID: UUID,
        socketDirectory: String = PersistentSessions.socketDirectory()
    ) -> String? {
        let record = PersistentSessions.ttyRecordPath(for: paneID, socketDirectory: socketDirectory)
        guard let handle = FileHandle(forReadingAtPath: record) else { return nil }
        defer { try? handle.close() }
        guard let data = try? handle.read(upToCount: 256),
              let path = innerTTYPath(fromRecord: String(decoding: data, as: UTF8.self)) else { return nil }
        var status = stat()
        guard stat(path, &status) == 0, status.st_mode & S_IFMT == S_IFCHR,
              let group = foregroundProcessGroup(ofTTY: status.st_rdev),
              // Asked last: a session that still runs here had this group.
              isTerminal(status.st_rdev, ofSession: PersistentSessions.sessionName(for: paneID)) else { return nil }
        return PaneActivity.processName(pid: group)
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

/// The changes of a pane that its header, activity mark or quiet frame draws. A pane also
/// publishes each mouse move and resize step, and those must not run the views again.
final class PaneChromeChanges: ObservableObject {
    let objectWillChange: AnyPublisher<Void, Never>

    init(_ surface: YEN.SurfaceView) {
        objectWillChange = Publishers.MergeMany(
            Self.changes(of: surface.$title),
            Self.changes(of: surface.$pwd),
            Self.changes(of: surface.$focusInstant),
            Self.changes(of: surface.$childExitedMessage),
            Self.changes(of: surface.$backgroundColor),
            Self.changes(of: surface.$derivedConfig)
        ).eraseToAnyPublisher()
    }

    private static func changes<Value>(of values: Published<Value>.Publisher) -> AnyPublisher<Void, Never> {
        values.dropFirst().map { _ in }.eraseToAnyPublisher()
    }
}

struct PaneActivityReader<Content: View>: View {
    let surface: YEN.SurfaceView
    @StateObject private var changes: PaneChromeChanges
    @ViewBuilder let content: (PaneActivity) -> Content
    @State private var activity = PaneActivity.terminal
    @State private var appActive = false
    @State private var windowVisible = false

    init(surface: YEN.SurfaceView, @ViewBuilder content: @escaping (PaneActivity) -> Content) {
        self.surface = surface
        self.content = content
        _changes = StateObject(wrappedValue: PaneChromeChanges(surface))
    }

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
                    activity = await PaneActivity.current(surface)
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

/// Hosts the pane count in the native tab's accessory stack. Mouse clicks pass
/// through to AppKit, so selecting or dragging a tab still works.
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
