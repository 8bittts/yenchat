import AppKit
import Foundation
import Testing
@testable import YEN

private typealias Fixtures = RemoteContractFixtures

@MainActor
@Suite(.serialized)
struct RemotePanesTests {
    private let sessionID = Fixtures.sessionID
    private var identity: RemotePaneIdentity { Fixtures.identity }

    /// The CLI call inside the pane command, whatever wraps it.
    private func cliCall(retrying: Bool = false) -> String {
        "'\(Fixtures.endedCLI)' 'sessions' 'attach' '--host' 'studio.example.invalid' "
            + (retrying ? "'--retry-unreachable' " : "") + "'\(sessionID.uuidString)'"
    }

    // MARK: Identity

    @Test func identityRefusesAnInvalidTargetAndCapsItsLabel() throws {
        #expect(RemotePaneIdentity(displayName: "x", sshTarget: "-oProxyCommand=sh", sessionID: sessionID) == nil)

        let hostile = try #require(RemotePaneIdentity(
            displayName: "evil\u{1B}]0;pwned\u{07}\nname\u{200B}" + String(repeating: "w", count: 100),
            sshTarget: "evil.example.invalid",
            sessionID: sessionID
        ))
        #expect(hostile.displayName == "evil ]0;pwned name " + String(repeating: "w", count: 13))

        let unnamed = try #require(RemotePaneIdentity(displayName: "\u{07}", sshTarget: "mini.example.invalid", sessionID: sessionID))
        #expect(unnamed.displayName == "mini")
    }

    @Test func savedIdentitiesDropOnlyTheEntriesThatFailValidation() throws {
        let json = """
        {"\(UUID().uuidString)": {"displayName": "Studio", "sshTarget": "studio.example.invalid", "sessionID": "\(sessionID.uuidString)"},
         "\(UUID().uuidString)": {"displayName": "Bad", "sshTarget": "-oProxyCommand=sh", "sessionID": "\(sessionID.uuidString)"},
         "\(UUID().uuidString)": {"displayName": "Broken"}}
        """
        let decoded = try JSONDecoder().decode(RemotePanes.SavedIdentities.self, from: Data(json.utf8))
        #expect(Array(decoded.entries.values) == [identity])
    }

    // MARK: Pane creation

    @Test func aMarkedPaneGetsTheAttachCommandAndItsMarkerWorksOnce() {
        let paneID = UUID(), secondID = UUID()
        var config = Fixtures.markedConfig()
        var second = config
        Fixtures.withCLI {
            RemotePanes.prepare(&config, paneID: paneID)
            RemotePanes.prepare(&second, paneID: secondID)
        }

        #expect(config.command?.contains(cliCall()) == true)
        // The wrapper decides what a pane does when its client ends.
        #expect(!config.waitAfterCommand)
        #expect(config.environmentVariables[RemotePanes.markerEnvironmentKey] == nil)
        #expect(RemotePanes.identity(for: paneID) == identity)

        #expect(second.command == nil)
        #expect(RemotePanes.identity(for: secondID) == nil)
    }

    @Test func aMarkerNeverReachesAPaneThatHasItsOwnCommand() {
        let paneID = UUID()
        var config = Fixtures.markedConfig()
        config.command = "/bin/echo local"
        Fixtures.withCLI { RemotePanes.prepare(&config, paneID: paneID) }

        #expect(config.command == "/bin/echo local")
        #expect(config.environmentVariables[RemotePanes.markerEnvironmentKey] == nil)
        #expect(RemotePanes.identity(for: paneID) == nil)
    }

    /// AppleScript and the App Intent fill a new surface's environment, so a
    /// script can set YEN_REMOTE_PANE. Whatever it writes there must start a
    /// plain local pane with no identity and no host label.
    @Test func aHandWrittenMarkerStartsALocalPane() throws {
        let json = String(decoding: try JSONEncoder().encode(identity), as: UTF8.self)
        for forged in [json, UUID().uuidString, "studio", ""] {
            let paneID = UUID()
            var config = YEN.SurfaceConfiguration()
            config.environmentVariables[RemotePanes.markerEnvironmentKey] = forged
            Fixtures.withCLI { RemotePanes.prepare(&config, paneID: paneID) }
            #expect(config.command == nil, "\(forged)")
            #expect(config.environmentVariables[RemotePanes.markerEnvironmentKey] == nil, "\(forged)")
            #expect(RemotePanes.identity(for: paneID) == nil, "\(forged)")
        }
    }

    @Test func persistentSessionsLeaveARemotePaneEphemeral() {
        let paneID = UUID()
        var config = Fixtures.markedConfig()
        Fixtures.withCLI {
            PersistentSessions.prepare(
                &config, paneID: paneID, enabled: true, zmxAvailable: true,
                socketDirectory: "/tmp/yen-remote-test", resolveBinary: { _, _ in "/z/zmx" }, recordOwner: { _, _ in Issue.record("a remote pane must not claim a local session") }
            )
        }

        #expect(config.command?.contains(cliCall()) == true)
        #expect(config.environmentVariables[PersistentSessions.environmentKey] == nil)
        #expect(RemotePanes.identity(for: paneID) == identity)
    }

    /// Only a restored pane keeps trying a Mac it cannot reach: it may start
    /// before the network does.
    @Test func restoreIdentitiesApplyOnlyWhileTheirTreeDecodes() {
        let paneID = UUID(), absentID = UUID()
        var during = YEN.SurfaceConfiguration()
        Fixtures.withCLI {
            RemotePanes.decodingTree(restoring: [paneID.uuidString: identity, absentID.uuidString: identity]) {
                RemotePanes.prepare(&during, paneID: paneID)
            }
        }
        #expect(during.command?.contains(cliCall(retrying: true)) == true)
        #expect(RemotePanes.identity(for: paneID) == identity)

        // A pane created later with a saved UUID is a new local pane, also
        // when the tree did not hold the pane that the state names.
        for id in [paneID, absentID] {
            var after = YEN.SurfaceConfiguration()
            Fixtures.withCLI { RemotePanes.prepare(&after, paneID: id) }
            #expect(after.command == nil)
            #expect(RemotePanes.identity(for: id) == nil)
        }
    }

    @Test func quittingNeedsNoConfirmationForARemotePane() {
        let paneID = UUID()
        var config = Fixtures.markedConfig()
        Fixtures.withCLI { RemotePanes.prepare(&config, paneID: paneID) }
        #expect(!PersistentSessions.quitKillsProcess(needsConfirmQuit: true, paneID: paneID, hasSession: { _ in false }))
    }

    // MARK: Labels

    @Test func tabTitlesLeadWithTheHostOnce() {
        let titles = [
            "~/src": "Studio · ~/src", "Build Logs": "Studio · Build Logs", "  vim  ": "Studio · vim",
            "Studio · vim": "Studio · vim",
            "": "Studio", "\n": "Studio", "YEN": "Studio", "Studio": "Studio",
        ]
        for (title, labeled) in titles {
            #expect(RemotePanes.tabTitle(title, host: "Studio") == labeled)
        }
    }

    @Test func aLocalPaneTitleIsByteIdentical() throws {
        let local = try Fixtures.controller(nil)
        let surface = try #require(local.surfaceTree.first)
        #expect(surface.remotePaneIdentity == nil)
        let titles = ["", " ", "YEN", "~/src", "  padded  ", "Studio · vim", "🔔 bell", "tab\twith\ncontrols", "e\u{301}"]
        for title in titles {
            #expect(RemotePanes.tabTitle(title, for: surface).utf8.elementsEqual(title.utf8))
            #expect(RemotePanes.tabTitle(title, for: nil).utf8.elementsEqual(title.utf8))
        }
    }

    @Test func splitHeadersNameTheHostInsteadOfTheLocalDirectory() {
        #expect(SplitPaneLabelRules.secondaryText(remoteHost: "Studio", workingDirectory: "/Users/dev/local") == "Studio")
        #expect(SplitPaneLabelRules.secondaryText(remoteHost: nil, workingDirectory: nil) == nil)
        #expect(SplitPaneLabelRules.accessibilityLabel(title: "vim", remoteHost: "Studio") == "Focus pane: vim, on Studio")
        #expect(SplitPaneLabelRules.accessibilityLabel(title: "vim", remoteHost: nil) == "Focus pane: vim")
    }

    // MARK: Windows

    @Test func aRemoteTabsJumpRowAndActivityNameTheRemoteShell() async throws {
        let controller = try Fixtures.controller(Fixtures.markedConfig())
        let surface = try #require(controller.surfaceTree.first)
        #expect(surface.remotePaneIdentity == identity)

        let rows = TerminalCommandPaletteView.loadJumpTargetSnapshots(controllers: [controller])
        #expect(rows.first?.title.hasPrefix("Studio") == true)
        // The folder of the local client says nothing about the remote shell.
        #expect(rows.first?.subtitle == nil)
        #expect(await PaneActivity.current(surface) == .ssh)
    }

    @Test func windowRestoreReattachesRemotePanesAndKeepsLocalPanesLocal() throws {
        let remote = try Fixtures.controller(Fixtures.markedConfig())
        let remoteSurface = try #require(remote.surfaceTree.first)
        #expect(remote.window?.isRestorable == true)
        let local = try Fixtures.controller(nil)
        let localSurface = try #require(local.surfaceTree.first)

        let remoteState = try #require(decodeRestored(TerminalRestorableState(from: remote)))
        let restoredRemote = try #require(remoteState.surfaceTree.first)
        #expect(restoredRemote !== remoteSurface)
        #expect(restoredRemote.id == remoteSurface.id)
        #expect(restoredRemote.remotePaneIdentity == identity)
        #expect(remoteState.remotePanes?.entries == [remoteSurface.id.uuidString: identity])

        let localState = try #require(decodeRestored(TerminalRestorableState(from: local)))
        #expect(localState.remotePanes == nil)
        #expect(localState.surfaceTree.first?.id == localSurface.id)
        #expect(localState.surfaceTree.first?.remotePaneIdentity == nil)
    }

    @Test func quickTerminalRestoreReattachesRemotePanes() throws {
        let remote = try Fixtures.controller(Fixtures.markedConfig())
        let remoteSurface = try #require(remote.surfaceTree.first)
        let payload = QuickTerminalRestorableState(
            focusedSurface: nil,
            surfaceTree: remote.surfaceTree,
            screenStateEntries: [:],
            remotePanes: RemotePanes.snapshot(for: remote.surfaceTree).map(RemotePanes.SavedIdentities.init)
        )
        let restored = try #require(decodeRestored(payload))
        #expect(restored.surfaceTree.first?.id == remoteSurface.id)
        #expect(restored.surfaceTree.first?.remotePaneIdentity == identity)
    }

    // MARK: The end of a client

    @Test func aNormalEndClosesTheTabAndAFailureStaysOnScreen() throws {
        let cli = try Fixtures.script("exit $CLI_EXIT", at: NSTemporaryDirectory() + "yen-remote-exit-cli")
        defer { try? FileManager.default.removeItem(atPath: cli) }
        let command = try #require(Fixtures.withCLI(cli) { RemotePanes.attachCommand(for: identity) })

        for (status, held) in [(0, false), (130, false), (10, true)] {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/bin/sh")
            process.arguments = ["-c", command]
            process.environment = ["CLI_EXIT": "\(status)"]
            let input = Pipe(), output = Pipe()
            process.standardInput = input
            process.standardOutput = output
            process.standardError = output
            try process.run()
            if held { input.fileHandleForWriting.write(Data("\n".utf8)) }
            try input.fileHandleForWriting.close()
            process.waitUntilExit()
            let text = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            #expect(process.terminationStatus == Int32(status))
            #expect(text.contains("(exit \(status)). Press Return to close") == held, "exit \(status) printed \(text)")
            #expect(text.isEmpty == !held)
        }
    }

    /// The engine forces wait-after-command on any surface given a command,
    /// so a remote pane closes itself when its process ends. The engine's
    /// child-exit message does not arrive in the test host (measured: the
    /// process was gone and processExited stayed false for 4 s), so this
    /// drives the hook the split leaf calls; the running copy proves the rest.
    @Test func aRemotePaneClosesWhenItsProcessEndsAndALocalPaneDoesNot() throws {
        let (controller, local, remote) = try Fixtures.mixedTab()

        RemotePanes.paneProcessEnded(local)
        #expect(controller.surfaceTree.contains(local))
        RemotePanes.paneProcessEnded(remote)
        #expect(!controller.surfaceTree.contains(remote))
        #expect(controller.surfaceTree.contains(local))
    }

    @Test func theProcessTreeCheckFindsOnlyARunningClient() throws {
        let id = sessionID.uuidString
        func spawn(_ arguments: [String]) throws -> Process {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/bin/sh")
            process.arguments = arguments
            try process.run()
            return process
        }
        // A parent whose child carries the id, like login -> sh -> CLI.
        // `; :` keeps sh from replacing itself with sleep, as the wrapper and
        // the CLI never do.
        let parent = try spawn(["-c", "/bin/sh -c 'sleep 30; :' attach \(id) & wait"])
        let unrelated = try spawn(["-c", "sleep 30"])
        defer {
            for process in [parent, unrelated] { process.terminate() }
        }
        Fixtures.waitUntil { RemotePanes.processTree(under: parent.processIdentifier, mentions: id) }
        #expect(RemotePanes.processTree(under: parent.processIdentifier, mentions: id))
        #expect(!RemotePanes.processTree(under: unrelated.processIdentifier, mentions: id))
    }

    @Test func aPaneHeldAfterItsClientFailedIsNotAttached() throws {
        let controller = try Fixtures.controller(Fixtures.markedConfig(), cli: "/usr/bin/false")
        let surface = try #require(controller.surfaceTree.first)
        // A pane whose process has not started is not attached either, so wait for the hold.
        func isHeld() -> Bool {
            guard let pid = surface.surfaceModel?.foregroundPID, pid > 0 else { return false }
            return RemotePanes.processTree(under: pid_t(pid), mentions: "yen-remote-ended")
        }
        Fixtures.waitUntil { isHeld() }
        try #require(isHeld())

        #expect(!RemotePanes.isAttached(surface))
        #expect(RemotePanes.existingPane(for: identity, in: [controller]) == nil)
    }

    @Test func aMixedTabIsLabeledOnlyWhileItsTitleComesFromTheRemotePane() throws {
        let (controller, local, remote) = try Fixtures.mixedTab()
        // With no focused pane, as when the palette has the focus, the title
        // still comes from the pane that had it.
        let steps: [(focus: YEN.SurfaceView?, isLabeled: Bool)] = [(remote, true), (nil, true), (local, false), (nil, false)]
        for (pane, isLabeled) in steps {
            controller.focusedSurfaceDidChange(to: pane)
            #expect(controller.window?.title.hasPrefix("Studio") == isLabeled)
        }
    }

    // MARK: Helpers

    /// Archive and restore the way AppKit window restoration does, with a
    /// stand-in CLI so restored remote panes never run ssh.
    private func decodeRestored<Restorable: TerminalRestorable>(_ payload: Restorable) -> Restorable? {
        let archiver = NSKeyedArchiver(requiringSecureCoding: true)
        archiver.encode(Restorable.version, forKey: Restorable.versionKey)
        archiver.encode(CodableBridge(payload), forKey: Restorable.selfKey)
        archiver.finishEncoding()
        guard let unarchiver = try? NSKeyedUnarchiver(forReadingFrom: archiver.encodedData) else { return nil }
        defer { unarchiver.finishDecoding() }
        unarchiver.requiresSecureCoding = true
        return Fixtures.withCLI { Restorable(coder: unarchiver) }
    }
}
