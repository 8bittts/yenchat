import GhosttyVt

/// What a program may do with the clipboards (src/Surface.zig clipboardWrite, startClipboardRequest,
/// completeClipboardRequest). A question waits here, so neither the terminal nor the window waits for the person.
extension HostPane {
    func answer(_ request: ClipboardRequest) {
        switch request.access {
        case .read(let mimes, let list): read(request, mimes, list: list)
        case .write(let contents):
            write(request, contents.isEmpty ? [ClipboardContent(mime: "text/plain", data: [])] : contents)
        }
    }

    private func read(_ request: ClipboardRequest, _ mimes: [String], list: Bool) {
        let access = settings.resolved(scheme).values.clipboardRead
        guard access != .deny else { return reply(request.reply(.refused)) }
        // OSC 52 reads the standard clipboard whatever it names.
        guard let place = request.reportsStatus ? request.place : .standard else { return reply(request.reply(.unsupported)) }
        let wanted = mimes.reduce(into: [String]()) { wanted, mime in
            let type = ClipboardRequest.textTypes.contains(mime) ? "text/plain" : mime
            if !wanted.contains(type) { wanted.append(type) }
        }
        guard let (contents, available) = delegate?.paneReads(place, mimes: wanted, list: list) else {
            return reply(request.reply(.failed))
        }
        let serve = { [weak self] in
            guard let self else { return }
            stopOutputIfSecret()
            attempt { reply(try request.reply(serving: contents, available: available)) }
        }
        if contents.isEmpty {
            // Nothing to disclose. OSC 52 gets no answer from an empty clipboard.
            if request.reportsStatus { serve() }
        } else if access == .allow || request.granted {
            serve()
        } else {
            ask(request, .clipboardRead, contents, then: serve)
        }
    }

    private func write(_ request: ClipboardRequest, _ contents: [ClipboardContent]) {
        let access = settings.resolved(scheme).values.clipboardWrite
        guard access != .deny else { return reply(request.reply(.refused)) }
        guard let place = request.place else { return reply(request.reply(.unsupported)) }
        let commit = { [weak self] in
            guard let self else { return }
            let done = delegate?.panePerform(.copy(contents, place)) == true
            reply(request.reply(done ? .done : .failed))
        }
        guard access == .ask, !request.granted else { return commit() }
        ask(request, .clipboardWrite, contents, then: commit)
    }

    private func ask(_ request: ClipboardRequest, _ kind: HostQuestion.Kind, _ contents: [ClipboardContent],
                     then work: @escaping () -> Void) {
        delegate?.paneAsks(HostQuestion(kind: kind, text: Self.summary(contents), contents: contents,
                                        canRemember: request.password != nil) { [weak self] allow, remember in
            guard allow else { self?.reply(request.refusal); return }
            if remember, let password = request.password, let core = self?.pane?.core {
                core.perform { _ in core.passwords.remember(request.kind, password) }
            }
            work()
        })
    }

    /// A read-only pane drops it, as the engine does (src/Surface.zig queueIo).
    private func reply(_ bytes: [UInt8]) {
        if !bytes.isEmpty { pane?.write(bytes) }
    }

    /// The question can show only text, so other types show their size.
    private static func summary(_ contents: [ClipboardContent]) -> String {
        contents.first { $0.mime == "text/plain" }.map { String(decoding: $0.data, as: UTF8.self) }
            ?? contents.map { "\($0.mime) (\($0.data.count) bytes)" }.joined(separator: "\n")
    }
}

private extension ClipboardRequest {
    /// Nil for the primary selection, which macOS does not have.
    var place: HostClipboard? {
        switch GhosttyClipboardLocation(UInt32(location)) {
        case GHOSTTY_CLIPBOARD_LOCATION_STANDARD: .standard
        case GHOSTTY_CLIPBOARD_LOCATION_SELECTION: .selection
        default: nil
        }
    }
}
