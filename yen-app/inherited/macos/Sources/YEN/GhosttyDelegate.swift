import Foundation

extension YEN {
    /// This is a delegate that should be applied to your global app delegate for YENKit
    /// to perform app-global operations.
    protocol Delegate {
        /// Look up a surface within the application by ID.
        func yenSurface(id: UUID) -> SurfaceView?
    }
}
