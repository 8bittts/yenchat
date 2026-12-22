import AVFoundation
import Cocoa
import Speech

enum DictationRecognitionContext {
    /// App-specific terms to improve recognition biasing.
    /// Keep this list short and specific per Apple guidance.
    static let contextualPhrases: [String] = [
        "YEN",
        "YEN Terminal",
        "zsh",
        "bash",
        "fish",
        "tmux",
        "GitHub",
        "IntelliJ",
        "VS Code"
    ]
}

/// Dictation's recognizer: Apple's SpeechAnalyzer with `DictationTranscriber`,
/// on this Mac only. A language with no on-device model reports
/// `recognizerIsUnavailable`, and Dictation is not available until the user
/// picks a supported language. Uses async/await internally, bridged to the
/// callback-based `DictationRecognizerProtocol` interface.
/// Metrics are printed to console for latency profiling.
final class SpeechAnalyzerRecognizer: DictationRecognizerProtocol {
    private struct SupportedLocaleCacheState {
        var normalizedIdentifiers: Set<String> = []
        var didLoad = false
        var refreshInFlight = false
    }

    private final class SupportedLocaleCacheStore: @unchecked Sendable {
        private let lock = NSLock()
        private var state = SupportedLocaleCacheState()

        func beginRefreshIfNeeded(force: Bool) -> Bool {
            lock.lock()
            defer { lock.unlock() }

            if force {
                state.refreshInFlight = true
                return true
            }
            if state.didLoad || state.refreshInFlight {
                return false
            }
            state.refreshInFlight = true
            return true
        }

        func finishRefresh(with normalizedIdentifiers: Set<String>) {
            lock.lock()
            state.normalizedIdentifiers = normalizedIdentifiers
            state.didLoad = true
            state.refreshInFlight = false
            lock.unlock()
        }

        func cachedLocaleSupport(for normalizedIdentifier: String) -> Bool? {
            lock.lock()
            defer { lock.unlock() }

            guard state.didLoad else { return nil }
            return state.normalizedIdentifiers.contains(normalizedIdentifier)
        }
    }

    private struct WarmStartContext {
        let localeIdentifier: String
        let transcriber: DictationTranscriber
        let analyzer: SpeechAnalyzer
        let analyzerFormat: AVAudioFormat
        let microphoneSampleRate: Double?
    }

    // MARK: - State

    private var audioTap: DictationAudioEngineTap?

    private var analyzer: SpeechAnalyzer?
    private var audioContinuation: AsyncStream<AnalyzerInput>.Continuation?
    private var analyzeTask: Task<Void, Never>?
    private var resultsTask: Task<Void, Never>?
    private var finalizeTask: Task<Void, Never>?
    private var finalizeTaskToken: UUID?
    private var stopTimeoutTask: Task<Void, Never>?

    private var onReady: (@MainActor @Sendable () -> Void)?
    private var onAudioLevel: (@MainActor @Sendable (Float) -> Void)?
    private var onPartialResult: (@MainActor @Sendable (String) -> Void)?
    private var onError: (@MainActor @Sendable (DictationRecognizerError) -> Void)?
    private var stopCompletion: (@MainActor @Sendable (DictationRecognizerStopResult) -> Void)?
    private var isStopping = false
    private var resultsTaskCompleted = false

    private var finalizedText = ""
    private var volatileText = ""
    private var partialCount = 0
    private var startTime: CFAbsoluteTime = 0
    private var firstPartialTime: CFAbsoluteTime?
    private var preparedModelLocaleID: String?
    private var activeSessionLocaleIdentifier = Locale.current.identifier
    private var reportedError = false
    private var stopMarkedAsFailure = false
    private var warmStartContext: WarmStartContext?
    private var warmStartTask: Task<Void, Never>?
    private var cancelTask: Task<Void, Never>?

    private let modelInstallTimeout: Duration = .seconds(180)
    private let modelPrepareTimeout: Duration = .seconds(20)
    nonisolated private static let localeSupportCache = SupportedLocaleCacheStore()

    private enum StartupTimeoutError: Error {
        case modelInstall
        case modelPrepare

        var message: String {
            switch self {
            case .modelInstall:
                return "Speech model installation timed out"
            case .modelPrepare:
                return "Speech model preparation timed out"
            }
        }
    }

    private enum ModelInstallError: Error {
        case requiresForegroundInstall
    }

    enum StopListeningPath: Equatable {
        case startupDidNotReachActivePipeline
        case completedResultsReadyForImmediateDelivery
        case finalizePendingAudio
    }

    private let currentLocale: () -> Locale
    /// The question to macOS in flight, if there is one.
    private(set) var localeCheck: Task<Void, Never>?

    init(currentLocale: @escaping () -> Locale = { .current }) {
        self.currentLocale = currentLocale
        localeCheck = Self.refreshSupportedLocaleCacheIfNeeded()
    }

    // MARK: - DictationRecognizerProtocol

    func startListening(
        onReady: (@MainActor @Sendable () -> Void)?,
        onAudioLevel: @MainActor @Sendable @escaping (Float) -> Void,
        onPartialResult: @MainActor @Sendable @escaping (String) -> Void,
        onError: (@MainActor @Sendable (DictationRecognizerError) -> Void)? = nil
    ) {
        reset()

        self.onReady = onReady
        self.onAudioLevel = onAudioLevel
        self.onPartialResult = onPartialResult
        self.onError = onError
        self.finalizedText = ""
        self.volatileText = ""
        self.partialCount = 0
        self.startTime = CFAbsoluteTimeGetCurrent()
        self.firstPartialTime = nil
        self.reportedError = false
        self.activeSessionLocaleIdentifier = Locale.current.identifier

        guard AVCaptureDevice.default(for: .audio) != nil else {
            reportError(.noAudioInput)
            return
        }

        // Launch the async pipeline
        analyzeTask = Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                try await startAnalyzerPipeline()
            } catch {
                if error is CancellationError {
                    return
                }
                if !isStopping {
                    if let timeoutError = error as? StartupTimeoutError {
                        print("SpeechAnalyzerRecognizer: \(timeoutError.message)")
                    }
                    if error is ModelInstallError {
                        print("SpeechAnalyzerRecognizer: on-device model install requires YEN in the foreground")
                        reportError(.foregroundActivationRequired)
                        return
                    }
                    print("SpeechAnalyzerRecognizer: pipeline error — \(error)")
                    reportError(Self.recognizerError(for: error))
                }
            }
        }
    }

    var activeLocaleIdentifier: String { activeSessionLocaleIdentifier }
    private(set) var inputDeviceBinding: DictationInputDeviceBinding = .systemDefault

    func stopListening(completion: @MainActor @Sendable @escaping (DictationRecognizerStopResult) -> Void) {
        guard !isStopping else { return }

        let stopPath = Self.stopListeningPath(
            hasActiveAudioPipeline: resultsTask != nil || audioContinuation != nil || audioTap != nil,
            resultsTaskCompleted: resultsTaskCompleted
        )

        switch stopPath {
        case .startupDidNotReachActivePipeline:
            // Startup never reached active audio/analyzer state (for example: key released while
            // model setup is in-flight). Cancel immediately and return without timeout delay.
            analyzeTask?.cancel()
            let stopResult = currentStopResult()
            reset()
            completion(stopResult)
            return
        case .completedResultsReadyForImmediateDelivery:
            break
        case .finalizePendingAudio:
            break
        }

        isStopping = true
        stopCompletion = completion
        stopMarkedAsFailure = false

        // Stop feeding audio
        audioContinuation?.finish()
        closeMicrophone()

        if stopPath == .completedResultsReadyForImmediateDelivery {
            // If the results stream already ended (short utterances finish before
            // the user releases the key), deliver immediately — no finalization needed.
            deliverFinalResult()
            return
        }

        // Finalize the analyzer to process remaining buffered audio
        finalizeTask?.cancel()
        let analyzerToFinalize = analyzer
        let finalizeToken = UUID()
        finalizeTaskToken = finalizeToken
        finalizeTask = Task { @MainActor [weak self, analyzerToFinalize] in
            defer {
                if let self, self.finalizeTaskToken == finalizeToken {
                    self.finalizeTask = nil
                    self.finalizeTaskToken = nil
                }
            }
            do {
                try await analyzerToFinalize?.finalizeAndFinishThroughEndOfInput()
            } catch {
                if error is CancellationError {
                    return
                }
                print("SpeechAnalyzerRecognizer: finalization error — \(error)")
                self?.stopMarkedAsFailure = true
            }
            // IMPORTANT: Do NOT call deliverFinalResult() here.
            // finalizeAndFinishThroughEndOfInput() guarantees results are
            // *published* to the async sequence, but NOT that resultsTask
            // has *consumed* them yet. Calling deliverFinalResult() here
            // races with resultsTask — reset() cancels the task and
            // destroys buffered-but-unprocessed final segments (clipping).
            // Delivery comes from: (1) resultsTask completion,
            // (2) the short-utterance fast path above, or (3) the safety timeout.
        }

        // Safety timeout — if results never arrive, deliver what we have after 5 seconds
        stopTimeoutTask?.cancel()
        stopTimeoutTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(5))
            guard !Task.isCancelled else { return }
            self?.stopMarkedAsFailure = true
            self?.deliverFinalResult()
        }
    }

    func cancel() {
        audioContinuation?.finish()

        // Capture analyzer before reset() nils it, so cancelAndFinishNow()
        // actually executes against the live instance.
        let analyzerToCancel = analyzer
        cancelTask = Task {
            await analyzerToCancel?.cancelAndFinishNow()
        }

        analyzeTask?.cancel()
        resultsTask?.cancel()
        reset()
        scheduleWarmStartIfPossible()
    }

    func turnOff() {
        warmStartTask?.cancel()
        let endingTasks = [cancelTask, warmStartTask]
        cancelTask = nil
        warmStartTask = nil
        warmStartContext = nil
        Task {
            // A model is released only after the analyzer that uses it has finished.
            for task in endingTasks { await task?.value }
            await SpeechModels.endRetention()
        }
    }

    func startupIssue() -> DictationRecognizerError? {
        guard AVCaptureDevice.default(for: .audio) != nil else {
            return .noAudioInput
        }
        switch isCurrentLocaleSupported() {
        case .some(true):
            return nil
        case .some(false):
            return .recognizerIsUnavailable
        case .none:
            return nil
        }
    }

    /// Nil until macOS has answered.
    func isCurrentLocaleSupported() -> Bool? {
        Self.refreshSupportedLocaleCacheIfNeeded()
        let currentNormalizedLocale = Self.normalizedLocaleIdentifier(currentLocale().identifier)
        return Self.cachedLocaleSupport(for: currentNormalizedLocale)
    }

    nonisolated private static func normalizedLocaleIdentifier(_ identifier: String) -> String {
        Locale.Language(identifier: identifier).minimalIdentifier
    }

    // MARK: - Async Pipeline

    @MainActor
    private func startAnalyzerPipeline() async throws {
        guard let locale = await DictationTranscriber.supportedLocale(equivalentTo: Locale.current) else {
            reportError(.recognizerIsUnavailable)
            return
        }
        guard !Task.isCancelled else { return }
        activeSessionLocaleIdentifier = locale.identifier

        let resources = try await startResources(locale: locale)
        guard !Task.isCancelled, !isStopping else { return }

        let transcriber = resources.transcriber
        let analyzer = resources.analyzer
        let (audioStream, continuation) = AsyncStream<AnalyzerInput>.makeStream()

        let microphone = try await DictationMicrophone.open(
            onAudioLevel: { [weak self] level in
                Task { @MainActor [weak self] in
                    self?.onAudioLevel?(level)
                }
            },
            onChange: { [weak self] in
                self?.reportError(.audioDeviceChanged)
            },
            makeBlock: Self.analyzerInputBlock(
                format: resources.analyzerFormat,
                continuation: continuation,
                onFailure: { [weak self] in
                    Task { @MainActor [weak self] in
                        self?.reportAudioConversionFailure()
                    }
                }
            )
        )
        guard !Task.isCancelled, !isStopping else {
            DictationMicrophone.close(microphone.tap)
            return
        }
        self.analyzer = analyzer
        self.audioContinuation = continuation
        audioTap = microphone.tap
        inputDeviceBinding = microphone.binding

        print("SpeechAnalyzerRecognizer: started (locale: \(activeSessionLocaleIdentifier))")

        // Task 1: Run analyzer pipeline off the main actor.
        let feedTask = Task(priority: .userInitiated) {
            try await Self.runAnalyzer(analyzer: analyzer, inputSequence: audioStream)
        }

        // Task 2: Consume results and publish UI updates on the main actor.
        resultsTask = Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                for try await result in transcriber.results {
                    guard !Task.isCancelled else { break }

                    self.partialCount += 1

                    if self.firstPartialTime == nil {
                        self.firstPartialTime = CFAbsoluteTimeGetCurrent()
                        let latency = (self.firstPartialTime! - self.startTime) * 1000
                        print("SpeechAnalyzerRecognizer: first partial at \(String(format: "%.0f", latency))ms")
                    }

                    let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
                    if result.isFinal {
                        self.appendFinalizedSegment(text)
                        self.volatileText = ""
                    } else {
                        self.volatileText = text
                    }

                    let display = self.composedTranscript(includeVolatile: true)
                    if !display.isEmpty {
                        self.onPartialResult?(display)
                    }
                }
            } catch {
                if self.isStopping, !Task.isCancelled {
                    self.stopMarkedAsFailure = true
                    print("SpeechAnalyzerRecognizer: stop-phase results error — \(error)")
                } else if Self.shouldSurfaceResultStreamError(
                    isTaskCancelled: Task.isCancelled,
                    isStopping: self.isStopping
                ) {
                    print("SpeechAnalyzerRecognizer: results error — \(error)")
                    self.reportError(.taskFailed)
                }
            }

            let totalLatency = (CFAbsoluteTimeGetCurrent() - self.startTime) * 1000
            print("SpeechAnalyzerRecognizer: done — \(self.partialCount) partials, total \(String(format: "%.0f", totalLatency))ms")
            self.resultsTaskCompleted = true
            self.deliverFinalResult()
        }
        notifyReadyIfNeeded()

        // Wait for the feed task (completes when audio stream finishes)
        do {
            try await feedTask.value
        } catch {
            if !Task.isCancelled, !isStopping {
                print("SpeechAnalyzerRecognizer: analyzer feed error — \(error)")
                reportError(.taskFailed)
            }
        }
    }

    @MainActor
    private func startResources(
        locale: Locale
    ) async throws -> (transcriber: DictationTranscriber, analyzer: SpeechAnalyzer, analyzerFormat: AVAudioFormat) {
        let microphoneSampleRate = DictationAudioDeviceResolver.selectedInputSampleRate()
        let resources: (transcriber: DictationTranscriber, analyzer: SpeechAnalyzer, analyzerFormat: AVAudioFormat)
        if let warmStartContext = takeWarmStartContextIfAvailable(
            localeIdentifier: locale.identifier,
            microphoneSampleRate: microphoneSampleRate
        ) {
            resources = (
                transcriber: warmStartContext.transcriber,
                analyzer: warmStartContext.analyzer,
                analyzerFormat: warmStartContext.analyzerFormat
            )
        } else {
            resources = try await makeColdStartResources(
                locale: locale,
                microphoneSampleRate: microphoneSampleRate
            )
        }

        try await resources.analyzer.setContext(Self.makeAnalysisContext())
        return resources
    }

    @MainActor
    private func makeColdStartResources(
        locale: Locale,
        microphoneSampleRate: Double?
    ) async throws -> (transcriber: DictationTranscriber, analyzer: SpeechAnalyzer, analyzerFormat: AVAudioFormat) {
        let transcriber = DictationTranscriber(locale: locale, preset: .progressiveLongDictation)

        if preparedModelLocaleID != locale.identifier {
            try await ensureSpeechModelReady(for: transcriber, localeID: locale.identifier)
            preparedModelLocaleID = locale.identifier
        }
        guard !Task.isCancelled, !isStopping else { throw CancellationError() }

        let analyzer = SpeechAnalyzer(
            modules: [transcriber],
            options: .init(priority: .userInitiated, modelRetention: .processLifetime)
        )

        guard let analyzerFormat = await SpeechAnalyzer.bestAvailableAudioFormat(
            compatibleWith: [transcriber],
            considering: microphoneSampleRate.flatMap { AVAudioFormat(standardFormatWithSampleRate: $0, channels: 1) }
        ) else {
            throw DictationRecognizerError.taskFailed
        }
        guard !Task.isCancelled, !isStopping else { throw CancellationError() }

        try await withDictationTimeout(modelPrepareTimeout, timeoutError: StartupTimeoutError.modelPrepare) {
            try await analyzer.prepareToAnalyze(in: analyzerFormat)
        }
        guard !Task.isCancelled, !isStopping else { throw CancellationError() }

        return (transcriber: transcriber, analyzer: analyzer, analyzerFormat: analyzerFormat)
    }

    // MARK: - Private

    @MainActor
    private func ensureSpeechModelReady(for transcriber: DictationTranscriber, localeID: String) async throws {
        let statusBeforeInstall = await AssetInventory.status(forModules: [transcriber])
        print(
            "SpeechAnalyzerRecognizer: asset status before install check (\(localeID)) — \(statusBeforeInstall)"
        )
        if statusBeforeInstall >= .installed {
            return
        }
        if !NSApp.isActive {
            print(
                "SpeechAnalyzerRecognizer: deferring model install while app is backgrounded (\(localeID))"
            )
            throw ModelInstallError.requiresForegroundInstall
        }

        guard let installRequest = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) else {
            let statusWithoutRequest = await AssetInventory.status(forModules: [transcriber])
            print(
                "SpeechAnalyzerRecognizer: no install request returned (\(localeID)); status \(statusWithoutRequest)"
            )
            return
        }
        try Task.checkCancellation()

        try await downloadSpeechModelWithReservationRecovery(
            installRequest,
            localeID: localeID
        )
        let statusAfterInstall = await AssetInventory.status(forModules: [transcriber])
        print(
            "SpeechAnalyzerRecognizer: asset status after install (\(localeID)) — \(statusAfterInstall)"
        )
    }

    @MainActor
    private func downloadSpeechModelWithReservationRecovery(
        _ installRequest: AssetInstallationRequest,
        localeID: String
    ) async throws {
        do {
            try await downloadSpeechModel(installRequest, localeID: localeID)
        } catch {
            guard Self.isReservationCapacityError(error) else { throw error }
            print(
                "SpeechAnalyzerRecognizer: reservation cap reached (\(localeID)); releasing stale reserved locales"
            )
            let recovered = await recoverReservedLocaleCapacity(currentLocaleID: localeID)
            guard recovered else {
                print("SpeechAnalyzerRecognizer: reservation recovery failed; aborting install retry")
                throw error
            }
            print("SpeechAnalyzerRecognizer: reservation recovery succeeded; retrying model install")
            try await downloadSpeechModel(installRequest, localeID: localeID)
        }
    }

    private func recoverReservedLocaleCapacity(currentLocaleID: String) async -> Bool {
        let maximumReserved = AssetInventory.maximumReservedLocales
        var reservedLocales = await AssetInventory.reservedLocales
        guard !reservedLocales.isEmpty else { return false }

        let normalizedCurrent = Self.normalizedLocaleIdentifier(currentLocaleID)
        let staleLocales = reservedLocales.filter {
            Self.normalizedLocaleIdentifier($0.identifier) != normalizedCurrent
        }
        let candidates = staleLocales.isEmpty ? reservedLocales : staleLocales

        var releasedAny = false
        for locale in candidates {
            let released = await AssetInventory.release(reservedLocale: locale)
            print("SpeechAnalyzerRecognizer: release reserved locale \(locale.identifier) -> \(released)")
            if released {
                releasedAny = true
            }

            reservedLocales = await AssetInventory.reservedLocales
            if reservedLocales.count < maximumReserved {
                break
            }
        }

        print(
            "SpeechAnalyzerRecognizer: reserved locale count after recovery — \(reservedLocales.count)/\(maximumReserved)"
        )
        return releasedAny
    }

    private static func isReservationCapacityError(_ error: Error) -> Bool {
        let nsError = error as NSError
        guard nsError.domain == SFSpeechErrorDomain else { return false }
        guard let code = SFSpeechError.Code(rawValue: nsError.code) else { return false }
        return code == .tooManyAssetLocalesAllocated
    }

    @MainActor
    private func downloadSpeechModel(_ installRequest: AssetInstallationRequest, localeID: String) async throws {
        print("SpeechAnalyzerRecognizer: downloading language pack (\(localeID))")

        try await withDictationTimeout(modelInstallTimeout, timeoutError: StartupTimeoutError.modelInstall) {
            try await installRequest.downloadAndInstall()
        }
        print("SpeechAnalyzerRecognizer: language pack ready (\(localeID))")
    }

    @MainActor
    private func scheduleWarmStartIfPossible() {
        guard warmStartContext == nil else { return }
        guard warmStartTask == nil else { return }
        guard analyzer == nil else { return }
        guard audioTap == nil else { return }
        guard resultsTask == nil else { return }
        guard !isStopping else { return }

        warmStartTask = Task { @MainActor [weak self] in
            defer {
                // turnOff() already dropped a cancelled task, and a newer one may be in its place.
                if !Task.isCancelled { self?.warmStartTask = nil }
            }
            await self?.prepareWarmStartContext()
        }
    }

    @MainActor
    private func prepareWarmStartContext() async {
        guard AVCaptureDevice.default(for: .audio) != nil else { return }
        guard let locale = await DictationTranscriber.supportedLocale(equivalentTo: Locale.current) else { return }
        guard !Task.isCancelled, analyzer == nil, audioTap == nil, resultsTask == nil, !isStopping else { return }

        let microphoneSampleRate = DictationAudioDeviceResolver.selectedInputSampleRate()
        do {
            let resources = try await makeColdStartResources(
                locale: locale,
                microphoneSampleRate: microphoneSampleRate
            )
            guard !Task.isCancelled, analyzer == nil, audioTap == nil, resultsTask == nil, !isStopping else { return }
            warmStartContext = WarmStartContext(
                localeIdentifier: locale.identifier,
                transcriber: resources.transcriber,
                analyzer: resources.analyzer,
                analyzerFormat: resources.analyzerFormat,
                microphoneSampleRate: microphoneSampleRate
            )
        } catch is CancellationError {
            return
        } catch {
            print("SpeechAnalyzerRecognizer: warm start preparation failed — \(error)")
        }
    }

    @MainActor
    private func takeWarmStartContextIfAvailable(
        localeIdentifier: String,
        microphoneSampleRate: Double?
    ) -> WarmStartContext? {
        defer { warmStartContext = nil }
        guard let warmStartContext,
              warmStartContext.localeIdentifier == localeIdentifier,
              warmStartContext.microphoneSampleRate == microphoneSampleRate else { return nil }
        return warmStartContext
    }

    nonisolated
    private static func runAnalyzer(
        analyzer: SpeechAnalyzer,
        inputSequence: AsyncStream<AnalyzerInput>
    ) async throws {
        try await analyzer.start(inputSequence: inputSequence)
    }

    private func appendFinalizedSegment(_ text: String) {
        guard !text.isEmpty else { return }
        finalizedText = Self.mergeTranscriptFragments(finalizedText, text)
    }

    private func composedTranscript(includeVolatile: Bool) -> String {
        Self.composeTranscript(
            finalizedText: finalizedText,
            volatileText: volatileText,
            includeVolatile: includeVolatile
        )
    }

    static func makeStopResult(
        finalizedText: String,
        volatileText: String,
        stopMarkedAsFailure: Bool = false
    ) -> DictationRecognizerStopResult {
        let finalText = finalizedText.dictationNormalized()
        let fallbackCandidate = Self.composeTranscript(
            finalizedText: finalizedText,
            volatileText: volatileText,
            includeVolatile: true
        ).dictationNormalized()
        let fallbackText = fallbackCandidate == finalText ? nil : fallbackCandidate
        return DictationRecognizerStopResult(
            finalText: finalText,
            fallbackText: fallbackText,
            stopMarkedAsFailure: stopMarkedAsFailure
        )
    }

    static func stopListeningPath(
        hasActiveAudioPipeline: Bool,
        resultsTaskCompleted: Bool
    ) -> StopListeningPath {
        guard hasActiveAudioPipeline else { return .startupDidNotReachActivePipeline }
        if resultsTaskCompleted {
            return .completedResultsReadyForImmediateDelivery
        }
        return .finalizePendingAudio
    }

    private func currentStopResult() -> DictationRecognizerStopResult {
        Self.makeStopResult(
            finalizedText: finalizedText,
            volatileText: volatileText,
            stopMarkedAsFailure: stopMarkedAsFailure
        )
    }

    @MainActor
    private func deliverFinalResult() {
        guard let completion = stopCompletion else { return }
        stopCompletion = nil
        stopTimeoutTask?.cancel()
        stopTimeoutTask = nil

        let stopResult = currentStopResult()
        reset()
        scheduleWarmStartIfPossible()
        completion(stopResult)
    }

    private func closeMicrophone() {
        guard let audioTap else { return }
        self.audioTap = nil
        DictationMicrophone.close(audioTap)
    }

    private func reset() {
        isStopping = false
        resultsTaskCompleted = false
        stopCompletion = nil
        finalizeTask?.cancel()
        finalizeTask = nil
        finalizeTaskToken = nil
        stopTimeoutTask?.cancel()
        stopTimeoutTask = nil
        finalizedText = ""
        volatileText = ""
        analyzeTask?.cancel()
        resultsTask?.cancel()
        analyzeTask = nil
        resultsTask = nil
        closeMicrophone()
        analyzer = nil
        audioContinuation = nil
        onReady = nil
        onAudioLevel = nil
        onPartialResult = nil
        onError = nil
        reportedError = false
        stopMarkedAsFailure = false
    }

    @MainActor
    private func notifyReadyIfNeeded() {
        onReady?()
        onReady = nil
    }

    private func reportError(_ error: DictationRecognizerError) {
        guard !reportedError else { return }
        reportedError = true
        print("SpeechAnalyzerRecognizer: \(error.message)")
        onError?(error)
    }

    private func reportAudioConversionFailure() {
        guard !isStopping else { return }
        reportError(.taskFailed)
    }

    nonisolated static func recognizerError(for error: any Error) -> DictationRecognizerError {
        if error is DictationMicrophone.StartError { return .microphoneFailed }
        return error as? DictationRecognizerError ?? .taskFailed
    }

    /// Converts each microphone buffer to `format` and feeds the analyzer.
    nonisolated private static func analyzerInputBlock(
        format: AVAudioFormat,
        continuation: AsyncStream<AnalyzerInput>.Continuation,
        onFailure: @escaping @Sendable () -> Void
    ) -> @Sendable (AVAudioFormat) throws -> @Sendable (AVAudioPCMBuffer, AVAudioTime) -> Void {
        { microphoneFormat in
            guard let converter = AVAudioConverter(from: microphoneFormat, to: format) else {
                throw DictationRecognizerError.microphoneFailed
            }
            converter.primeMethod = AVAudioConverterPrimeMethod.none
            let ratio = format.sampleRate / microphoneFormat.sampleRate

            return { buffer, _ in
                let outputCapacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 1
                guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: outputCapacity) else {
                    onFailure()
                    return
                }

                var error: NSError?
                var consumed = false
                let status = converter.convert(to: output, error: &error) { _, outStatus in
                    if consumed {
                        outStatus.pointee = .noDataNow
                        return nil
                    }
                    consumed = true
                    outStatus.pointee = .haveData
                    return buffer
                }

                if didAudioConversionFail(status: status) {
                    onFailure()
                } else if output.frameLength > 0 {
                    continuation.yield(AnalyzerInput(buffer: output))
                }
            }
        }
    }

    nonisolated static func didAudioConversionFail(
        status: AVAudioConverterOutputStatus
    ) -> Bool {
        status == .error
    }

    @discardableResult
    private static func refreshSupportedLocaleCacheIfNeeded(force: Bool = false) -> Task<Void, Never>? {
        let shouldRefresh = localeSupportCache.beginRefreshIfNeeded(force: force)
        guard shouldRefresh else { return nil }

        return Task.detached(priority: .utility) {
            let locales = await DictationTranscriber.supportedLocales
            let normalized = Set(locales.map { normalizedLocaleIdentifier($0.identifier) })
            localeSupportCache.finishRefresh(with: normalized)
        }
    }

    private static func cachedLocaleSupport(for normalizedIdentifier: String) -> Bool? {
        localeSupportCache.cachedLocaleSupport(for: normalizedIdentifier)
    }

    private static func composeTranscript(
        finalizedText: String,
        volatileText: String,
        includeVolatile: Bool
    ) -> String {
        let finalized = finalizedText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard includeVolatile else {
            return finalized
        }

        let volatile = volatileText.trimmingCharacters(in: .whitespacesAndNewlines)
        if volatile.isEmpty {
            return finalized
        }
        return mergeTranscriptFragments(finalized, volatile)
    }

    static func shouldSurfaceResultStreamError(
        isTaskCancelled: Bool,
        isStopping: Bool
    ) -> Bool {
        !isTaskCancelled && !isStopping
    }

    private static func makeAnalysisContext() -> AnalysisContext {
        let context = AnalysisContext()
        context.contextualStrings[.general] = DictationRecognitionContext.contextualPhrases
        return context
    }

    static func mergeTranscriptFragments(_ leading: String, _ trailing: String) -> String {
        let left = leading.trimmingCharacters(in: .whitespacesAndNewlines)
        let right = trailing.trimmingCharacters(in: .whitespacesAndNewlines)

        if left.isEmpty {
            return right
        }
        if right.isEmpty {
            return left
        }
        if shouldInsertSpaceBetweenTranscriptFragments(left: left, right: right) {
            return left + " " + right
        }
        return left + right
    }

    private static let noLeadingSpaceCharacters = CharacterSet(charactersIn: ".,!?;:%)]}\"'”’")
    private static let noTrailingSpaceCharacters = CharacterSet(charactersIn: "([{/\\\"“‘")

    private static func shouldInsertSpaceBetweenTranscriptFragments(
        left: String,
        right: String
    ) -> Bool {
        guard let leftScalar = left.unicodeScalars.last,
              let rightScalar = right.unicodeScalars.first else {
            return false
        }

        if CharacterSet.whitespacesAndNewlines.contains(leftScalar)
            || CharacterSet.whitespacesAndNewlines.contains(rightScalar) {
            return false
        }

        if noLeadingSpaceCharacters.contains(rightScalar) {
            return false
        }

        if noTrailingSpaceCharacters.contains(leftScalar) {
            return false
        }

        if shouldAvoidInsertedSpaceForCJKLikeScripts(
            leftScalar: leftScalar,
            rightScalar: rightScalar
        ) {
            return false
        }

        return true
    }

    private static func shouldAvoidInsertedSpaceForCJKLikeScripts(
        leftScalar: Unicode.Scalar,
        rightScalar: Unicode.Scalar
    ) -> Bool {
        isCJKLikeScalar(leftScalar) || isCJKLikeScalar(rightScalar)
    }

    private static func isCJKLikeScalar(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x2E80...0x2EFF,   // CJK Radicals Supplement
             0x2F00...0x2FDF,   // Kangxi Radicals
             0x3000...0x303F,   // CJK Symbols and Punctuation
             0x3040...0x309F,   // Hiragana
             0x30A0...0x30FF,   // Katakana
             0x31F0...0x31FF,   // Katakana Phonetic Extensions
             0x3400...0x4DBF,   // CJK Unified Ideographs Extension A
             0x4E00...0x9FFF,   // CJK Unified Ideographs
             0xF900...0xFAFF,   // CJK Compatibility Ideographs
             0xFF00...0xFFEF:   // Halfwidth and Fullwidth Forms
            return true
        default:
            return false
        }
    }
}
