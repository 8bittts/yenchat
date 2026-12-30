import AppKit
import YenVT

/// A pane on YenVT, driven as the app's `DirectSurface` drives it.
@MainActor
final class SidePane: HostPaneDelegate {
    private static var settings: HostSettings!
    private var pane: HostPane?
    private(set) var closed = false
    private(set) var grid = ""
    var view: NSView { pane!.view }

    static func setUp(config: String, fonts: URL) throws {
        let fallbacks = try FallbackFonts(fonts) { throw Failure("no font \($0)") }
        settings = .load(arguments: [], fallbacks: fallbacks, resources: nil, bundleIdentifier: nil)
    }

    init(command: String, size: CGSize, in parent: NSView) {
        var launch = HostLaunch(inherited: ProcessInfo.processInfo.environment, resources: nil, version: "0", scale: 2)
        launch.command = command
        launch.workingDirectory = FileManager.default.currentDirectoryPath
        let pane = HostPane(launch: launch, settings: Self.settings, scheme: .dark) { [weak self] _ in self?.closed = true }
        self.pane = pane
        pane.delegate = self
        parent.addSubview(pane.view)
        if let made = pane.resize(to: size, scale: 2) { grid = "\(made.columns)x\(made.rows)" }
    }

    var text: String { pane?.text(visibleOnly: true) ?? "" }
    func send(_ text: String) { pane?.send(text: text) }
    func key(_ code: UInt32, _ text: String) {
        _ = pane?.send(HostKey(keyCode: code, action: .press, text: text, unshifted: text.unicodeScalars.first!.value))
        _ = pane?.send(HostKey(keyCode: code, action: .release, unshifted: text.unicodeScalars.first!.value))
    }
    func scroll(_ pixels: Double) { pane?.scroll(x: 0, y: pixels, precise: true, momentum: 0) }
    func perform(_ action: String) { _ = pane?.perform(action: action) }
    func focus(_ focused: Bool) { pane?.setFocused(focused) }
    /// The pane follows its window's occlusion.
    func show(_ shown: Bool) {}
    func close() {
        pane?.close()
        pane?.view.removeFromSuperview()
        pane = nil
    }

    func paneSent(_ event: HostEvent) {
        switch event {
        case .launchFailed(let why), .failed(let why): stop("the direct pane failed: \(why)")
        default: break
        }
    }
    func panePerform(_ action: HostAction) -> Bool { true }
    func paneAsks(_ question: HostQuestion) {}
    func paneReads(_ clipboard: HostClipboard, mimes: [String], list: Bool)
        -> (contents: [ClipboardContent], available: [String]) { ([], []) }
}
