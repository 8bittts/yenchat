import AVFoundation
import ApplicationServices
import Speech

struct DictationPermissionSnapshot: Equatable {
    let missing: [DictationController.PrivacyDestination]
}

/// macOS's answer for one Dictation permission, as the Settings row shows it.
/// Accessibility reports only trusted or not, so it is never `notAsked`.
enum DictationPermissionStatus: Equatable {
    case allowed
    case notAsked
    case denied
}

/// What a permission row's button does.
enum DictationPermissionRowAction: Equatable {
    /// Shows the macOS request in place.
    case request
    /// Opens the permission's page in System Settings > Privacy & Security.
    case openSystemSettings
}

/// One row of Settings > Dictation > Permissions.
struct DictationPermissionRow: Equatable, Identifiable {
    let destination: DictationController.PrivacyDestination
    let name: String
    let status: DictationPermissionStatus
    let statusLabel: String
    /// Nil when the permission is allowed: the row shows no button.
    let action: DictationPermissionRowAction?
    let actionTitle: String?
    let actionAccessibilityLabel: String?
    let actionHint: String?

    var id: DictationController.PrivacyDestination { destination }
}

@MainActor
enum DictationPermissionMenuPolicy {
    static func localServiceRecoveryBody(for issue: DictationController.LocalServiceIssue) -> String {
        switch issue {
        case .recognizerUnavailable:
            return "Dictation is not available on this Mac for your language. Choose a supported language in System Settings > General > Language & Region."
        case .noAudioInput:
            return "No audio input device detected. Select a microphone in System Settings > Sound > Input, then try \(DictationCopy.fixedHotkey) again."
        case .microphoneFailed:
            return "The microphone did not start. Try \(DictationCopy.fixedHotkey) again, or choose another microphone in Settings > Dictation."
        case .foregroundInstallRequired:
            return "Bring YEN to the foreground so macOS can finish installing the local speech model, then try \(DictationCopy.fixedHotkey) again."
        case .runtimeFailure:
            return "Local speech service failed. Try \(DictationCopy.fixedHotkey) again."
        }
    }

    static func menuState(
        missing: [DictationController.PrivacyDestination],
        localServiceIssue: DictationController.LocalServiceIssue?,
        launchNeedsApproval: Bool
    ) -> DictationController.MenuState {
        if missing.isEmpty {
            if let localServiceIssue {
                return DictationController.MenuState(
                    summaryTitle: DictationCopy.blockedSummary,
                    detailTitle: localServiceIssue.detailTitle,
                    openPrimaryTitle: localServiceIssue.openActionTitle,
                    openPrimaryEnabled: true,
                    openPrimaryAction: localServiceIssue.openAction,
                    recheckTitle: DictationCopy.recheckLocalServiceTitle,
                    recheckEnabled: true,
                    toolTip: DictationCopy.blockedLocalServiceToolTip(
                        detail: localServiceIssue.detailTitle,
                        launchNeedsApproval: launchNeedsApproval
                    )
                )
            }

            return DictationController.MenuState(
                summaryTitle: launchNeedsApproval
                    ? DictationCopy.launchAtLoginPendingSummary
                    : DictationCopy.enabledSummary,
                detailTitle: DictationCopy.enabledDetail,
                openPrimaryTitle: DictationCopy.openAllGrantedTitle,
                openPrimaryEnabled: false,
                openPrimaryAction: .none,
                recheckTitle: DictationCopy.recheckPermissionsTitle,
                recheckEnabled: true,
                toolTip: DictationCopy.enabledToolTip(launchNeedsApproval: launchNeedsApproval)
            )
        }

        let names = missing.map(\.title).joined(separator: ", ")
        return DictationController.MenuState(
            summaryTitle: DictationCopy.blockedSummary,
            detailTitle: DictationCopy.blockedPermissionsDetail(names: names),
            openPrimaryTitle: DictationCopy.openPermissionSettingsTitle(missing[0].title),
            openPrimaryEnabled: true,
            openPrimaryAction: .openMissingPermission,
            recheckTitle: DictationCopy.recheckPermissionsTitle,
            recheckEnabled: true,
            toolTip: DictationCopy.blockedPermissionsToolTip(
                names: names,
                launchNeedsApproval: launchNeedsApproval
            )
        )
    }

    /// The rows Settings > Dictation shows, in pane order, from states the
    /// caller read. Pure, so a render never asks macOS.
    static func permissionRows(
        accessibilityTrusted: Bool,
        microphoneStatus: AVAuthorizationStatus,
        speechStatus: SFSpeechRecognizerAuthorizationStatus
    ) -> [DictationPermissionRow] {
        [
            row(for: .accessibility, status: accessibilityTrusted ? .allowed : .denied),
            row(for: .microphone, status: status(of: microphoneStatus)),
            row(for: .speechRecognition, status: status(of: speechStatus)),
        ]
    }

    /// Reads macOS now. Called only from an explicit Settings refresh.
    static func livePermissionRows() -> [DictationPermissionRow] {
        permissionRows(
            accessibilityTrusted: AXIsProcessTrusted(),
            microphoneStatus: AVCaptureDevice.authorizationStatus(for: .audio),
            speechStatus: SFSpeechRecognizer.authorizationStatus()
        )
    }

    static func status(of status: AVAuthorizationStatus) -> DictationPermissionStatus {
        switch status {
        case .authorized: return .allowed
        case .notDetermined: return .notAsked
        case .denied, .restricted: return .denied
        @unknown default: return .denied
        }
    }

    static func status(of status: SFSpeechRecognizerAuthorizationStatus) -> DictationPermissionStatus {
        switch status {
        case .authorized: return .allowed
        case .notDetermined: return .notAsked
        case .denied, .restricted: return .denied
        @unknown default: return .denied
        }
    }

    /// macOS shows no request of YEN's choosing for Accessibility, so that row
    /// always opens System Settings; the others ask in place until answered.
    static func row(
        for destination: DictationController.PrivacyDestination,
        status: DictationPermissionStatus
    ) -> DictationPermissionRow {
        let name = destination.title
        let action: DictationPermissionRowAction?
        switch status {
        case .allowed:
            action = nil
        case .notAsked:
            action = destination == .accessibility ? .openSystemSettings : .request
        case .denied:
            action = .openSystemSettings
        }

        let statusLabel: String
        switch status {
        case .allowed: statusLabel = "Allowed"
        case .notAsked: statusLabel = "Not Set"
        case .denied: statusLabel = "Not Allowed"
        }

        guard let action else {
            return DictationPermissionRow(
                destination: destination,
                name: name,
                status: status,
                statusLabel: statusLabel,
                action: nil,
                actionTitle: nil,
                actionAccessibilityLabel: nil,
                actionHint: nil
            )
        }
        switch action {
        case .request:
            return DictationPermissionRow(
                destination: destination,
                name: name,
                status: status,
                statusLabel: statusLabel,
                action: .request,
                actionTitle: "Grant",
                actionAccessibilityLabel: "Grant \(name)",
                actionHint: "Asks macOS to allow \(name) for YEN"
            )
        case .openSystemSettings:
            return DictationPermissionRow(
                destination: destination,
                name: name,
                status: status,
                statusLabel: statusLabel,
                action: .openSystemSettings,
                actionTitle: "Open Settings",
                actionAccessibilityLabel: "Open \(name) Settings",
                actionHint: "Opens \(name) in System Settings, Privacy and Security"
            )
        }
    }

    static func permissionSettingsActionPlan(
        for destination: DictationController.PrivacyDestination,
        speechStatus: SFSpeechRecognizerAuthorizationStatus = SFSpeechRecognizer.authorizationStatus(),
        microphoneStatus: AVAuthorizationStatus = AVCaptureDevice.authorizationStatus(for: .audio)
    ) -> DictationController.PermissionSettingsActionPlan {
        switch destination {
        case .accessibility:
            return .promptAccessibilityThenOpenPrivacySettings
        case .speechRecognition:
            return speechStatus == .notDetermined
                ? .requestSpeechRecognitionAuthorization
                : .openPrivacySettings
        case .microphone:
            return microphoneStatus == .notDetermined
                ? .requestMicrophoneAccess
                : .openPrivacySettings
        }
    }

    static func shouldOpenPrivacySettingsAfterSpeechAuthorization(
        _ status: SFSpeechRecognizerAuthorizationStatus
    ) -> Bool {
        status != .authorized
    }

    static func shouldOpenPrivacySettingsAfterMicrophoneAuthorization(_ granted: Bool) -> Bool {
        !granted
    }

    static func missingPrivacyDestinations(
        provider: DictationController.PrivacyDestinationProvider?
    ) -> [DictationController.PrivacyDestination] {
        if let provider {
            return provider()
        }

        var missing: [DictationController.PrivacyDestination] = []

        let speechStatus = SFSpeechRecognizer.authorizationStatus()
        if speechStatus != .authorized {
            missing.append(.speechRecognition)
        }

        let micStatus = AVCaptureDevice.authorizationStatus(for: .audio)
        if micStatus != .authorized {
            missing.append(.microphone)
        }

        if !AXIsProcessTrusted() {
            missing.append(.accessibility)
        }

        return missing
    }
}

/// The one-line terminal toast for a Dictation state that Settings > Dictation
/// shows; its Open Settings action opens that pane.
@MainActor
enum DictationRecoveryToastPolicy {
    private static let seeSettings = "see Settings › \(SettingsPane.dictation.title)"

    static func missingPermissionsMessage(names: [String]) -> String {
        let subject = names.isEmpty ? "permissions" : names.joined(separator: ", ")
        return "Dictation needs \(subject) — \(seeSettings)"
    }

    static func revokedPermissionsMessage(names: [String]) -> String {
        let subject = names.joined(separator: ", ")
        let verb = names.count == 1 ? "is" : "are"
        return "Dictation stopped because \(subject) \(verb) no longer allowed — \(seeSettings)"
    }

    static func localServiceMessage(for issue: DictationController.LocalServiceIssue) -> String {
        switch issue {
        case .recognizerUnavailable:
            return "Dictation is not available on this Mac for your language — \(seeSettings)"
        case .noAudioInput:
            return "Dictation found no audio input device — \(seeSettings)"
        case .microphoneFailed:
            return "Dictation could not start the microphone — \(seeSettings)"
        case .foregroundInstallRequired:
            return "Dictation needs YEN in front to finish installing local speech — \(seeSettings)"
        case .runtimeFailure:
            return "Dictation's local speech service failed — \(seeSettings)"
        }
    }
}
