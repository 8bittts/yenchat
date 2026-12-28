import Dispatch

// The sink keeps the session alive after the view disappears. Only the serial host
// queue touches mutable state. Releasing the pane breaks the cycle at completion.
final class PaneLifetime: @unchecked Sendable {
    private let host: DispatchQueue
    private let worker: DispatchQueue
    private let observe: @Sendable (PaneEvent) -> Void
    private let finish: @Sendable (ProcessExit?) -> Void
    private var pane: Pane?
    private var status: ProcessExit?
    private var ended = false
    private var closing = false
    private var returned = false
    private var result: ProcessExit?

    static func open(
        _ configuration: PaneConfiguration,
        initialFit: PhysicalViewGeometry,
        host: DispatchQueue = .main,
        finish: @escaping @Sendable (ProcessExit?) -> Void
    ) throws -> (PaneLifetime, Pane) {
        let grid = initialFit.grid
        var startup = configuration
        startup.cols = grid.cols
        startup.rows = grid.rows
        startup.initialCellPixels = (grid.cellWidth, grid.cellHeight)
        return try open(startup, host: host, finish: finish)
    }

    static func open(
        _ configuration: PaneConfiguration,
        host: DispatchQueue = .main,
        worker: DispatchQueue = .global(qos: .utility),
        everyEvent: Bool = false,
        switches: PaneTestSwitches = PaneTestSwitches(),
        observe: @escaping @Sendable (PaneEvent) -> Void = { _ in },
        finish: @escaping @Sendable (ProcessExit?) -> Void
    ) throws -> (PaneLifetime, Pane) {
        let session = PaneLifetime(host: host, worker: worker, observe: observe, finish: finish)
        return (session, try session.connect(configuration, everyEvent: everyEvent, switches: switches))
    }

    private init(host: DispatchQueue, worker: DispatchQueue, observe: @escaping @Sendable (PaneEvent) -> Void,
                 finish: @escaping @Sendable (ProcessExit?) -> Void) {
        self.host = host
        self.worker = worker
        self.observe = observe
        self.finish = finish
    }

    private func connect(_ config: PaneConfiguration, everyEvent: Bool, switches: PaneTestSwitches) throws -> Pane {
        let sink = EventSink(queue: host, processOnly: !everyEvent) { [self] event in
            switch event {
            case .childExited(let exit): status = exit
            case .outputEnded: ended = true
            default: return observe(event)
            }
            observe(event)
            advance()
        }
        let pane = try Pane(configuration: config, clipboard: everyEvent ? nil : DenyingClipboard(), sink: sink,
                            testSwitches: switches)
        host.async { self.pane = pane; self.advance() }
        return pane
    }

    func requestClose() {
        host.async { self.beginClose() }
    }

    private func beginClose() {
        dispatchPrecondition(condition: .onQueue(host))
        guard let pane, !closing else { return }
        closing = true
        worker.async {
            let exit = pane.close()
            self.host.async {
                self.result = exit
                self.returned = true
                self.advance()
            }
        }
    }

    private func advance() {
        dispatchPrecondition(condition: .onQueue(host))
        guard let status, ended, pane != nil else { return }
        if !closing {
            pane?.retainFinalScreen()
            beginClose()
        }
        guard returned else { return }
        pane = nil
        finish(result == status ? status : nil)
    }
}
