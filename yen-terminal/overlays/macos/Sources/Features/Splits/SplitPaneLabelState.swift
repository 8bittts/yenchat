import AppKit
import Combine
import ObjectiveC

/// How an inline label edit ended: Return, Escape, or focus moving away (which includes the
/// field leaving the screen).
enum SplitPaneLabelEditEnd: Equatable {
    case commit
    case cancel
    case focusLoss
}

/// What ending an edit does to the stored label.
enum SplitPaneLabelCommit: Equatable {
    case keep
    case set(String?)
}

/// One open inline edit. The field starts with the typed label, else the worktree name the
/// header shows, else empty: the seed the alert used.
struct SplitPaneLabelEdit: Equatable {
    let initialDraft: String

    init(currentLabel: String?, automaticLabel: String?) {
        initialDraft = currentLabel ?? automaticLabel ?? ""
    }

    /// An unchanged draft keeps the label, so a click away never pins the automatic worktree
    /// name as a typed label; a blank draft clears it back to the automatic one.
    func commit(draft: String) -> SplitPaneLabelCommit {
        guard draft != initialDraft else { return .keep }
        return .set(Self.normalizedLabel(draft))
    }

    /// Surrounding whitespace is trimmed; a blank label means the automatic one.
    static func normalizedLabel(_ rawValue: String?) -> String? {
        let trimmed = rawValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? nil : trimmed
    }
}

struct SplitPaneLabelEditor: Equatable {
    private(set) var edit: SplitPaneLabelEdit?

    var isEditing: Bool { edit != nil }

    /// Starting while an edit is open keeps that edit and its draft.
    mutating func begin(currentLabel: String?, automaticLabel: String?) {
        guard edit == nil else { return }
        edit = SplitPaneLabelEdit(currentLabel: currentLabel, automaticLabel: automaticLabel)
    }

    /// Only the first end of an edit counts; the field reports a focus loss after Return or
    /// Escape has already ended it.
    mutating func end(_ end: SplitPaneLabelEditEnd, draft: String) -> SplitPaneLabelCommit {
        guard let edit else { return .keep }
        self.edit = nil
        guard end != .cancel else { return .keep }
        return edit.commit(draft: draft)
    }
}

/// Where keyboard focus goes when an edit ends.
enum SplitPaneLabelFocus {
    enum Responder: Equatable {
        case surface
        case textInput
        case other
    }

    @MainActor
    static func responder(_ firstResponder: NSResponder?) -> Responder {
        if firstResponder is YEN.SurfaceView { return .surface }
        if let textView = firstResponder as? NSTextView, textView.isFieldEditor { return .textInput }
        if firstResponder is NSTextField { return .textInput }
        return .other
    }

    /// Return and Escape hand focus to the pane's terminal before the field goes away; a
    /// disappearing first responder would leave the window itself focused.
    static func returnsFocusImmediately(after end: SplitPaneLabelEditEnd) -> Bool {
        end != .focusLoss
    }

    /// After any end, the pane's terminal takes focus back unless the user moved it to another
    /// terminal or text field.
    static func reclaimsFocus(from responder: Responder) -> Bool {
        responder == .other
    }
}

final class SplitPaneLabelState: ObservableObject {
    @Published private(set) var label: String?
    /// Only the start and end of an edit publish; the draft stays in the header.
    @Published private(set) var editor = SplitPaneLabelEditor()
    weak var surfaceView: YEN.SurfaceView?

    init(surfaceView: YEN.SurfaceView, label: String? = nil) {
        self.surfaceView = surfaceView
        self.label = YEN.SurfaceView.normalizedSplitPaneLabel(label)
    }

    var isEditing: Bool { editor.isEditing }

    func beginEdit(automaticLabel: String?) {
        guard !editor.isEditing else { return }
        editor.begin(currentLabel: label, automaticLabel: automaticLabel)
    }

    func endEdit(_ end: SplitPaneLabelEditEnd, draft: String) {
        guard editor.isEditing else { return }
        if case .set(let newLabel) = editor.end(end, draft: draft) {
            setLabel(newLabel)
        }
    }

    func setLabel(_ rawValue: String?, invalidateRestorableState: Bool = true) {
        let normalized = YEN.SurfaceView.normalizedSplitPaneLabel(rawValue)
        guard label != normalized else { return }
        label = normalized

        if invalidateRestorableState {
            NSApp.invalidateRestorableState()
            surfaceView?.window?.invalidateRestorableState()
        }
    }
}

private var splitPaneLabelStateAssociationKey: UInt8 = 0

extension YEN.SurfaceView {
    private var existingSplitPaneLabelState: SplitPaneLabelState? {
        objc_getAssociatedObject(self, &splitPaneLabelStateAssociationKey) as? SplitPaneLabelState
    }

    var splitPaneLabelState: SplitPaneLabelState {
        if let state = existingSplitPaneLabelState {
            if state.surfaceView == nil {
                state.surfaceView = self
            }
            return state
        }

        let state = SplitPaneLabelState(surfaceView: self)
        objc_setAssociatedObject(
            self,
            &splitPaneLabelStateAssociationKey,
            state,
            .OBJC_ASSOCIATION_RETAIN_NONATOMIC
        )
        return state
    }

    var splitPaneLabel: String? {
        existingSplitPaneLabelState?.label
    }

    func setSplitPaneLabel(_ label: String?) {
        guard let normalized = Self.normalizedSplitPaneLabel(label) else {
            existingSplitPaneLabelState?.setLabel(nil)
            return
        }

        splitPaneLabelState.setLabel(normalized)
    }

    func restoreSplitPaneLabel(_ label: String?) {
        guard let normalized = Self.normalizedSplitPaneLabel(label) else {
            existingSplitPaneLabelState?.setLabel(nil, invalidateRestorableState: false)
            return
        }

        splitPaneLabelState.setLabel(normalized, invalidateRestorableState: false)
    }

    /// Opens the inline field in this pane's header; the header shows while the edit is open.
    func beginSplitPaneLabelEdit() {
        splitPaneLabelState.beginEdit(automaticLabel: automaticSplitPaneLabel())
    }

    /// The worktree-derived name this pane would show, or nil when the setting is off or the
    /// pane is not inside a repository.
    private func automaticSplitPaneLabel() -> String? {
        guard SplitPaneLabelSettings.shared.isWorktreeNamingEnabled else { return nil }
        return SplitPaneWorktreeLabelStore.shared.label(forWorkingDirectory: effectiveWorkingDirectory)
    }

    static func normalizedSplitPaneLabel(_ rawValue: String?) -> String? {
        SplitPaneLabelEdit.normalizedLabel(rawValue)
    }
}

enum SplitPaneLabelPersistence {
    static func snapshot(for tree: SplitTree<YEN.SurfaceView>) -> [String: String] {
        var result: [String: String] = [:]
        for surfaceView in tree {
            guard let label = surfaceView.splitPaneLabel else { continue }
            result[surfaceView.id.uuidString] = label
        }
        return result
    }

    static func restore(_ snapshot: [String: String], to tree: SplitTree<YEN.SurfaceView>) {
        for surfaceView in tree {
            surfaceView.restoreSplitPaneLabel(snapshot[surfaceView.id.uuidString])
        }
    }
}
