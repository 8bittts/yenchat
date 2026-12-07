import AppKit

// MARK: YEN Delegate

/// This implements the YEN app delegate protocol which is used by the YEN
/// APIs for app-global information.
extension AppDelegate: YEN.Delegate {
    func yenSurface(id: UUID) -> YEN.SurfaceView? {
        for window in NSApp.windows {
            guard let controller = window.windowController as? BaseTerminalController else {
                continue
            }

            for surface in controller.surfaceTree where surface.id == id {
                return surface
            }
        }

        return nil
    }
}
