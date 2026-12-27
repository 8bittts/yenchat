import CoreGraphics

extension HostPane {
    // MARK: Keys

    /// Encode a key and send it. Answers whether the pane used the key.
    public func send(_ key: HostKey) -> Bool {
        guard let pane = start(), !processExited else { return false }
        var used = false
        attempt { used = try !pane.send(key: key.input).isEmpty }
        return used
    }

    /// The binding this key would run now, without running it.
    public func binding(for key: HostKey) -> HostBinding? { nil }

    /// The modifiers the keyboard layout may use to make text.
    public func translationMods(_ mods: UInt16) -> UInt16 { mods }

    /// Run one configured action, such as `scroll_page_up` or `new_tab`.
    public func perform(action: String) -> Bool { false }

    // MARK: Text

    /// Typed by a program on the person's behalf: never a question.
    public func send(text: String) {
        guard !text.isEmpty, let pane = start(), !processExited else { return }
        attempt { _ = try pane.paste(text, allowUnsafe: true) }
    }

    /// From the clipboard or a drop: unsafe text asks first.
    public func paste(_ text: String) {
        guard !text.isEmpty, let pane = start(), !processExited else { return }
        attempt {
            guard try pane.paste(text) == .needsConfirmation else { return }
            delegate?.paneAsks(HostQuestion(kind: .unsafePaste, text: text) { [weak self] allow in
                if allow { self?.send(text: text) }
            })
        }
    }

    public func setMarkedText(_ text: String?) {
        guard let pane = start() else { return }
        let text = text?.isEmpty == true ? nil : text
        content?.markedText = text
        attempt { try pane.setMarkedText(text) }
    }
}
