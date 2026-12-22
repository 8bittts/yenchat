import AppKit
import Foundation
import Testing
@testable import YEN

// Contract checks for remote panes that RemotePanesTests leaves open
// (_docs/01-architecture.md -> Remote panes; _docs/13-desktop-features.md ->
// Remote pane labels).

private typealias Fixtures = RemoteContractFixtures

@MainActor
@Suite(.serialized)
struct RemotePanesContractTests {
    private var identity: RemotePaneIdentity { Fixtures.identity }

    // MARK: Opening

    @Test func openFocusesThePaneAlreadyAttachedToTheSession() throws {
        let controller = try Fixtures.controller(Fixtures.markedConfig())
        let surface = try #require(controller.surfaceTree.first)
        Fixtures.waitUntil { RemotePanes.isAttached(surface) }
        var presented: [AnyObject] = []
        let observer = NotificationCenter.default.addObserver(
            forName: YEN.Notification.yenPresentTerminal, object: nil, queue: nil
        ) { presented.append($0.object as AnyObject) }
        defer { NotificationCenter.default.removeObserver(observer) }

        // The same session, whatever its label and the letter case of its host.
        let same = try #require(RemotePaneIdentity(displayName: "Elsewhere", sshTarget: "STUDIO.example.invalid", sessionID: Fixtures.sessionID))
        let result = RemotePanes.open(same, from: nil, controllers: [controller]) { _ in
            Issue.record("an attached session must not open a second tab")
            return true
        }
        #expect(result == .focused)
        #expect(presented.count == 1)
        #expect(presented.first === surface)

        let another = try #require(RemotePaneIdentity(displayName: "Studio", sshTarget: "studio.example.invalid", sessionID: UUID()))
        #expect(RemotePanes.existingPane(for: another, in: [controller]) == nil)
    }

    @Test func openCreatesATabWhosePaneIsRemoteAndForgetsAnUnusedToken() throws {
        let other = try #require(RemotePaneIdentity(displayName: "Mini", sshTarget: "mini.example.invalid", sessionID: UUID()))
        RemotePanes._testSetCLIPath(Fixtures.endedCLI)
        defer { RemotePanes._testSetCLIPath(nil) }

        // The tab's pane is prepared while the tab is created, as newTab does.
        let createdID = UUID()
        let opened = RemotePanes.open(other, from: nil, controllers: []) { config in
            var created = config
            RemotePanes.prepare(&created, paneID: createdID)
            return true
        }
        #expect(opened == .opened)
        #expect(RemotePanes.identity(for: createdID) == other)

        // A tab that never used its token leaves nothing a later pane could claim.
        for (created, expected) in [(true, RemotePanes.OpenResult.opened), (false, .failed)] {
            var unused: YEN.SurfaceConfiguration?
            let result = RemotePanes.open(other, from: nil, controllers: []) { config in
                unused = config
                return created
            }
            #expect(result == expected)
            var later = try #require(unused)
            let laterID = UUID()
            RemotePanes.prepare(&later, paneID: laterID)
            #expect(later.command == nil, "\(expected)")
            #expect(RemotePanes.identity(for: laterID) == nil, "\(expected)")
        }
    }

    // MARK: The attach command

    /// The engine runs a pane command with `exec -l`, which starts the first
    /// word with a dash in argv[0]. Run bare, /bin/sh would then be a login
    /// shell: bash 3.2 as sh runs ~/.bash_logout when the wrapper calls
    /// `exit`, and dash or ksh as /bin/sh read ~/.profile (measured on macOS
    /// 27). `/usr/bin/env` takes the dash, so sh starts plainly.
    @Test func theAttachCommandUnderExecDashLRunsNoLoginFiles() throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent("yen-remote-home-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: home) }
        let files = [".profile", ".bash_profile", ".bash_login", ".bash_logout"]
        for name in files {
            let marker = home.appendingPathComponent("ran\(name)").path
            try "touch '\(marker)'\n".write(to: home.appendingPathComponent(name), atomically: true, encoding: .utf8)
        }

        // The stand-in CLI exits 0, so the wrapper ends through `exit`.
        let command = try #require(Fixtures.withCLI { RemotePanes.attachCommand(for: identity) })
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/bash")
        process.arguments = ["-c", "exec -l \(command)"]
        process.environment = ["HOME": home.path, "PATH": "/usr/bin:/bin"]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        #expect(process.terminationStatus == 0)
        for name in files {
            #expect(!FileManager.default.fileExists(atPath: home.appendingPathComponent("ran\(name)").path), "\(name)")
        }
    }

    // MARK: Titles

    @Test func aTypedTabTitleIsLabeledByTheRemotePaneTheTitleCameFrom() throws {
        let controller = try Fixtures.controller(Fixtures.markedConfig())
        let remote = try #require(controller.surfaceTree.first)
        controller.focusedSurfaceDidChange(to: remote)
        controller.titleOverride = "Build"
        #expect(controller.window?.title == "Studio · Build")
        // No pane has focus: the label still comes from the pane the title came from.
        controller.focusedSurfaceDidChange(to: nil)
        controller.titleOverride = "Deploy"
        #expect(controller.window?.title == "Studio · Deploy")
        controller.titleOverride = nil
    }

    @Test func aRingingRemoteTabKeepsTheBellOutermost() throws {
        let controller = try Fixtures.controller(Fixtures.markedConfig())
        let remote = try #require(controller.surfaceTree.first)
        try #require(controller.yen.config.bellFeatures.contains(.title))
        controller.focusedSurfaceDidChange(to: remote)
        NotificationCenter.default.post(name: .yenBellDidRing, object: remote)
        Fixtures.waitUntil { controller.window?.title.hasPrefix("🔔") == true }
        let title = try #require(controller.window?.title)
        #expect(title.hasPrefix("🔔 Studio"), "\(title)")
    }

    // MARK: Restore

    @Test func aMalformedRemotePanesValueStillRestoresTheWindow() throws {
        let local = try Fixtures.controller(nil)
        let pane = try #require(local.surfaceTree.first)

        @MainActor struct Forged: @MainActor Encodable {
            let surfaceTree: SplitTree<YEN.SurfaceView>
            let tabColor: TerminalTabColor
            let remotePanes: String
        }
        let archiver = NSKeyedArchiver(requiringSecureCoding: true)
        try archiver.encodeEncodable(
            Forged(surfaceTree: local.surfaceTree, tabColor: .none, remotePanes: "not a map"),
            forKey: "value"
        )
        archiver.finishEncoding()
        let unarchiver = try NSKeyedUnarchiver(forReadingFrom: archiver.encodedData)
        let restored = Fixtures.withCLI {
            unarchiver.decodeDecodable(TerminalRestorableState.self, forKey: "value")
        }
        let state = try #require(restored)
        #expect(state.remotePanes == nil)
        #expect(state.surfaceTree.first?.id == pane.id)
        #expect(state.surfaceTree.first?.remotePaneIdentity == nil)
    }
}
