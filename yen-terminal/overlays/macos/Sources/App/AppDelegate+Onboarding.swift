#if os(macOS)

extension AppDelegate {
    /// Show the onboarding panel at launch, while Dictation is on and its setup
    /// was never finished or skipped, to guide users through granting the three
    /// permissions required for speech-to-text dictation.
    func showOnboardingIfNeeded() {
        Task { @MainActor in
            guard !isRunningUnderXCTest() else { return }
            guard DictationEnablement.isEnabled else { return }
            guard OnboardingController.needsOnboarding else { return }
            OnboardingController.shared.show()
        }
    }
}

#endif // os(macOS)
