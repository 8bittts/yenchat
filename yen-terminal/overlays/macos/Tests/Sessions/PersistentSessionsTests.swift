import Foundation
import Testing
@testable import YEN

/// The app's startup function (YENMinimumSystemVersion.m), which runs before main.
@_silgen_name("YENRemoveInheritedSessionMarkers")
private func removeInheritedSessionMarkers()

// Serialized: the panes waiting for their undo window are process-wide state,
// and a quit judges all of them at once.
@Suite(.serialized)
struct PersistentSessionsTests {
    private let paneID = UUID(uuidString: "6F1D2C3B-0A4E-4F5A-9B8C-1D2E3F4A5B6C")!
    private let parentID = UUID(uuidString: "11111111-2222-3333-4444-555555555555")!
    private let socketDirectory = "/Users/dev/.local/state/yen/zmx"

    /// The environment a new pane gets, and the sessions this process claimed
    /// for it. The pane inherits the marker of the pane it was split from.
    private func prepare(
        enabled: Bool = true, zmxAvailable: Bool = true, command: String? = nil, socketDirectory: String? = nil
    ) -> (environment: [String: String], claims: [String]) {
        var config = YEN.SurfaceConfiguration()
        config.command = command
        config.environmentVariables = [
            "TERM": "xterm-256color",
            PersistentSessions.environmentKey: parentID.uuidString,
            PersistentSessions.binaryEnvironmentKey: "/z/zmx-of-the-parent",
        ]
        var claims: [String] = []
        PersistentSessions.prepare(
            &config, paneID: paneID, enabled: enabled, zmxAvailable: zmxAvailable,
            socketDirectory: socketDirectory ?? self.socketDirectory,
            resolveBinary: { _, _ in "/z/zmx-test" }, recordOwner: { claims.append("\($0.uuidString) in \($1)") }
        )
        return (config.environmentVariables, claims)
    }

    @Test func aPaneCarriesItsOwnSessionAndNotTheOneItWasSplitFrom() {
        let pane = prepare()
        #expect(pane.environment == [
            "TERM": "xterm-256color",
            "YEN_PERSISTENT_SESSION": paneID.uuidString,
            "YEN_PERSISTENT_SESSION_ZMX": "/z/zmx-test",
            "ZMX_DIR": socketDirectory,
            "ZMX_DIR_MODE": "0700",
            // Ctrl+\ belongs to the program in the pane, not to zmx.
            "ZMX_NO_DETACH_KEY": "1",
        ])
        // The process that shows a pane owns its session.
        #expect(pane.claims == ["\(paneID.uuidString) in \(socketDirectory)"])
    }

    /// A Unix socket path holds 104 bytes with its terminator, and `/<UUID>` takes 37.
    @Test func aPaneThatCannotHaveASessionOrRunsACommandStaysEphemeral() {
        func directory(bytes: Int) -> String { "/" + String(repeating: "u", count: bytes - 1) }
        let panes = [
            "disabled": prepare(enabled: false),
            "no zmx": prepare(zmxAvailable: false),
            "an explicit command": prepare(command: "/usr/bin/top"),
            "a socket path too long": prepare(socketDirectory: directory(bytes: 67)),
        ]
        for (reason, pane) in panes {
            #expect(pane.environment == ["TERM": "xterm-256color"], "\(reason)")
            #expect(pane.claims.isEmpty, "\(reason)")
        }
        #expect(prepare(socketDirectory: directory(bytes: 66)).claims.count == 1)
    }

    @Test func theAppDropsAMarkerItWasStartedWith() {
        let markers = [PersistentSessions.environmentKey, PersistentSessions.binaryEnvironmentKey]
        for key in markers { setenv(key, parentID.uuidString, 1) }
        setenv("YEN_SESSION_TEST_OTHER", "stays", 1)
        defer { unsetenv("YEN_SESSION_TEST_OTHER") }

        removeInheritedSessionMarkers()

        for key in markers { #expect(getenv(key) == nil) }
        #expect(getenv("YEN_SESSION_TEST_OTHER") != nil)
    }

    /// A session directory that holds a socket name for each pane.
    private func directory(holding panes: [UUID]) throws -> String {
        let directory = try scratchDirectory()
        for id in panes {
            FileManager.default.createFile(atPath: PersistentSessions.socketPath(for: id, socketDirectory: directory), contents: Data())
        }
        return directory
    }

    /// The end of a closed pane is the end of its session, or for a remote pane
    /// only of the record that names its Mac: that session runs on.
    @MainActor @Test func departedPaneEndsAfterUndoUnlessAWindowHoldsItAgain() async throws {
        let undoneID = UUID(), remoteID = UUID(), closedID = UUID()
        let directory = try directory(holding: [undoneID, closedID])
        defer { try? FileManager.default.removeItem(atPath: directory) }
        for id in [undoneID, remoteID] {
            var config = RemoteContractFixtures.markedConfig()
            RemoteContractFixtures.withCLI { RemotePanes.prepare(&config, paneID: id) }
        }

        var closed: [UUID] = []
        for id in [undoneID, remoteID, closedID] {
            PersistentSessions.paneLeftTree(
                id,
                undoExpiration: .zero,
                socketDirectory: directory,
                isStillPresent: { $0 == undoneID },
                close: { closed.append($0) }
            )
        }

        #expect(closed.isEmpty)
        // The panes are judged in the order they left, so the closed one is last.
        for _ in 0..<200 where !closed.contains(closedID) {
            try await Task.sleep(for: .milliseconds(50))
        }
        #expect(closed == [closedID])
        #expect(RemotePanes.identity(for: remoteID) == nil)
        #expect(RemotePanes.identity(for: undoneID) == RemoteContractFixtures.identity)
    }

    @MainActor @Test func quittingInsideTheUndoWindowEndsTheSessionOfAClosedPane() throws {
        let closedID = UUID(), undoneID = UUID()
        let directory = try directory(holding: [closedID, undoneID])
        defer { try? FileManager.default.removeItem(atPath: directory) }

        // Both panes left their windows a moment ago; undo brought one back.
        var closed: [UUID] = []
        for id in [closedID, undoneID] {
            PersistentSessions.paneLeftTree(
                id,
                undoExpiration: .seconds(600),
                socketDirectory: directory,
                isStillPresent: { _ in false },
                close: { closed.append($0) }
            )
        }

        // The app quits before the undo window ends, so the delayed check never runs.
        PersistentSessions.endDepartedPanes(isStillPresent: { $0 == undoneID }, close: { closed.append($0) })
        #expect(closed == [closedID])

        // Each departed pane is judged once.
        PersistentSessions.endDepartedPanes(isStillPresent: { _ in false }, close: { closed.append($0) })
        #expect(closed == [closedID])
    }

    @Test func aNewSessionRecordsTheCurrentBuildAndALiveOneKeepsItsRecordedBuild() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("yen-zmx-binary-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let bundled = root.appendingPathComponent("bundled-zmx").path
        FileManager.default.createFile(atPath: bundled, contents: Data("zmx build one".utf8), attributes: [.posixPermissions: 0o755])
        let socketDirectory = root.appendingPathComponent("zmx").path
        try FileManager.default.createDirectory(atPath: socketDirectory, withIntermediateDirectories: true)

        // New pane: the current build is copied out of the bundle and recorded.
        let first = try #require(PersistentSessions.sessionBinary(for: paneID, socketDirectory: socketDirectory, bundled: bundled))
        #expect(first.hasPrefix(PersistentSessions.binaryDirectory(socketDirectory: socketDirectory) + "/zmx-"))
        #expect(PersistentSessions.recordedBinary(for: paneID, socketDirectory: socketDirectory) == first)

        // The session is live and the app updates to another zmx build.
        FileManager.default.createFile(atPath: PersistentSessions.socketPath(for: paneID, socketDirectory: socketDirectory), contents: Data())
        try Data("zmx build two, longer".utf8).write(to: URL(fileURLWithPath: bundled))
        let afterUpdate = try #require(PersistentSessions.sessionBinary(for: paneID, socketDirectory: socketDirectory, bundled: bundled))
        #expect(afterUpdate == first)

        // A new pane after the update gets the new build.
        let newPane = UUID()
        let second = try #require(PersistentSessions.sessionBinary(for: newPane, socketDirectory: socketDirectory, bundled: bundled))
        #expect(second != first)
        #expect(FileManager.default.isExecutableFile(atPath: second))
    }

    /// A bundled build, a socket directory and a digest-named copy that is NOT the
    /// bundled build's digest, so a result naming it proves nothing was hashed.
    private func digestRecordFixture(_ label: String) throws -> (root: URL, bundled: String, socketDirectory: String, unhashed: String) {
        let manager = FileManager.default
        let root = manager.temporaryDirectory.appendingPathComponent("yen-zmx-\(label)-\(UUID().uuidString)")
        let bundled = root.appendingPathComponent("bundled-zmx").path
        let socketDirectory = root.appendingPathComponent("zmx").path
        let bin = PersistentSessions.binaryDirectory(socketDirectory: socketDirectory)
        try manager.createDirectory(atPath: bin, withIntermediateDirectories: true)
        manager.createFile(atPath: bundled, contents: Data("zmx build one".utf8), attributes: [.posixPermissions: 0o755])
        let unhashed = (bin as NSString).appendingPathComponent("zmx-0123456789abcdef")
        manager.createFile(atPath: unhashed, contents: Data("not the bundled build".utf8), attributes: [.posixPermissions: 0o755])
        let key = try #require(PersistentSessions.binaryCopyKey(bundled: bundled, attributes: try manager.attributesOfItem(atPath: bundled)))
        try PersistentSessions.binaryCopyRecord(key: key, copyName: "zmx-0123456789abcdef")
            .write(toFile: (bin as NSString).appendingPathComponent(PersistentSessions.binaryCopyRecordName), atomically: true, encoding: .utf8)
        return (root, bundled, socketDirectory, unhashed)
    }

    @Test func aRecordedDigestCopyIsUsedWithoutHashingTheBundledBuild() throws {
        let fixture = try digestRecordFixture("record-hit")
        defer { try? FileManager.default.removeItem(at: fixture.root) }

        let copy = PersistentSessions.currentBinaryCopy(bundled: fixture.bundled, socketDirectory: fixture.socketDirectory)
        #expect(copy == fixture.unhashed)
    }

    @Test func aChangedBundledBuildIsHashedAgainAndRecorded() throws {
        let fixture = try digestRecordFixture("record-miss")
        defer { try? FileManager.default.removeItem(at: fixture.root) }
        let manager = FileManager.default
        try manager.setAttributes([.modificationDate: Date(timeIntervalSince1970: 1_000_000)], ofItemAtPath: fixture.bundled)

        let copy = try #require(PersistentSessions.currentBinaryCopy(bundled: fixture.bundled, socketDirectory: fixture.socketDirectory))
        #expect(copy != fixture.unhashed)
        #expect(PersistentSessions.isBinaryCopyName((copy as NSString).lastPathComponent))
        #expect(manager.contents(atPath: copy) == Data("zmx build one".utf8))

        let bin = PersistentSessions.binaryDirectory(socketDirectory: fixture.socketDirectory)
        let record = try String(contentsOfFile: (bin as NSString).appendingPathComponent(PersistentSessions.binaryCopyRecordName), encoding: .utf8)
        let key = try #require(PersistentSessions.binaryCopyKey(bundled: fixture.bundled, attributes: try manager.attributesOfItem(atPath: fixture.bundled)))
        #expect(PersistentSessions.recordedCopyName(record, key: key) == (copy as NSString).lastPathComponent)
    }

    @Test func aDigestRecordOnlyMatchesItsOwnKeyAndACopyName() {
        let record = PersistentSessions.binaryCopyRecord(key: "7 42 100.5 /Apps/YEN.app/zmx", copyName: "zmx-0123456789abcdef")
        #expect(PersistentSessions.recordedCopyName(record, key: "7 42 100.5 /Apps/YEN.app/zmx") == "zmx-0123456789abcdef")
        #expect(PersistentSessions.recordedCopyName(record, key: "7 43 100.5 /Apps/YEN.app/zmx") == nil)
        #expect(PersistentSessions.recordedCopyName("", key: "") == nil)
        for name in ["../zmx-0123456789abcdef", "zmx-0123", "zmx-0123456789ABCDEF", "zmx-0123456789abcdeg", "current"] {
            #expect(PersistentSessions.recordedCopyName(PersistentSessions.binaryCopyRecord(key: "k", copyName: name), key: "k") == nil)
        }

        let attributes: [FileAttributeKey: Any] = [
            .systemFileNumber: NSNumber(value: 7), .size: NSNumber(value: 42), .modificationDate: Date(timeIntervalSince1970: 100.5),
        ]
        let key = PersistentSessions.binaryCopyKey(bundled: "/Apps/YEN.app/zmx", attributes: attributes)
        #expect(key != nil)
        let changes: [(FileAttributeKey, Any)] = [
            (.systemFileNumber, NSNumber(value: 8)), (.size, NSNumber(value: 43)), (.modificationDate, Date(timeIntervalSince1970: 101)),
        ]
        for (field, value) in changes {
            var changed = attributes
            changed[field] = value
            #expect(PersistentSessions.binaryCopyKey(bundled: "/Apps/YEN.app/zmx", attributes: changed) != key)
        }
        #expect(PersistentSessions.binaryCopyKey(bundled: "/Apps/YEN.app/zmx-other", attributes: attributes) != key)
        #expect(PersistentSessions.binaryCopyKey(bundled: "/Apps/YEN.app/zmx", attributes: nil) == nil)
        #expect(PersistentSessions.binaryCopyKey(bundled: "/Apps/YEN.app/zmx", attributes: [.size: NSNumber(value: 42)]) == nil)
    }

    @Test func onlyTheReleaseAppKeepsSessionsByDefaultAndAnExplicitChoiceWins() throws {
        let suite = "com.yenchat.yen.tests.persistent-sessions"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        defer { defaults.removePersistentDomain(forName: suite) }

        #expect(PersistentSessions.isEnabled(defaults: defaults, bundleIdentifier: "com.yenchat.yen"))
        #expect(!PersistentSessions.isEnabled(defaults: defaults, bundleIdentifier: "com.yenchat.yen.debug"))
        #expect(!PersistentSessions.isEnabled(defaults: defaults, bundleIdentifier: "com.yenchat.yenverify"))
        #expect(!PersistentSessions.isEnabled(defaults: defaults, bundleIdentifier: nil))

        defaults.set(false, forKey: PersistentSessions.enabledDefaultsKey)
        #expect(!PersistentSessions.isEnabled(defaults: defaults, bundleIdentifier: "com.yenchat.yen"))
        defaults.set(true, forKey: PersistentSessions.enabledDefaultsKey)
        #expect(PersistentSessions.isEnabled(defaults: defaults, bundleIdentifier: "com.yenchat.yen.debug"))
    }

    /// A pane that a test makes would join the sessions of whoever runs the tests.
    /// On the main actor, so that no other suite reads the preference in between.
    @MainActor
    @Test func aTestHostKeepsNoSessionsEvenWithThePreferenceOn() {
        let defaults = UserDefaults.standard
        let arguments = defaults.volatileDomain(forName: UserDefaults.argumentDomain)
        // The argument domain wins over the stored choice and never reaches the disk.
        func setArguments(_ values: [String: Any]) {
            defaults.removeVolatileDomain(forName: UserDefaults.argumentDomain)
            defaults.setVolatileDomain(values, forName: UserDefaults.argumentDomain)
        }
        defer { setArguments(arguments) }
        setArguments(arguments.merging([PersistentSessions.enabledDefaultsKey: true]) { $1 })

        #expect(PersistentSessions.isEnabled(defaults: defaults, bundleIdentifier: nil))
        #expect(!PersistentSessions.isEnabled)
    }

    @Test func turningThePreferenceOffKeepsAttachingALiveSession() throws {
        let directory = try directory(holding: [paneID])
        defer { try? FileManager.default.removeItem(atPath: directory) }
        #expect(prepare(enabled: false, socketDirectory: directory).environment["YEN_PERSISTENT_SESSION"] == paneID.uuidString)
    }

    @Test func aPaneRecordsTheCopyOfTheAppThatShowsIt() throws {
        let root = try scratchDirectory()
        defer { try? FileManager.default.removeItem(atPath: root) }
        let directory = URL(fileURLWithPath: root + "/zmx")
        let installed = PersistentSessions.Owner(bundleIdentifier: "com.yenchat.yen", bundlePath: "/Applications/YEN.app", processID: 4001)
        let localBuild = PersistentSessions.Owner(bundleIdentifier: "com.yenchat.yen", bundlePath: "/Users/dev/yen/zig-out/YEN.app", processID: 4002)

        // The first claim creates the directory, as the first pane of a new install does.
        PersistentSessions.claim(paneID, socketDirectory: directory.path, owner: installed)
        PersistentSessions.claim(parentID, socketDirectory: directory.path, owner: localBuild)
        try "not an owner record".write(to: directory.appendingPathComponent("\(UUID().uuidString).owner"), atomically: true, encoding: .utf8)
        try installed.record.write(to: directory.appendingPathComponent("notes.owner"), atomically: true, encoding: .utf8)
        #expect(PersistentSessions.owners(socketDirectory: directory.path) == [paneID.uuidString: installed, parentID.uuidString: localBuild])

        // A pane another process restores or reopens changes hands.
        let relaunched = PersistentSessions.Owner(bundleIdentifier: "com.yenchat.yen", bundlePath: "/Applications/YEN.app", processID: 4003)
        PersistentSessions.claim(paneID, socketDirectory: directory.path, owner: relaunched)
        #expect(PersistentSessions.owners(socketDirectory: directory.path)[paneID.uuidString] == relaunched)

        // An update keeps the identifier and the place; a local build shares only the identifier.
        #expect(relaunched.isSameCopy(as: installed))
        #expect(!localBuild.isSameCopy(as: installed))
    }

    @Test func anOwnerIsRunningOnlyWhileThatAppProcessLives() throws {
        let current = try #require(PersistentSessions.Owner.current)
        #expect(PersistentSessions.ownerIsRunning(current))
        // The same process identifier under another app is not the owner.
        #expect(!PersistentSessions.ownerIsRunning(.init(bundleIdentifier: "com.example.other", bundlePath: current.bundlePath, processID: current.processID)))

        let exited = Process()
        exited.executableURL = URL(fileURLWithPath: "/usr/bin/true")
        try exited.run()
        exited.waitUntilExit()
        #expect(!PersistentSessions.ownerIsRunning(.init(bundleIdentifier: current.bundleIdentifier, bundlePath: current.bundlePath, processID: exited.processIdentifier)))
    }

    @Test func onlyPaneSessionSocketsCountAsSessions() {
        let names = [paneID.uuidString, "\(paneID.uuidString).tty", "\(parentID.uuidString).zmx", "bin", "dev", "notes.txt"]
        #expect(PersistentSessions.sessionIDs(in: names) == [paneID])
    }

    @Test func endAllEndsEverySessionSocketAndSkipsPlainFiles() throws {
        let directory = try scratchDirectory()
        defer { try? FileManager.default.removeItem(atPath: directory) }
        let live = [paneID, parentID]
        var sockets: [Int32] = []
        for id in live {
            let fd = socket(AF_UNIX, SOCK_STREAM, 0)
            var address = sockaddr_un()
            address.sun_family = sa_family_t(AF_UNIX)
            let path = PersistentSessions.socketPath(for: id, socketDirectory: directory)
            withUnsafeMutableBytes(of: &address.sun_path) { buffer in
                buffer.copyBytes(from: Array(path.utf8) + [0])
            }
            let bound = withUnsafePointer(to: &address) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
            }
            #expect(bound == 0)
            sockets.append(fd)
        }
        defer { sockets.forEach { close($0) } }
        // A plain file with a session name is not a session.
        let plain = UUID()
        FileManager.default.createFile(atPath: "\(directory)/\(plain.uuidString)", contents: Data())

        var killed: [String] = []
        let ended = PersistentSessions.endAllSessions(socketDirectory: directory, zmxPath: "/z/zmx") { _, arguments, _ in
            killed.append(arguments.last ?? "")
        }

        #expect(ended == 2)
        #expect(killed.sorted() == live.map(\.uuidString).sorted())
    }

    @Test func quittingAsksOnlyAboutPanesWithoutALiveSession() {
        #expect(PersistentSessions.quitKillsProcess(needsConfirmQuit: true, paneID: paneID, hasSession: { _ in false }))
        #expect(!PersistentSessions.quitKillsProcess(needsConfirmQuit: true, paneID: paneID, hasSession: { _ in true }))
        #expect(!PersistentSessions.quitKillsProcess(needsConfirmQuit: false, paneID: paneID, hasSession: { _ in false }))
    }

    /// The records stay: the reaper needs them when the end fails, and removes
    /// them after the daemon has let go of its socket.
    @Test func closingAPaneEndsOnlyAnExistingSessionWithItsOwnBuildAndNeverDuringQuit() throws {
        let directory = try directory(holding: [paneID])
        defer { try? FileManager.default.removeItem(atPath: directory) }
        let build = PersistentSessions.binaryRecordPath(for: paneID, socketDirectory: directory)
        let tty = PersistentSessions.ttyRecordPath(for: paneID, socketDirectory: directory)
        var calls: [(path: String, arguments: [String], environment: [String: String])] = []
        func close(_ id: UUID, terminating: Bool = false) {
            PersistentSessions.paneDidClose(id, socketDirectory: directory, zmxPath: "/z/zmx", terminating: terminating) {
                calls.append(($0, $1, $2))
            }
        }

        close(parentID)
        close(paneID, terminating: true)
        #expect(calls.isEmpty)

        close(paneID)
        try "/usr/bin/true".write(toFile: build, atomically: true, encoding: .utf8)
        try "/dev/tty".write(toFile: tty, atomically: true, encoding: .utf8)
        close(paneID)
        #expect(calls.map(\.path) == ["/z/zmx", "/usr/bin/true"])
        for call in calls {
            #expect(call.arguments == ["kill", paneID.uuidString])
            // zmx creates logs/ with its own default (0750) unless told otherwise.
            #expect(call.environment == ["ZMX_DIR": directory, "ZMX_DIR_MODE": "0700"])
        }
        #expect(FileManager.default.fileExists(atPath: build))
        #expect(FileManager.default.fileExists(atPath: tty))
    }

    /// Short on purpose: a Unix socket path must stay under 104 bytes. Never the user's state.
    private func scratchDirectory() throws -> String {
        let path = "/tmp/yps-\(UUID().uuidString.prefix(8))"
        try FileManager.default.createDirectory(atPath: path, withIntermediateDirectories: true)
        return path
    }
}
