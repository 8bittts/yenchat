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
    var keyRecordingIsPaused: Bool {
        keyLog.map { isSecret($0.isSecure) } ?? false
    }

    public var keyRecording: InspectorRecording {
        keyRecordingIsPaused ? processExited ? .ended : .secret : .on
    }

    private func isSecret(_ isSecure: () -> Bool) -> Bool {
        let reads = sessionTerminal.map { $0.readsPassword() } ?? pane?.readsPassword
        return isSecure() || processExited || reads != false
    }

    public func clearRecordedKeys() { keyLog?.keys = [] }

    /// The oldest first.
    public var recordedKeys: [InspectorKey] { keyLog?.keys ?? [] }

    /// Keep what the program sends to this pane, in memory only. Off drops it.
    public func recordOutput(_ on: Bool, text: Bool = false,
                             isSecure: @escaping @MainActor () -> Bool = { IsSecureEventInputEnabled() }) {
        guard on, !ended else { pane?.output.turnOff(); return }
        pane?.recordOutput(text: text, isSecure: isSecure)
    }

    /// Nobody sees the panel, so the output costs nothing extra and none is kept.
    public func coverOutput(_ isCovered: Bool) { pane?.output.cover(isCovered) }

    /// The oldest first.
    public var recordedOutput: [InspectorEvent] { pane?.output.events ?? [] }

    public var outputRecording: InspectorRecording {
        guard let output = pane?.output, let isSecure = output.isSecure else { return .on }
        if processExited { return .ended }
        return switch output.pause {
        case .secret: .stopped
        case .person: .paused
        case nil: isSecret(isSecure) ? .secret : .on
        }
    }

    public func pauseOutput() { pane?.output.stop(.person) }

    public var canResumeOutput: Bool { pane?.output.isSecure.map { !isSecret($0) } ?? false }

    public func resumeOutput() {
        if canResumeOutput { pane?.output.resume() }
    }

    public func clearRecordedOutput() { pane?.output.clear() }

    /// Asked before the person's input goes to the program. A program can print that input at any later time, so only
    /// the person can start the recording again.
    func stopOutputIfSecret() {
        guard let output = pane?.output, let isSecure = output.isSecure, isSecret(isSecure) else { return }
        output.stop(.secret)
    }

    private func inspection<T: Sendable>(_ read: @escaping @Sendable (Pane) throws -> T?) async -> T? {
        guard !ended, let pane else { return nil }
        return try? await withCheckedThrowingContinuation { done in
            pane.core.queue.async { done.resume(with: Result { try read(pane) }) }
        }
    }
}
