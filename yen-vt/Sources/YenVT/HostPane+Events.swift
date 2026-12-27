extension HostPane {
    func received(_ event: PaneEvent, started: ContinuousClock.Instant) {
        guard let event = translated(event, started: started) else { return }
        delegate?.paneSent(event)
    }

    private func translated(_ event: PaneEvent, started: ContinuousClock.Instant) -> HostEvent? {
        switch event {
        case .bell: return .bell
        case .title(let title): return .title(title)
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
