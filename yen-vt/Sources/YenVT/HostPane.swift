import AppKit

/// The app's side of a pane. The app holds the pane, so the pane holds its host weakly.
@MainActor
public protocol HostPaneDelegate: AnyObject {
    func paneSent(_ event: HostEvent)
    func panePerform(_ action: HostAction) -> Bool
    func paneAsks(_ question: HostQuestion)
    /// What a clipboard holds of these types, and the names of all its types when `list` is true.
    func paneReads(_ clipboard: HostClipboard, mimes: [String], list: Bool) -> (contents: [ClipboardContent], available: [String])
}

/// The only type of this module that the app drives. The app's view keeps focus, keys, input methods,
/// menus and accessibility; `view` only draws.
@MainActor
public final class HostPane {
    public let view: NSView = HostPaneView()
    public weak var delegate: (any HostPaneDelegate)?
    /// Only the app's first pane runs `initial-command`, also when its child then does not start (src/Surface.zig init).
    static var isFirst = true

    let launch: HostLaunch
    var settings: HostSettings
    public internal(set) var scheme: ColorScheme
    private(set) var pane: Pane?
    private(set) var content: PaneView?
    private var session: PaneLifetime?
    private let closed: @MainActor (Bool) -> Void
    private var size: CGSize?
    private(set) var scale: Int
    private var focused = true
    var reports = HostReports()
    /// What the app was last told to show (src/apprt/embedded.zig getTitle).
    var shownTitle = ""
    var commandStarted: ContinuousClock.Instant?
    var passwordPrompt = false
    private(set) var sessionTerminal: SessionTerminal?
    private var passwordWatch: Task<Void, Never>?
    private(set) var ended = false
    /// Points the person chose, and points inherited at the start until the next reload.
    var chosenSize, launchSize: CGFloat?
    private var layoutObserver: (any NSObjectProtocol)?
    private var deadline: Task<Void, Never>?
    var testSwitches = PaneTestSwitches()
    var pointerHidden = false
    var effects = HostEffects()
    /// Where the app last put the pointer; negative outside the pane.
    var pointer = CGPoint(x: -1, y: -1)
    /// Nil while no inspector is open.
    var keyLog: InspectorKeyLog?
    lazy var keys = HostKeys(sequence: BindingSequence(settings.resolved(scheme).bindings))

    /// `closed` runs once after the child and its output are gone, even when the pane object is gone.
    /// A pane that never started reports success.
    public init(launch: HostLaunch, settings: HostSettings, scheme: ColorScheme, startDeadline: Duration = .seconds(1),
                closed: @escaping @MainActor (Bool) -> Void) {
        self.launch = launch
        self.settings = settings
        self.scheme = scheme
        self.closed = closed
        scale = launch.scale
        launchSize = launch.fontSize
        layoutObserver = NotificationCenter.default.addObserver(
            forName: NSTextInputContext.keyboardSelectionDidChangeNotification, object: nil, queue: .main
        ) { [weak self] _ in MainActor.assumeIsolated { self?.keyboardLayoutChanged() } }
        (view as? HostPaneView)?.attached = { [weak self] in self?.startIfLaidOut() }
        // A restored background tab gets no layout, but its shell must run.
        deadline = Task { [weak self] in
            try? await Task.sleep(for: startDeadline)
            guard !Task.isCancelled else { return }
            self?.start()
        }
    }

    isolated deinit {
        if let layoutObserver { NotificationCenter.default.removeObserver(layoutObserver) }
        close()
    }

    /// Prove that the linked library is the verified one and parses text. Answers its version.
    public static func verifyLibrary() throws -> String {
        try VTLibrary.bootstrap()
        let terminal = try TerminalCore(geometry: Geometry(cols: 80, rows: 24, cellWidth: 8, cellHeight: 16),
                                        scrollback: .reference, label: "startup")
        terminal.write(Array("YEN-FAIL\rYEN-PASS".utf8))
        guard try terminal.text().trimmingCharacters(in: .whitespacesAndNewlines) == "YEN-PASS" else {
            throw VTError.host("the VT library returned unexpected text")
        }
        return VTLibrary.linkedVersion
    }

    // MARK: Lifetime

    private func startIfLaidOut() {
        if size != nil && view.window != nil { start() }
    }

    /// Start with the last size, or with the size the engine gives a surface before its first layout
    /// (src/apprt/embedded.zig, Surface.init).
    @discardableResult
    func start() -> Pane? {
        guard pane == nil, !ended else { return pane }
        let area = size ?? CGSize(width: 800 / CGFloat(scale), height: 600 / CGFloat(scale))
        do {
            let resolved = settings.resolved(scheme)
            guard let layout = try layout(area, resolved) ?? layout(paddedCell(area, resolved), resolved) else { return nil }
            let configuration = try launch.configuration(resolved, scheme: scheme, isFirst: Self.isFirst)
            try open(configuration, layout: layout, prepare: prepare(configuration, resolved))
            Self.isFirst = false
            view.frame.size = area
        } catch {
            end()
            delegate?.paneSent(.launchFailed(String(describing: error)))
        }
        return pane
    }

    /// The folder and the files of the `input` setting can be slow, so the start looks at them on its own queue.
    private func prepare(_ configuration: PaneConfiguration, _ settings: HostSettings.Resolved) throws -> PaneStart.Prepare {
        let record = configuration.sessionRecord, plan = configuration.launch
        // A join never consumes startup input. If the daemon disappears, do not run the user's command.
        let join = record == nil || !launch.readsFiles(settings.values) ? nil
            : try launch.configuration(settings, scheme: scheme, reattachOnly: true).launch
        return { [launch, values = settings.values, home = HostLaunch.accountHome] isCancelled in
            let folder = launch.folder(values, home: home)
            do {
                return PaneStart(launch: plan.starting(in: folder), input: try launch.input(values, isCancelled: isCancelled))
            } catch let error as VTError {
                guard let record, let join, SessionTerminal(record: record).isLive else { throw error }
                return PaneStart(launch: join.starting(in: folder))
            }
        }
    }

    private func layout(_ size: CGSize, _ settings: HostSettings.Resolved) throws -> PhysicalPaneLayout? {
        try PhysicalPaneLayout(data: settings.face.data, points: points, scale: scale, size: size, insets: settings.padding,
                               balance: settings.values.windowPaddingBalance, settings: settings.face.settings)
    }

    /// An area that holds a cell but not its padding still gets 1 cell (src/renderer/size.zig GridSize.update).
    private func paddedCell(_ area: CGSize, _ settings: HostSettings.Resolved) throws -> CGSize {
        let font = try settings.face.settings.measure(data: settings.face.data, points: points, scale: scale)
        let cell = CGSize(width: CGFloat(font.width) / CGFloat(scale), height: CGFloat(font.height) / CGFloat(scale))
        guard area.width >= cell.width, area.height >= cell.height else { return area }
        let padding = settings.padding
        return CGSize(width: max(area.width, padding.left + padding.right + cell.width),
                      height: max(area.height, padding.top + padding.bottom + cell.height))
    }

    private func open(_ configuration: PaneConfiguration, layout: PhysicalPaneLayout,
                      prepare: @escaping PaneStart.Prepare) throws {
        let observe: @Sendable (PaneEvent) -> Void = { [weak self] event in
            MainActor.assumeIsolated { self?.received(event) }
        }
        let closed = closed
        let finish: @Sendable (ProcessExit?) -> Void = { exit in
            MainActor.assumeIsolated { closed(exit != nil) }
        }
        let unstarted: @Sendable ((any Error)?) -> Void = { [weak self] error in
            MainActor.assumeIsolated {
                if let self { self.endUnstarted(error) } else { closed(true) }
            }
        }
        let grid = layout.geometry.grid
        var configuration = configuration
        configuration.cols = grid.cols
        configuration.rows = grid.rows
        configuration.initialCellPixels = (grid.cellWidth, grid.cellHeight)
        let (session, pane) = try PaneLifetime.open(configuration, everyEvent: true, switches: testSwitches,
                                                    observe: observe, prepare: prepare, unstarted: unstarted,
                                                    finish: finish)
        deadline?.cancel()
        self.session = session
        self.pane = pane
        sessionTerminal = configuration.sessionRecord.map(SessionTerminal.init(record:))
        pane.inputSettings = settings.resolved(scheme).input
        let content = PaneView(pane: pane, initial: layout)
        content.paint = settings.resolved(scheme).paint
        content.onError = { [weak self] error in self?.delegate?.paneSent(.failed(String(describing: error))) }
        content.onCell = { [weak self] in self?.delegate?.paneSent(.cellSize(width: $0, height: $1)) }
        content.onHealth = { [weak self] healthy in self?.delegate?.paneSent(.rendererHealthy(healthy)) }
        self.content = content
        applyEffects()
        view.frame.size = layout.size
        view.addSubview(content)
        attempt { try pane.focus(focused) }
        delegate?.paneSent(.cellSize(width: grid.cellWidth, height: grid.cellHeight))
        sendConfiguredTitle()
        watchPasswordPrompt()
    }

    private func endUnstarted(_ error: (any Error)?) {
        pane = nil
        session = nil
        content?.removeFromSuperview()
        content = nil
        guard !ended else { return closed(true) }
        end()
        watchPasswordPrompt()
        if let error { delegate?.paneSent(.launchFailed(String(describing: error))) }
    }

    /// No event tells that a program stopped the echo, so the engine also asks every 200 ms while the pane
    /// has focus (src/termio/Exec.zig termiosTimer).
    func watchPasswordPrompt() {
        passwordWatch?.cancel()
        sessionTerminal?.close()
        guard focused, pane != nil, !processExited, !ended else { return }
        passwordWatch = Task { [weak self] in
            while !Task.isCancelled {
                self?.checkPasswordPrompt()
                try? await Task.sleep(for: .milliseconds(200))
            }
        }
    }

    private func end() {
        ended = true
        keyLog = nil
        deadline?.cancel()
        closed(true)
    }

    /// Hang up. The drawing view goes at once; `closed` reports when the child is gone.
    public func close() {
        guard !ended else { return }
        guard let session else { return end() }
        ended = true
        watchPasswordPrompt()
        content?.removeFromSuperview()
        content = nil
        keyLog = nil
        pane?.output.turnOff()
        pane?.cancelStart()
        session.requestClose()
    }

    func attempt(_ body: () throws -> Void) {
        do { try body() } catch { delegate?.paneSent(.failed(String(describing: error))) }
    }

    // MARK: Process

    /// Whether the program runs or ran. A close cancels a start that is still on its way.
    public var hasStarted: Bool { pane?.hasLaunched == true }
    public var processExited: Bool { pane?.exitStatus != nil }

    public var foregroundPID: pid_t? {
        guard let group = pane?.foregroundProcessGroup, group > 0 else { return nil }
        return group
    }

    // MARK: Geometry and appearance

    /// Points of the area the app gives the pane, and its backing scale.
    public func resize(to size: CGSize, scale: Int) -> (columns: UInt16, rows: UInt16)? {
        self.size = size
        self.scale = scale
        view.setFrameSize(size)
        startIfLaidOut()
        content?.setFrameSize(size)
        return gridSize
    }

    public var gridSize: (columns: UInt16, rows: UInt16)? {
        guard let grid = pane?.geometry else { return nil }
        return (grid.cols, grid.rows)
    }

    public func setFocused(_ focused: Bool) {
        self.focused = focused
        guard let pane, pane.isFocused != focused else { return }
        showPointer()
        attempt { _ = try pane.focus(focused) }
        watchPasswordPrompt()
    }

    public func setVisible(_ visible: Bool) { view.isHidden = !visible }
}

/// Holds the drawing view at the top left and lets every event fall through to the app's view.
private final class HostPaneView: NSView {
    var attached: (() -> Void)?

    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        attached?()
    }
}
