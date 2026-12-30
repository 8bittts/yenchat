import Dispatch
import Metal
import Synchronization

struct NoPaneDrawable: Error {}

/// Where a finished frame goes.
struct FrameDestination {
    /// The texture that the display shows next.
    let screen: (any MTLTexture)?
    /// Copy the frame to the screen, unless it is there already, and show the screen.
    let show: (_ frame: (any MTLTexture)?, any MTLCommandBuffer) throws -> Void
}

typealias MetalPaneOutput = PaneOutput<FrameDestination>

extension MetalPaneOutput {
    /// Supply a fresh presenter on return. Acquire the drawable here and encode presentation
    /// on the supplied command buffer. GlyphPresenter owns the commit.
    @discardableResult
    func show(presenter: GlyphPresenter, scale: Int, effects: PaneEffects? = nil,
              acquire: @escaping Acquire) -> RenderWorker.Draw {
        show(scale: scale, acquire: acquire) { frame, scale, destination, complete in
            try presenter.submit(frame, scale: scale, effects: effects, output: destination, complete: complete)
        }
    }
}

final class PaneOutput<Destination>: Sendable {
    typealias Acquire = @Sendable () -> Destination?
    typealias Submit = @Sendable (FrameModel, Int, Destination, @escaping RenderWorker.Completion) throws -> Void

    private final class Wait: Sendable {
        let frame: FrameModel
        let finish: RenderWorker.Completion

        init(_ frame: FrameModel, _ finish: @escaping RenderWorker.Completion) {
            self.frame = frame
            self.finish = finish
        }
    }

    private final class Generation: Sendable {}

    private struct Visible: Sendable {
        let generation: Generation
        var waiting: Wait?
        let submit: Submit
        let scale: Int
        let acquire: Acquire
    }

    private struct State: Sendable {
        var visible: Visible?
        var acquiring: [Wait] = []
        /// The surfaces share a layer, which shows the drawable that came last. So the next surface waits
        /// for the last frame of the one before it.
        var submitting = false
    }

    private let state = Mutex(State())
    private let queue = DispatchQueue(label: "yen.drawable", qos: .userInteractive, attributes: .concurrent)
    private let request: @Sendable () -> Void

    init(request: @escaping @Sendable () -> Void) {
        self.request = request
    }

    @discardableResult
    func show(scale: Int, acquire: @escaping Acquire, submit: @escaping Submit) -> RenderWorker.Draw {
        let generation = Generation()
        replace(with: Visible(generation: generation, submit: submit, scale: scale, acquire: acquire))
        request()
        return { [self] frame, complete in draw(frame, complete: complete, generation: generation) }
    }

    func hide() {
        replace(with: nil)
    }

    private func replace(with next: Visible?) {
        let prior = state.withLock { state in
            defer { state.visible = next }
            return state.visible
        }
        prior?.waiting?.finish(nil)
    }

    func draw(_ frame: FrameModel, complete: @escaping RenderWorker.Completion) {
        draw(frame, complete: complete, generation: nil)
    }

    private func draw(_ frame: FrameModel, complete: @escaping RenderWorker.Completion, generation: Generation?) {
        let accepted = state.withLock { state in
            guard let active = state.visible?.generation, state.visible?.waiting == nil,
                  generation == nil || generation === active else { return false }
            state.visible?.waiting = Wait(frame, complete)
            return true
        }
        guard accepted else { return complete(nil) }
        schedule()
    }

    private func schedule() {
        // One replacement can bypass a stalled drawable. Further replacements share
        // the visible slot until either acquisition returns.
        let work = state.withLock { state -> (Wait, Acquire)? in
            guard !state.submitting, state.acquiring.count < 2, let visible = state.visible, let wait = visible.waiting,
                  !state.acquiring.contains(where: { $0 === wait }) else { return nil }
            state.acquiring.append(wait)
            return (wait, visible.acquire)
        }
        guard let (wait, acquire) = work else { return }
        queue.async { [self] in
            let destination = acquire()
            let current = state.withLock { state -> Visible? in
                state.acquiring.removeAll { $0 === wait }
                guard state.visible?.waiting === wait else { return nil }
                state.visible?.waiting = nil
                state.submitting = destination != nil
                return state.visible
            }
            guard let current else { return schedule() }
            guard let destination else { return wait.finish(NoPaneDrawable()) }
            defer {
                state.withLock { $0.submitting = false }
                schedule()
            }
            do {
                try current.submit(wait.frame, current.scale, destination, wait.finish)
            } catch {
                wait.finish(error)
            }
        }
    }
}
