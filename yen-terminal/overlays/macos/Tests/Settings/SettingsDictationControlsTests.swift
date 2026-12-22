import Testing
@testable import YEN

@MainActor
struct SettingsDictationControlsTests {
    @Test func translationFallbackStateUsesExplicitUnavailableCopy() {
        #expect(
            SettingsDictationPane.translationTargetFallbackLabel(
                availableTargetLanguages: []
            ) == "No compatible languages"
        )
        #expect(
            SettingsDictationPane.translationTargetFallbackLabel(
                availableTargetLanguages: [
                    DictationTranslationLanguageOption(identifier: "fr", displayName: "French")
                ]
            ) == nil
        )
        // The row is hidden while translation is off, so there is nothing to explain.
        #expect(
            SettingsDictationPane.translationDetailTexts(
                translateOnDictateEnabled: false,
                availableTargetLanguages: []
            ).isEmpty
        )
        #expect(
            SettingsDictationPane.translationDetailTexts(
                translateOnDictateEnabled: true,
                availableTargetLanguages: []
            ) == [
                "No languages are available for your dictation language.",
                "If translation fails or times out, YEN types what you said."
            ]
        )
        #expect(
            SettingsDictationPane.translationDetailTexts(
                translateOnDictateEnabled: true,
                availableTargetLanguages: [
                    DictationTranslationLanguageOption(identifier: "fr", displayName: "French")
                ]
            ) == [
                "If translation fails or times out, YEN types what you said."
            ]
        )
    }

    @Test func dictationPermissionsFooterSaysSpeechStaysOnThisMac() {
        // Dictation has no recognizer that sends audio off the Mac.
        // The row above the footer already names the shortcut.
        #expect(SettingsDictationPane.permissionsFooter == "Speech is recognized only on this Mac.")
    }
}
