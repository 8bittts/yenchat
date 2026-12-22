import AppKit
import ApplicationServices

/// Owns synchronous target capture, validation, and transcript delivery.
/// Translation and session cancellation remain with the controller.
@MainActor
final class DictationInsertionCoordinator {
    typealias InsertionOutcome = DictationController.InsertionOutcome
    typealias CapturedInsertionTargetDescriptor = DictationController.CapturedInsertionTargetDescriptor

    enum Failure {
        case secureInput
        case manualPaste
    }

    private let clipboardRestoreScheduler: DictationClipboardRestoreScheduler
    private let transcriptInserter: DictationController.TranscriptInserter?
    private let appIsActiveProvider: DictationController.AppIsActiveProvider
    private let frontmostApplicationPIDProvider: DictationController.FrontmostApplicationPIDProvider
    private let frontmostApplicationFocusedElementProvider: DictationController.FrontmostApplicationFocusedElementProvider
    private let secureEventInputProvider: DictationController.SecureEventInputProvider
    /// Reuse one private event source for synthetic Cmd+V.
    private let syntheticEventSource: CGEventSource?
    private let pasteboard: NSPasteboard
    private let responderWindowProvider: @MainActor () -> NSWindow?
    private let pasteThroughResponderChain: @MainActor () -> Bool

    init(
        clipboardRestoreScheduler: DictationClipboardRestoreScheduler,
        transcriptInserter: DictationController.TranscriptInserter?,
        appIsActiveProvider: @escaping DictationController.AppIsActiveProvider,
        frontmostApplicationPIDProvider: @escaping DictationController.FrontmostApplicationPIDProvider,
        frontmostApplicationFocusedElementProvider: @escaping DictationController.FrontmostApplicationFocusedElementProvider,
        secureEventInputProvider: @escaping DictationController.SecureEventInputProvider,
        syntheticEventSource: CGEventSource?,
        pasteboard: NSPasteboard = .general,
        responderWindowProvider: @escaping @MainActor () -> NSWindow? = { NSApp.keyWindow ?? NSApp.mainWindow },
        pasteThroughResponderChain: @escaping @MainActor () -> Bool = {
            NSApp.sendAction(#selector(NSText.paste(_:)), to: nil, from: nil)
        }
    ) {
        self.clipboardRestoreScheduler = clipboardRestoreScheduler
        self.transcriptInserter = transcriptInserter
        self.appIsActiveProvider = appIsActiveProvider
        self.frontmostApplicationPIDProvider = frontmostApplicationPIDProvider
        self.frontmostApplicationFocusedElementProvider = frontmostApplicationFocusedElementProvider
        self.secureEventInputProvider = secureEventInputProvider
        self.syntheticEventSource = syntheticEventSource
        self.pasteboard = pasteboard
        self.responderWindowProvider = responderWindowProvider
        self.pasteThroughResponderChain = pasteThroughResponderChain
    }

    fileprivate final class WeakSurfaceReference {
        weak var surface: YEN.SurfaceView?

        init(_ surface: YEN.SurfaceView) {
            self.surface = surface
        }
    }

    struct CapturedInsertionTarget {
        let descriptor: CapturedInsertionTargetDescriptor
        fileprivate let surfaceReference: WeakSurfaceReference?
        let focusedElement: AXUIElement?
    }

    func performTranscriptInsertion(
        _ text: String,
        insertionTarget: CapturedInsertionTarget?,
        reportFailure: (Failure) -> Void
    ) -> InsertionOutcome {
        if let transcriptInserter {
            return transcriptInserter(text)
        }
        return insertTextAtCapturedTarget(text, insertionTarget: insertionTarget, reportFailure: reportFailure)
    }

    /// Insert text at the captured cursor position.
    /// The insertion target is frozen at stop time so translation/finalization delays
    /// can't redirect a transcript into a different field or application.
    private func insertTextAtCapturedTarget(
        _ text: String,
        insertionTarget: CapturedInsertionTarget?,
        reportFailure: (Failure) -> Void
    ) -> InsertionOutcome {
        guard !secureEventInputProvider() else {
            reportFailure(.secureInput)
            return .manualRecoveryRequired
        }

        let userClipboard = restoresClipboard(after: insertionTarget)
            ? clipboardRestoreScheduler.userClipboard(on: pasteboard)
            : nil
        pasteboard.clearContents()
        pasteboard.setString(text, forType: .string)
        // A newer user copy must win over the delayed restore, also one made during the paste.
        let changeCount = pasteboard.changeCount

        // Validate again after clipboard writes before delivering to a captured target.
        let outcome = pasteAtCapturedTarget(insertionTarget)
        if outcome == .manualRecoveryRequired {
            reportFailure(.manualPaste)
        } else if let userClipboard {
            clipboardRestoreScheduler.scheduleRestore(of: userClipboard, to: pasteboard, changeCount: changeCount)
        }
        return outcome
    }

    func restoresClipboard(after target: CapturedInsertionTarget?) -> Bool {
        guard let target else { return false }
        switch target.descriptor {
        case .syntheticCommandV:
            // Cross-app delivery cannot be verified, so retain the transcript.
            return false
        case .terminalSurface:
            return target.surfaceReference?.surface != nil && isCapturedInsertionTargetValid(target)
        case .responderChain:
            return isCapturedInsertionTargetValid(target)
        }
    }

    private func pasteAtCapturedTarget(_ target: CapturedInsertionTarget?) -> InsertionOutcome {
        guard let target else {
            print("DictationController: no stable insertion target available — transcript left on clipboard for manual paste")
            return .manualRecoveryRequired
        }
        guard isCapturedInsertionTargetValid(target) else {
            print("DictationController: insertion target changed before paste — transcript left on clipboard for manual paste")
            return .manualRecoveryRequired
        }
        switch target.descriptor {
        case .terminalSurface:
            guard let surface = target.surfaceReference?.surface else {
                print("DictationController: terminal surface deallocated before paste — transcript left on clipboard for manual paste")
                return .manualRecoveryRequired
            }
            surface.paste(nil)
            return .directSurfacePaste
        case .responderChain:
            guard pasteThroughResponderChain() else {
                print("DictationController: responder-chain paste failed — transcript left on clipboard for manual paste")
                return .manualRecoveryRequired
            }
            return .responderChainPaste
        case .syntheticCommandV(let frontmostProcessIdentifier):
            guard let events = DictationPasteExecutor.makeSyntheticCommandVEvents(source: syntheticEventSource) else {
                print("DictationController: CGEvent creation failed — transcript left on clipboard for manual paste")
                return .manualRecoveryRequired
            }
            guard DictationPasteExecutor.shouldPostSyntheticCommandV(
                capturedFrontmostProcessIdentifier: frontmostProcessIdentifier,
                currentFrontmostProcessIdentifier: frontmostApplicationPIDProvider(),
                isYENActive: appIsActiveProvider()
            ) else { return .manualRecoveryRequired }
            DictationPasteExecutor.postSyntheticCommandV(events)
            return .remoteCommandVPaste
        }
    }

    func captureInsertionTarget() -> CapturedInsertionTarget? {
        if appIsActiveProvider() {
            if let keyWindow = NSApp.keyWindow,
               let surface = keyWindowFocusedSurfaceForInsertion(keyWindow) {
                return CapturedInsertionTarget(
                    descriptor: .terminalSurface(
                        windowNumber: keyWindow.windowNumber,
                        responderIdentifier: ObjectIdentifier(surface)
                    ),
                    surfaceReference: WeakSurfaceReference(surface),
                    focusedElement: nil
                )
            }

            guard let responderWindow = responderWindowProvider(),
                  let firstResponder = responderWindow.firstResponder else {
                return nil
            }

            return CapturedInsertionTarget(
                descriptor: .responderChain(
                    windowNumber: responderWindow.windowNumber,
                    responderIdentifier: ObjectIdentifier(firstResponder)
                ),
                surfaceReference: nil,
                focusedElement: nil
            )
        }

        guard let frontmostProcessIdentifier = frontmostApplicationPIDProvider() else {
            return nil
        }
        return CapturedInsertionTarget(
            descriptor: .syntheticCommandV(frontmostProcessIdentifier: frontmostProcessIdentifier),
            surfaceReference: nil,
            focusedElement: frontmostApplicationFocusedElementProvider(frontmostProcessIdentifier)
        )
    }

    private func keyWindowFocusedSurfaceForInsertion(_ window: NSWindow) -> YEN.SurfaceView? {
        guard let controller = window.windowController as? BaseTerminalController,
              let surface = controller.focusedSurface else {
            return nil
        }
        guard window.firstResponder === surface else { return nil }
        return surface
    }

    func isCapturedInsertionTargetValid(_ target: CapturedInsertionTarget) -> Bool {
        switch target.descriptor {
        case .syntheticCommandV(let expectedPID):
            guard !appIsActiveProvider(), frontmostApplicationPIDProvider() == expectedPID else { return false }
            guard let expectedElement = target.focusedElement else { return true }
            guard let element = frontmostApplicationFocusedElementProvider(expectedPID) else { return false }
            return CFEqual(expectedElement, element)
        case .terminalSurface(let windowNumber, let responderIdentifier),
             .responderChain(let windowNumber, let responderIdentifier):
            guard appIsActiveProvider(), let window = responderWindowProvider() else { return false }
            return window.windowNumber == windowNumber
                && window.firstResponder.map(ObjectIdentifier.init) == responderIdentifier
        }
    }
}
