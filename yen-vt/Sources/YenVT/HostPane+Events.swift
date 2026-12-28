import CoreGraphics
import GhosttyVt

extension HostPane {
    func received(_ event: PaneEvent, started: ContinuousClock.Instant) {
        if case .clipboard(let request) = event { return answer(request) }
        if case .childExited = event, !ended {
            watchPasswordPrompt()
            checkPasswordPrompt()
        }
        if event == .titleReport { pane?.write(Array("\u{1b}]l\(shownTitle)\u{1b}\\".utf8)) }
        // A configured title hides every other one (src/Surface.zig handleMessage).
        let titled = settings.resolved(scheme).values.title != nil
        for event in reported(event, started: started) {
            if case .title(let title) = event {
                if titled { continue }
                shownTitle = title
            }
            delegate?.paneSent(event)
            if case .childExited(_, let runtime) = event, closesAfter(runtime) { _ = delegate?.panePerform(.closePane) }
        }
    }

    /// A pane's own command always waits for a key (src/apprt/embedded.zig Surface.init, src/Surface.zig childExited).
    private func closesAfter(_ runtime: UInt64) -> Bool {
        let settings = settings.resolved(scheme)
        return .milliseconds(runtime) > settings.abnormalExit
            && !settings.waitAfterCommand && !launch.waitAfterCommand && launch.command == nil
    }

    private func reported(_ event: PaneEvent, started: ContinuousClock.Instant) -> [HostEvent] {
        switch event {
        case .bell: return reports.bell()
        case .title(let title): return reports.title(title)
        case .workingDirectory(let report): return reports.folder(report)
        case .notification(let title, let body):
            return settings.resolved(scheme).notifications ? HostReports.notification(title: title, body: body) : []
        default: return translated(event, started: started).map { [$0] } ?? []
        }
    }

    private func translated(_ event: PaneEvent, started: ContinuousClock.Instant) -> HostEvent? {
        switch event {
        case .progress(let state, let percent): return .progress(state: state, percent: percent)
        case .semanticPrompt(let kind, let code): return commandEvent(kind, code)
        case .resizeWindowRequest(let columns, let rows): return resizeEvent(UInt32(columns), UInt32(rows))
        case .selectionChanged: return .selectionChanged
        case .scrollbar(let total, let offset, let visible):
            return .scrollbar(total: total, offset: offset, visible: visible)
        case .pointerShape(let name): return .mouseShape(name)
        case .failed(let reason): return .failed(reason)
        case .colorChanged(let role, let color): return .colorChanged(role, color)
        case .childExited(let exit):
            let runtime = (ContinuousClock.now - started) / .milliseconds(1)
            return .childExited(exit, milliseconds: UInt64(max(0, runtime)))
        case .bell, .title, .workingDirectory, .notification, .reset, .unknownSequence, .renderHold, .renderHoldTimedOut,
             .clipboardWritten, .clipboardRead, .clipboard, .titleReport, .outputEnded: return nil
        }
    }

    /// The engine's rules for a missing code and one that is not a byte (src/termio/stream_handler.zig semanticPrompt).
    private func commandEvent(_ kind: Int32, _ code: Int32?) -> HostEvent? {
        switch GhosttySemanticPromptKind(UInt32(kind)) {
        case GHOSTTY_SEMANTIC_PROMPT_OUTPUT_START: commandStarted = .now
        case GHOSTTY_SEMANTIC_PROMPT_COMMAND_END:
            guard let start = commandStarted else { return nil }
            commandStarted = nil
            let time = UInt64((ContinuousClock.now - start) / .nanoseconds(1))
            return .commandFinished(exitCode: UInt8(exactly: code ?? 0) ?? 1, nanoseconds: time)
        default: break
        }
        return nil
    }

    /// Points for a grid of at least 40 by 10 cells; 0 keeps that side (src/Surface.zig resizeWindow).
    private func resizeEvent(_ columns: UInt32, _ rows: UInt32) -> HostEvent? {
        let settings = settings.resolved(scheme), padding = settings.padding
        guard settings.windowResizeAllowed, let cell = pane?.geometry else { return nil }
        func points(_ cells: UInt32, least: UInt32, _ pixels: UInt32, _ padding: CGFloat) -> UInt32 {
            cells == 0 ? 0 : UInt32(saturating: (CGFloat(max(cells, least) * pixels) / CGFloat(scale) + padding).rounded(.up))
        }
        return .resizeWindow(width: points(columns, least: 40, cell.cellWidth, padding.left + padding.right),
                             height: points(rows, least: 10, cell.cellHeight, padding.top + padding.bottom))
    }

    func checkPasswordPrompt() {
        let reads = !processExited && (sessionTerminal?.readsPassword() ?? pane?.readsPassword == true)
        guard reads != passwordPrompt else { return }
        passwordPrompt = reads
        delegate?.paneSent(.secureInput(reads))
    }
}
