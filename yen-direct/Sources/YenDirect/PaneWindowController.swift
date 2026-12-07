// One window holding one PaneView that runs the user's login shell on a real
// pty. The window's size becomes the pty's size through the view, the view is
// the first responder, Edit > Paste goes to ghostty_terminal_paste() with a
// confirm sheet for text the library rejects as unsafe, the shell's exit
// closes the window, and closing the window tears the pane down.
import AppKit
import Darwin
import YenVT

@MainActor
final class PaneWindowController: NSObject, NSWindowDelegate {
    static let defaultTitle = "YEN Direct"

    let pane: Pane
    let view: PaneView
    let window: NSWindow
    /// Where Edit > Paste reads text: the general pasteboard, or a private
    /// named one in the self-test.
    let pasteboard: NSPasteboard
    private var timer: Timer?
    private var tornDown = false
    private(set) var childExit: ProcessExit?
    private(set) var teardownExit: ProcessExit?
    /// Errors the view or a paste reported; the self-test reads them.
    private(set) var errors: [String] = []
    /// The confirm sheet of the last unsafe paste, while it is up.
    private(set) var pasteAlert: NSAlert?
    var onChildExit: ((ProcessExit) -> Void)?

    init(pasteboard: NSPasteboard) throws {
        self.pasteboard = pasteboard
        let box = ControllerBox()
        let sink = EventSink(queue: .main) { event in
            MainActor.assumeIsolated { box.controller?.handle(event) }
        }
        let configuration = PaneConfiguration(launch: Self.loginShell(), identity: .yen(version: "direct"),
                                              label: "direct")
        pane = try Pane(configuration: configuration, sink: sink)
        view = PaneView(pane: pane)
        window = NSWindow(contentRect: view.frame, styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        super.init()
        box.controller = self
        window.isReleasedWhenClosed = false
        window.title = Self.defaultTitle
        window.contentView = view
        let g = pane.geometry
        window.contentResizeIncrements = NSSize(width: Int(g.cellWidth), height: Int(g.cellHeight))
        window.delegate = self
        view.onError = { [weak self] error in self?.errors.append("\(error)") }
    }

    /// The user's login shell from the user database, started as a login
    /// shell in the home folder with a small explicit environment.
    static func loginShell() -> LaunchSpec {
        let entry = getpwuid(getuid())
        let shell = entry.flatMap { $0.pointee.pw_shell.map { String(cString: $0) } } ?? "/bin/zsh"
        let home = entry.flatMap { $0.pointee.pw_dir.map { String(cString: $0) } } ?? NSHomeDirectory()
        let user = entry.flatMap { $0.pointee.pw_name.map { String(cString: $0) } } ?? NSUserName()
        let inherited = ProcessInfo.processInfo.environment
        var env = [
            "HOME": home,
            "USER": user,
            "LOGNAME": user,
            "SHELL": shell,
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
            "LANG": inherited["LANG"] ?? "en_US.UTF-8",
        ]
        if let tmp = inherited["TMPDIR"] { env["TMPDIR"] = tmp }
        return LaunchSpec(executable: shell, arguments: ["-l"], environment: env, workingDirectory: home)
    }

    func show() {
        window.center()
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(view)
        let timer = Timer(timeInterval: 1.0 / 30.0, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { _ = self?.refresh() }
        }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
        refresh()
    }

    /// Draw the current frame; returns it, or nil after teardown or on an error.
    @discardableResult
    func refresh() -> FrameModel? {
        guard !tornDown else { return nil }
        do {
            return try view.refresh()
        } catch {
            errors.append("\(error)")
            return nil
        }
    }

    private func handle(_ event: PaneEvent) {
        switch event {
        case .title(let title):
            window.title = title.isEmpty ? Self.defaultTitle : title
        case .childExited(let status):
            childExit = status
            onChildExit?(status)
            window.close()
        default:
            break
        }
    }

    // MARK: Edit > Paste

    @objc func paste(_ sender: Any?) {
        guard !tornDown, let text = pasteboard.string(forType: .string), !text.isEmpty else { return }
        do {
            switch try pane.paste(text) {
            case .pasted:
                break
            case .needsConfirmation:
                confirmPaste(text)
            }
        } catch {
            errors.append("\(error)")
        }
    }

    private func confirmPaste(_ text: String) {
        let alert = NSAlert()
        alert.messageText = "Paste text that can run commands?"
        alert.informativeText = "The text holds a line break or a control sequence, so the shell may run it as soon as it arrives."
        alert.addButton(withTitle: "Paste")
        alert.addButton(withTitle: "Cancel")
        pasteAlert = alert
        alert.beginSheetModal(for: window) { [weak self] response in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.pasteAlert = nil
                guard response == .alertFirstButtonReturn, !self.tornDown else { return }
                do {
                    _ = try self.pane.paste(text, allowUnsafe: true)
                } catch {
                    self.errors.append("\(error)")
                }
            }
        }
    }

    // MARK: Teardown

    func windowWillClose(_ notification: Notification) {
        tearDown()
    }

    /// Stop drawing and close the pane once: hang up, then kill the recorded
    /// pid if the child lingers past the grace period.
    func tearDown() {
        guard !tornDown else { return }
        tornDown = true
        timer?.invalidate()
        timer = nil
        teardownExit = pane.close(grace: 1)
    }

    var isTornDown: Bool { tornDown }
}

/// Lets the pane's event sink, made before the controller exists, reach it.
private final class ControllerBox: @unchecked Sendable {
    weak var controller: PaneWindowController?
}
