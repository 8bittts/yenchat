import AppKit
import Foundation
import Sparkle
import Testing
@testable import YEN

struct UpdateStateTests {
    @MainActor @Test func retryAcknowledgesTheFailedSparkleSession() throws {
        final class TestDriver: UpdateDriver {
            override var hasUnobtrusiveTarget: Bool { true }
        }
        let model = UpdateViewModel()
        var driver: TestDriver? = TestDriver(viewModel: model, hostBundle: .main)
        var acknowledgements = 0
        driver?.showUpdaterError(NSError(domain: NSURLErrorDomain, code: NSURLErrorTimedOut)) {
            acknowledgements += 1
        }
        guard case .error(let failure) = model.state else {
            Issue.record("The failed check must offer Retry.")
            return
        }
        // Release the driver so the scheduled retry cannot start another update in the test host.
        driver = nil
        failure.retry()
        #expect(acknowledgements == 1)
    }

    @MainActor @Test func verificationHostCannotInstallTheProductionApp() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        for id in ["com.yenchat.yenverify", "com.yenchat.yen"] {
            let bundleURL = root.appendingPathComponent(id + ".app")
            let contents = bundleURL.appendingPathComponent("Contents")
            try FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
            let plist = ["CFBundleIdentifier": id, "CFBundleVersion": "1", "CFBundleName": "Fixture", "CFBundlePackageType": "APPL"]
            try PropertyListEncoder().encode(plist).write(to: contents.appendingPathComponent("Info.plist"))
            let host = try #require(Bundle(url: bundleURL))
            let driver = UpdateDriver(viewModel: UpdateViewModel(), hostBundle: host)
            let updater = SPUUpdater(hostBundle: host, applicationBundle: host, userDriver: driver, delegate: driver)
            let validate = { try driver.updater(updater, shouldProceedWithUpdate: .empty(), updateCheck: .updates) }
            if id == "com.yenchat.yenverify" {
                #expect(throws: CocoaError.self) { try validate() }
            } else {
                try validate()
            }
        }
    }

    /// Sparkle's reply, recorded from the closure the driver holds.
    private final class Replies: @unchecked Sendable {
        var choices: [SPUUserUpdateChoice] = []
    }

    @MainActor @Test func theYENDriverNeverHandsAStateToSparklesWindows() {
        // With no terminal window the inherited driver falls back to Sparkle's
        // standard windows; YEN's Settings section needs no terminal window.
        let driver = YENUpdateDriver(viewModel: UpdateViewModel(), hostBundle: .main)
        #expect(driver.hasUnobtrusiveTarget)
    }

    @MainActor @Test func theReadyReplyIsHeldUntilRestartToUpdate() {
        let model = UpdateViewModel()
        let driver = YENUpdateDriver(viewModel: model, hostBundle: .main)
        let replies = Replies()
        driver.showReady { replies.choices.append($0) }
        #expect(replies.choices.isEmpty, "Nothing installs before the user presses Restart to Update")
        guard case .installing(let ready) = model.state else {
            Issue.record("A downloaded update must wait in the ready state")
            return
        }
        #expect(ready.appcastItem != nil)
        #expect(!model.state.shouldTerminateWithoutWarning, "A plain quit still asks before it ends sessions")
        model.state.confirm()
        #expect(replies.choices == [.install])
        #expect(model.state.shouldTerminateWithoutWarning)
    }

    /// A real item, distinct from Sparkle's shared empty item.
    static func foundItem(version: String) -> SUAppcastItem? {
        SUAppcastItem(dictionary: [
            "title": "YEN \(version)",
            "sparkle:version": version.replacingOccurrences(of: ".", with: ""),
            "sparkle:shortVersionString": version,
            "enclosure": ["url": "https://yen.chat/fixture.dmg", "length": "1"],
        ])
    }

    @MainActor @Test func theFoundItemNamesTheReadyUpdate() throws {
        let model = UpdateViewModel()
        let driver = YENUpdateDriver(viewModel: model, hostBundle: .main)
        let item = try #require(Self.foundItem(version: "2.001"))
        driver.rememberFoundItem(item)
        driver.showReady { _ in }
        guard case .installing(let ready) = model.state else {
            Issue.record("Expected the ready state")
            return
        }
        #expect(ready.appcastItem === item)
        #expect(ready.appcastItem?.displayVersionString == "2.001")
        driver.dismissUpdateInstallation()
        #expect(model.state == .idle)
        #expect(driver.foundItem == nil, "A finished session forgets its item")
    }

    /// Ready promises that Restart to Update installs at once and that a quit installs too.
    /// Only the installing stage keeps both promises: a downloaded update is not extracted yet.
    @Test func onlyAnUpdateThatWaitsForAQuitOpensReady() {
        #expect(!YENUpdateDriver.opensReady(.notDownloaded))
        #expect(!YENUpdateDriver.opensReady(.downloaded))
        #expect(YENUpdateDriver.opensReady(.installing))
    }

    @MainActor @Test func installedAndRelaunchedEndsTheSessionWithoutSparklesAlert() {
        let model = UpdateViewModel()
        let driver = YENUpdateDriver(viewModel: model, hostBundle: .main)
        model.state = .installing(.init(appcastItem: nil, retryTerminatingApplication: {}))
        var acknowledgements = 0
        driver.showUpdateInstalledAndRelaunched(false) { acknowledgements += 1 }
        #expect(acknowledgements == 1)
        #expect(model.state == .idle)
    }

    @MainActor @Test func aCurrentVersionReportsAndAcknowledges() {
        let model = UpdateViewModel()
        let driver = YENUpdateDriver(viewModel: model, hostBundle: .main)
        driver.announcesCurrentVersion = false
        var current = 0
        driver.onCurrentVersion = { current += 1 }
        var acknowledgements = 0
        let latest = NSError(domain: SUSparkleErrorDomain, code: 1001, userInfo: [
            SPUNoUpdateFoundReasonKey: NSNumber(value: SPUNoUpdateFoundReason.onLatestVersion.rawValue),
        ])
        driver.showUpdateNotFoundWithError(latest) { acknowledgements += 1 }
        #expect(acknowledgements == 1 && current == 1)
        #expect(model.state == .idle)
    }

    @MainActor @Test func anotherNoUpdateReasonBecomesAnErrorWithTheSessionEnded() {
        let model = UpdateViewModel()
        let driver = YENUpdateDriver(viewModel: model, hostBundle: .main)
        var acknowledgements = 0
        let tooOld = NSError(domain: SUSparkleErrorDomain, code: 1001, userInfo: [
            SPUNoUpdateFoundReasonKey: NSNumber(value: SPUNoUpdateFoundReason.systemIsTooOld.rawValue),
            NSLocalizedDescriptionKey: "Your macOS is too old for the newest YEN.",
        ])
        driver.showUpdateNotFoundWithError(tooOld) { acknowledgements += 1 }
        #expect(acknowledgements == 1, "No session may stay open waiting on a hidden notice")
        guard case .error(let failure) = model.state else {
            Issue.record("The reason must reach the Updates section")
            return
        }
        #expect(failure.error.localizedDescription == "Your macOS is too old for the newest YEN.")
    }

    @MainActor @Test func anUpdaterErrorEndsTheSessionAndStaysForTryAgain() {
        let model = UpdateViewModel()
        let driver = YENUpdateDriver(viewModel: model, hostBundle: .main)
        var acknowledgements = 0
        driver.showUpdaterError(NSError(domain: NSURLErrorDomain, code: NSURLErrorNotConnectedToInternet)) {
            acknowledgements += 1
        }
        #expect(acknowledgements == 1, "A held error session would stop the daily check")
        driver.dismissUpdateInstallation()
        guard case .error = model.state else {
            Issue.record("The failure must stay in the Updates section after the session ends")
            return
        }
        driver.reportCurrentVersion()
        #expect(model.state == .idle, "A later check that finds the current version clears the failure")
    }

    @Test func idleEquality() {
        let state1: UpdateState = .idle
        let state2: UpdateState = .idle
        #expect(state1 == state2)
    }

    @Test func checkingEquality() {
        let state1: UpdateState = .checking(.init(cancel: {}))
        let state2: UpdateState = .checking(.init(cancel: {}))
        #expect(state1 == state2)
    }

    @Test func notFoundEquality() {
        let state1: UpdateState = .notFound(.init(acknowledgement: {}))
        let state2: UpdateState = .notFound(.init(acknowledgement: {}))
        #expect(state1 == state2)
    }

    @Test func installingEquality() {
        let state1: UpdateState = .installing(.init(retryTerminatingApplication: {}))
        let state2: UpdateState = .installing(.init(retryTerminatingApplication: {}))
        #expect(state1 == state2)
    }

    @Test func permissionRequestEquality() {
        let request1 = SPUUpdatePermissionRequest(systemProfile: [])
        let request2 = SPUUpdatePermissionRequest(systemProfile: [])
        let state1: UpdateState = .permissionRequest(.init(request: request1, reply: { _ in }))
        let state2: UpdateState = .permissionRequest(.init(request: request2, reply: { _ in }))
        #expect(state1 == state2)
    }

    @Test func downloadingEqualityWithSameProgress() {
        let state1: UpdateState = .downloading(.init(cancel: {}, expectedLength: 1000, progress: 500))
        let state2: UpdateState = .downloading(.init(cancel: {}, expectedLength: 1000, progress: 500))
        #expect(state1 == state2)
    }

    @Test func downloadingInequalityWithDifferentProgress() {
        let state1: UpdateState = .downloading(.init(cancel: {}, expectedLength: 1000, progress: 500))
        let state2: UpdateState = .downloading(.init(cancel: {}, expectedLength: 1000, progress: 600))
        #expect(state1 != state2)
    }

    @Test func downloadingInequalityWithDifferentExpectedLength() {
        let state1: UpdateState = .downloading(.init(cancel: {}, expectedLength: 1000, progress: 500))
        let state2: UpdateState = .downloading(.init(cancel: {}, expectedLength: 2000, progress: 500))
        #expect(state1 != state2)
    }

    @Test func downloadingEqualityWithNilExpectedLength() {
        let state1: UpdateState = .downloading(.init(cancel: {}, expectedLength: nil, progress: 500))
        let state2: UpdateState = .downloading(.init(cancel: {}, expectedLength: nil, progress: 500))
        #expect(state1 == state2)
    }

    @Test func extractingEqualityWithSameProgress() {
        let state1: UpdateState = .extracting(.init(progress: 0.5))
        let state2: UpdateState = .extracting(.init(progress: 0.5))
        #expect(state1 == state2)
    }

    @Test func extractingInequalityWithDifferentProgress() {
        let state1: UpdateState = .extracting(.init(progress: 0.5))
        let state2: UpdateState = .extracting(.init(progress: 0.6))
        #expect(state1 != state2)
    }

    @Test func errorEqualityWithSameDescription() {
        let error1 = NSError(domain: "Test", code: 1, userInfo: [NSLocalizedDescriptionKey: "Error message"])
        let error2 = NSError(domain: "Test", code: 2, userInfo: [NSLocalizedDescriptionKey: "Error message"])
        let state1: UpdateState = .error(.init(error: error1, retry: {}, dismiss: {}))
        let state2: UpdateState = .error(.init(error: error2, retry: {}, dismiss: {}))
        #expect(state1 == state2)
    }

    @Test func errorInequalityWithDifferentDescription() {
        let error1 = NSError(domain: "Test", code: 1, userInfo: [NSLocalizedDescriptionKey: "Error 1"])
        let error2 = NSError(domain: "Test", code: 1, userInfo: [NSLocalizedDescriptionKey: "Error 2"])
        let state1: UpdateState = .error(.init(error: error1, retry: {}, dismiss: {}))
        let state2: UpdateState = .error(.init(error: error2, retry: {}, dismiss: {}))
        #expect(state1 != state2)
    }

    @Test func differentStatesAreNotEqual() {
        let state1: UpdateState = .idle
        let state2: UpdateState = .checking(.init(cancel: {}))
        #expect(state1 != state2)
    }

    @Test(
        arguments: [
            (UpdateState.idle, true),
            (.installing(.init(appcastItem: .empty(), retryTerminatingApplication: {})), true),
            (.checking(.init(cancel: {})), false),
            (.installing(.init(retryTerminatingApplication: {})), false)
        ]
    )
    func isHidden(_ state: UpdateState, expected: Bool) {
        #expect(state.isHidden == expected)
    }

    // A silently auto-installed update (carrying an appcastItem) must NOT
    // terminate without warning; only a manually-triggered install may.
    @Test(
        arguments: [
            (UpdateState.idle, false),
            (.installing(.init(appcastItem: .empty(), retryTerminatingApplication: {})), false),
            (.installing(.init(retryTerminatingApplication: {})), true)
        ]
    )
    func shouldTerminateWithoutWarning(_ state: UpdateState, expected: Bool) {
        #expect(state.shouldTerminateWithoutWarning == expected)
    }

    @MainActor @Test func thePaletteOffersCancelOnlyForACheckAnOfferOrADownload() {
        let offered: [UpdateState] = [
            .checking(.init(cancel: {})),
            .updateAvailable(.init(appcastItem: .empty(), reply: { _ in })),
            .downloading(.init(cancel: {}, expectedLength: nil, progress: 0)),
        ]
        let notOffered: [UpdateState] = [
            .idle,
            .notFound(.init(acknowledgement: {})),
            .error(.init(error: NSError(domain: "test", code: 1), retry: {}, dismiss: {})),
            .extracting(.init(progress: 0.5)),
            .installing(.init(appcastItem: .empty(), retryTerminatingApplication: {})),
        ]
        for state in offered {
            #expect(TerminalCommandPaletteView.offersCancel(for: state))
        }
        for state in notOffered {
            #expect(!TerminalCommandPaletteView.offersCancel(for: state))
        }
    }

    @MainActor @Test func thePaletteOffersADownloadThenARestartAndNothingBetween() {
        let titles = [
            UpdateState.updateAvailable(.init(appcastItem: .empty(), reply: { _ in })),
            .downloading(.init(cancel: {}, expectedLength: nil, progress: 0)),
            .extracting(.init(progress: 0.5)),
            .installing(.init(appcastItem: .empty(), retryTerminatingApplication: {})),
        ].map { TerminalCommandPaletteView.updateActionCopy(for: $0)?.title }

        #expect(titles == ["Download Update", nil, nil, "Restart to Update"])
    }

    @MainActor @Test func thePaletteRowsAreTheSectionsActions() {
        #expect(TerminalCommandPaletteView.updateActionCopy(
            for: .updateAvailable(.init(appcastItem: .empty(), reply: { _ in })))?.action == .download)
        #expect(TerminalCommandPaletteView.updateActionCopy(
            for: .installing(.init(appcastItem: .empty(), retryTerminatingApplication: {})))?.action == .restart)
    }

    /// A failure's text comes from Sparkle or macOS and has no length limit. The capsule
    /// keeps the tabs' room; its tooltip and the Updates section carry the whole text.
    @MainActor @Test func aLongFailureLeavesRoomForTheTabs() {
        let failure = "An error occurred in retrieving update information. Please try again later."
        #expect(UpdateTab.textWidth(for: failure) <= 240)
        let known = ("Update Available: 2.001" as NSString).size(withAttributes: [.font: UpdateTab.titleFont])
        #expect(UpdateTab.textWidth(for: "Update Available: 2.001") == ceil(known.width), "A known update is never cut")
    }
}

/// `UpdateController` maps Sparkle's state onto the Updates section. Restart to
/// Update asks before Sparkle may install, and every quit is left to Sparkle.
@MainActor
struct UpdateControllerTests {
    /// Sparkle's updater with its network calls replaced, so a test decides when a session runs.
    private final class FakeUpdater: SPUUpdater {
        var checks = 0
        private var running = false
        override var sessionInProgress: Bool { running }
        override func checkForUpdates() { checks += 1 }

        func setSession(_ on: Bool) {
            willChangeValue(for: \.sessionInProgress)
            running = on
            didChangeValue(for: \.sessionInProgress)
        }
    }

    private struct Fixture {
        let controller: UpdateController
        let updater: FakeUpdater
        let driver: YENUpdateDriver
        let opened: () -> Int
    }

    private func fixture() throws -> Fixture {
        final class Count { var value = 0 }
        var driver: YENUpdateDriver?
        let controller = UpdateController {
            driver = $0
            return FakeUpdater(hostBundle: .main, applicationBundle: .main, userDriver: $0, delegate: $0)
        }
        let count = Count()
        controller.settingsModel.openSettings = { count.value += 1 }
        return Fixture(controller: controller, updater: try #require(controller.updater as? FakeUpdater),
                       driver: try #require(driver), opened: { count.value })
    }

    private func settle() async throws { try await Task.sleep(for: .milliseconds(50)) }

    @Test func aSecondFailureAfterTryAgainShowsInTheTitlebarToo() async throws {
        let f = try fixture()
        f.controller.settingsModel.run(.checkNow)
        #expect(f.updater.checks == 1)
        let offline = NSError(domain: NSURLErrorDomain, code: NSURLErrorNotConnectedToInternet)
        f.driver.showUpdaterError(offline) {}
        #expect(f.controller.settingsModel.signalVisible)
        f.controller.settingsModel.run(.tryAgain)
        try await settle()
        #expect(f.updater.checks == 2)
        f.controller.viewModel.state = .checking(.init(cancel: {}))
        f.driver.showUpdaterError(offline) {}
        #expect(f.controller.settingsModel.signalVisible, "The user started this check as well")
    }

    @Test func aManualCheckThatJoinsABackgroundCheckGetsItsResultAndStartsNoOther() async throws {
        let f = try fixture()
        f.updater.setSession(true)
        f.controller.checkForUpdates()
        #expect(f.updater.checks == 0, "Sparkle runs one session at a time")
        let item = try #require(UpdateStateTests.foundItem(version: "2.001"))
        f.controller.viewModel.state = .updateAvailable(.init(appcastItem: item, reply: { _ in }))
        #expect(f.opened() == 1, "The user asked, so the found update opens the Updates section")
        // The user downloads, then cancels: the session ends, and nothing may start again.
        f.controller.viewModel.state = .downloading(.init(cancel: {}, expectedLength: nil, progress: 0))
        f.controller.viewModel.state = .idle
        f.updater.setSession(false)
        try await settle()
        #expect(f.updater.checks == 0)
        #expect(f.opened() == 1)
    }

    @Test func aManualCheckRunsAfterABackgroundCheckThatFoundNothing() async throws {
        let f = try fixture()
        f.updater.setSession(true)
        f.controller.checkForUpdates()
        f.updater.setSession(false)
        try await settle()
        #expect(f.updater.checks == 1)
    }

    @Test func aFoundUpdateFeedsTheUpdatesSection() throws {
        let controller = UpdateController()
        let item = try #require(UpdateStateTests.foundItem(version: "2.001"))
        controller.viewModel.state = .updateAvailable(.init(appcastItem: item, reply: { _ in }))
        #expect(controller.settingsModel.kind == .available)
        #expect(controller.settingsModel.item?.version == "2.001")
        #expect(controller.settingsModel.showsMenuBadge)
        #expect(!controller.settingsModel.signalVisible, "A found update waits for the next activation")
    }

    @Test func aHeldReadyReplyIsTheReadyRowAndARestartIsInstalling() throws {
        let controller = UpdateController()
        let item = try #require(UpdateStateTests.foundItem(version: "2.001"))
        var installs = 0
        controller.viewModel.state = .installing(.init(appcastItem: item, retryTerminatingApplication: { installs += 1 }))
        var accept: [() -> Void] = []
        controller.askBeforeRestart = { accept.append($0) }
        #expect(controller.settingsModel.kind == .ready)
        controller.settingsModel.run(.restart)
        controller.settingsModel.run(.restart)
        try #require(accept.count == 2)
        #expect(installs == 0, "Sparkle waits while the question is open")
        #expect(controller.settingsModel.kind == .ready, "A Cancel leaves the row as it is")
        #expect(!controller.shouldTerminateWithoutWarning, "A quit still asks")
        for answer in accept { answer() }
        #expect(installs == 1, "Sparkle takes 1 answer")
        #expect(controller.settingsModel.kind == .installing)
        #expect(controller.shouldTerminateWithoutWarning)
    }

    @Test func anAnswerAfterTheUpdateEndedInstallsNothing() throws {
        let controller = UpdateController()
        let item = try #require(UpdateStateTests.foundItem(version: "2.001"))
        var replies = 0
        var accept: () -> Void = {}
        controller.askBeforeRestart = { accept = $0 }
        controller.viewModel.state = .installing(.init(appcastItem: item, retryTerminatingApplication: { replies += 1 }))
        controller.settingsModel.run(.restart)
        controller.viewModel.state = .updateAvailable(.init(appcastItem: item, reply: { _ in replies += 1 }))
        accept()
        #expect(replies == 0, "The answer was about a restart, not about a download")
        #expect(controller.settingsModel.kind == .available)
    }

    @Test func downloadProgressBecomesAFraction() {
        let controller = UpdateController()
        controller.viewModel.state = .downloading(.init(cancel: {}, expectedLength: 200, progress: 50))
        #expect(controller.settingsModel.kind == .downloading(fraction: 0.25))
        controller.viewModel.state = .downloading(.init(cancel: {}, expectedLength: nil, progress: 50))
        #expect(controller.settingsModel.kind == .downloading(fraction: nil))
        controller.viewModel.state = .extracting(.init(progress: 0.5))
        #expect(controller.settingsModel.kind == .preparing(fraction: 0.5))
    }

    @Test func theSessionEndAfterUpToDateKeepsUpToDate() {
        let controller = UpdateController()
        controller.settingsModel.show(.current, item: nil)
        controller.noteCurrentVersion()
        controller.viewModel.state = .idle
        #expect(controller.settingsModel.kind == .current)
        controller.viewModel.state = .checking(.init(cancel: {}))
        controller.viewModel.state = .idle
        #expect(controller.settingsModel.kind == .idle, "A check that ends without a result is not Up to Date")
    }

    @Test func checkForUpdatesCarriesABadgeWhileAnUpdateIsKnown() async throws {
        let controller = UpdateController()
        let item = NSMenuItem(title: "Check for Updates…", action: nil, keyEquivalent: "")
        controller.bindMenuBadge(to: item)
        #expect(item.badge == nil)
        controller.settingsModel.show(.available, item: nil)
        try await Task.sleep(for: .milliseconds(50))
        #expect(item.badge?.itemCount == 1)
        #expect(item.badge?.type == .updates)
        controller.settingsModel.show(.current, item: nil)
        try await Task.sleep(for: .milliseconds(50))
        #expect(item.badge == nil)
    }

    @Test func aFailureShowsItsMessage() {
        let controller = UpdateController()
        let error = NSError(domain: "fixture", code: 1, userInfo: [NSLocalizedDescriptionKey: "The feed could not be read."])
        controller.viewModel.state = .error(.init(error: error, retry: {}, dismiss: {}))
        #expect(controller.settingsModel.kind == .failed(message: "The feed could not be read."))
    }

    @Test func manualInstallWithoutTheSheetLeavesTheQuitToSparkle() async throws {
        let controller = UpdateController()
        var retries = 0
        controller.viewModel.state = .installing(.init(appcastItem: nil, retryTerminatingApplication: { retries += 1 }))
        try await Task.sleep(for: .milliseconds(100))
        #expect(retries == 0, "No sheet held up the quit, so Sparkle's own request stands")
    }

    @Test func silentInstallOnQuitDoesNotQuitTheApp() async throws {
        let controller = UpdateController()
        var retries = 0
        controller.viewModel.state = .installing(.init(appcastItem: .empty(), retryTerminatingApplication: { retries += 1 }))
        try await Task.sleep(for: .milliseconds(100))
        #expect(retries == 0)
    }
}
