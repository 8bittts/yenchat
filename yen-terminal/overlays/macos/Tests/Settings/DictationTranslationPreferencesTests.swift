import Foundation
import Testing
@testable import YEN

@MainActor
struct DictationTranslationPreferencesTests {
    @Test func theTargetLanguageIsStoredByItsShortestName() {
        let defaults = UserDefaults.standard
        let key = DictationTranslationPreferences.targetLanguagePreferenceKey
        let original = defaults.object(forKey: key)
        defer { defaults.set(original, forKey: key) }

        DictationTranslationPreferences.targetLanguageIdentifier = "  fr-FR "
        #expect(defaults.string(forKey: key) == "fr")
        defaults.set("es-ES", forKey: key)
        #expect(DictationTranslationPreferences.targetLanguageIdentifier == "es")

        // Nothing usable is stored: the language of the Mac.
        defaults.set("   ", forKey: key)
        #expect(DictationTranslationPreferences.targetLanguageIdentifier
            == Locale.Language(identifier: Locale.preferredLanguages[0]).minimalIdentifier)
    }

    /// The list of languages that macOS translates to can lose the user's choice.
    @Test(arguments: [
        ("es", ["en", "es", "fr"], "en", "es"),
        ("es-MX", ["en-US", "es-ES", "fr-FR"], "en-US", "es-ES"),
        ("zh-Hans-CN", ["zh-Hant", "zh-Hans"], "zh-Hant", "zh-Hans"),
        ("pt-BR", ["en-US", "fr-CA"], "fr-FR", "fr-CA"),
        ("xx", ["en", "fr"], "zz", "en"),
    ])
    func aTargetStaysAmongTheSupportedLanguages(current: String, supported: [String], preferred: String, expected: String) {
        #expect(DictationTranslationPreferences.validatedTargetIdentifier(
            currentIdentifier: current,
            supportedIdentifiers: supported,
            preferredIdentifier: preferred
        ) == expected)
    }

    @Test func sameLanguageComparisonIsScriptAware() {
        #expect(DictationTranslationPreferences.isSameLanguage("en-US", "en-GB"))
        #expect(!DictationTranslationPreferences.isSameLanguage("zh-Hans", "zh-Hant"))
        #expect(DictationTranslationPreferences.isSameLanguage("zh-TW", "zh-Hant"))
    }

    @Test func theCatalogOmitsTheSpokenLanguageAndUnsupportedOnes() async {
        let options = await DictationTranslationLanguageCatalog.compatibleLanguageOptions(
            sourceLocaleIdentifier: "en-US",
            supportedLanguageIdentifiers: ["en-GB", "es-ES", "fr-FR", "de-DE", "   "]
        ) { _, target in
            switch target.minimalIdentifier {
            case "es": return .supported
            case "de": return .unsupported
            default: return .installed
            }
        }
        #expect(Set(options.map(\.identifier)) == ["es", "fr"])
    }
}
