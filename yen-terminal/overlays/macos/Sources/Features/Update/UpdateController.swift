import Sparkle
import Cocoa
import Combine
import Observation

/// Owns Sparkle's updater and YEN's user driver, and feeds the Updates section
/// in Settings > General, which is the only update window. The titlebar
/// capsule and the badge on "Check for Updates…" open that section.
class UpdateController {
    private(set) var updater: SPUUpdater
    private let userDriver: YENUpdateDriver
    private var sessionObservation: AnyCancellable?
    private var stateObservation: AnyCancellable?
    /// Set by "Check for Updates…": a found update or a failure opens Settings.
    private var awaitingManualResult = false
    /// The last check ended on the current version, so idle reads "Up to Date".
    private var lastCheckFoundCurrent = false
    private var shownItem: (item: SUAppcastItem, info: UpdateItemInfo)?
    /// Set by the verify-copy fixture, which feeds the section itself.
    private var fixtureActive = false

    let settingsModel: UpdateSettingsModel

    var viewModel: UpdateViewModel {
        userDriver.viewModel
    }

    /// Asks before Restart to Update ends a running program, and runs the
    /// restart unless the user cancels. It must ask before Sparkle gets its
    /// answer: from then on the update can no longer wait. A test replaces it.
    var askBeforeRestart: (@escaping () -> Void) -> Void = { restart in
        MainActor.assumeIsolated { AppDelegate.shared?.confirmRestart(restart) }
    }

    /// True after an accepted Restart to Update, so quitting asks no second question.
    var shouldTerminateWithoutWarning: Bool {
        viewModel.state.shouldTerminateWithoutWarning
    }

    /// A test supplies an updater whose sessions it controls.
    init(makeUpdater: (YENUpdateDriver) -> SPUUpdater = UpdateController.liveUpdater) {
        let hostBundle = Bundle.main
        let driver = YENUpdateDriver(viewModel: .init(), hostBundle: hostBundle)
        self.userDriver = driver
        self.updater = makeUpdater(driver)
        settingsModel = UpdateSettingsModel(
            installedVersion: hostBundle.infoDictionary?["CFBundleShortVersionString"] as? String ?? "",
            automaticChecks: updater.automaticallyChecksForUpdates
        )
        settingsModel.perform = { [weak self] action in self?.perform(action) }
        settingsModel.writeAutomaticChecks = { [weak self] on in
            self?.updater.automaticallyChecksForUpdates = on
        }
        settingsModel.openReleaseNotes = {
            NSWorkspace.shared.open(UpdateSettingsPresentation.allReleaseNotesURL)
        }
        settingsModel.openSettings = {
            MainActor.assumeIsolated { SettingsController.shared.show(pane: .general) }
        }
        driver.onCurrentVersion = { [weak self] in self?.noteCurrentVersion() }
        driver.onRetry = { [weak self] in self?.startCheck(fromMenu: false) }
        stateObservation = viewModel.$state.dropFirst().sink { [weak self] state in
            self?.stateChanged(state)
        }
    }

    private static func liveUpdater(driver: YENUpdateDriver) -> SPUUpdater {
        SPUUpdater(hostBundle: .main, applicationBundle: .main, userDriver: driver, delegate: driver)
    }

    /// Start the updater. A failure shows in the Updates section with Try Again.
    func startUpdater() {
        do {
            try updater.start()
        } catch {
            userDriver.viewModel.state = .error(.init(
                error: error,
                retry: { [weak self] in
                    self?.userDriver.viewModel.state = .idle
                    self?.startUpdater()
                },
                dismiss: { [weak self] in
                    self?.userDriver.viewModel.state = .idle
                }
            ))
        }
    }

    /// "Check for Updates…" in the app menu. A check that finds nothing shows the
    /// quiet titlebar notice and keeps focus; a found update or a failure, or any
    /// state already under way, opens the Updates section.
    func checkForUpdates() {
        settingsModel.userActed()
        guard viewModel.state == .idle else {
            if case .checking = viewModel.state { return }
            settingsModel.openSettings()
            return
        }
        startCheck(fromMenu: true)
    }

    /// The `auto-update` key in `config.yen` sets the switch and locks it.
    func applyConfiguredAutomaticChecks(_ effect: AutoUpdateConfig.Effect) {
        if let forced = effect.automaticChecks, updater.automaticallyChecksForUpdates != forced {
            updater.automaticallyChecksForUpdates = forced
        }
        let current = updater.automaticallyChecksForUpdates
        DispatchQueue.main.async { [weak self] in
            self?.settingsModel.reflect(automaticChecks: current, locked: effect.isLocked)
        }
    }

    /// Puts the badge on "Check for Updates…" while an update is known.
    func bindMenuBadge(to item: NSMenuItem?) {
        guard let item else { return }
        let settings = settingsModel
        observeUpdateSignal({ [weak item] in item == nil ? nil : settings.showsMenuBadge }) { [weak item] showsBadge in
            MainActor.assumeIsolated {
                item?.badge = showsBadge ? .updates(count: 1) : nil
            }
        }
    }

    /// Records a check that ended on the current version.
    func noteCurrentVersion() {
        lastCheckFoundCurrent = true
        settingsModel.show(.current, item: nil)
    }

    /// Every caller is a press by the user, and Try Again passes through idle, which ends the last one.
    private func startCheck(fromMenu: Bool) {
        settingsModel.userActed()
        awaitingManualResult = fromMenu
        if updater.sessionInProgress {
            // Sparkle may still be acknowledging an error or finishing a background check.
            // A later press replaces an earlier one that still waits.
            sessionObservation = updater.publisher(for: \.sessionInProgress)
                .filter { !$0 }.first().receive(on: DispatchQueue.main)
                .sink { [weak self] _ in
                    guard let self else { return }
                    self.sessionObservation = nil
                    if self.viewModel.state == .idle { self.startCheck(fromMenu: fromMenu) }
                }
            return
        }
        userDriver.announcesCurrentVersion = fromMenu
        updater.checkForUpdates()
    }

    private func perform(_ action: UpdateAction) {
        guard action == .restart else { return carryOut(action) }
        askBeforeRestart { [weak self] in
            // Sparkle takes 1 answer, and the update can end while the question is open.
            guard let self, self.settingsModel.kind == .ready else { return }
            self.carryOut(action)
        }
    }

    private func carryOut(_ action: UpdateAction) {
        if fixtureActive {
            performFixture(action)
            return
        }
        switch action {
        case .checkNow:
            if viewModel.state == .idle { startCheck(fromMenu: false) }
        case .download, .restart:
            viewModel.state.confirm()
        case .cancel:
            viewModel.state.cancel()
        case .tryAgain:
            if case let .error(failure) = viewModel.state {
                failure.retry()
            } else if viewModel.state == .idle {
                startCheck(fromMenu: false)
            }
        }
    }

    private func stateChanged(_ state: UpdateState) {
        guard !fixtureActive else { return }
        // The running session has a result, so it answers a check that waited for its end.
        if state != .idle { sessionObservation = nil }
        switch state {
        case .idle, .notFound, .permissionRequest:
            break
        default:
            lastCheckFoundCurrent = false
        }
        let kind = Self.kind(of: state, lastCheckFoundCurrent: lastCheckFoundCurrent)
        settingsModel.show(kind, item: kind.namesAnUpdate ? info(Self.item(of: state) ?? userDriver.foundItem) : nil)

        switch state {
        case .idle:
            awaitingManualResult = false
        case .updateAvailable, .error:
            openSettingsForManualResult()
        case let .installing(installing) where installing.appcastItem != nil:
            openSettingsForManualResult()
        default:
            break
        }
    }

    private func openSettingsForManualResult() {
        guard awaitingManualResult else { return }
        awaitingManualResult = false
        settingsModel.openSettings()
    }

    static func kind(of state: UpdateState, lastCheckFoundCurrent: Bool) -> UpdateStateKind {
        switch state {
        case .idle, .permissionRequest:
            return lastCheckFoundCurrent ? .current : .idle
        case .notFound:
            return .current
        case .checking:
            return .checking
        case .updateAvailable:
            return .available
        case let .downloading(download):
            guard let expected = download.expectedLength, expected > 0 else { return .downloading(fraction: nil) }
            return .downloading(fraction: min(1, Double(download.progress) / Double(expected)))
        case let .extracting(extracting):
            return .preparing(fraction: extracting.progress)
        case let .installing(installing):
            return installing.appcastItem != nil ? .ready : .installing
        case let .error(failure):
            return .failed(message: failure.error.localizedDescription)
        }
    }

    private static func item(of state: UpdateState) -> SUAppcastItem? {
        switch state {
        case let .updateAvailable(available): return available.appcastItem
        case let .installing(installing): return installing.appcastItem
        default: return nil
        }
    }

    /// The found item as the section shows it; Sparkle's shared empty item names nothing.
    /// A download reports each piece of data, so the notes are read once for each item.
    private func info(_ item: SUAppcastItem?) -> UpdateItemInfo? {
        guard let item, item !== SUAppcastItem.empty() else { return nil }
        if let shownItem, shownItem.item === item { return shownItem.info }
        let installedBuild = Bundle.main.infoDictionary?["CFBundleVersion"] as? String
        let delta = installedBuild.flatMap { item.deltaUpdates?[$0]?.contentLength }
        let info = UpdateItemInfo(
            version: item.displayVersionString,
            date: item.date,
            downloadBytes: UpdateDownloadSize.bytes(deltaLength: delta, fullLength: item.contentLength),
            notes: UpdateNotes.plainText(description: item.itemDescription, format: item.itemDescriptionFormat)
        )
        shownItem = (item, info)
        return info
    }

    // MARK: - Verify-copy fixture

    /// Draws one fixed state in the verify copy so each row can be checked in a
    /// running app without a release. It applies only under the bundle id the
    /// delegate's install guard uses, and the updater does not start.
    func applyVerifyFixture() -> Bool {
        guard Bundle.main.bundleIdentifier == "com.yenchat.yenverify",
              let name = ProcessInfo.processInfo.environment["YEN_UPDATE_FIXTURE"],
              let kind = Self.fixtureKind(name) else { return false }
        fixtureActive = true
        showFixture(kind)
        return true
    }

    static let fixtureNotes = """
        Updates now wait in Settings > General until you choose Download.

        Restart to Update installs the downloaded version and reopens your windows.
        """

    static func fixtureKind(_ name: String) -> UpdateStateKind? {
        switch name {
        case "available": return .available
        case "downloading": return .downloading(fraction: 0.42)
        case "preparing": return .preparing(fraction: 0.8)
        case "ready": return .ready
        case "error": return .failed(message: "YEN could not reach yen.chat.")
        case "current": return .current
        default: return nil
        }
    }

    private func showFixture(_ kind: UpdateStateKind) {
        let item = UpdateItemInfo(
            version: "2.001",
            date: Date(timeIntervalSince1970: 1_797_768_000),
            downloadBytes: 1_200_000,
            notes: Self.fixtureNotes
        )
        viewModel.state = Self.fixtureState(kind)
        settingsModel.show(kind, item: kind.namesAnUpdate ? item : nil)
    }

    /// The state behind `kind`, from which the capsule draws its icon.
    static func fixtureState(_ kind: UpdateStateKind) -> UpdateState {
        switch kind {
        case .idle, .current, .checking:
            return .idle
        case .available:
            return .updateAvailable(.init(appcastItem: .empty(), reply: { _ in }))
        case let .downloading(fraction):
            return .downloading(.init(cancel: {}, expectedLength: fraction == nil ? nil : 100, progress: UInt64((fraction ?? 0) * 100)))
        case let .preparing(fraction):
            return .extracting(.init(progress: fraction))
        case .ready:
            return .installing(.init(appcastItem: .empty(), retryTerminatingApplication: {}))
        case .installing:
            return .installing(.init(appcastItem: nil, retryTerminatingApplication: {}))
        case let .failed(message):
            return .error(.init(error: NSError(domain: "fixture", code: 1, userInfo: [NSLocalizedDescriptionKey: message]), retry: {}, dismiss: {}))
        }
    }

    /// Each button moves the fixture to the state the real action leads to.
    private func performFixture(_ action: UpdateAction) {
        switch action {
        case .checkNow: showFixture(.current)
        case .download: showFixture(.downloading(fraction: 0.42))
        case .cancel: showFixture(.available)
        case .restart: showFixture(.installing)
        case .tryAgain: showFixture(.current)
        }
    }
}

/// Calls `apply` with `read()` now and again after each change to what `read`
/// observes. It stops once `read` returns nil, which a reader does when its owner is gone.
func observeUpdateSignal<Value>(_ read: @escaping () -> Value?, apply: @escaping (Value) -> Void) {
    let value = withObservationTracking(read) {
        DispatchQueue.main.async { observeUpdateSignal(read, apply: apply) }
    }
    guard let value else { return }
    apply(value)
}
