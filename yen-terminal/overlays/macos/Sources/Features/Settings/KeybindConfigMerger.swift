import Foundation

@MainActor
enum KeybindConfigMerger {
    /// Reconcile keybind lines with editable entries:
    /// - remove existing Settings-managed lines (action overrides + default unbinds)
    /// - preserve unsupported advanced trigger syntax unless the user is actively overriding that action
    /// - append overrides as "default trigger = unbind" + "new trigger = action"
    ///   so remaps replace defaults instead of creating additive bindings
    ///
    /// `changed` holds the `stableId`s the panel changed; nil means every entry.
    /// The lines of any other action keep their text. Those of a remap in the form
    /// above move behind the unbinds, so that swapped shortcuts both work.
    static func mergingKeybindOverrides(
        into lines: [String],
        entries: [KeybindEntry],
        changed: Set<String>? = nil
    ) -> [String] {
        if let changed, changed.isEmpty { return lines }
        let written = simpleBindings(in: lines)
        let unboundTriggers = Set(written.filter { $0.action == "unbind" }.map(\.trigger))
        let boundActions = Set(written.map(\.action))
        let changedEntries = entries.filter { $0.isEditable && changed?.contains($0.stableId) != false }
        let changedActions = Set(changedEntries.map(\.action))
        // The file decides about these, because it can be newer than the panel.
        let keptRemaps = entries.filter {
            $0.isEditable && !changedActions.contains($0.action) && boundActions.contains($0.action)
                && unboundTriggers.contains($0.defaultTrigger.configString)
        }
        let keptRemapActions = Set(keptRemaps.map(\.action))
        let editableEntries = changedEntries + keptRemaps
        let editableActions = Set(editableEntries.map { $0.action })
        let overriddenEntries = changedEntries.filter {
            $0.isUserOverride && KeybindRegistry.validationError(for: $0.currentTrigger) == nil
        }
        let overriddenActions = Set(overriddenEntries.map { $0.action })
        // The panel put these back on their default keys, so a line that unbinds those goes.
        let restoredActions = Set(changedEntries.filter { $0.hasKeys && !$0.isUserOverride }.map(\.action))
        // Settings owns every `global:` line with simple trigger syntax for an editable
        // action, at any trigger, and writes it again from `isGlobal`. loadKeybinds ORs a
        // user's own prefix into `isGlobal`, so a hand-written line survives an unrelated
        // write, and turning the Quick Terminal toggle off removes it. Reclaiming a remap's
        // line is also what lets Reset clear the remap and its paired `=unbind`.
        func ownsGlobalLine(action: String, trigger: String) -> Bool {
            let split = KeybindRegistry.splitGlobalPrefix(trigger)
            guard split.isGlobal, editableActions.contains(action) else { return false }
            return KeybindRegistry.parseTrigger(split.remainder) != nil
        }
        let defaultTriggerToEditableActions = Dictionary(
            grouping: editableEntries,
            by: { $0.defaultTrigger.configString }
        )
        .mapValues { Set($0.map(\.action)) }

        let existingManagedSimpleActions = Set(lines.compactMap { line -> String? in
            guard let entry = ManagedConfigDocument.entry(from: line),
                  entry.key == "keybind",
                  let parsedValue = Self.splitKeybindValue(entry.value),
                  parsedValue.action != "unbind",
                  editableActions.contains(parsedValue.action) else {
                return nil
            }
            // Strip `global:` here too. Without it a global bind line never entered this
            // set, so its paired `=unbind` was not recognised as Settings-owned and
            // survived a Reset — leaving the default unbound with nothing rebinding it,
            // i.e. Quick Terminal with no shortcut at all.
            let globalSplit = KeybindRegistry.splitGlobalPrefix(parsedValue.trigger)
            let effectiveTrigger = ownsGlobalLine(
                action: parsedValue.action,
                trigger: parsedValue.trigger
            ) ? globalSplit.remainder : parsedValue.trigger
            guard KeybindRegistry.parseTrigger(effectiveTrigger) != nil else { return nil }
            return parsedValue.action
        })

        let managedTriggers = Set(written.filter { editableActions.contains($0.action) }.map(\.trigger))

        var keptRemapLines: [String] = []
        var merged = lines.filter { line in
            guard let entry = ManagedConfigDocument.entry(from: line), entry.key == "keybind" else { return true }
            guard let parsedValue = Self.splitKeybindValue(entry.value) else { return true }
            // Strip an optional `global:` ONLY from a line Settings wrote (`ownsGlobalLine`).
            // Those lines must be reclaimable, or Reset leaves the stale remap in place and
            // it never returns to default. Any other `global:` line stays opaque advanced
            // syntax and is preserved verbatim, which is why this is scoped, not blanket.
            let globalSplit = KeybindRegistry.splitGlobalPrefix(parsedValue.trigger)
            let ownsGlobalPrefix = ownsGlobalLine(
                action: parsedValue.action,
                trigger: parsedValue.trigger
            )
            let parsedTrigger = KeybindRegistry.parseTrigger(
                ownsGlobalPrefix ? globalSplit.remainder : parsedValue.trigger
            )

            if editableActions.contains(parsedValue.action) {
                // Settings owns simple trigger syntax for editable actions, and it must
                // replace advanced bindings for actions the user actively remapped.
                if parsedTrigger != nil || overriddenActions.contains(parsedValue.action) {
                    if keptRemapActions.contains(parsedValue.action) { keptRemapLines.append(line) }
                    return false
                }
            }

            // An unbind line's action is literally `unbind`, so `ownsGlobalPrefix` above is
            // always false for it. Strip unconditionally — the prefix is meaningless on an
            // unbind (upstream `removeExact` keys on the trigger alone) and leaving it
            // unparsed made legacy prefixed unbinds unreclaimable.
            let unbindTrigger = KeybindRegistry.splitGlobalPrefix(parsedValue.trigger).remainder
            if parsedValue.action == "unbind",
               let parsedTrigger = KeybindRegistry.parseTrigger(unbindTrigger) {
                if let affectedActions = defaultTriggerToEditableActions[parsedTrigger.configString],
                   affectedActions.contains(where: {
                       overriddenActions.contains($0) || existingManagedSimpleActions.contains($0)
                           || restoredActions.contains($0)
                   }) {
                    return false
                }
                if unbindTrigger == parsedTrigger.physicalDigitConfigString,
                   managedTriggers.contains(parsedTrigger.configString) {
                    return false
                }
            }

            return true
        }

        // Every unbind comes before every bind. When two shortcuts are swapped, the
        // unbind of one default would otherwise remove the other's new binding. A
        // default that a remaining line binds is replaced already.
        let keptTriggers = Set(simpleBindings(in: merged).filter { $0.action != "unbind" }.map(\.trigger))
        let keptRemapTriggers = simpleBindings(in: keptRemapLines)
            .compactMap { KeybindRegistry.parseTrigger($0.trigger)?.physicalDigitConfigString }
        var physicalDigits = Set(
            overriddenEntries.compactMap(\.currentTrigger.physicalDigitConfigString) + keptRemapTriggers
        )
        for entry in overriddenEntries + keptRemaps where !keptTriggers.contains(entry.defaultTrigger.configString) {
            merged.append("keybind = \(entry.defaultTrigger.configString)=unbind")
            if let physicalDigit = entry.defaultTrigger.physicalDigitConfigString {
                physicalDigits.insert(physicalDigit)
            }
        }
        merged += physicalDigits.sorted().map { "keybind = \($0)=unbind" }
        merged += keptRemapLines
        for entry in overriddenEntries {
            // The BIND line carries the `global:` prefix; the UNBIND line must NOT.
            // Prefix rationale: `KeybindRegistry.isGlobal`. An unbind carrying the prefix is
            // never reclaimed by the strict `parseTrigger` filter above, so it duplicates on
            // every write and permanently shadows the default, making Reset a no-op.
            let prefix = entry.isGlobal ? "global:" : ""
            merged.append("keybind = \(prefix)\(entry.currentTrigger.configString)=\(entry.action)")
        }
        // A global shortcut at its default trigger needs one line and no unbind: the bind
        // replaces the built-in binding at the same trigger.
        for entry in changedEntries where entry.isGlobal && !entry.isUserOverride {
            merged.append("keybind = global:\(entry.defaultTrigger.configString)=\(entry.action)")
        }
        return merged
    }

    /// The bindings of simple `modifier+key` triggers, in canonical spelling.
    private static func simpleBindings(in lines: [String]) -> [(trigger: String, action: String)] {
        lines.compactMap { line in
            guard let entry = ManagedConfigDocument.entry(from: line), entry.key == "keybind",
                  let value = splitKeybindValue(entry.value),
                  let trigger = KeybindRegistry.parseTrigger(KeybindRegistry.splitGlobalPrefix(value.trigger).remainder)
            else { return nil }
            return (trigger.configString, value.action)
        }
    }

    /// Splits at the first `=` that is not itself a key, as the engine does: one
    /// followed by `=` or `+` belongs to the trigger.
    static func splitKeybindValue(_ value: String) -> (trigger: String, action: String)? {
        let separator = value.indices.first { index in
            guard value[index] == "=" else { return false }
            let next = value.index(after: index)
            return next == value.endIndex || (value[next] != "=" && value[next] != "+")
        }
        guard let separator else { return nil }
        let trigger = value[..<separator].trimmingCharacters(in: .whitespaces)
        let action = value[value.index(after: separator)...].trimmingCharacters(in: .whitespaces)
        guard !trigger.isEmpty, !action.isEmpty else { return nil }
        return (trigger, action)
    }
}
