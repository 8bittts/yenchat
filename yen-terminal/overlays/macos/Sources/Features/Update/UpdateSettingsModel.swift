import Foundation
import Observation

// This file imports Foundation and Observation only, so its pure functions and
// their tests compile and run outside the app. `UpdateController` maps
// Sparkle's `UpdateState` and appcast item onto these values.

/// What the updater is doing, as the Updates section and the titlebar capsule show it.
enum UpdateStateKind: Equatable, Sendable {
    /// No check has finished since launch.
    case idle
    /// The last check found no newer version.
    case current
    case checking
    case available
    /// `fraction` is nil until the download size is known.
    case downloading(fraction: Double?)
    case preparing(fraction: Double)
    /// Downloaded; Sparkle waits for Restart to Update or for the app to quit.
    case ready
    /// The user chose Restart to Update and the app is about to quit.
    case installing
    case failed(message: String)

    /// From the offer to the relaunch, one found version is on screen.
    var namesAnUpdate: Bool {
        switch self {
        case .available, .downloading, .preparing, .ready, .installing: return true
        case .idle, .current, .checking, .failed: return false
        }
    }
}

/// The found update, read from its appcast item.
struct UpdateItemInfo: Equatable, Sendable {
    var version: String
    var date: Date?
    /// The size this Mac downloads: the delta for the installed build, else the full image.
    var downloadBytes: UInt64?
    /// Plain-text notes, already passed through `UpdateNotes.plainText`.
    var notes: String?
}

enum UpdateAction: Equatable, Sendable {
    case checkNow
    case download
    case cancel
    case restart
    case tryAgain

    var title: String {
        switch self {
        case .checkNow: return "Check Now"
        case .download: return "Download"
        case .cancel: return "Cancel"
        case .restart: return "Restart to Update"
        case .tryAgain: return "Try Again"
        }
    }
}

/// The trailing status of the version row.
enum UpdateRowStatus: Equatable, Sendable {
    case none
    /// A green check with "Up to Date".
    case upToDate
    /// Secondary text, such as "Checking…" or "42%".
    case detail(String)
}

/// Everything the Updates section and the titlebar capsule draw for one state.
struct UpdateSettingsPresentation: Equatable, Sendable {
    var title: String
    var hint: String
    var status: UpdateRowStatus
    var action: UpdateAction?
    var actionEnabled: Bool
    /// Set for a failure; the section shows it as a caution line below the action.
    var caution: String?
    var notes: String?
    /// True while an update is known, so "All Release Notes…" is offered.
    var showsAllReleaseNotes: Bool
    var capsuleText: String
    /// The longest text of the current state, so progress does not resize the capsule.
    var capsuleWidthText: String
    var switchHint: String
    var switchEnabled: Bool

    static let sectionTitle = "Updates"
    static let switchTitle = "Check for Updates Automatically"
    static let switchHint =
        "Once a day, YEN asks yen.chat for the newest version. It downloads nothing until you choose Download."
    static let lockedSwitchHint = "Set by auto-update in config.yen."
    static let reattachHint = "YEN restarts and your sessions reattach. The update also installs when you quit YEN."
    static let programsEndHint = "YEN restarts and running programs end. The update also installs when you quit YEN."
    static let upToDateText = "Up to Date"
    static let checkingText = "Checking…"
    static let allReleaseNotesTitle = "All Release Notes…"
    static let allReleaseNotesURL = URL(string: "https://blog.yen.chat/releases")!
    static let failureFallback = "YEN could not finish the update."

    static func make(
        kind: UpdateStateKind,
        installedVersion: String,
        item: UpdateItemInfo?,
        sessionsReattach: Bool,
        checksLockedByConfig: Bool,
        locale: Locale = .current,
        timeZone: TimeZone = .current
    ) -> UpdateSettingsPresentation {
        let installed = installedVersion.isEmpty ? "YEN" : "YEN \(installedVersion)"
        let found = item.map { $0.version.isEmpty ? "YEN Update" : "YEN \($0.version)" } ?? "YEN Update"
        var result = UpdateSettingsPresentation(
            title: installed,
            hint: "",
            status: .none,
            action: nil,
            actionEnabled: true,
            caution: nil,
            notes: nil,
            showsAllReleaseNotes: false,
            capsuleText: "",
            capsuleWidthText: "",
            switchHint: checksLockedByConfig ? lockedSwitchHint : switchHint,
            switchEnabled: !checksLockedByConfig
        )

        switch kind {
        case .idle:
            result.action = .checkNow
        case .current:
            result.status = .upToDate
            result.action = .checkNow
        case .checking:
            result.status = .detail(checkingText)
            result.action = .checkNow
            result.actionEnabled = false
        case .available:
            result.title = "\(found) Is Available"
            result.hint = releaseLine(item, locale: locale, timeZone: timeZone)
            result.action = .download
            result.capsuleText = capsuleAvailable(item)
        case .downloading(let fraction):
            result.title = "Downloading \(found)…"
            result.hint = releaseLine(item, locale: locale, timeZone: timeZone)
            result.action = .cancel
            if let fraction {
                result.status = .detail(percent(fraction))
                result.capsuleText = "Downloading: \(percent(fraction))"
            } else {
                result.capsuleText = "Downloading…"
            }
            result.capsuleWidthText = "Downloading: 100%"
        case .preparing(let fraction):
            result.title = "Preparing \(found)…"
            result.hint = releaseLine(item, locale: locale, timeZone: timeZone)
            result.status = .detail(percent(fraction))
            result.capsuleText = "Preparing: \(percent(fraction))"
            result.capsuleWidthText = "Preparing: 100%"
        case .ready:
            result.title = "\(found) Is Ready"
            result.hint = sessionsReattach ? reattachHint : programsEndHint
            result.action = .restart
            result.capsuleText = "Restart to Update"
        case .installing:
            result.title = "Installing \(found)…"
        case .failed(let message):
            result.caution = message.trimmedOrNil ?? failureFallback
            result.action = .tryAgain
            result.capsuleText = result.caution ?? failureFallback
        }

        if kind.namesAnUpdate {
            result.notes = item?.notes
            result.showsAllReleaseNotes = item != nil
        }
        if result.capsuleWidthText.isEmpty { result.capsuleWidthText = result.capsuleText }
        return result
    }

    /// The capsule text Sparkle's state model has always shown for a found update.
    private static func capsuleAvailable(_ item: UpdateItemInfo?) -> String {
        guard let version = item?.version, !version.isEmpty else { return "Update Available" }
        return "Update Available: \(version)"
    }

    private static func percent(_ fraction: Double) -> String {
        String(format: "%.0f%%", min(1, max(0, fraction)) * 100)
    }

    /// "Released December 20 · 1.2 MB", with either part left out when it is unknown.
    static func releaseLine(_ item: UpdateItemInfo?, locale: Locale, timeZone: TimeZone) -> String {
        guard let item else { return "" }
        var parts: [String] = []
        if let date = item.date {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = timeZone
            let style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: timeZone)
                .month(.wide)
                .day()
            parts.append("Released \(date.formatted(style))")
        }
        if let bytes = item.downloadBytes, bytes > 0 {
            let size = Int64(clamping: bytes).formatted(.byteCount(style: .file).locale(locale))
            parts.append(size)
        }
        return parts.joined(separator: " · ")
    }
}

/// Release notes from the appcast `<description>`, shown as plain text only.
enum UpdateNotes {
    /// In Unicode scalars: one letter can carry any number of marks and still count as 1 character.
    static let maximumLength = 1_200

    /// The text to show, or nil. Only a `plain-text` description is shown, because
    /// the feed is protected by HTTPS alone and HTML would need a web view.
    static func plainText(description: String?, format: String?) -> String? {
        guard let description,
              format?.trimmingCharacters(in: .whitespaces).lowercased() == "plain-text" else { return nil }
        // Feed indentation is dropped below, so read more than the shown part, but never all of it.
        let unified = String(description.unicodeScalars.prefix(maximumLength * 4))
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        var scalars = String.UnicodeScalarView()
        for scalar in unified.unicodeScalars {
            if scalar == "\n" {
                scalars.append(scalar)
            } else if scalar == "\t" {
                scalars.append(" ")
            } else if !CharacterSet.controlCharacters.contains(scalar) {
                scalars.append(scalar)
            }
        }
        let lines = String(scalars)
            .components(separatedBy: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces) }
        var paragraphs: [String] = []
        var current: [String] = []
        for line in lines {
            if line.isEmpty {
                if !current.isEmpty { paragraphs.append(current.joined(separator: " ")) }
                current = []
            } else {
                current.append(line)
            }
        }
        if !current.isEmpty { paragraphs.append(current.joined(separator: " ")) }
        let text = paragraphs.joined(separator: "\n\n")
        guard !text.isEmpty else { return nil }
        guard text.unicodeScalars.count > maximumLength else { return text }
        let cut = String(text.unicodeScalars.prefix(maximumLength))
        let end = cut.lastIndex(where: { $0 == " " || $0 == "\n" }) ?? cut.endIndex
        return cut[..<end].trimmingCharacters(in: .whitespacesAndNewlines) + "…"
    }
}

/// When the titlebar capsule and the menu badge show.
enum UpdateSignal {
    /// The capsule shows for a found, downloading, preparing or ready update, and for a
    /// failure of something the user started, and only after the reveal event.
    static func isVisible(kind: UpdateStateKind, userStarted: Bool, revealed: Bool) -> Bool {
        guard revealed else { return false }
        switch kind {
        case .available, .downloading, .preparing, .ready:
            return true
        case .failed:
            return userStarted
        case .idle, .current, .checking, .installing:
            return false
        }
    }

    /// The badge on "Check for Updates…" counts a known update.
    static func showsMenuBadge(kind: UpdateStateKind) -> Bool {
        switch kind {
        case .available, .downloading, .preparing, .ready:
            return true
        case .idle, .current, .checking, .installing, .failed:
            return false
        }
    }
}

/// Decides when a found update may appear in the titlebar: when YEN next becomes
/// active, when the user opens a window or tab, or when the user acts on updates,
/// never at launch and never because the key window or first responder changed.
struct UpdateSignalGate: Equatable, Sendable {
    private(set) var revealed = false
    private(set) var userStarted = false
    private var hasBeenActive = false

    func isVisible(_ kind: UpdateStateKind) -> Bool {
        UpdateSignal.isVisible(kind: kind, userStarted: userStarted, revealed: revealed)
    }

    mutating func kindChanged(from old: UpdateStateKind, to new: UpdateStateKind) {
        let wasShown = UpdateSignal.isVisible(kind: old, userStarted: userStarted, revealed: true)
        let isShown = UpdateSignal.isVisible(kind: new, userStarted: userStarted, revealed: true)
        // A finding the user did not ask for waits for the next reveal event.
        if !wasShown, isShown, !userStarted { revealed = false }
        switch new {
        case .idle, .current:
            userStarted = false
        case .checking, .available, .downloading, .preparing, .ready, .installing, .failed:
            break
        }
    }

    /// The first activation is the launch itself, so it reveals nothing.
    mutating func appBecameActive() {
        if hasBeenActive { revealed = true }
        hasBeenActive = true
    }

    mutating func windowOrTabOpened() {
        revealed = true
    }

    mutating func userActed() {
        userStarted = true
        revealed = true
    }
}

enum UpdateDownloadSize {
    /// The delta when the feed has one for the installed build, else the full image.
    static func bytes(deltaLength: UInt64?, fullLength: UInt64?) -> UInt64? {
        if let deltaLength, deltaLength > 0 { return deltaLength }
        if let fullLength, fullLength > 0 { return fullLength }
        return nil
    }
}

/// `auto-update` in `config.yen`, as the Updates switch reads it.
enum AutoUpdateConfig {
    struct Effect: Equatable, Sendable {
        /// The value the config forces, or nil when the switch decides.
        var automaticChecks: Bool?
        var isLocked: Bool { automaticChecks != nil }
    }

    /// `download` acts as `check`: nothing downloads before the user presses Download.
    static func effective(_ rawValue: String?) -> Effect {
        switch rawValue?.trimmingCharacters(in: .whitespaces).lowercased() {
        case "off": return Effect(automaticChecks: false)
        case "check", "download": return Effect(automaticChecks: true)
        default: return Effect(automaticChecks: nil)
        }
    }
}

/// The state the Updates section and the titlebar capsule read. Main thread only,
/// like `UpdateViewModel`; `UpdateController` feeds it and performs its actions.
@Observable
final class UpdateSettingsModel {
    private(set) var kind: UpdateStateKind = .idle
    private(set) var item: UpdateItemInfo?
    private(set) var automaticChecks: Bool
    private(set) var automaticChecksLocked = false
    private(set) var signalVisible = false
    private(set) var showsMenuBadge = false

    @ObservationIgnored let installedVersion: String
    @ObservationIgnored private var gate = UpdateSignalGate()
    @ObservationIgnored var perform: (UpdateAction) -> Void = { _ in }
    @ObservationIgnored var writeAutomaticChecks: (Bool) -> Void = { _ in }
    @ObservationIgnored var openReleaseNotes: () -> Void = {}
    @ObservationIgnored var openSettings: () -> Void = {}

    init(installedVersion: String, automaticChecks: Bool) {
        self.installedVersion = installedVersion
        self.automaticChecks = automaticChecks
    }

    func presentation(sessionsReattach: Bool) -> UpdateSettingsPresentation {
        .make(
            kind: kind,
            installedVersion: installedVersion,
            item: item,
            sessionsReattach: sessionsReattach,
            checksLockedByConfig: automaticChecksLocked
        )
    }

    /// The capsule text does not depend on Keep Sessions Running.
    var capsule: UpdateSettingsPresentation { presentation(sessionsReattach: false) }

    func show(_ newKind: UpdateStateKind, item newItem: UpdateItemInfo?) {
        gate.kindChanged(from: kind, to: newKind)
        if kind != newKind { kind = newKind }
        if item != newItem { item = newItem }
        refreshSignal()
    }

    /// A button in the section or a menu command.
    func run(_ action: UpdateAction) {
        userActed()
        perform(action)
    }

    func userActed() {
        gate.userActed()
        refreshSignal()
    }

    func appBecameActive() {
        gate.appBecameActive()
        refreshSignal()
    }

    func windowOrTabOpened() {
        gate.windowOrTabOpened()
        refreshSignal()
    }

    /// The switch: the app writes Sparkle's preference only when the user moves it.
    func setAutomaticChecks(_ on: Bool) {
        guard !automaticChecksLocked, on != automaticChecks else { return }
        automaticChecks = on
        writeAutomaticChecks(on)
    }

    /// Reflects Sparkle's current value and whether `config.yen` sets it.
    func reflect(automaticChecks on: Bool, locked: Bool) {
        if automaticChecks != on { automaticChecks = on }
        if automaticChecksLocked != locked { automaticChecksLocked = locked }
    }

    private func refreshSignal() {
        let visible = gate.isVisible(kind)
        if signalVisible != visible { signalVisible = visible }
        let badge = UpdateSignal.showsMenuBadge(kind: kind)
        if showsMenuBadge != badge { showsMenuBadge = badge }
    }
}
