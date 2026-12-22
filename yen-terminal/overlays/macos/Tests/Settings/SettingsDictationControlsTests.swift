import Testing
@testable import YEN

@MainActor
struct SettingsDictationControlsTests {
    @Test func theTranslationRowSaysWhyNoLanguageIsAvailable() {
        let french = [DictationTranslationLanguageOption(identifier: "fr", displayName: "French")]
        let onFailure = "If translation fails or times out, YEN types what you said."
        func details(_ isOn: Bool, _ languages: [DictationTranslationLanguageOption]) -> [String] {
            SettingsDictationPane.translationDetailTexts(translateOnDictateEnabled: isOn, availableTargetLanguages: languages)
        }

        #expect(SettingsDictationPane.translationTargetFallbackLabel(availableTargetLanguages: []) == "No compatible languages")
        #expect(SettingsDictationPane.translationTargetFallbackLabel(availableTargetLanguages: french) == nil)
        #expect(details(true, []) == ["No languages are available for your dictation language.", onFailure])
        #expect(details(true, french) == [onFailure])
        // The row is hidden while translation is off, so there is nothing to explain.
        #expect(details(false, []).isEmpty)
    }
}
