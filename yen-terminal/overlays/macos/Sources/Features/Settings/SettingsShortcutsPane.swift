import SwiftUI

// MARK: - Groups

/// The five shortcut groups the pane lists. Each engine category maps to one.
enum SettingsShortcutGroup: String, CaseIterable, Identifiable {
    case terminal = "Terminal"
    case windows = "Windows"
    case tabs = "Tabs"
    case splits = "Panes"
    case yen = "YEN"

    var id: String { rawValue }

    init(category: KeybindCategory) {
        switch category {
        case .terminal, .navigation, .font, .search: self = .terminal
        case .window: self = .windows
        case .tabs: self = .tabs
        case .splits: self = .splits
        case .custom: self = .yen
        }
    }
}

// MARK: - Catalog

/// The shortcut list as the pane draws it: rows per group, plus the rows that
/// share a trigger with another row.
struct SettingsShortcutsCatalog {
    private struct TriggerTextIdentity: Hashable {
        let modifiers: KeyModifiers
        let key: String
    }

    private struct TriggerKeyCodeIdentity: Hashable {
        let modifiers: KeyModifiers
        let keyCode: UInt16
    }

    let entries: [KeybindEntry]
    let entriesByGroup: [SettingsShortcutGroup: [KeybindEntry]]
    let duplicateStableIDs: Set<String>
    let conflictCount: Int
    let lockedCount: Int

    static let empty = SettingsShortcutsCatalog.build(from: [])

    /// Dictation Push-to-Talk is a shortcut only while Dictation is on; until
    /// then Option + Space is free, so the list leaves its row out.
    static func build(from allEntries: [KeybindEntry], dictationEnabled: Bool = true) -> SettingsShortcutsCatalog {
        let entries = allEntries.filter {
            dictationEnabled || $0.action != KeybindRegistry.dictationPushToTalkAction
        }
        var entriesByGroup: [SettingsShortcutGroup: [KeybindEntry]] = [:]
        var conflictCount = 0
        var lockedCount = 0
        var entriesByTriggerText: [TriggerTextIdentity: [String]] = [:]
        var entriesByTriggerKeyCode: [TriggerKeyCodeIdentity: [String]] = [:]

        for entry in entries {
            entriesByGroup[SettingsShortcutGroup(category: entry.category), default: []].append(entry)
            if !entry.conflicts.isEmpty { conflictCount += 1 }
            if !entry.isEditable { lockedCount += 1 }

            let trigger = entry.currentTrigger
            let textIdentity = TriggerTextIdentity(modifiers: trigger.modifiers, key: trigger.key.lowercased())
            entriesByTriggerText[textIdentity, default: []].append(entry.stableId)
            if let keyCode = trigger.keyCode {
                let keyCodeIdentity = TriggerKeyCodeIdentity(modifiers: trigger.modifiers, keyCode: keyCode)
                entriesByTriggerKeyCode[keyCodeIdentity, default: []].append(entry.stableId)
            }
        }

        var duplicateStableIDs: Set<String> = []
        for stableIDs in entriesByTriggerText.values where stableIDs.count > 1 {
            duplicateStableIDs.formUnion(stableIDs)
        }
        for stableIDs in entriesByTriggerKeyCode.values where stableIDs.count > 1 {
            duplicateStableIDs.formUnion(stableIDs)
        }

        return SettingsShortcutsCatalog(
            entries: entries,
            entriesByGroup: entriesByGroup,
            duplicateStableIDs: duplicateStableIDs,
            conflictCount: conflictCount,
            lockedCount: lockedCount
        )
    }

    /// One group and its rows, as the pane draws one section.
    struct GroupSection: Identifiable {
        let group: SettingsShortcutGroup
        let entries: [KeybindEntry]

        var id: SettingsShortcutGroup { group }
    }

    /// The groups that have shortcuts, in display order. Empty while the
    /// shortcuts load.
    var sections: [GroupSection] {
        SettingsShortcutGroup.allCases.compactMap { group in
            guard let entries = entriesByGroup[group], !entries.isEmpty else { return nil }
            return GroupSection(group: group, entries: entries)
        }
    }

    /// One line that counts conflicts and duplicates, or nil when there are none.
    var attentionSummary: String? {
        var parts: [String] = []
        if conflictCount > 0 {
            parts.append("\(conflictCount) \(conflictCount == 1 ? "shortcut conflicts" : "shortcuts conflict") with macOS or another app")
        }
        if !duplicateStableIDs.isEmpty {
            parts.append("\(duplicateStableIDs.count) shortcuts share keys")
        }
        return parts.isEmpty ? nil : parts.joined(separator: ". ") + "."
    }
}

// MARK: - Pane

/// The Shortcuts pane: every shortcut in one list, one section per group.
/// Click a shortcut to record a new one.
struct SettingsShortcutsPane: View {
    let controller: SettingsController
    @State private var recordingStableId: String?

    static let footer =
        "Click a shortcut, then press the new keys. A shortcut needs ⌘, ⌃, or ⌥. Locked shortcuts belong to YEN."

    private func stopRecording() {
        recordingStableId = nil
        controller.keyboardRecordingActive = false
    }

    var body: some View {
        // Built from the controller's list on every pass, so the rows can never
        // be one update behind it.
        let catalog = SettingsShortcutsCatalog.build(
            from: controller.keybindEntries,
            dictationEnabled: controller.dictationEnabled
        )
        let sections = catalog.sections
        let globalShortcuts = controller.globalShortcutSettings

        SettingsStudioForm {
            if controller.keybindReloadPending {
                Section {
                    LabeledContent {
                        Button(
                            controller.keyboardRecordingActive ? "Stop and Refresh" : "Refresh",
                            action: stopRecording
                        )
                    } label: {
                        SettingsStudioLabel(
                            title: "Shortcuts Changed",
                            hint: "The config file changed. Refresh to show its shortcuts."
                        )
                    }
                }
            }

            if let summary = catalog.attentionSummary {
                Section {
                    Label {
                        Text(summary)
                            .font(SettingsTypography.note)
                            .fixedSize(horizontal: false, vertical: true)
                    } icon: {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(Color(NSColor.systemOrange))
                    }
                }
            }

            if sections.isEmpty {
                Section {
                    Text("Loading shortcuts…")
                        .foregroundStyle(.secondary)
                }
            }

            Section {
                Toggle(
                    isOn: Binding(
                        get: { controller.globalShortcutSettings.quickTerminalOpensFromAnyApp },
                        set: { controller.setQuickTerminalOpensFromAnyApp($0) }
                    )
                ) {
                    SettingsStudioLabel(
                        title: "Open Quick Terminal from Any App",
                        hint: "Uses the Quick Terminal shortcut while another app is active. Needs Accessibility."
                    )
                }
                .disabled(sections.isEmpty)

                if globalShortcuts.showsAccessibilityRow {
                    SettingsPermissionRow(
                        row: DictationPermissionMenuPolicy.row(for: .accessibility, status: .denied)
                    ) {
                        controller.performAccessibilityPermissionAction()
                    }
                }
            }

            ForEach(sections) { section in
                Section {
                    SettingsShortcutRows(
                        entries: section.entries,
                        controller: controller,
                        duplicateStableIDs: catalog.duplicateStableIDs,
                        recordingStableId: $recordingStableId
                    )
                } header: {
                    Text(section.group.rawValue)
                } footer: {
                    // Once, under the last group.
                    if section.group == sections.last?.group {
                        Text(Self.footer)
                    }
                }
            }

            Section {
                LabeledContent("Restore Default Shortcuts") {
                    Button("Restore…") {
                        stopRecording()
                        controller.confirmRestoreDefaultShortcuts()
                    }
                }
            }
        }
        .onAppear {
            controller.keyboardRecordingActive = recordingStableId != nil
        }
        .onChange(of: recordingStableId) { _, newValue in
            controller.keyboardRecordingActive = newValue != nil
        }
        .onDisappear {
            let stoppedByPaneSwitch = recordingStableId != nil && controller.selectedSettingsPane != .shortcuts
            stopRecording()
            if stoppedByPaneSwitch {
                controller.showKeyboardRecorderStoppedForPaneSwitchStatus()
            }
        }
    }
}

// MARK: - Rows

/// The rows of one group, as one row of the form.
///
/// A grouped `Form` is not lazy on macOS: it builds every row it holds, and
/// about 100 shortcut rows made each switch into and out of the pane slower.
/// A lazy stack builds only the rows on screen, so the form holds one row per
/// group and this view draws the separators the form draws between its rows.
private struct SettingsShortcutRows: View {
    let entries: [KeybindEntry]
    let controller: SettingsController
    let duplicateStableIDs: Set<String>
    @Binding var recordingStableId: String?

    var body: some View {
        LazyVStack(alignment: .leading, spacing: 0) {
            ForEach(entries, id: \.stableId) { entry in
                VStack(alignment: .leading, spacing: 0) {
                    if entry.stableId != entries.first?.stableId {
                        Divider()
                            .padding(.vertical, SettingsSpacing.formRowPadding)
                    }
                    SettingsShortcutRow(
                        entry: entry,
                        controller: controller,
                        isDuplicate: duplicateStableIDs.contains(entry.stableId),
                        recordingStableId: $recordingStableId
                    )
                }
            }
        }
    }
}

// MARK: - Row

private struct SettingsShortcutRow: View {
    let entry: KeybindEntry
    let controller: SettingsController
    let isDuplicate: Bool
    @Binding var recordingStableId: String?

    private var isRecording: Binding<Bool> {
        Binding(
            get: { recordingStableId == entry.stableId },
            set: { newValue in
                if newValue {
                    recordingStableId = entry.stableId
                } else if recordingStableId == entry.stableId {
                    recordingStableId = nil
                }
            }
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: SettingsSpacing.hintSpacing) {
            HStack(spacing: SettingsSpacing.controlSpacing) {
                Text(entry.displayName)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: SettingsSpacing.controlSpacing)

                if entry.isEditable {
                    if entry.isUserOverride {
                        Button {
                            controller.resetKeybind(stableId: entry.stableId)
                        } label: {
                            Image(systemName: "arrow.uturn.backward.circle.fill")
                                .foregroundStyle(.secondary)
                        }
                        .buttonStyle(.plain)
                        .help("Restore \(entry.defaultTrigger.glyphString)")
                        .accessibilityLabel(
                            "Restore \(entry.displayName) to \(entry.defaultTrigger.displayString)"
                        )
                    }
                    KeyRecorderButton(
                        isRecording: isRecording,
                        actionName: entry.displayName,
                        shortcutTitle: entry.currentTrigger.glyphString,
                        onRecord: { trigger in
                            controller.updateKeybind(stableId: entry.stableId, trigger: trigger)
                        },
                        onReject: { rejection in
                            controller.showKeyboardRecorderRejectedStatus(rejection)
                        }
                    )
                } else {
                    // Same button metrics as an editable shortcut, disabled.
                    Image(systemName: "lock.fill")
                        .font(SettingsTypography.caption)
                        .foregroundStyle(.tertiary)
                        .accessibilityHidden(true)
                    Button(entry.currentTrigger.glyphString) {}
                        .controlSize(.small)
                        .disabled(true)
                        .help(entry.lockDescription ?? "Locked")
                        .accessibilityLabel("\(entry.displayName), locked")
                        .accessibilityValue(entry.currentTrigger.displayString)
                }
            }

            if isDuplicate {
                SettingsShortcutNote(text: "Another shortcut uses these keys.")
            }

            ForEach(entry.conflicts) { conflict in
                HStack(alignment: .firstTextBaseline, spacing: SettingsSpacing.iconTextSpacing) {
                    SettingsShortcutNote(text: conflict.description)
                    if case .macOS = conflict.source {
                        Button("Open Keyboard Settings…") {
                            SystemSettingsOpener.openKeyboardShortcutsSettings()
                        }
                        .buttonStyle(.link)
                        .font(SettingsTypography.caption)
                    }
                }
            }
        }
    }
}

/// A caution under a shortcut row. The symbol carries the color; the text
/// stays a label color so it reads in both appearances.
private struct SettingsShortcutNote: View {
    let text: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: SettingsSpacing.iconTextSpacing) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(Color(NSColor.systemOrange))
                .accessibilityHidden(true)
            Text(text)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(SettingsTypography.caption)
        .accessibilityElement(children: .combine)
    }
}
