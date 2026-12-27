extension HostPane {
    func received(_ event: PaneEvent, started: ContinuousClock.Instant) {
        guard let event = translated(event, started: started) else { return }
        delegate?.paneSent(event)
        if case .childExited(_, let runtime) = event, closesAfter(runtime) { _ = delegate?.panePerform(.closePane) }
    }

    /// A pane's own command always waits for a key (src/apprt/embedded.zig Surface.init, src/Surface.zig childExited).
    private func closesAfter(_ runtime: UInt64) -> Bool {
        let settings = settings.resolved(scheme)
        return .milliseconds(runtime) > settings.abnormalExit
            && !settings.waitAfterCommand && !launch.waitAfterCommand && launch.command == nil
    }

    private func translated(_ event: PaneEvent, started: ContinuousClock.Instant) -> HostEvent? {
        switch event {
        case .bell: return .bell
        case .title(let title): return settings.resolved(scheme).values.title == nil ? .title(title) : nil
        case .workingDirectory(let path): return .workingDirectory(path)
        case .notification(let title, let body): return .notification(title: title, body: body)
        case .progress(let state, let percent): return .progress(state: state, percent: percent)
        case .childExited(let exit):
            let runtime = (ContinuousClock.now - started) / .milliseconds(1)
            return .childExited(exit, milliseconds: UInt64(max(0, runtime)))
        case .semanticPrompt, .reset, .resizeWindowRequest, .unknownSequence, .renderHold, .renderHoldTimedOut,
             .clipboardWritten, .clipboardRead, .outputEnded: return nil
        }
    }
}
