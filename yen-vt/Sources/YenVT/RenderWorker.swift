import Dispatch
import Synchronization

final class PaneDisplay: Sendable {
    private struct Target: Sendable { weak var worker: RenderWorker? }
    private let target = Mutex(Target())
    private let waits = Mutex(false)

    func attach(_ worker: RenderWorker) {
        target.withLock { $0.worker = worker }
        worker.request()
    }

    func resume() {
        guard let worker = target.withLock({ $0.worker }) else { return }
        // A hidden pane may have missed the tick that consumes a paced request.
        worker.request()
        _ = worker.offer()
    }

    func request() {
        target.withLock { $0.worker }?.request()
    }

    /// The next frame of a shader: at the display's refresh, or after the engine's draw_interval_ms (renderer/generic.zig).
    func animate(paced: Bool) {
        if paced { return request() }
        // Frames that something else asks for must not start a second chain.
        guard !waits.withLock({ waits in defer { waits = true }; return waits }) else { return }
        DispatchQueue.global(qos: .userInteractive).asyncAfter(deadline: .now() + .milliseconds(8)) { [self] in
            waits.withLock { $0 = false }
            request()
        }
    }

    func tick() {
        _ = target.withLock { $0.worker }?.offer()
    }

    /// False for a pane that does not draw.
    func crash() -> Bool {
        guard let worker = target.withLock({ $0.worker }) else { return false }
        worker.crash()
        return true
    }
}

final class RenderWorker: Sendable {
    private enum State { case idle, paced, requested, drawing, pending, stopped }
    private let state = Mutex(State.idle)
    private let queue = DispatchQueue(label: "yen.render", qos: .userInteractive)
    private struct Alarm: Equatable {
        let time: DispatchTime
        let endsHold: Bool
    }
    private let alarm = Mutex<Alarm?>(nil)
    private let pane: Pane
    private let requestDisplay: @Sendable () -> Void
    private let failed: @Sendable (Error) -> Void

    typealias Draw = @Sendable (FrameModel, @escaping Completion) throws -> Void
    private let draw: Draw

    init(pane: Pane, requestDisplay: @escaping @Sendable () -> Void, failed: @escaping @Sendable (Error) -> Void,
         draw: @escaping Draw) {
        self.draw = draw
        self.pane = pane
        self.requestDisplay = requestDisplay
        self.failed = failed
        pane.display.attach(self)
    }

    func request() {
        if let alarm = alarm.withLock({ $0 }), alarm.endsHold, alarm.time > .now(),
           pane.renderer.holdDeadline == alarm.time {
            return
        }
        let wake = state.withLock { status in
            switch status {
            case .idle: status = .requested; return true
            case .paced: status = .requested
            case .drawing: status = .pending
            default: break
            }
            return false
        }
        if wake { _ = offer() }
    }

    typealias Completion = @Sendable (Error?) -> Void
    private let retries = Mutex(0)

    func crash() {
        queue.async { fatalError("crash request, crashing intentionally") }
    }

    func offer() -> Bool {
        let accepted = state.withLock { status in
            if status == .paced { status = .idle; return false }
            guard status == .requested else { return false }
            status = .drawing
            return true
        }
        guard accepted else { return false }
        queue.async { [self] in
            let consumed = Mutex(false)
            let complete: Completion = { [weak self] error in
                guard consumed.withLock({ flag in
                    if flag { return false }
                    flag = true
                    return true
                }) else { return }
                self?.queue.async { [weak self] in self?.completed(error) }
            }
            guard state.withLock({ $0 != .stopped }) else { return }
            do {
                let frame = try pane.capture()
                guard state.withLock({ $0 != .stopped }) else { return }
                if frame.held {
                    // A release can race the capture. Recheck after returning to idle
                    // so an earlier pending request cannot swallow the release.
                    state.withLock { if $0 != .stopped { $0 = .idle } }
                    if let deadline = pane.renderer.holdDeadline {
                        schedule(Alarm(time: deadline, endsHold: true))
                    } else {
                        request()
                    }
                } else {
                    alarm.withLock { $0 = nil }
                    try draw(frame, complete)
                    if let change = frame.changes { schedule(Alarm(time: change, endsHold: false)) }
                }
            } catch { complete(error) }
        }
        return true
    }

    private func completed(_ error: Error?) {
        guard state.withLock({ $0 != .stopped }) else { return }
        if let error {
            failed(error)
            let limit = error is NoPaneDrawable ? 2 : 1
            if retries.withLock({ count in
                guard count < limit else { return false }
                count += 1
                return true
            }) { request() }
        } else {
            retries.withLock { $0 = 0 }
        }
        finish(paced: error == nil)
    }

    private func schedule(_ next: Alarm) {
        let changed = alarm.withLock { current in
            guard current != next else { return false }
            current = next
            return true
        }
        guard changed else { return }
        queue.asyncAfter(deadline: next.time) { [weak self] in
            guard let self, alarm.withLock({ $0 == next }) else { return }
            alarm.withLock { $0 = nil }
            // Another capture may have ended the hold already, and nothing else asks for its frame.
            request()
        }
    }

    private func finish(paced: Bool = false) {
        let wake = state.withLock { status in
            guard status != .stopped else { return false }
            status = status == .pending ? .requested : (paced ? .paced : .idle)
            return status != .idle
        }
        if wake { requestDisplay() }
    }

    /// For the text of a failed test.
    var status: String {
        "\(state.withLock { $0 }), alarm \(alarm.withLock { $0 != nil }), retries \(retries.withLock { $0 })"
    }

    func stop() {
        state.withLock { $0 = .stopped }
    }
}
