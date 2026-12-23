import Foundation
import Testing
@testable import YEN

/// The rows of the Updates section in Settings > General and the titlebar capsule.
struct UpdateSettingsPresentationTests {
    private let item = UpdateItemInfo(
        version: "2.001",
        date: Date(timeIntervalSince1970: 1_797_768_000), // 2026-12-20 12:00 UTC
        downloadBytes: 1_200_000,
        notes: "Sessions survive a restart."
    )

    private func make(
        _ kind: UpdateStateKind,
        item: UpdateItemInfo? = nil,
        sessions: Bool = true,
        locked: Bool = false
    ) -> UpdateSettingsPresentation {
        .make(
            kind: kind,
            installedVersion: "1.313",
            item: item,
            sessionsReattach: sessions,
            checksLockedByConfig: locked,
            locale: Locale(identifier: "en_US"),
            timeZone: TimeZone(identifier: "UTC")!
        )
    }

    @Test func eachStateNamesItselfAndItsNextStep() {
        let states: [(kind: UpdateStateKind, title: String, status: UpdateRowStatus, button: String?, capsule: String)] = [
            (.idle, "YEN 1.313", .none, "Check Now", ""),
            (.checking, "YEN 1.313", .detail("Checking…"), "Check Now", ""),
            (.current, "YEN 1.313", .upToDate, "Check Now", ""),
            (.available, "YEN 2.001 Is Available", .none, "Download", "Update Available: 2.001"),
            (.downloading(fraction: nil), "Downloading YEN 2.001…", .none, "Cancel", "Downloading…"),
            (.downloading(fraction: 0.42), "Downloading YEN 2.001…", .detail("42%"), "Cancel", "Downloading: 42%"),
            (.preparing(fraction: 0.8), "Preparing YEN 2.001…", .detail("80%"), nil, "Preparing: 80%"),
            (.ready, "YEN 2.001 Is Ready", .none, "Restart to Update", "Restart to Update"),
            (.installing, "Installing YEN 2.001…", .none, nil, ""),
        ]
        for state in states {
            let row = make(state.kind, item: state.kind.namesAnUpdate ? item : nil)
            #expect(row.title == state.title)
            #expect(row.status == state.status, "\(state.kind)")
            #expect(row.action?.title == state.button, "\(state.kind)")
            #expect(row.capsuleText == state.capsule, "\(state.kind)")
            #expect(row.caution == nil, "\(state.kind)")
            // Only a check that already runs disables its button.
            #expect(row.actionEnabled == (state.kind != .checking), "\(state.kind)")
        }
        #expect(make(.downloading(fraction: 0.42), item: item).capsuleWidthText == "Downloading: 100%")
    }

    /// The line stays while the update downloads, so the rows below do not move.
    @Test func aFoundUpdateShowsItsDateSizeAndNotes() {
        let row = make(.available, item: item)
        for kind in [UpdateStateKind.available, .downloading(fraction: nil), .downloading(fraction: 0.42), .preparing(fraction: 0.8)] {
            #expect(make(kind, item: item).hint == "Released December 20 · 1.2 MB", "\(kind)")
        }
        #expect(row.notes == "Sessions survive a restart.")
        #expect(row.showsAllReleaseNotes)
        #expect(UpdateSettingsPresentation.allReleaseNotesURL.absoluteString == "https://blog.yen.chat/releases")

        let none = make(.idle)
        #expect(none.hint.isEmpty && none.notes == nil && !none.showsAllReleaseNotes)
    }

    @Test func availableLeavesOutAnUnknownDateOrSize() {
        var bare = item
        bare.date = nil
        #expect(make(.available, item: bare).hint == "1.2 MB")
        bare.downloadBytes = nil
        #expect(make(.available, item: bare).hint.isEmpty)
    }

    @Test func readySaysWhatHappensToSessions() {
        #expect(make(.ready, item: item, sessions: true).hint
            == "YEN restarts and your sessions reattach. The update also installs when you quit YEN.")
        #expect(make(.ready, item: item, sessions: false).hint
            == "YEN restarts and running programs end. The update also installs when you quit YEN.")
    }

    @Test func failureShowsTheMessageAsACautionWithTryAgain() {
        let row = make(.failed(message: "The update could not be downloaded."))
        #expect(row.caution == "The update could not be downloaded.")
        #expect(row.action == .tryAgain && row.action?.title == "Try Again")
        #expect(row.capsuleText == "The update could not be downloaded.")
        #expect(make(.failed(message: "  ")).caution == UpdateSettingsPresentation.failureFallback)
    }

    @Test func theSwitchFollowsTheConfigLock() {
        let free = make(.idle)
        #expect(free.switchEnabled)
        #expect(free.switchHint == "Once a day, YEN asks yen.chat for the newest version. It downloads nothing until you choose Download.")
        let locked = make(.idle, locked: true)
        #expect(!locked.switchEnabled)
        #expect(locked.switchHint == "Set by auto-update in config.yen.")
    }

    @Test func anItemWithoutAVersionStillReadsAsAnUpdate() {
        let row = make(.available, item: UpdateItemInfo(version: "", date: nil, downloadBytes: nil, notes: nil))
        #expect(row.title == "YEN Update Is Available")
        #expect(row.capsuleText == "Update Available")
    }
}

struct UpdateNotesTests {
    @Test func onlyAPlainTextDescriptionIsShown() {
        #expect(UpdateNotes.plainText(description: "Notes", format: "plain-text") == "Notes")
        #expect(UpdateNotes.plainText(description: "Notes", format: "PLAIN-TEXT") == "Notes")
        #expect(UpdateNotes.plainText(description: "<p>Notes</p>", format: "html") == nil)
        #expect(UpdateNotes.plainText(description: "Notes", format: "markdown") == nil)
        #expect(UpdateNotes.plainText(description: "Notes", format: nil) == nil)
        #expect(UpdateNotes.plainText(description: nil, format: "plain-text") == nil)
    }

    @Test func trimsIndentationAndKeepsParagraphs() {
        let feed = "\n            First line\n            goes on.\n\n\n\n            Second.\n        "
        #expect(UpdateNotes.plainText(description: feed, format: "plain-text") == "First line goes on.\n\nSecond.")
        #expect(UpdateNotes.plainText(description: " \n\t ", format: "plain-text") == nil)
    }

    @Test func dropsControlCharacters() {
        let text = "Safe\u{0007} text\u{202E}\u{0000} here"
        #expect(UpdateNotes.plainText(description: text, format: "plain-text") == "Safe text here")
    }

    @Test func capsTheLengthAtAWordBoundary() throws {
        let long = String(repeating: "word ", count: 400)
        let text = try #require(UpdateNotes.plainText(description: long, format: "plain-text"))
        #expect(text.count <= UpdateNotes.maximumLength + 1)
        #expect(text.hasSuffix("word…"))
    }

    @Test func aLetterUnderEndlessMarksCannotPassTheCap() throws {
        let tower = "Notes a" + String(repeating: "\u{0301}", count: 200_000)
        let text = try #require(UpdateNotes.plainText(description: tower, format: "plain-text"))
        #expect(text.unicodeScalars.count <= UpdateNotes.maximumLength + 1)
    }

    /// Anyone who can change the feed chooses its length.
    @Test func onlyTheStartOfAHugeTextIsRead() {
        let huge = String(repeating: " ", count: 1_000_000) + "Notes"
        #expect(UpdateNotes.plainText(description: huge, format: "plain-text") == nil)
    }
}

struct UpdateSignalTests {
    private let visibleKinds: [UpdateStateKind] = [
        .available, .downloading(fraction: 0.5), .preparing(fraction: 0.5), .ready,
    ]
    private let quietKinds: [UpdateStateKind] = [.idle, .current, .checking, .installing]

    @Test func theCapsuleShowsForTheFiveStatesOnceRevealed() {
        for kind in visibleKinds {
            #expect(UpdateSignal.isVisible(kind: kind, userStarted: false, revealed: true))
            #expect(!UpdateSignal.isVisible(kind: kind, userStarted: true, revealed: false))
        }
        #expect(UpdateSignal.isVisible(kind: .failed(message: "x"), userStarted: true, revealed: true))
        #expect(!UpdateSignal.isVisible(kind: .failed(message: "x"), userStarted: false, revealed: true))
        for kind in quietKinds {
            #expect(!UpdateSignal.isVisible(kind: kind, userStarted: true, revealed: true))
        }
    }

    @Test func theMenuBadgeCountsAKnownUpdate() {
        for kind in visibleKinds { #expect(UpdateSignal.showsMenuBadge(kind: kind)) }
        for kind in quietKinds + [.failed(message: "x")] { #expect(!UpdateSignal.showsMenuBadge(kind: kind)) }
    }

    @Test func aScheduledFindingWaitsForTheNextActivation() {
        var gate = UpdateSignalGate()
        gate.appBecameActive() // launch
        gate.kindChanged(from: .idle, to: .available)
        #expect(!gate.isVisible(.available))
        gate.appBecameActive()
        #expect(gate.isVisible(.available))
    }

    @Test func aFindingBeforeTheFirstActivationStaysHiddenAtLaunch() {
        var gate = UpdateSignalGate()
        gate.kindChanged(from: .idle, to: .available)
        gate.appBecameActive()
        #expect(!gate.isVisible(.available))
    }

    @Test func aNewWindowOrTabRevealsAFinding() {
        var gate = UpdateSignalGate()
        gate.appBecameActive()
        gate.kindChanged(from: .idle, to: .available)
        gate.windowOrTabOpened()
        #expect(gate.isVisible(.available))
    }

    @Test func aRevealBeforeTheFindingDoesNotCount() {
        var gate = UpdateSignalGate()
        gate.appBecameActive()
        gate.appBecameActive()
        gate.windowOrTabOpened()
        gate.kindChanged(from: .idle, to: .available)
        #expect(!gate.isVisible(.available))
    }

    @Test func whatTheUserStartedShowsAtOnce() {
        var gate = UpdateSignalGate()
        gate.appBecameActive()
        gate.userActed()
        gate.kindChanged(from: .idle, to: .checking)
        gate.kindChanged(from: .checking, to: .available)
        #expect(gate.isVisible(.available))
        gate.kindChanged(from: .available, to: .failed(message: "x"))
        #expect(gate.isVisible(.failed(message: "x")))
    }

    @Test func progressAfterTheRevealStaysVisible() {
        var gate = UpdateSignalGate()
        gate.appBecameActive()
        gate.kindChanged(from: .idle, to: .available)
        gate.appBecameActive()
        gate.kindChanged(from: .available, to: .downloading(fraction: 0.1))
        gate.kindChanged(from: .downloading(fraction: 0.1), to: .ready)
        #expect(gate.isVisible(.ready))
    }

    @Test func aScheduledFailureNeverShows() {
        var gate = UpdateSignalGate()
        gate.appBecameActive()
        gate.userActed()
        gate.kindChanged(from: .checking, to: .current)
        gate.kindChanged(from: .current, to: .failed(message: "x"))
        gate.appBecameActive()
        #expect(!gate.isVisible(.failed(message: "x")))
    }
}

struct UpdateDownloadSizeTests {
    @Test func prefersTheDeltaThenTheFullImage() {
        #expect(UpdateDownloadSize.bytes(deltaLength: 900_000, fullLength: 53_000_000) == 900_000)
        #expect(UpdateDownloadSize.bytes(deltaLength: nil, fullLength: 53_000_000) == 53_000_000)
        #expect(UpdateDownloadSize.bytes(deltaLength: 0, fullLength: 53_000_000) == 53_000_000)
        #expect(UpdateDownloadSize.bytes(deltaLength: nil, fullLength: 0) == nil)
        #expect(UpdateDownloadSize.bytes(deltaLength: nil, fullLength: nil) == nil)
    }
}

struct AutoUpdateConfigTests {
    @Test func downloadActsAsCheckAndAnySetValueLocksTheSwitch() {
        #expect(AutoUpdateConfig.effective("off") == .init(automaticChecks: false))
        #expect(AutoUpdateConfig.effective("check") == .init(automaticChecks: true))
        #expect(AutoUpdateConfig.effective("download") == .init(automaticChecks: true))
        #expect(AutoUpdateConfig.effective("off").isLocked)
        #expect(AutoUpdateConfig.effective("download").isLocked)
        #expect(!AutoUpdateConfig.effective(nil).isLocked)
        #expect(!AutoUpdateConfig.effective("sometimes").isLocked)
    }
}

/// The model the section binds: it writes Sparkle's preference only when the
/// user moves the switch, and never while `config.yen` sets it.
struct UpdateSettingsModelTests {
    @Test func theSwitchWritesOnlyOnAChangeAndNeverWhileLocked() {
        let model = UpdateSettingsModel(installedVersion: "1.313", automaticChecks: true)
        var writes: [Bool] = []
        model.writeAutomaticChecks = { writes.append($0) }
        model.setAutomaticChecks(true)
        #expect(writes.isEmpty)
        model.setAutomaticChecks(false)
        #expect(writes == [false] && !model.automaticChecks)
        model.reflect(automaticChecks: true, locked: true)
        model.setAutomaticChecks(false)
        #expect(writes == [false] && model.automaticChecks)
        #expect(!model.presentation(sessionsReattach: true).switchEnabled)
    }

    @Test func aButtonCountsAsTheUserStartingTheSession() {
        let model = UpdateSettingsModel(installedVersion: "1.313", automaticChecks: true)
        var actions: [UpdateAction] = []
        model.perform = { actions.append($0) }
        model.appBecameActive()
        model.run(.checkNow)
        model.show(.checking, item: nil)
        model.show(.failed(message: "Offline"), item: nil)
        #expect(actions == [.checkNow])
        #expect(model.signalVisible)
        #expect(!model.showsMenuBadge)
    }

    @Test func aScheduledFindingBadgesTheMenuAtOnceAndTheCapsuleLater() {
        let model = UpdateSettingsModel(installedVersion: "1.313", automaticChecks: true)
        model.appBecameActive()
        model.show(.available, item: UpdateItemInfo(version: "2.001", date: nil, downloadBytes: nil, notes: nil))
        #expect(model.showsMenuBadge)
        #expect(!model.signalVisible)
        model.appBecameActive()
        #expect(model.signalVisible)
        #expect(model.capsule.capsuleText == "Update Available: 2.001")
    }
}
