import IOSurface
import QuartzCore
import Synchronization

/// A layer that keeps its last frame in memory that the system can take while the pane is hidden.
/// CAMetalLayer itself holds 2 or 3 surfaces of the size of the pane until it goes.
final class PaneLayer: CAMetalLayer {
    private struct Drawn {
        weak var surface: IOSurface?
    }

    private struct State {
        var drawn: [Drawn] = []
        var isShown = true
    }

    private let state = Mutex(State())

    /// Called on the drawable queue.
    override func nextDrawable() -> (any CAMetalDrawable)? {
        guard let drawable = super.nextDrawable() else { return nil }
        guard let surface = drawable.texture.iosurface.map({ $0 as IOSurface }) else { return drawable }
        state.withLock { state in
            // A drawable can arrive after the pane was hidden.
            Self.keep(surface, state.isShown)
            state.drawn.removeAll { $0.surface == nil || $0.surface === surface }
            state.drawn.append(Drawn(surface: surface))
        }
        return drawable
    }

    func show(_ shown: Bool) {
        state.withLock { state in
            guard state.isShown != shown else { return }
            state.isShown = shown
            for drawn in state.drawn { if let surface = drawn.surface { Self.keep(surface, shown) } }
        }
    }

    /// A surface that the system took is clear when it comes back.
    private static func keep(_ surface: IOSurface, _ kept: Bool) {
        _ = surface.setPurgeable(kept ? [] : .purgeableVolatile, oldState: nil)
    }
}
