import Foundation

/// Runs one wallpaper request at a time. A new request cancels the running one,
/// and a late result is discarded because its token is no longer current.
@MainActor
final class WallpaperRequestCoordinator {
    private var activeToken: UUID?
    private var activeTask: Task<Void, Never>?

    @discardableResult
    func start(operation: @escaping @MainActor (_ token: UUID) async -> Void) -> Task<Void, Never> {
        cancel()

        let token = UUID()
        activeToken = token
        let task = Task { @MainActor [weak self] in
            guard let self, isCurrent(token) else { return }
            defer { finish(token) }
            await operation(token)
        }
        activeTask = task
        return task
    }

    func cancel() {
        activeTask?.cancel()
        activeTask = nil
        activeToken = nil
    }

    func isCurrent(_ token: UUID) -> Bool {
        activeToken == token && !Task.isCancelled
    }

    private func finish(_ token: UUID) {
        guard activeToken == token else { return }
        activeTask = nil
        activeToken = nil
    }
}
