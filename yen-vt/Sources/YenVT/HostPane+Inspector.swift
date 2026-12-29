import Carbon.HIToolbox

extension HostPane {
    /// Nil before the start and after the end. The reads run on the terminal's own queue, so the caller does not wait
    /// behind output.
    public func inspectTerminal() async -> InspectorSnapshot? { await inspection { try $0.core.inspect() } }

    public func inspectPages() async -> InspectorPages? { await inspection { try $0.core.inspectPages() } }

    /// Also nil outside the region.
    public func inspectCell(_ region: InspectorRegion, x: Int, y: Int) async -> InspectorCell? {
        await inspection { try $0.core.inspectCell(region, x: x, y: y) }
    }

    public func inspectSurface() async -> InspectorSurface? {
        guard let area = cellArea else { return nil }
        let points = Double(points), scale = Double(scale)
        return await inspection { try $0.inspectSurface(area, points: points, scale: scale) }
    }

    /// Keep the keys that go to this pane, in memory only. Off drops them.
    public func recordKeys(_ on: Bool, isSecure: @escaping () -> Bool = IsSecureEventInputEnabled) {
        if !on { keyLog = nil } else if keyLog == nil, !ended { keyLog = InspectorKeyLog(isSecure: isSecure) }
    }

    /// Asks now, because the watch for secure input is late and rests without focus. No answer also pauses:
    /// the outer terminal of a session cannot tell what the program inside it reads.
    public var keyRecordingIsPaused: Bool {
        guard let keyLog else { return false }
        let reads = sessionTerminal.map { $0.readsPassword() } ?? pane?.readsPassword
        return keyLog.isSecure() || processExited || reads != false
    }

    public func clearRecordedKeys() { keyLog?.keys = [] }

    /// The oldest first.
    public var recordedKeys: [InspectorKey] { keyLog?.keys ?? [] }

    private func inspection<T: Sendable>(_ read: @escaping @Sendable (Pane) throws -> T?) async -> T? {
        guard !ended, let pane else { return nil }
        return try? await withCheckedThrowingContinuation { done in
            pane.core.queue.async { done.resume(with: Result { try read(pane) }) }
        }
    }
}
