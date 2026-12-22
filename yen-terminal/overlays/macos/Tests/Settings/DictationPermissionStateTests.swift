import AppKit
import ApplicationServices
import AVFoundation
import CoreGraphics
import Foundation
import Speech
import SwiftUI
import Testing
@preconcurrency @testable import YEN

/// Holds a fake translation until the test opens it.
private final class Gate: Sendable {
    private let arrival = AsyncStream<Void>.makeStream()
    private let opening = AsyncStream<Void>.makeStream()

    func open() { opening.continuation.finish() }
    /// Returns when a translation waits at the gate.
    func arrived() async { for await _ in arrival.stream {} }
    /// Returns when the gate opens or the task is cancelled.
    func wait() async {
        arrival.continuation.finish()
        for await _ in opening.stream {}
    }
}

/// Puts the language pair before the text, such as "en>es hello".
private struct FakeTranslationEngine: DictationTranslationEngine {
    var status = DictationTranslationAvailability.installed
    var statusGate: Gate?
    var gates: [String: Gate] = [:]
    var output: ((String) throws -> String)?

    func availability(source: Locale.Language, target: Locale.Language) async -> DictationTranslationAvailability {
        await statusGate?.wait()
        return status
    }

    func translate(text: String, source: Locale.Language, target: Locale.Language) async throws -> String {
        await gates[text]?.wait()
        return try output?(text) ?? "\(source.minimalIdentifier)>\(target.minimalIdentifier) \(text)"
    }

    /// A timeout of 0 waits without a limit.
    func processor(
        target: String = "es", timeout: UInt64 = 0, isOn: @escaping () -> Bool = { true }
    ) -> DictationTranslationPostProcessor {
        DictationTranslationPostProcessor(
            engine: self, translateOnDictateEnabled: isOn, targetLanguageIdentifier: { target },
            translationTimeoutNanoseconds: timeout
        )
    }
}

@MainActor
private final class FakeDictationRecognizer: DictationRecognizerProtocol {
    let activeLocaleIdentifier = "en-US"
    let inputDeviceBinding = DictationInputDeviceBinding.systemDefault
    var issue: DictationRecognizerError?
    /// False while the microphone still opens; the test then calls `onReady`.
    var isReadyAtOnce = true
    private(set) var issueReads = 0
    private(set) var starts = 0
    private(set) var stops = 0
    private(set) var cancels = 0
    private(set) var turnOffs = 0
    private(set) var onReady: (@MainActor @Sendable () -> Void)?
    private(set) var onAudioLevel: (@MainActor @Sendable (Float) -> Void)?
    private(set) var onPartialResult: (@MainActor @Sendable (String) -> Void)?
    private(set) var onError: (@MainActor @Sendable (DictationRecognizerError) -> Void)?
    private(set) var onStop: (@MainActor @Sendable (DictationRecognizerStopResult) -> Void)?

    func startListening(
        onReady: (@MainActor @Sendable () -> Void)?,
        onAudioLevel: @MainActor @Sendable @escaping (Float) -> Void,
        onPartialResult: @MainActor @Sendable @escaping (String) -> Void,
        onError: (@MainActor @Sendable (DictationRecognizerError) -> Void)?
    ) {
        starts += 1
        self.onReady = onReady
        self.onAudioLevel = onAudioLevel
        self.onPartialResult = onPartialResult
        self.onError = onError
        if isReadyAtOnce { onReady?() }
    }

    func stopListening(completion: @MainActor @Sendable @escaping (DictationRecognizerStopResult) -> Void) {
        stops += 1
        onStop = completion
    }

    func cancel() { cancels += 1 }
    func turnOff() { turnOffs += 1 }

    func startupIssue() -> DictationRecognizerError? {
        issueReads += 1
        return issue
    }
}

/// A controller with a fake recognizer, and everything that it gives to the user.
@MainActor
private final class Dictation {
    let recognizer = FakeDictationRecognizer()
    let pasteboard = NSPasteboard.withUniqueName()
    var isYENActive = true
    var frontmostPID: pid_t?
    var missing: [DictationController.PrivacyDestination] = []
    /// True keeps each permission check open until the test calls its reply.
    var holdsPermissionReplies = false
    private(set) var permissionReplies: [(Bool) -> Void] = []
    private(set) var permissionPrompts: [Bool] = []
    private(set) var permissionReads = 0
    private(set) var inserted: [String] = []
    private(set) var toasts: [String] = []
    private(set) var notices: [(title: String, body: String)] = []
    private(set) var watchdogs: [@Sendable @MainActor () -> Void] = []
    private var isHotkeyHeld = false
    private(set) var controller: DictationController!

    init(translation: DictationTranslationPostProcessor? = nil, secureInput: Bool = false) {
        let insert: DictationController.TranscriptInserter = { [weak self] in
            self?.inserted.append($0)
            return .responderChainPaste
        }
        controller = DictationController(
            recognizer: recognizer,
            translationPostProcessor: translation ?? FakeTranslationEngine().processor(isOn: { false }),
            permissionAuthorizer: { [weak self] allowPrompts, reply in
                guard let self else { return }
                permissionPrompts.append(allowPrompts)
                guard !holdsPermissionReplies else { return permissionReplies.append(reply) }
                // The order of the real check: read the permissions, then reply.
                controller.refreshPermissionStateForTesting()
                reply(missing.isEmpty)
            },
            privacyDestinationProvider: { [weak self] in
                self?.permissionReads += 1
                return self?.missing ?? []
            },
            hotkeyPressedProvider: { [weak self] in self?.isHotkeyHeld ?? false },
            stopWatchdogScheduler: { [weak self] _, handler in
                self?.watchdogs.append(handler)
                return DictationController.ScheduledWork(cancelImpl: {})
            },
            transcriptInserter: secureInput ? nil : insert,
            appIsActiveProvider: { [weak self] in self?.isYENActive ?? false },
            frontmostApplicationPIDProvider: { [weak self] in self?.frontmostPID },
            frontmostApplicationFocusedElementProvider: { _ in nil },
            secureEventInputProvider: { secureInput },
            backgroundRecoveryReporter: { [weak self] in self?.notices.append(($0, $1)) },
            foregroundRecoveryReporter: { [weak self] in self?.toasts.append($0) },
            suppressInteractiveUI: true,
            livePreviewMinimumInterval: 0,
            pasteboard: pasteboard
        )
    }

    deinit { pasteboard.releaseGlobally() }

    var state: DictationController.SessionState { controller.testingSessionState }
    var overlay: String? { controller.testingOverlayVisible ? controller.testingOverlayText ?? "" : nil }

    /// What is left of a session; empty when Dictation waits for the next press.
    var leftovers: [String] {
        var found: [String] = []
        if state != .idle { found.append("state \(state.rawValue)") }
        if controller.testingActiveSessionID != nil { found.append("session") }
        if controller.testingPendingStart { found.append("pending start") }
        if let overlay { found.append("overlay \(overlay)") }
        return found
    }

    func press() {
        isHotkeyHeld = true
        controller.handleHotkeyDown()
    }

    func release() {
        isHotkeyHeld = false
        controller.handleHotkeyUp()
    }

    /// The recognizer's answer to a stop, and the insertion of every phrase that waits.
    func finish(_ final: String?, fallback: String? = nil, failed: Bool = false) async {
        recognizer.onStop?(.init(finalText: final, fallbackText: fallback, stopMarkedAsFailure: failed))
        await controller.waitForInsertionQueueDrainForTesting()
    }
}

/// YEN's window, the app in front and the clipboard, as an insertion finds them.
@MainActor
private final class Focus {
    var isYENActive = true
    var window: NSWindow
    let editor = NSTextView()
    var frontmostPID: pid_t?
    var element: AXUIElement?
    let pasteboard = NSPasteboard.withUniqueName()
    /// Runs while a transcript is pasted.
    var duringPaste: (NSPasteboard) -> Void = { _ in }
    private(set) var snapshots = 0
    private(set) var restores: [ClipboardRestoreScheduler.Action] = []
    private(set) var failures = 0
    private(set) var insertion: DictationInsertionCoordinator!

    init() {
        window = NSWindow(contentRect: .zero, styleMask: [.titled], backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        window.contentView = editor
        window.makeFirstResponder(editor)
        copy("user copy")
        insertion = DictationInsertionCoordinator(
            clipboardRestoreScheduler: ClipboardRestoreScheduler(
                capture: { [weak self] in
                    self?.snapshots += 1
                    return PasteboardSnapshot.capture(from: $0)
                },
                schedule: { [weak self] in self?.restores.append($1) }
            ),
            transcriptInserter: nil,
            appIsActiveProvider: { [weak self] in self?.isYENActive ?? false },
            frontmostApplicationPIDProvider: { [weak self] in self?.frontmostPID },
            frontmostApplicationFocusedElementProvider: { [weak self] _ in self?.element },
            secureEventInputProvider: { false },
            syntheticEventSource: nil,
            pasteboard: pasteboard,
            responderWindowProvider: { [weak self] in self?.window },
            pasteThroughResponderChain: { [weak self] in
                guard let self else { return false }
                defer { duringPaste(pasteboard) }
                return editor.readSelection(from: pasteboard)
            }
        )
    }

    deinit { pasteboard.releaseGlobally() }

    var clipboard: String? { pasteboard.string(forType: .string) }

    func copy(_ text: String) {
        pasteboard.clearContents()
        pasteboard.setString(text, forType: .string)
    }

    func insert(
        _ text: String, at target: DictationInsertionCoordinator.CapturedInsertionTarget?
    ) -> DictationController.InsertionOutcome {
        insertion.performTranscriptInsertion(text, insertionTarget: target) { _ in failures += 1 }
    }
}

/// Turns the live text on for the suite, so the overlay shows what a session received.
private struct WithLiveText: SuiteTrait, TestScoping {
    @MainActor func provideScope(
        for test: Test, testCase: Test.Case?, performing function: @concurrent @Sendable () async throws -> Void
    ) async throws {
        let stored = DictationPreviewPreferences.liveTranscriptEnabled
        defer { DictationPreviewPreferences.liveTranscriptEnabled = stored }
        DictationPreviewPreferences.liveTranscriptEnabled = true
        try await function()
    }
}

@Suite(.serialized, WithLiveText())
@MainActor
struct DictationPermissionStateTests {
    // MARK: Hotkey

    /// Gives the hotkey one Space or modifier event, and returns whether it keeps the
    /// event from the focused app. The event is never posted.
    private func send(
        _ type: CGEventType, _ modifiers: CGEventFlags, isRepeat: Bool = false, to hotKey: DictationHotKey
    ) throws -> Bool {
        let key: CGKeyCode = type == .flagsChanged ? 0x3A : 0x31
        let event = try #require(CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: type != .keyUp))
        event.flags = modifiers
        event.setIntegerValueField(.keyboardEventAutorepeat, value: isRepeat ? 1 : 0)
        return hotKey.consumes(type, event)
    }

    @Test func aHeldHotkeyIsOnePressAndReachesNoApp() throws {
        let hotKey = DictationHotKey(isSpaceDown: { true })
        #expect(try send(.keyDown, .maskAlternate, to: hotKey))
        #expect(hotKey.isPressed)
        #expect(try send(.keyDown, .maskAlternate, isRepeat: true, to: hotKey))
        #expect(hotKey.isPressed)
        #expect(try send(.keyUp, .maskAlternate, to: hotKey))
        #expect(!hotKey.isPressed)
    }

    @Test(arguments: [[], .maskShift, [.maskAlternate, .maskShift], [.maskAlternate, .maskCommand]] as [CGEventFlags])
    func spaceWithOtherModifiersReachesTheApp(modifiers: CGEventFlags) throws {
        let hotKey = DictationHotKey(isSpaceDown: { true })
        #expect(try !send(.keyDown, modifiers, to: hotKey))
        #expect(try !send(.keyUp, modifiers, to: hotKey))
        #expect(!hotKey.isPressed)
    }

    /// macOS turns the tap off when the main thread is slow, and the tap then misses the
    /// release. Only a Space key that is up proves that the press is over.
    @Test func aReleaseThatTheTapMissedEndsThePress() throws {
        var isSpaceDown = true
        let hotKey = DictationHotKey(isSpaceDown: { isSpaceDown }, isSecureInputOn: { false })
        #expect(try send(.keyDown, .maskAlternate, to: hotKey))
        hotKey.endPressIfKeyUpWasLost()
        #expect(hotKey.isPressed)
        isSpaceDown = false
        hotKey.endPressIfKeyUpWasLost()
        #expect(!hotKey.isPressed)
    }

    /// The user lets go of Option a moment before Space, and Space still repeats.
    @Test func releasingOptionFirstEndsThePressAndTheHeldSpaceTypesNothing() throws {
        let hotKey = DictationHotKey(isSpaceDown: { true }, isSecureInputOn: { false })
        #expect(try send(.keyDown, .maskAlternate, to: hotKey))
        #expect(try !send(.flagsChanged, [], to: hotKey))
        #expect(!hotKey.isPressed)
        #expect(try send(.keyDown, [], isRepeat: true, to: hotKey))
        #expect(try send(.keyUp, [], to: hotKey))

        #expect(try !send(.keyDown, [], to: hotKey))
        #expect(try !send(.keyDown, [], isRepeat: true, to: hotKey))
        #expect(try !send(.keyUp, [], to: hotKey))
    }

    /// A password prompt or the lock screen turns Secure Input on during a hold. macOS
    /// then hides the release from the tap, and the microphone would stay open.
    @Test func secureInputDuringAHoldEndsThePress() throws {
        var isSecureInputOn = false
        let hotKey = DictationHotKey(isSpaceDown: { true }, isSecureInputOn: { isSecureInputOn })
        #expect(try send(.keyDown, .maskAlternate, to: hotKey))
        hotKey.endPressIfKeyUpWasLost()
        #expect(hotKey.isPressed)

        isSecureInputOn = true
        hotKey.endPressIfKeyUpWasLost()
        #expect(!hotKey.isPressed)

        isSecureInputOn = false
        #expect(try !send(.keyDown, [], to: hotKey))
        #expect(try !send(.keyUp, [], to: hotKey))
    }

    // MARK: Session

    @Test func aPressStartsOneSessionThatShowsWhatItDoes() {
        let dictation = Dictation()
        let recognizer = dictation.recognizer
        recognizer.isReadyAtOnce = false
        dictation.press()
        dictation.press()
        #expect(dictation.state == .starting)
        #expect(dictation.overlay == nil)

        recognizer.onReady?()
        dictation.press()
        #expect(recognizer.starts == 1)
        #expect(dictation.state == .listening)
        #expect(dictation.overlay == "Listening…")
        recognizer.onAudioLevel?(0.6)
        #expect(dictation.controller.testingOverlayAudioLevel == 0.6)

        dictation.release()
        recognizer.onAudioLevel?(0.6)
        recognizer.onPartialResult?("late words")
        #expect(dictation.state == .stopping)
        #expect(dictation.overlay == "Processing…")
        #expect(dictation.controller.testingOverlayAudioLevel == 0)

        recognizer.onStop?(.empty)
        #expect(dictation.leftovers == [])
        #expect(dictation.inserted == [])
    }

    @Test(arguments: [true, false])
    func aReleaseBeforeTheStartEndsTheSession(duringPermissionCheck: Bool) {
        let dictation = Dictation()
        dictation.holdsPermissionReplies = duringPermissionCheck
        dictation.recognizer.isReadyAtOnce = false
        dictation.press()
        #expect(dictation.state == .starting)

        dictation.release()
        #expect(dictation.recognizer.cancels == 1)
        #expect(dictation.leftovers == [])

        dictation.permissionReplies.first?(true)
        dictation.recognizer.onReady?()
        #expect(dictation.recognizer.starts == (duringPermissionCheck ? 0 : 1))
        #expect(dictation.recognizer.stops == 0)
        #expect(dictation.leftovers == [])
    }

    enum Ending: CaseIterable { case release, watchdog, error }

    /// After a failure the live text is all there is, so it is inserted.
    @Test(arguments: Ending.allCases)
    func aStopInsertsOnePhraseAndIgnoresALateResult(_ ending: Ending) async {
        let dictation = Dictation()
        dictation.press()
        dictation.recognizer.onPartialResult?("live text")
        #expect(dictation.overlay == "live text")
        if ending == .error { dictation.recognizer.onError?(.taskFailed) } else { dictation.release() }
        #expect(dictation.overlay == "Processing…")

        switch ending {
        case .release: await dictation.finish("final text", fallback: "final text live")
        case .watchdog: dictation.watchdogs.last?()
        case .error: await dictation.finish(nil, fallback: "live text", failed: true)
        }
        let expected = [ending == .release ? "final text" : "live text"]
        #expect(dictation.inserted == expected)
        #expect(dictation.recognizer.cancels == (ending == .watchdog ? 1 : 0))
        #expect(dictation.leftovers == [])

        await dictation.finish("late result")
        #expect(dictation.inserted == expected)
        #expect(dictation.leftovers == [])
    }

    /// The live text can still change, so only a stop that failed inserts it.
    @Test(arguments: [false, true])
    func theLiveTextIsInsertedOnlyWhenTheStopFailed(failed: Bool) async {
        let dictation = Dictation()
        dictation.press()
        dictation.recognizer.onPartialResult?("live text")
        dictation.release()
        await dictation.finish(nil, fallback: "live text", failed: failed)
        #expect(dictation.inserted == (failed ? ["live text"] : []))
        #expect(dictation.leftovers == [])
    }

    @Test func theWatchdogOfAnEarlierStopLeavesTheNextOneAlone() async throws {
        let dictation = Dictation()
        dictation.press()
        dictation.release()
        await dictation.finish("first")
        dictation.press()
        dictation.release()
        try #require(dictation.watchdogs.count == 2)

        dictation.watchdogs[0]()
        #expect(dictation.recognizer.cancels == 0)
        #expect(dictation.state == .stopping)
        dictation.watchdogs[1]()
        #expect(dictation.recognizer.cancels == 1)
        #expect(dictation.leftovers == [])
    }

    @Test(arguments: [true, false])
    func aPressDuringAStopStartsTheNextSessionWhileTheKeysAreHeld(held: Bool) async {
        let dictation = Dictation()
        dictation.press()
        let firstSession = dictation.controller.testingActiveSessionID
        let recognizer = dictation.recognizer
        let (words, level, error) = (recognizer.onPartialResult, recognizer.onAudioLevel, recognizer.onError)
        dictation.release()
        dictation.press()
        if !held { dictation.release() }
        await dictation.finish("first phrase")

        #expect(dictation.inserted == ["first phrase"])
        #expect(recognizer.starts == (held ? 2 : 1))
        guard held else { return #expect(dictation.leftovers == []) }
        #expect(dictation.state == .listening)
        #expect(dictation.controller.testingActiveSessionID != firstSession)
        // The first session can still report, and the second one is not at fault.
        words?("words of the first session")
        level?(0.6)
        error?(.taskFailed)
        #expect(dictation.state == .listening)
        #expect(dictation.overlay == "Listening…")
        #expect(dictation.controller.testingOverlayAudioLevel == 0)
        #expect(dictation.controller.currentLocalServiceIssue == nil)
    }

    @Test func aRestartHidesTheOverlayUntilTheMicrophoneIsReady() async {
        let gate = Gate()
        let dictation = Dictation(translation: FakeTranslationEngine(statusGate: gate).processor())
        dictation.recognizer.isReadyAtOnce = false
        dictation.press()
        dictation.recognizer.onReady?()
        dictation.release()
        dictation.press()
        #expect(dictation.overlay == "Processing…")
        dictation.recognizer.onStop?(.init(finalText: "one", fallbackText: nil))
        #expect(dictation.state == .starting)
        #expect(dictation.overlay == nil)

        dictation.recognizer.onReady?()
        gate.open()
        await dictation.controller.waitForInsertionQueueDrainForTesting()
        #expect(dictation.inserted == ["en>es one"])
        #expect(dictation.state == .listening)
        #expect(dictation.overlay == "Listening…")
    }

    @Test func phrasesArriveInOrderAndWaitOnlyForATranslation() async {
        var isTranslated = true
        let gates = ["one": Gate(), "two": Gate()]
        let dictation = Dictation(translation: FakeTranslationEngine(gates: gates).processor(isOn: { isTranslated }))
        func say(_ text: String) {
            dictation.press()
            dictation.release()
            dictation.recognizer.onStop?(.init(finalText: text, fallbackText: nil))
        }
        say("one")
        say("two")
        isTranslated = false
        say("three")
        #expect(dictation.inserted == [])

        gates["one"]?.open()
        for _ in 0..<500 where dictation.inserted.isEmpty { try? await Task.sleep(for: .milliseconds(10)) }
        #expect(dictation.inserted == ["en>es one"])
        // The queue still holds 2 phrases after the first one is done.
        say("four")
        #expect(dictation.inserted == ["en>es one"])

        gates["two"]?.open()
        await dictation.controller.waitForInsertionQueueDrainForTesting()
        #expect(dictation.inserted == ["en>es one", "en>es two", "three", "four"])
        #expect(dictation.leftovers == [])

        say("five")
        #expect(dictation.inserted.last == "five")
        #expect(dictation.leftovers == [])
    }

    @Test(arguments: [(DictationTranslationAvailability.installed, "en>es last words"), (.supported, "last words")])
    func theOverlayShowsProcessingUntilTheTranslationIsInserted(
        _ status: DictationTranslationAvailability, _ expected: String
    ) async {
        let gate = Gate()
        let dictation = Dictation(translation: FakeTranslationEngine(status: status, statusGate: gate).processor())
        dictation.press()
        dictation.release()
        dictation.recognizer.onStop?(.init(finalText: "last words", fallbackText: nil))
        await Task.yield()
        #expect(dictation.state == .inserting)
        #expect(dictation.overlay == "Processing…")
        #expect(dictation.inserted == [])

        gate.open()
        await dictation.controller.waitForInsertionQueueDrainForTesting()
        #expect(dictation.inserted == [expected])
        #expect(dictation.leftovers == [])
    }

    @Test func turningDictationOffReleasesTheRecognizerIdleAndInMidPhrase() {
        let dictation = Dictation()
        dictation.controller.discardSessionWork()
        #expect(dictation.recognizer.turnOffs == 1)
        dictation.press()
        #expect(dictation.state == .listening)
        dictation.controller.discardSessionWork()
        #expect(dictation.leftovers == [])
        #expect(dictation.recognizer.turnOffs == 2)
    }

    @Test func turningDictationOffDropsAPhraseThatIsStillInTranslation() async throws {
        let gate = Gate()
        let dictation = Dictation(translation: FakeTranslationEngine(statusGate: gate).processor())
        dictation.press()
        dictation.release()
        dictation.recognizer.onStop?(.init(finalText: "first phrase", fallbackText: nil))
        await gate.arrived()
        // A short second press leaves the controller idle while the first phrase is still translated.
        dictation.recognizer.isReadyAtOnce = false
        dictation.press()
        dictation.release()
        #expect(dictation.state == .idle)

        dictation.controller.discardSessionWork()
        gate.open()
        try await Task.sleep(for: .milliseconds(50))
        #expect(dictation.inserted == [], "Dictation is off, so no text may appear at the cursor")
    }

    // MARK: Live text

    @Test func theOverlayShowsLiveTextOnlyWhileItIsTurnedOn() {
        let dictation = Dictation()
        dictation.press()
        dictation.recognizer.onPartialResult?("  first words \n")
        #expect(dictation.overlay == "first words")
        dictation.recognizer.onPartialResult?("  \n\t ")
        #expect(dictation.overlay == "first words")

        DictationPreviewPreferences.liveTranscriptEnabled = false
        #expect(dictation.overlay == "Listening…")
        dictation.recognizer.onPartialResult?("more words")
        #expect(dictation.overlay == "Listening…")

        DictationPreviewPreferences.liveTranscriptEnabled = true
        #expect(dictation.overlay == "more words")
    }

    /// Runs a preview on a clock and a schedule of its own.
    @MainActor private final class Preview {
        var now: CFAbsoluteTime = 100
        var isOn = true
        private(set) var rendered: [String] = []
        private(set) var scheduled: [(delay: TimeInterval, work: DispatchWorkItem)] = []
        private(set) lazy var controller = DictationLivePreviewController(
            minimumInterval: 0.25,
            canRender: { [unowned self] in isOn },
            render: { [unowned self] in rendered.append($0) },
            now: { [unowned self] in now },
            schedule: { [unowned self] in scheduled.append(($0, $1)) }
        )
    }

    @Test func rapidLiveTextIsDrawnOncePerInterval() throws {
        let preview = Preview()
        preview.controller.queue(normalizedText: "first")
        preview.controller.queue(normalizedText: "first")
        preview.now = 100.125
        preview.controller.queue(normalizedText: "second")
        preview.controller.queue(normalizedText: "latest")
        #expect(preview.rendered == ["first"])
        #expect(preview.scheduled.map(\.delay) == [0.125])

        preview.now = 100.25
        try #require(preview.scheduled.first).work.perform()
        #expect(preview.rendered == ["first", "latest"])

        // Words that the recognizer takes back before their turn are never drawn.
        preview.controller.queue(normalizedText: "superseded")
        preview.controller.queue(normalizedText: "latest")
        #expect(preview.scheduled.last?.work.isCancelled == true)
        preview.now = 101
        preview.scheduled.last?.work.perform()
        #expect(preview.rendered == ["first", "latest"])
    }

    @Test func liveTextThatWaitsIsNotDrawnAfterItIsTurnedOffOrTheSessionEnds() throws {
        let preview = Preview()
        preview.controller.queue(normalizedText: "first")
        preview.controller.queue(normalizedText: "turned off")
        preview.isOn = false
        preview.now = 101
        try #require(preview.scheduled.first).work.perform()
        #expect(preview.rendered == ["first"])

        preview.isOn = true
        preview.controller.reset()
        preview.controller.queue(normalizedText: "next session")
        preview.controller.queue(normalizedText: "ended")
        preview.controller.reset()
        let ended = try #require(preview.scheduled.last).work
        #expect(ended.isCancelled)
        ended.perform()
        #expect(preview.rendered == ["first", "next session"])
    }

    // MARK: Permissions

    @Test func aPermissionSnapshotKeepsTheOneBeforeIt() {
        var missing: [DictationController.PrivacyDestination] = []
        let permissions = DictationPermissionController(
            privacyDestinationProvider: { missing }, suppressInteractiveUI: true
        )
        #expect(permissions.refreshSnapshot().previous == nil)
        missing = [.microphone]
        let revoked = permissions.refreshSnapshot()
        #expect(revoked.previous?.missing == [])
        #expect(revoked.current.missing == [.microphone])
        missing = []
        let restored = permissions.refreshSnapshot()
        #expect(restored.previous == revoked.current)
        #expect(restored.current.missing == [])
    }

    /// A revocation ends a session that started with every permission, and only that.
    @Test func aLostPermissionEndsOnlyAnActiveSessionThatHadAllOfThem() {
        let idle = DictationCaptureSessionCoordinator()
        let active = DictationCaptureSessionCoordinator(isListening: true)
        #expect(active.losesPermission(previousMissing: [], currentMissing: [.microphone]))
        #expect(!idle.losesPermission(previousMissing: [], currentMissing: [.microphone]))
        #expect(!active.losesPermission(previousMissing: nil, currentMissing: [.microphone]))
        #expect(!active.losesPermission(previousMissing: [], currentMissing: []))
        #expect(!active.losesPermission(previousMissing: [.microphone], currentMissing: [.microphone]))
        #expect(!active.losesPermission(previousMissing: [.microphone], currentMissing: []))
    }

    /// In the background macOS must not show a request, and a toast in YEN would not be seen.
    @Test(arguments: [true, false])
    func aMissingPermissionIsReportedWhereTheUserIs(isYENActive: Bool) {
        let dictation = Dictation()
        dictation.isYENActive = isYENActive
        dictation.controller.refreshPermissionStateForTesting()

        // Revoked at idle: nothing to end, so the next press says it.
        dictation.missing = [.microphone]
        dictation.controller.refreshPermissionStateForTesting(showRevocationNotice: true)
        #expect(dictation.recognizer.cancels == 0)
        #expect(dictation.toasts.isEmpty && dictation.notices.isEmpty)
        dictation.press()
        dictation.release()
        #expect(dictation.recognizer.starts == 0)
        #expect(dictation.leftovers == [])

        // Revoked while the microphone is open.
        dictation.missing = []
        dictation.press()
        #expect(dictation.state == .listening)
        dictation.missing = [.microphone]
        dictation.controller.permissionMonitorTickForTesting()
        #expect(dictation.leftovers == [])

        #expect(dictation.permissionPrompts == [isYENActive, isYENActive])
        #expect(dictation.toasts == (isYENActive ? [
            "Dictation needs Microphone — see Settings › Dictation",
            "Dictation stopped because Microphone is no longer allowed — see Settings › Dictation",
        ] : []))
        #expect(dictation.notices.map(\.title) == (isYENActive ? [] : [
            "YEN Dictation Requires Permissions", "YEN Dictation Permissions Revoked",
        ]))
    }

    @Test func aPermissionToastNamesEachPermission() {
        #expect(DictationRecoveryToastPolicy.missingPermissionsMessage(names: ["Microphone", "Accessibility"])
            == "Dictation needs Microphone, Accessibility — see Settings › Dictation")
        #expect(DictationRecoveryToastPolicy.missingPermissionsMessage(names: [])
            == "Dictation needs permissions — see Settings › Dictation")
        #expect(DictationRecoveryToastPolicy.revokedPermissionsMessage(names: ["Microphone", "Speech Recognition"])
            == "Dictation stopped because Microphone, Speech Recognition are no longer allowed — see Settings › Dictation")
    }

    @Test(arguments: [DictationController.SessionState.starting, .listening, .stopping])
    func aRevokedPermissionEndsTheSession(at stage: DictationController.SessionState) async {
        let dictation = Dictation()
        dictation.holdsPermissionReplies = stage == .starting
        dictation.press()
        if stage == .stopping { dictation.release() }
        dictation.controller.permissionMonitorTickForTesting()
        #expect(dictation.state == stage)

        dictation.missing = [.microphone]
        dictation.controller.permissionMonitorTickForTesting()
        #expect(dictation.recognizer.cancels == 1)
        #expect(dictation.leftovers == [])
        await dictation.finish("words after the revocation")
        #expect(dictation.inserted == [])
    }

    @Test func aRevokedPermissionLetsTheLastPhraseArrive() async {
        let gate = Gate()
        let dictation = Dictation(translation: FakeTranslationEngine(statusGate: gate).processor())
        dictation.press()
        dictation.release()
        dictation.recognizer.onStop?(.init(finalText: "last words", fallbackText: nil))
        dictation.missing = [.microphone]
        dictation.controller.refreshPermissionStateForTesting()
        gate.open()
        await dictation.controller.waitForInsertionQueueDrainForTesting()
        #expect(dictation.recognizer.cancels == 0)
        #expect(dictation.inserted == ["en>es last words"])
        #expect(dictation.leftovers == [])
    }

    @Test(arguments: [false, true])
    func aLatePermissionReplyLeavesTheNewerSessionAlone(authorized: Bool) throws {
        let dictation = Dictation()
        dictation.holdsPermissionReplies = true
        dictation.press()
        dictation.release()
        dictation.press()
        let session = dictation.controller.testingActiveSessionID
        try #require(dictation.permissionReplies.count == 2)

        dictation.permissionReplies[0](authorized)
        #expect(dictation.controller.testingActiveSessionID == session)
        #expect(dictation.state == .starting)
        #expect(dictation.recognizer.starts == 0)

        dictation.permissionReplies[1](true)
        #expect(dictation.controller.testingActiveSessionID == session)
        #expect(dictation.state == .listening)
        #expect(dictation.recognizer.starts == 1)
    }

    @Test(arguments: [false, true])
    func aDeniedPermissionOpensNoMicrophone(revokedDuringTheCheck: Bool) {
        let dictation = Dictation()
        dictation.holdsPermissionReplies = true
        dictation.press()
        if revokedDuringTheCheck { dictation.missing = [.microphone] }
        dictation.permissionReplies.first?(revokedDuringTheCheck)
        #expect(dictation.recognizer.starts == 0)
        #expect(dictation.leftovers == [])
    }

    @Test func permissionsAreReadOnlyDuringASession() {
        let dictation = Dictation()
        dictation.controller._testResetLocalServiceIssueState()
        let permissionReads = dictation.permissionReads
        let issueReads = dictation.recognizer.issueReads
        #expect(!dictation.controller.testingMonitorsPermissions)
        dictation.controller.permissionMonitorTickForTesting()
        #expect(dictation.permissionReads == permissionReads)
        #expect(dictation.recognizer.issueReads == issueReads)

        dictation.press()
        #expect(dictation.controller.testingMonitorsPermissions)
        dictation.controller.discardSessionWork()
        #expect(!dictation.controller.testingMonitorsPermissions)
    }

    @Test(arguments: [
        (AVAuthorizationStatus.authorized, SFSpeechRecognizerAuthorizationStatus.authorized, "Allowed", nil),
        (.notDetermined, .notDetermined, "Not Set", "Grant"),
        (.denied, .denied, "Not Allowed", "Open Settings"),
        (.restricted, .restricted, "Not Allowed", "Open Settings"),
    ] as [(AVAuthorizationStatus, SFSpeechRecognizerAuthorizationStatus, String, String?)])
    func aPermissionRowOffersWhatMacOSAllows(
        _ microphone: AVAuthorizationStatus, _ speech: SFSpeechRecognizerAuthorizationStatus,
        _ label: String, _ button: String?
    ) {
        let rows = DictationPermissionMenuPolicy.permissionRows(
            accessibilityTrusted: true, microphoneStatus: microphone, speechStatus: speech
        )
        #expect(rows.map(\.name) == ["Accessibility", "Microphone", "Speech Recognition"])
        #expect(rows.map(\.statusLabel) == ["Allowed", label, label])
        #expect(rows.map(\.actionTitle) == [nil, button, button])
        #expect(rows[1].action == (button == "Grant" ? .request : button.map { _ in .openSystemSettings }))
        #expect(rows[1].actionAccessibilityLabel
            == (button == "Grant" ? "Grant Microphone" : button.map { _ in "Open Microphone Settings" }))
    }

    /// macOS has no request that YEN can show for Accessibility.
    @Test func theAccessibilityRowAlwaysOpensSystemSettings() {
        for status in [DictationPermissionStatus.denied, .notAsked] {
            #expect(DictationPermissionMenuPolicy.row(for: .accessibility, status: status).action == .openSystemSettings)
        }
        let row = DictationPermissionMenuPolicy.permissionRows(
            accessibilityTrusted: false, microphoneStatus: .notDetermined, speechStatus: .authorized
        )[0]
        #expect(row.statusLabel == "Not Allowed")
        #expect(row.actionAccessibilityLabel == "Open Accessibility Settings")
    }

    @Test func aPermissionThatMacOSCanStillAskForIsRequested() {
        typealias Plan = DictationController.PermissionSettingsActionPlan
        for (permission, speech, microphone, plan) in [
            (.accessibility, .notDetermined, .notDetermined, .promptAccessibilityThenOpenPrivacySettings),
            (.speechRecognition, .notDetermined, .authorized, .requestSpeechRecognitionAuthorization),
            (.speechRecognition, .restricted, .notDetermined, .openPrivacySettings),
            (.microphone, .authorized, .notDetermined, .requestMicrophoneAccess),
            (.microphone, .notDetermined, .denied, .openPrivacySettings),
        ] as [(DictationController.PrivacyDestination, SFSpeechRecognizerAuthorizationStatus, AVAuthorizationStatus, Plan)] {
            #expect(DictationPermissionMenuPolicy.permissionSettingsActionPlan(
                for: permission, speechStatus: speech, microphoneStatus: microphone
            ) == plan, "\(permission)")
        }
        #expect(!DictationPermissionMenuPolicy.shouldOpenPrivacySettingsAfterSpeechAuthorization(.authorized))
        #expect(DictationPermissionMenuPolicy.shouldOpenPrivacySettingsAfterSpeechAuthorization(.denied))
        #expect(!DictationPermissionMenuPolicy.shouldOpenPrivacySettingsAfterMicrophoneAuthorization(true))
        #expect(DictationPermissionMenuPolicy.shouldOpenPrivacySettingsAfterMicrophoneAuthorization(false))
    }

    @Test func settingsReadsAndShowsPermissionsOnlyOnTheDictationPane() {
        for pane in SettingsPane.allCases {
            let isDictation = pane == .dictation
            #expect(SettingsController.readsDictationPermissions(
                windowVisible: true, selectedPane: pane, dictationEnabled: true) == isDictation)
            #expect(!SettingsController.readsDictationPermissions(
                windowVisible: true, selectedPane: pane, dictationEnabled: false))
            #expect(!SettingsController.readsDictationPermissions(
                windowVisible: false, selectedPane: pane, dictationEnabled: true))
            // Turning Dictation on opens the pane unless it is on screen.
            #expect(SettingsController.needsDictationPaneShown(windowVisible: true, selectedPane: pane) != isDictation)
            #expect(SettingsController.needsDictationPaneShown(windowVisible: false, selectedPane: pane))
        }
    }

    @Test func dictationIsOffUntilTheStoredChoiceIsTrue() throws {
        let suiteName = "com.yenchat.yen.tests.dictation-enablement"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        defer { defaults.removePersistentDomain(forName: suiteName) }

        #expect(!DictationEnablement.isOn(in: defaults))
        // A launch argument arrives as a string.
        for (stored, isOn) in [(false, false), (true, true), ("NO", false), ("YES", true)] as [(Any, Bool)] {
            defaults.set(stored, forKey: "com.yenchat.yen.dictationEnabled")
            #expect(DictationEnablement.isOn(in: defaults) == isOn, "\(stored)")
        }
    }

    // MARK: Speech service

    @Test func eachSpeechServiceIssueSaysWhatIsWrongAndWhatToDo() throws {
        for (error, detail, button, action, toast, body) in [
            (.recognizerIsUnavailable, "Dictation is not available on this Mac for your language",
             "Open Language & Region Settings", .openLanguageSettings,
             "Dictation is not available on this Mac for your language",
             "Dictation is not available on this Mac for your language. Choose a supported language in System Settings > General > Language & Region."),
            (.noAudioInput, "no audio input device detected", "Open Sound Input Settings", .openSoundInputSettings,
             "Dictation found no audio input device",
             "No audio input device detected. Select a microphone in System Settings > Sound > Input, then try Option + Space again."),
            (.microphoneFailed, "the microphone did not start", "Open Sound Input Settings", .openSoundInputSettings,
             "Dictation could not start the microphone",
             "The microphone did not start. Try Option + Space again, or choose another microphone in Settings > Dictation."),
            (.foregroundActivationRequired, "bring YEN to the foreground to finish installing local speech",
             "Bring YEN to Front", .activateYEN,
             "Dictation needs YEN in front to finish installing local speech",
             "Bring YEN to the foreground so macOS can finish installing the local speech model, then try Option + Space again."),
            (.taskFailed, "local speech service failed", "Open Speech Recognition Settings", .openSpeechRecognitionSettings,
             "Dictation's local speech service failed", "Local speech service failed. Try Option + Space again."),
        ] as [(DictationRecognizerError, String, String, DictationController.MenuState.PrimaryAction, String, String)] {
            let issue = try #require(DictationController.mapRecognizerErrorToLocalServiceIssue(error))
            #expect(DictationPermissionMenuPolicy.menuState(missing: [], localServiceIssue: issue, launchNeedsApproval: false) == .init(
                summaryTitle: "Speech-to-Text is blocked", detailTitle: "Blocked: \(detail)",
                openPrimaryTitle: button, openPrimaryEnabled: true, openPrimaryAction: action,
                recheckTitle: "Re-check Local Speech Service", recheckEnabled: true,
                toolTip: "YEN — Dictation blocked (Blocked: \(detail))"
            ))
            #expect(DictationRecoveryToastPolicy.localServiceMessage(for: issue) == "\(toast) — see Settings › Dictation")
            let shown = DictationPermissionMenuPolicy.localServiceRecoveryBody(for: issue)
            #expect(shown == body)
            // Settings and the notification show it while the menu bar item is hidden.
            for command in [issue.openActionTitle, "Re-check Local Speech Service", "Re-check Permissions"] {
                #expect(!shown.contains(command), "\(command) is only in the menu bar item")
            }
        }
        // The next press takes the new microphone, so nothing is broken.
        #expect(DictationController.mapRecognizerErrorToLocalServiceIssue(.audioDeviceChanged) == nil)
    }

    @Test func theMenuBarItemNamesTheMissingPermissionsAndTheLoginItem() {
        typealias Menu = DictationController.MenuState
        func menu(
            _ missing: [DictationController.PrivacyDestination], _ issue: DictationController.LocalServiceIssue?,
            needsApproval: Bool
        ) -> Menu {
            DictationPermissionMenuPolicy.menuState(missing: missing, localServiceIssue: issue, launchNeedsApproval: needsApproval)
        }
        func working(_ summary: String, _ toolTip: String) -> Menu {
            Menu(
                summaryTitle: summary, detailTitle: "Hold Option + Space to dictate (fixed)",
                openPrimaryTitle: "Open Missing Permission Settings (all granted)", openPrimaryEnabled: false,
                openPrimaryAction: .none, recheckTitle: "Re-check Permissions", recheckEnabled: true, toolTip: toolTip
            )
        }
        #expect(menu([], nil, needsApproval: false)
            == working("Speech-to-Text is enabled", "YEN — Option + Space to dictate"))
        #expect(menu([], nil, needsApproval: true)
            == working("Open YEN at Login is pending approval", "YEN — Open YEN at Login pending approval in System Settings"))
        // A missing permission hides the service issue, which it can cause.
        #expect(menu([.accessibility, .microphone], .runtimeFailure, needsApproval: true) == Menu(
            summaryTitle: "Speech-to-Text is blocked", detailTitle: "Blocked: enable Accessibility, Microphone",
            openPrimaryTitle: "Open Accessibility Settings", openPrimaryEnabled: true,
            openPrimaryAction: .openMissingPermission, recheckTitle: "Re-check Permissions", recheckEnabled: true,
            toolTip: "YEN — Dictation blocked (Accessibility, Microphone; Open YEN at Login pending approval)"
        ))
    }

    /// The next press must be free to try again after these 2, which no check can see beforehand.
    @Test(arguments: [DictationController.LocalServiceIssue.microphoneFailed, .runtimeFailure])
    func aFailureOfOneSessionDoesNotBlockTheNext(issue: DictationController.LocalServiceIssue) {
        #expect(DictationController.resolvedLocalServiceIssue(persistedIssue: issue, startupIssue: nil) == nil)
        #expect(DictationController.resolvedLocalServiceIssue(persistedIssue: issue, startupIssue: .noAudioInput)
            == .noAudioInput)
    }

    @Test func aMicrophoneThatDoesNotStartIsNotASpeechServiceFailure() {
        let error = DictationMicrophone.StartError(underlying: NSError(domain: "com.apple.coreaudio.avfaudio", code: -10868))
        #expect(SpeechAnalyzerRecognizer.recognizerError(for: error) == .microphoneFailed)
    }

    /// Each press checks again, also within the 8 seconds in which the menu does not.
    @Test(arguments: [
        (DictationRecognizerError.recognizerIsUnavailable,
         "Dictation is not available on this Mac for your language — see Settings › Dictation"),
        (.noAudioInput, "Dictation found no audio input device — see Settings › Dictation"),
    ])
    func anIssueBlocksAPressUntilItIsGone(_ issue: DictationRecognizerError, _ toast: String) {
        let dictation = Dictation()
        dictation.controller.refreshPermissionStateForTesting()
        dictation.recognizer.issue = issue
        dictation.press()
        dictation.release()
        #expect(dictation.recognizer.starts == 0)
        #expect(dictation.leftovers == [])
        #expect(dictation.toasts == [toast])
        #expect(dictation.notices.isEmpty)

        dictation.recognizer.issue = nil
        dictation.press()
        #expect(dictation.recognizer.starts == 1)
        #expect(dictation.state == .listening)
        #expect(dictation.controller.currentLocalServiceIssue == nil)
        #expect(dictation.toasts == [toast])
    }

    /// No on-device model serves the language: the session stops through the
    /// same recognizer, and no other recognizer takes over.
    @Test func aModelThatFailsInAPhraseEndsItAndBlocksTheNextPress() async {
        let dictation = Dictation()
        dictation.press()
        dictation.recognizer.onPartialResult?("live text")
        dictation.recognizer.issue = .recognizerIsUnavailable
        dictation.recognizer.onError?(.recognizerIsUnavailable)
        #expect(dictation.recognizer.stops == 1)
        #expect(dictation.controller.currentLocalServiceIssue == .recognizerUnavailable)
        await dictation.finish(nil)
        #expect(dictation.inserted == ["live text"])
        #expect(dictation.leftovers == [])

        dictation.press()
        #expect(dictation.recognizer.starts == 1)
        #expect(dictation.leftovers == [])
    }

    @Test func aModelThatIsRemovedDuringAPhraseLetsItFinish() async {
        let dictation = Dictation()
        dictation.press()
        dictation.recognizer.issue = .recognizerIsUnavailable
        dictation.controller._testResetLocalServiceIssueState()
        dictation.controller.refreshPermissionStateForTesting()
        #expect(dictation.recognizer.cancels == 0)
        #expect(dictation.state == .listening)

        dictation.release()
        await dictation.finish("final text")
        #expect(dictation.inserted == ["final text"])
        dictation.press()
        #expect(dictation.recognizer.starts == 1)
        #expect(dictation.leftovers == [])
    }

    @Test func aFailureBeforeTheMicrophoneIsReadyPostsANotificationInTheBackground() {
        let dictation = Dictation()
        dictation.isYENActive = false
        dictation.recognizer.isReadyAtOnce = false
        dictation.press()
        dictation.recognizer.onError?(.taskFailed)
        #expect(dictation.recognizer.cancels == 1)
        #expect(dictation.leftovers == [])
        #expect(dictation.notices.map(\.title) == ["YEN Dictation Needs Attention"])
        #expect(dictation.notices.map(\.body) == ["Local speech service failed. Try Option + Space again."])
    }

    /// Chosen as the menu chooses it, through the item's own target and action.
    @Test func theRecheckCommandUnblocksDictationAtOnce() throws {
        let dictation = Dictation()
        dictation.recognizer.issue = .noAudioInput
        // The blocked press keeps the issue until something checks again.
        dictation.press()
        dictation.release()
        let item = dictation.controller.testingRecheckItem
        #expect(item.title == "Re-check Local Speech Service")

        // Opening the menu inside the 8 s throttle does not see the new microphone.
        dictation.recognizer.issue = nil
        dictation.controller.refreshPermissionStateForTesting()
        #expect(dictation.controller.currentLocalServiceIssue == .noAudioInput)

        let action = try #require(item.action)
        #expect(NSApplication.shared.sendAction(action, to: item.target, from: item))
        #expect(dictation.controller.currentLocalServiceIssue == nil)
        #expect(item.title == "Re-check Permissions")
        #expect(dictation.recognizer.starts == 0)
    }

    // MARK: Transcript

    @Test func aStopChoosesTheTextToInsert() {
        typealias Row = (final: String?, fallback: String?, failed: Bool, live: String?, DictationController.StopCause, String?)
        for (final, fallback, failed, live, cause, expected) in [
            ("final text", "live text", false, "live text", .hotkeyRelease, "final final text"),
            ("final text", "live text", true, "live text", .watchdog, "final final text"),
            (nil, "live text", false, "live text", .hotkeyRelease, nil),
            (nil, "live text", true, nil, .hotkeyRelease, "fallback live text"),
            (nil, "live text", false, "older", .recognizerError, "fallback live text"),
            (nil, nil, false, "live text", .watchdog, "fallback live text"),
            (nil, "live text", false, nil, .forcedReset, "fallback live text"),
            ("   ", "   ", false, "   ", .recognizerError, nil),
        ] as [Row] {
            let decision = DictationController.transcriptForInsertion(
                stopResult: .init(finalText: final, fallbackText: fallback, stopMarkedAsFailure: failed),
                fallbackTranscript: live, stopCause: cause
            )
            #expect(decision.map { "\($0.source.rawValue) \($0.text)" } == expected, "\(cause) \(failed)")
        }
    }

    /// `scripts/native/02-dictation-live-matrix.sh` reads these from the session log.
    @Test func theSessionLogNamesHowAStopEnded() {
        #expect(DictationController.stopCompletionEventName(hasInsertionDecision: true) == "stop_completion_ready_for_insert")
        #expect(DictationController.stopCompletionEventName(hasInsertionDecision: false) == "stop_completion_without_insert")
        for outcome in [DictationController.InsertionOutcome.directSurfacePaste, .responderChainPaste, .remoteCommandVPaste] {
            #expect(DictationController.insertSessionEventName(for: outcome) == "insert_completed")
        }
        #expect(DictationController.insertSessionEventName(for: .manualRecoveryRequired) == "insert_manual_recovery_required")
        #expect(DictationController.keyUpToInsertLatencyMilliseconds(
            stopCause: .hotkeyRelease, stopRequestedAt: 100, insertedAt: 100.125) == 125)
        #expect(DictationController.keyUpToInsertLatencyMilliseconds(
            stopCause: .watchdog, stopRequestedAt: 100, insertedAt: 100.125) == nil)
    }

    /// Dictation refuses to start in a locale that this check rejects. macOS serves a
    /// language in every region, so English in Germany is not a missing language.
    @Test(
        .enabled("This Mac recognizes no speech") { await !DictationTranscriber.supportedLocales.isEmpty },
        arguments: ["en_US", "en_DE", "en_KR", "de_US", "ja_US", "fr_US"]
    )
    func aLanguageThatMacOSServesIsAvailableInEveryRegion(identifier: String) async {
        let recognizer = SpeechAnalyzerRecognizer(currentLocale: { Locale(identifier: identifier) })
        await recognizer.localeCheck?.value
        #expect(recognizer.isCurrentLocaleSupported() == true)
    }

    @Test func aLanguageWithoutAModelIsNotAvailable() async {
        let recognizer = SpeechAnalyzerRecognizer(currentLocale: { Locale(identifier: "vo_001") })
        await recognizer.localeCheck?.value
        #expect(recognizer.isCurrentLocaleSupported() == false)
    }

    /// Starts 2 sessions, the second while `first` still runs, and returns every error.
    private func errorsOfARestart(
        _ first: @escaping @MainActor (SpeechAnalyzerRecognizer) async throws -> Void
    ) async -> (recognizer: SpeechAnalyzerRecognizer, errors: [DictationRecognizerError]) {
        var starts = 0
        let recognizer = SpeechAnalyzerRecognizer(startPipeline: { recognizer in
            starts += 1
            if starts == 1 { try await first(recognizer) }
        })
        var errors: [DictationRecognizerError] = []
        for _ in 1...2 {
            recognizer.startListening(onReady: nil, onAudioLevel: { _ in }, onPartialResult: { _ in }) { errors.append($0) }
            for _ in 0..<20 { await Task.yield() }
        }
        #expect(starts == 2)
        return (recognizer, errors)
    }

    /// A headset can hold a start for 3 seconds. The user releases the keys and presses
    /// them again; the first start then fails, and the second session is not at fault.
    @Test func aCancelledStartReportsNothingToTheNextSession() async {
        let headset = AsyncStream<Void>.makeStream()
        let restart = await errorsOfARestart { _ in
            for await _ in headset.stream {}
            throw DictationMicrophone.StartError(underlying: CocoaError(.featureUnsupported))
        }
        #expect(restart.errors.isEmpty)
    }

    /// The results of a cancelled session end after the next session started. That end
    /// must not mark the new session as finished, or its last words are never finalized.
    @Test func theResultsOfACancelledSessionDoNotEndTheNextOne() async {
        let results = AsyncThrowingStream<DictationTranscriber.Result, any Error>.makeStream()
        let restart = await errorsOfARestart { await $0.consumeResults(results.stream) }
        #expect(!restart.recognizer.resultsTaskCompleted)
        #expect(restart.errors.isEmpty)
    }

    /// A microphone or a model starts none of these in a test, so the rules are read alone.
    @Test func theRecognizerFinalizesOnlyAnOpenMicrophoneAndHidesTheErrorsOfAStop() {
        #expect(SpeechAnalyzerRecognizer.stopListeningPath(hasActiveAudioPipeline: false, resultsTaskCompleted: false)
            == .startupDidNotReachActivePipeline)
        #expect(SpeechAnalyzerRecognizer.stopListeningPath(hasActiveAudioPipeline: true, resultsTaskCompleted: true)
            == .completedResultsReadyForImmediateDelivery)
        #expect(SpeechAnalyzerRecognizer.stopListeningPath(hasActiveAudioPipeline: true, resultsTaskCompleted: false)
            == .finalizePendingAudio)
        #expect(SpeechAnalyzerRecognizer.shouldReportError(isTaskCancelled: false, isStopping: false))
        #expect(!SpeechAnalyzerRecognizer.shouldReportError(isTaskCancelled: true, isStopping: false))
        #expect(!SpeechAnalyzerRecognizer.shouldReportError(isTaskCancelled: false, isStopping: true))
    }

    @Test(arguments: [
        ("final text", "live tail", "final text", "final text live tail"),
        ("final text", "", "final text", nil),
        ("", "live tail", nil, "live tail"),
    ] as [(String, String, String?, String?)])
    func wordsThatCanStillChangeAreNoFinalText(
        _ finalized: String, _ volatile: String, _ final: String?, _ fallback: String?
    ) {
        let result = SpeechAnalyzerRecognizer.makeStopResult(finalizedText: finalized, volatileText: volatile)
        #expect(result == DictationRecognizerStopResult(finalText: final, fallbackText: fallback))
    }

    @Test(arguments: [
        ("hello", "world", "hello world"), ("hello", "!", "hello!"), ("hello,", "world", "hello, world"),
        ("it", "'s", "it's"), ("你好", "世界", "你好世界"), ("テスト", "です", "テストです"),
    ])
    func phrasesJoinWithASpaceOnlyWhereTheLanguageHasOne(_ first: String, _ second: String, _ joined: String) {
        #expect(SpeechAnalyzerRecognizer.mergeTranscriptFragments(first, second) == joined)
    }

    // MARK: Insertion

    @Test func aClipboardWithSeveralTypesComesBackWhole() throws {
        let rich = NSPasteboard.PasteboardType("com.yen.dictation.rich")
        let list = NSPasteboard.PasteboardType("com.yen.dictation.plist")
        let item = NSPasteboardItem()
        item.setString("hello", forType: .string)
        item.setData(Data([0xDE, 0xAD, 0xBE, 0xEF]), forType: rich)
        item.setPropertyList(["language": "en", "count": 2], forType: list)
        let pasteboard = NSPasteboard.withUniqueName()
        defer { pasteboard.releaseGlobally() }
        #expect(pasteboard.writeObjects([item]))

        let snapshot = PasteboardSnapshot.capture(from: pasteboard)
        pasteboard.clearContents()
        pasteboard.setString("dictated", forType: .string)
        snapshot.restore(to: pasteboard)

        let items = try #require(pasteboard.pasteboardItems)
        #expect(items.count == 1)
        #expect(items.first?.string(forType: .string) == "hello")
        #expect(items.first?.data(forType: rich) == Data([0xDE, 0xAD, 0xBE, 0xEF]))
        #expect(items.first?.propertyList(forType: list) as? NSDictionary == ["language": "en", "count": 2])
    }

    @Test(arguments: [(copy: nil, expected: "previous"), (copy: "user copied later", expected: "user copied later")])
    func aRestoreRunsOnceUnlessTheUserCopies(copy: String?, expected: String) {
        let pasteboard = NSPasteboard.withUniqueName()
        defer { pasteboard.releaseGlobally() }
        pasteboard.setString("previous", forType: .string)
        var scheduled: [(TimeInterval, ClipboardRestoreScheduler.Action)] = []
        let scheduler = ClipboardRestoreScheduler(schedule: { scheduled.append(($0, $1)) })
        let userClipboard = scheduler.userClipboard(on: pasteboard)
        pasteboard.clearContents()
        pasteboard.setString("dictated", forType: .string)
        scheduler.scheduleRestore(of: userClipboard, to: pasteboard, changeCount: pasteboard.changeCount)
        if let copy {
            pasteboard.clearContents()
            pasteboard.setString(copy, forType: .string)
        }

        #expect(scheduled.map(\.0) == [0.3])
        scheduled.removeFirst().1()
        #expect(scheduled.isEmpty)
        #expect(pasteboard.string(forType: .string) == expected)
    }

    @Test func aTranscriptGoesOnlyIntoTheWindowAndFieldOfThePress() throws {
        let focus = Focus()
        let target = try #require(focus.insertion.captureInsertionTarget())
        let window = focus.window
        #expect(focus.insertion.isCapturedInsertionTargetValid(target))

        focus.window = Focus().window
        #expect(!focus.insertion.isCapturedInsertionTargetValid(target))
        focus.window = window
        #expect(window.makeFirstResponder(nil))
        #expect(!focus.insertion.isCapturedInsertionTargetValid(target))
        #expect(window.makeFirstResponder(focus.editor))
        #expect(focus.insertion.isCapturedInsertionTargetValid(target))
        focus.isYENActive = false
        #expect(!focus.insertion.isCapturedInsertionTargetValid(target))
    }

    /// Not every app tells which field has the focus; the app alone must then match.
    @Test(arguments: [false, true])
    func aTranscriptGoesOnlyIntoTheAppAndFieldOfThePress(isFieldKnown: Bool) throws {
        let element = isFieldKnown ? AXUIElementCreateApplication(42) : nil
        let focus = Focus()
        focus.isYENActive = false
        focus.frontmostPID = 42
        focus.element = element
        let target = try #require(focus.insertion.captureInsertionTarget())
        #expect(focus.insertion.isCapturedInsertionTargetValid(target))

        focus.frontmostPID = 7
        #expect(!focus.insertion.isCapturedInsertionTargetValid(target))
        focus.frontmostPID = 42
        focus.isYENActive = true
        #expect(!focus.insertion.isCapturedInsertionTargetValid(target))
        focus.isYENActive = false
        #expect(focus.insertion.isCapturedInsertionTargetValid(target))

        for other in [AXUIElementCreateApplication(99), nil] {
            focus.element = other
            #expect(focus.insertion.isCapturedInsertionTargetValid(target) == !isFieldKnown)
        }
    }

    @Test func theAppInFrontAtTheReleaseGetsTheTranscript() {
        let dictation = Dictation()
        dictation.isYENActive = false
        dictation.frontmostPID = 7
        dictation.press()
        dictation.frontmostPID = 42
        dictation.release()
        dictation.frontmostPID = 99
        #expect(dictation.controller.testingPendingInsertionTargetDescriptor
            == .syntheticCommandV(frontmostProcessIdentifier: 42))
    }

    /// The last check before the key events, which a test never posts.
    @Test(arguments: [(42, false, true), (99, false, false), (nil, false, false), (42, true, false)] as [(pid_t?, Bool, Bool)])
    func commandVIsPostedOnlyToTheAppOfThePress(_ frontmost: pid_t?, _ isYENActive: Bool, _ posts: Bool) {
        #expect(DictationPasteExecutor.shouldPostSyntheticCommandV(
            capturedFrontmostProcessIdentifier: 42, currentFrontmostProcessIdentifier: frontmost, isYENActive: isYENActive
        ) == posts)
    }

    /// Phrases that waited for a translation are inserted together. The clipboard then
    /// holds the first transcript, which is not what the user copied.
    @Test func phrasesInsertedTogetherGiveTheUsersClipboardBack() throws {
        let focus = Focus()
        let target = try #require(focus.insertion.captureInsertionTarget())
        for phrase in ["first ", "second ", "third"] {
            #expect(focus.insert(phrase, at: target) == .responderChainPaste)
        }
        #expect(focus.editor.string == "first second third")
        focus.restores.forEach { $0() }
        #expect(focus.clipboard == "user copy")
        #expect(focus.failures == 0)
    }

    @Test func aCopyMadeDuringThePasteIsKept() throws {
        let focus = Focus()
        focus.duringPaste = {
            $0.clearContents()
            $0.setString("new copy", forType: .string)
        }
        let target = try #require(focus.insertion.captureInsertionTarget())
        #expect(focus.insert("transcript", at: target) == .responderChainPaste)
        focus.restores.forEach { $0() }
        #expect(focus.clipboard == "new copy")
    }

    /// Nobody can prove that the text arrived, so the transcript stays for a manual paste.
    @Test func aTranscriptWithoutItsTargetStaysOnTheClipboard() throws {
        let focus = Focus()
        let field = try #require(focus.insertion.captureInsertionTarget())
        #expect(focus.window.makeFirstResponder(nil))
        focus.isYENActive = false
        focus.frontmostPID = 42
        let app = try #require(focus.insertion.captureInsertionTarget())
        #expect(!focus.insertion.restoresClipboard(after: app))
        focus.frontmostPID = 99

        for (target, text) in [(field, "for the field"), (app, "for the app"), (nil, "for nobody")] {
            focus.isYENActive = text == "for the field"
            #expect(focus.insert(text, at: target) == .manualRecoveryRequired)
            #expect(focus.clipboard == text)
        }
        #expect(focus.failures == 3)
        #expect(focus.snapshots == 0)
        #expect(focus.restores.isEmpty)
    }

    @Test func secureInputKeepsTheTranscriptOffTheClipboard() async {
        let dictation = Dictation(secureInput: true)
        dictation.pasteboard.setString("user copy", forType: .string)
        dictation.isYENActive = false
        dictation.frontmostPID = 42
        dictation.press()
        dictation.release()
        await dictation.finish("private words")

        #expect(dictation.pasteboard.string(forType: .string) == "user copy")
        #expect(dictation.notices.map(\.title) == ["YEN Dictation Blocked by Secure Input"])
        #expect(dictation.notices.first?.body.contains("did not write the transcript") == true)
    }

    // MARK: Translation

    @Test(arguments: [("fr-FR", "fr-FR"), (nil, "en-US"), ("   ", "en-US")] as [(String?, String)])
    func theSourceLanguageIsTheOneOfTheSession(_ session: String?, _ source: String) {
        #expect(DictationController.translationSourceLocaleIdentifier(
            recognizerLocaleIdentifier: session, fallbackLocaleIdentifier: "en-US") == source)
    }

    /// Whatever stops a translation, the user's own words are inserted.
    @Test func aTranslationThatFailsGivesTheOriginalText() async {
        typealias Reason = DictationTranslationResult.FallbackReason
        struct Failure: Error {}
        let quick: UInt64 = 20_000_000
        for (name, processor, reason) in [
            ("off", FakeTranslationEngine().processor(isOn: { false }), .disabled),
            ("same language", FakeTranslationEngine().processor(target: "en"), .sameLanguage),
            ("not installed", FakeTranslationEngine(status: .supported).processor(), .assetsNotReady),
            ("unsupported", FakeTranslationEngine(status: .unsupported).processor(), .unsupportedPair),
            ("error", FakeTranslationEngine(output: { _ in throw Failure() }).processor(), .failed),
            ("empty", FakeTranslationEngine(output: { _ in " \n" }).processor(), .failed),
            ("slow translation", FakeTranslationEngine(gates: ["hello world": Gate()]).processor(timeout: quick), .timedOut),
            ("slow check", FakeTranslationEngine(statusGate: Gate()).processor(timeout: quick), .timedOut),
        ] as [(String, DictationTranslationPostProcessor, Reason)] {
            let result = await processor.process(finalText: "hello world", sourceLocaleIdentifier: "en-US")
            #expect(result == .original("hello world", reason), "\(name)")
        }

        let working = FakeTranslationEngine().processor(target: "fr", timeout: 2_500_000_000)
        let translated = await working.process(finalText: " hello world ", sourceLocaleIdentifier: "en-US")
        #expect(translated == .init(text: "en>fr hello world", translated: true, fallbackReason: nil))
        let nothing = await working.process(finalText: "   ", sourceLocaleIdentifier: "en-US")
        #expect(nothing == .original("   ", nil))
    }

    @Test func aMissingTranslationIsRequestedOnlyFromTheForeground() async {
        typealias Outcome = DictationTranslationAssetPreparationOutcome
        for (status, target, isActive, outcome) in [
            (.supported, "es", true, nil), (.supported, "fr", false, .inactiveApp),
            (.installed, "en-GB", true, .sameLanguage), (.installed, "es", true, .alreadyInstalled),
            (.unsupported, "fr", true, .unsupportedPair),
        ] as [(DictationTranslationAvailability, String, Bool, Outcome?)] {
            let plan = await DictationTranslationAssetPreparer(engine: FakeTranslationEngine(status: status)).preparationPlan(
                sourceLocaleIdentifier: "en-US", targetLanguageIdentifier: target, isAppActive: { isActive }
            )
            switch plan {
            case .terminal(let found):
                #expect(found == outcome)
            case .request(let request):
                #expect(outcome == nil)
                #expect(request.sourceLocaleIdentifier == "en")
                #expect(request.targetLanguageIdentifier == target)
            }
        }
    }

    // MARK: Overlay

    @Test func liveTextIsAnnouncedOnlyWhenItChangedAndNotTooOften() {
        #expect(!DictationOverlay.shouldAnnounceTranscript(text: "", previousText: nil, elapsed: 10))
        #expect(!DictationOverlay.shouldAnnounceTranscript(text: "hi", previousText: nil, elapsed: 10))
        #expect(!DictationOverlay.shouldAnnounceTranscript(text: "hello", previousText: nil, elapsed: 1.9))
        #expect(!DictationOverlay.shouldAnnounceTranscript(text: "hello", previousText: "hello", elapsed: 3))
        #expect(DictationOverlay.shouldAnnounceTranscript(text: "hello world", previousText: "hello", elapsed: 2))
    }

    @Test func showingOverlayStartsFreshTranscriptAnnouncementSession() {
        let overlay = DictationOverlay()
        var announcements: [String] = []
        overlay.testAnnouncementHandler = { announcements.append($0) }
        overlay.show()
        overlay.update(text: "hello world", announceTranscript: true)
        overlay.update(text: "hello world", announceTranscript: true)
        overlay.show()
        overlay.update(text: "hello world", announceTranscript: true)
        overlay.hide()
        #expect(announcements == ["hello world", "hello world"])
    }

    @Test(arguments: [
        (NSSize(width: 400, height: 52), NSRect(x: 100, y: 50, width: 1200, height: 800),
         NSRect(x: 500, y: 790, width: 400, height: 52)),
        // Too wide, then too tall for the screen.
        (NSSize(width: 600, height: 60), NSRect(x: 40, y: 20, width: 300, height: 140),
         NSRect(x: 56, y: 92, width: 268, height: 60)),
        (NSSize(width: 240, height: 200), NSRect(x: 0, y: 0, width: 320, height: 90),
         NSRect(x: 40, y: 0, width: 240, height: 82)),
    ])
    func theOverlayIsAtTheTopCenterAndInsideTheScreen(_ content: NSSize, _ screen: NSRect, _ frame: NSRect) {
        #expect(DictationOverlay.overlayFrame(contentSize: content, visibleFrame: screen) == frame)
    }

    @Test func theOverlayIsOnTheScreenOfThePointer() {
        let screens = [NSRect(x: 0, y: 0, width: 1440, height: 900), NSRect(x: 1440, y: 0, width: 1512, height: 982)]
        #expect(DictationOverlay.preferredScreenIndex(
            mouseLocation: NSPoint(x: 1700, y: 500), screens: screens, mainScreenIndex: 0) == 1)
        #expect(DictationOverlay.preferredScreenIndex(
            mouseLocation: NSPoint(x: -400, y: -200), screens: screens, mainScreenIndex: 1) == 1)
    }

    /// The overlay is over the app that the user dictates into, so it takes no focus and no click.
    @Test func theOverlayTakesNoFocusAndNoClickOnEverySpace() {
        let panel = DictationOverlay.makePanel()
        #expect(panel.styleMask.contains(.nonactivatingPanel))
        #expect(panel.ignoresMouseEvents)
        #expect(panel.level == .statusBar)
        #expect(panel.collectionBehavior.isSuperset(of: [.canJoinAllSpaces, .fullScreenAuxiliary]))
        #expect(!panel.isReleasedWhenClosed)
    }

    @Test func theOverlayFollowsReduceMotionAndReduceTransparency() {
        #expect(DictationOverlay.animationDuration(reduceMotionEnabled: false) > 0)
        #expect(DictationOverlay.animationDuration(reduceMotionEnabled: true) == 0)
        for (view, workspace) in [(false, false), (true, false), (false, true)] {
            #expect(DictationOverlay.shouldUseOpaqueBackground(
                reduceTransparencyEnabled: view, workspaceReduceTransparencyEnabled: workspace) == (view || workspace))
        }
    }

    @Test func theOverlayNamesLiveTextAndShowsItsNewestWords() {
        for status in ["Listening…", "Processing…"] {
            let shown = DictationOverlay.presentation(for: status)
            #expect(shown == .init(eyebrowText: nil, bodyText: status))
            #expect(DictationOverlay.accessibilityPresentation(for: shown) == .init(label: "Dictation", value: status))
        }
        let short = DictationOverlay.presentation(for: "ship the update")
        #expect(short == .init(eyebrowText: "Live Transcript Preview", bodyText: "ship the update"))
        #expect(DictationOverlay.accessibilityPresentation(for: short)
            == .init(label: "Dictation", value: "Live Transcript Preview: ship the update"))

        // 46 of these words are 275 characters, and 47 would be 281: more than the 280 that fit.
        let words = (1000..<1100).map { "w\($0)" }
        #expect(DictationOverlay.presentation(for: words.joined(separator: " ")).bodyText
            == "…" + words.suffix(46).joined(separator: " "))
    }

    @Test func theAudioMeterShowsAValidLevelUntilTheMicrophoneCloses() {
        let overlay = DictationOverlay()
        for (level, shown) in [(-0.5, 0), (0.42, 0.42), (2, 1), (.nan, 0)] as [(Float, Float)] {
            overlay.updateAudioLevel(level)
            #expect(overlay.testingAudioLevel == shown)
        }
        overlay.updateAudioLevel(0.65)
        for text in ["", "Listening…", "live text"] {
            overlay.update(text: text)
            #expect(overlay.testingAudioLevel == 0.65)
        }
        overlay.update(text: "Processing…")
        #expect(overlay.testingAudioLevel == 0)
    }

    @Test(arguments: [0, 1] as [Float])
    func theAudioLevelRunsFromSilenceToFullScale(_ sample: Float) throws {
        let format = try #require(AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1))
        let buffer = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 32))
        buffer.frameLength = 32
        let samples = try #require(buffer.floatChannelData?[0])
        for index in 0..<32 { samples[index] = sample }
        #expect(DictationAudioEngineTap.normalizedAudioLevel(buffer: buffer) == sample)
    }
}
