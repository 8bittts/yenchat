import CoreGraphics
import GhosttyVt

/// The bindings of one pane and the leaders that wait for the end of their sequence.
struct HostKeys {
    var sequence: BindingSequence
    var queued: [UInt8] = []
    // A leader can come up before the sequence finishes or after its bytes were discarded.
    var pendingLeaders: [KeyInput] = []
    var consumedLeaders: Set<UInt32> = []
    /// Whether the app shows a pending sequence.
    var shown = false

    mutating func dropLeaders() {
        queued = []
        consumedLeaders.formUnion(pendingLeaders.map { $0.key.rawValue })
        pendingLeaders.removeAll()
    }
}

/// src/Surface.zig keyCallback and maybeHandleBinding.
extension HostPane {
    // MARK: Keys

    /// Run the key's binding or send the key. Answers whether the pane used it.
    public func send(_ key: HostKey) -> Bool {
        guard let pane = start() else { return false }
        stopOutputIfSecret()
        let input = keys.sequence.remapped(key.input)
        guard keyLog != nil, !keyRecordingIsPaused else {
            keyLog?.skip(input)
            return send(key, as: input, to: pane)
        }
        keyLog?.begin(input)
        defer { keyLog?.finish() }
        return send(key, as: input, to: pane)
    }

    private func send(_ key: HostKey, as input: KeyInput, to pane: Pane) -> Bool {
        switch dispatch(key.input, encoded: input, to: pane) {
        case .consumed, .closed: return true
        case .ignored: return false
        case .proceed: break
        }
        var used = false
        attempt {
            if try pane.keyboardLocked() { return used = true }
            try followKey(input, pane)
            let bytes = try pane.send(key: input)
            keyLog?.sent(bytes)
            used = !bytes.isEmpty
        }
        if used, processExited { _ = delegate?.panePerform(.closePane) }
        return used
    }

    private func dispatch(_ event: KeyInput, encoded input: KeyInput, to pane: Pane) -> BindingResolution.Effect {
        let physical = event.key.rawValue
        if event.action == .release {
            if keys.consumedLeaders.remove(physical) != nil { return .consumed }
            if let index = keys.pendingLeaders.firstIndex(where: { $0.key == event.key }) {
                keys.pendingLeaders.remove(at: index)
                attempt {
                    let bytes = try pane.encode(key: input)
                    keyLog?.sent(bytes)
                    keys.queued += bytes
                }
                return .consumed
            }
        } else if event.action == .press {
            keys.consumedLeaders.remove(physical)
        }
        if keys.sequence.spendsTable(event) { delegate?.paneSent(.keyTable(.deactivate)) }
        var cursor = keys.sequence
        var result = BindingResolution(.proceed)
        attempt {
            result = try cursor.dispatch(event, everywhere: { action, cursor in
                self.keyLog?.ran(action.name)
                return self.sharing(&cursor) { self.performEverywhere(action) }
            }, perform: { action, cursor in
                let done = self.sharing(&cursor) { self.perform(action) }
                if done { self.keyLog?.ran(action.name) }
                return done ? .performed : .unavailable
            })
        }
        keys.sequence = cursor
        switch result.prefix {
        // Only a leader reports no result; a finished action keeps what a new sequence already holds.
        case .extend where result.performed == nil:
            if !keys.pendingLeaders.contains(where: { $0.key == event.key }) {
                keys.pendingLeaders.append(input)
            }
            attempt {
                let bytes = try pane.encode(key: input)
                keyLog?.sent(bytes)
                keys.queued += bytes
            }
            keys.shown = true
            if let leader = cursor.leader { delegate?.paneSent(.keySequence(HostTrigger(leader))) }
        case .flush: flushLeaders()
        case .drop: keys.dropLeaders()
        case .extend, .none: break
        }
        hideFinishedSequence()
        return result.effect
    }

    /// An action can change the tables or send another key, so it works on the pane's own cursor.
    private func sharing<T>(_ cursor: inout BindingSequence, _ body: () -> T) -> T {
        keys.sequence = cursor
        defer { cursor = keys.sequence }
        return body()
    }

    func flushLeaders() {
        pane?.write(keys.queued, holding: keys.pendingLeaders)
        keys.queued = []
        keys.pendingLeaders.removeAll()
    }

    func hideFinishedSequence() {
        guard keys.shown, !keys.sequence.isActive else { return }
        keys.shown = false
        delegate?.paneSent(.keySequence(nil))
    }

    /// The binding this key would run now, without running it.
    public func binding(for key: HostKey) -> HostBinding? {
        switch keys.sequence.lookup(key.input) {
        case .leader: HostBinding(consumed: true, all: false, global: false, performable: false)
        case .leaf(let leaf):
            HostBinding(consumed: !leaf.flags.contains(.unconsumed), all: leaf.flags.contains(.all),
                        global: leaf.flags.contains(.global), performable: leaf.flags.contains(.performable))
        case nil: nil
        }
    }

    /// The modifiers the keyboard layout may use to make text (src/input/key_mods.zig translation).
    public func translationMods(_ mods: UInt16) -> UInt16 {
        let right = mods & UInt16(GHOSTTY_MODS_ALT_SIDE) != 0
        let isAlt = switch pane?.optionAsAlt ?? settings.resolved(scheme).optionAsAlt {
        case .none: false
        case .both: true
        case .left: !right
        case .right: right
        }
        return isAlt ? mods & ~UInt16(GHOSTTY_MODS_ALT) : mods
    }

    /// Take the bindings and input settings of a loaded configuration.
    func applyInput(_ settings: HostSettings.Resolved) {
        keys.dropLeaders()
        if keys.sequence.deactivateAllTables() { delegate?.paneSent(.keyTable(.deactivateAll)) }
        keys.sequence.reload(settings.bindings)
        hideFinishedSequence()
        pane?.optionAsAlt = settings.optionAsAlt
        pane?.inputSettings = settings.input
        if !settings.input.hidesPointerWhileTyping { showPointer() }
    }

    // MARK: Text

    /// Typed by a program on the person's behalf: never a question.
    public func send(text: String) {
        guard !text.isEmpty, let pane = start(), !processExited else { return }
        stopOutputIfSecret()
        attempt { _ = try pane.paste(text, allowUnsafe: true) }
    }

    /// Paste a clipboard, or only name its types to a program that asked for that (src/Surface.zig startClipboardRequest).
    /// Answers whether the app or the pane could start it.
    func paste(from clipboard: HostClipboard, _ pane: Pane) throws -> Bool {
        guard try pane.takesPasteEvents() else { return delegate?.panePerform(.paste(clipboard)) == true }
        stopOutputIfSecret()
        guard let types = delegate?.paneReads(clipboard, mimes: [], list: true).available else { return false }
        try pane.pasteEvent(types, from: clipboard == .standard ? GHOSTTY_CLIPBOARD_LOCATION_STANDARD
            : GHOSTTY_CLIPBOARD_LOCATION_SELECTION)
        return true
    }

    /// From the clipboard or a drop: unsafe text asks first.
    public func paste(_ text: String) {
        guard !text.isEmpty, let pane = start(), !processExited else { return }
        stopOutputIfSecret()
        attempt {
            let values = settings.resolved(scheme).values
            guard try pane.paste(text, allowUnsafe: !values.clipboardPasteProtection,
                                 trustsBrackets: values.clipboardPasteBracketedSafe) == .needsConfirmation else { return }
            delegate?.paneAsks(HostQuestion(kind: .unsafePaste, text: text) { [weak self] allow, _ in
                if allow { self?.send(text: text) }
            })
        }
    }

    public func setMarkedText(_ text: String?) {
        guard let pane = start() else { return }
        let text = text?.isEmpty == true ? nil : text
        attempt { try pane.setMarkedText(text) }
    }
}

private extension HostTrigger {
    init(_ trigger: BindingTrigger) {
        self = switch trigger.key {
        case .physical(let key):
            .physical(keyCode: KeyMap.table.first { $0.value.rawValue == key }?.key ?? .max, mods: trigger.mods)
        case .folded(let scalar): .unicode(scalar, mods: trigger.mods)
        case .catchAll: .catchAll(mods: trigger.mods)
        }
    }
}
