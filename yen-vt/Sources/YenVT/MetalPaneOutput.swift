import Dispatch
import Metal
import Synchronization

typealias MetalPaneOutput = PaneOutput<(any MTLTexture, any MTLCommandBuffer) throws -> Void>

extension MetalPaneOutput {
    /// Supply a fresh presenter on return. Acquire the drawable here and encode presentation
    /// on the supplied command buffer. GlyphPresenter owns the commit.
    func show(presenter: GlyphPresenter, scale: Int, acquire: @escaping Acquire) {
        show(scale: scale, acquire: acquire) { frame, scale, encode, complete in
            try presenter.submit(frame, scale: scale, output: encode, complete: complete)
        }
    }
}

final class PaneOutput<Destination>: Sendable {
    typealias Acquire = @Sendable () -> Destination?
    typealias Submit = @Sendable (FrameModel, Int, Destination, @escaping RenderWorker.Completion) throws -> Void

    private final class Wait: Sendable {
        let finish: RenderWorker.Completion
        init(_ finish: @escaping RenderWorker.Completion) { self.finish = finish }
    }

    private struct Visible: Sendable {
        var waiting: Wait?
        let submit: Submit
        let scale: Int
        let acquire: Acquire
    }

    private let visible = Mutex<Visible?>(nil)
    private let queue = DispatchQueue(label: "yen.drawable", qos: .userInteractive, attributes: .concurrent)
    private let request: @Sendable () -> Void

    init(request: @escaping @Sendable () -> Void) {
        self.request = request
    }

    func show(scale: Int, acquire: @escaping Acquire, submit: @escaping Submit) {
        replace(with: Visible(submit: submit, scale: scale, acquire: acquire))
        request()
    }

    func hide() {
        replace(with: nil)
    }

    private func replace(with next: Visible?) {
        let prior = visible.withLock { state in
            defer { state = next }
            return state
        }
        prior?.waiting?.finish(nil)
    }

    func draw(_ frame: FrameModel, complete: @escaping RenderWorker.Completion) {
        let wait = Wait(complete)
        let acquire = visible.withLock { state -> Acquire? in
            guard state?.waiting == nil else { return nil }
            state?.waiting = wait
            return state?.acquire
        }
        guard let acquire else { return complete(nil) }
        // A blocked drawable must not retain the atlas or delay a replacement surface.
        queue.async { [self] in
            let destination = acquire()
            let current = visible.withLock { state -> Visible? in
                guard state?.waiting === wait else { return nil }
                state?.waiting = nil
                return state
            }
            guard let current else { return }
            guard let destination else { return complete(VTError.host("No pane drawable available")) }
            do {
                try current.submit(frame, current.scale, destination, complete)
            } catch {
                complete(error)
            }
        }
    }
}
