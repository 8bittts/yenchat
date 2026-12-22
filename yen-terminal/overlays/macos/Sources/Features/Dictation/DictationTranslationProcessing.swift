import Cocoa
import Translation

enum DictationTranslationRuntime {
    static func supportsInstalledTranslationSession() -> Bool {
        // Runtime probe keeps settings/runtime parity and avoids assuming
        // Translation symbols are present just from OS version checks.
        NSClassFromString("Translation.TranslationSession") != nil
            || NSClassFromString("TranslationSession") != nil
    }
}

enum DictationTranslationAvailability {
    case installed
    case supported
    case unsupported
}

protocol DictationTranslationEngine {
    func availability(
        source: Locale.Language,
        target: Locale.Language
    ) async -> DictationTranslationAvailability
    func translate(
        text: String,
        source: Locale.Language,
        target: Locale.Language
    ) async throws -> String
}

struct DictationTranslationResult: Equatable {
    let text: String
    let translated: Bool
    let fallbackReason: FallbackReason?

    enum FallbackReason: Equatable {
        case disabled
        case sameLanguage
        case assetsNotReady
        case unsupportedPair
        case failed
        case timedOut
    }

    static func original(_ text: String, _ reason: FallbackReason?) -> Self {
        Self(text: text, translated: false, fallbackReason: reason)
    }
}

struct DictationTranslationPreparationRequest: Identifiable, Equatable {
    let id: UUID
    let sourceLocaleIdentifier: String
    let targetLanguageIdentifier: String

    var sourceLanguage: Locale.Language {
        Locale.Language(identifier: sourceLocaleIdentifier)
    }

    var targetLanguage: Locale.Language {
        Locale.Language(identifier: targetLanguageIdentifier)
    }
}

enum DictationTranslationAssetPreparationPlan: Equatable {
    case terminal(DictationTranslationAssetPreparationOutcome)
    case request(DictationTranslationPreparationRequest)
}

struct TranslationFrameworkDictationEngine: DictationTranslationEngine {
    func availability(
        source: Locale.Language,
        target: Locale.Language
    ) async -> DictationTranslationAvailability {
        let availability = LanguageAvailability()
        let status = await availability.status(from: source, to: target)
        switch status {
        case .installed:
            return .installed
        case .supported:
            return .supported
        case .unsupported:
            return .unsupported
        @unknown default:
            return .unsupported
        }
    }

    func translate(
        text: String,
        source: Locale.Language,
        target: Locale.Language
    ) async throws -> String {
        let session = TranslationSession(installedSource: source, target: target)
        let response = try await withTaskCancellationHandler(operation: {
            try await session.translate(text)
        }, onCancel: {
            session.cancel()
        })
        return response.targetText
    }
}

enum DictationTranslationAssetPreparationOutcome: Equatable {
    case unsupportedOS
    case sameLanguage
    case alreadyInstalled
    case prepared
    case unsupportedPair
    case inactiveApp
    case failed
}

final class DictationTranslationAssetPreparer {
    private let engine: DictationTranslationEngine
    private let isTranslationSupported: () -> Bool

    init(
        engine: DictationTranslationEngine = TranslationFrameworkDictationEngine(),
        isTranslationSupported: @escaping () -> Bool = DictationTranslationRuntime.supportsInstalledTranslationSession
    ) {
        self.engine = engine
        self.isTranslationSupported = isTranslationSupported
    }

    func preparationPlan(
        sourceLocaleIdentifier: String,
        targetLanguageIdentifier: String,
        isAppActive: @escaping @MainActor () -> Bool = { NSApp.isActive }
    ) async -> DictationTranslationAssetPreparationPlan {
        guard isTranslationSupported() else {
            return .terminal(.unsupportedOS)
        }

        let normalizedSource = DictationTranslationPreferences.normalizeLanguageIdentifier(
            sourceLocaleIdentifier
        )
        let normalizedTarget = DictationTranslationPreferences.normalizeLanguageIdentifier(
            targetLanguageIdentifier
        )

        if DictationTranslationPreferences.isSameLanguage(
            normalizedSource,
            normalizedTarget
        ) {
            return .terminal(.sameLanguage)
        }

        let sourceLanguage = Locale.Language(identifier: normalizedSource)
        let targetLanguage = Locale.Language(identifier: normalizedTarget)
        let availability = await engine.availability(source: sourceLanguage, target: targetLanguage)

        switch availability {
        case .installed:
            return .terminal(.alreadyInstalled)
        case .unsupported:
            return .terminal(.unsupportedPair)
        case .supported:
            break
        }

        guard await isAppActive() else {
            return .terminal(.inactiveApp)
        }

        return .request(
            DictationTranslationPreparationRequest(
                id: UUID(),
                sourceLocaleIdentifier: normalizedSource,
                targetLanguageIdentifier: normalizedTarget
            )
        )
    }
}

final class DictationTranslationPostProcessor {
    enum ProcessingPlan: Equatable {
        case finished(DictationTranslationResult)
        case translate(String, source: String, target: String)
    }

    private let engine: DictationTranslationEngine
    private let translateOnDictateEnabled: () -> Bool
    private let targetLanguageIdentifier: () -> String
    private let translationTimeoutNanoseconds: UInt64

    init(
        engine: DictationTranslationEngine = TranslationFrameworkDictationEngine(),
        translateOnDictateEnabled: @escaping () -> Bool = {
            DictationTranslationPreferences.translateOnDictateEnabled
        },
        targetLanguageIdentifier: @escaping () -> String = {
            DictationTranslationPreferences.targetLanguageIdentifier
        },
        translationTimeoutNanoseconds: UInt64 = 2_500_000_000
    ) {
        self.engine = engine
        self.translateOnDictateEnabled = translateOnDictateEnabled
        self.targetLanguageIdentifier = targetLanguageIdentifier
        self.translationTimeoutNanoseconds = translationTimeoutNanoseconds
    }

    func process(
        finalText: String,
        sourceLocaleIdentifier: String
    ) async -> DictationTranslationResult {
        await process(plan: processingPlan(
            finalText: finalText,
            sourceLocaleIdentifier: sourceLocaleIdentifier
        ))
    }

    func processingPlan(
        finalText: String,
        sourceLocaleIdentifier: String
    ) -> ProcessingPlan {
        guard !finalText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return .finished(.original(finalText, nil))
        }
        guard translateOnDictateEnabled() else {
            return .finished(.original(finalText, .disabled))
        }
        let source = DictationTranslationPreferences.normalizeLanguageIdentifier(sourceLocaleIdentifier)
        let target = DictationTranslationPreferences.normalizeLanguageIdentifier(targetLanguageIdentifier())
        guard !DictationTranslationPreferences.isSameLanguage(source, target) else {
            return .finished(.original(finalText, .sameLanguage))
        }
        return .translate(finalText, source: source, target: target)
    }

    func process(plan: ProcessingPlan) async -> DictationTranslationResult {
        switch plan {
        case .finished(let result):
            return result
        case .translate(let text, let source, let target):
            do {
                return try await withDictationTimeout(.nanoseconds(Int(translationTimeoutNanoseconds)), timeoutError: TranslationProcessingError.timedOut) {
                    try await self.translate(
                        text,
                        source: Locale.Language(identifier: source),
                        target: Locale.Language(identifier: target)
                    )
                }
            } catch TranslationProcessingError.timedOut {
                return .original(text, .timedOut)
            } catch {
                return .original(text, .failed)
            }
        }
    }

    private func translate(
        _ text: String,
        source: Locale.Language,
        target: Locale.Language
    ) async throws -> DictationTranslationResult {
        switch await engine.availability(source: source, target: target) {
        case .installed:
            let translated = try await engine.translate(
                text: text.trimmingCharacters(in: .whitespacesAndNewlines),
                source: source,
                target: target
            ).trimmingCharacters(in: .whitespacesAndNewlines)
            guard !translated.isEmpty else { return .original(text, .failed) }
            return DictationTranslationResult(text: translated, translated: true, fallbackReason: nil)
        case .supported:
            return .original(text, .assetsNotReady)
        case .unsupported:
            return .original(text, .unsupportedPair)
        }
    }

    private enum TranslationProcessingError: Error {
        case timedOut
    }
}
