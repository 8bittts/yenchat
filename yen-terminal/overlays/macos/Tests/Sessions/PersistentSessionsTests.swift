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

    @Test func preparedPaneCarriesItsOwnSessionAndSocketDirectory() {
        var config = YEN.SurfaceConfiguration()
        config.environmentVariables = ["TERM": "xterm-256color"]
        var owned: [String] = []

        PersistentSessions.prepare(
            &config, paneID: paneID, enabled: true, zmxAvailable: true, socketDirectory: socketDirectory,
            resolveBinary: { _, _ in "/z/zmx-test" }, recordOwner: { owned.append("\($0.uuidString) in \($1)") }
        )

        #expect(config.environmentVariables[PersistentSessions.environmentKey] == paneID.uuidString)
        #expect(config.environmentVariables[PersistentSessions.socketDirectoryEnvironmentKey] == socketDirectory)
        #expect(config.environmentVariables[PersistentSessions.socketDirectoryModeEnvironmentKey] == "0700")
        #expect(config.environmentVariables[PersistentSessions.binaryEnvironmentKey] == "/z/zmx-test")
        // Ctrl+\ belongs to the program in the pane, not to zmx.
        #expect(config.environmentVariables["ZMX_NO_DETACH_KEY"] == "1")
        #expect(config.environmentVariables["TERM"] == "xterm-256color")
        // The process that shows a pane owns its session.
        #expect(owned == ["\(paneID.uuidString) in \(socketDirectory)"])
    }

    @Test func splitInheritingParentMarkerGetsItsOwnSession() {
        var config = YEN.SurfaceConfiguration()
        config.environmentVariables[PersistentSessions.environmentKey] = parentID.uuidString

        PersistentSessions.prepare(&config, paneID: paneID, enabled: true, zmxAvailable: true, socketDirectory: socketDirectory, resolveBinary: { _, _ in "/z/zmx-test" }, recordOwner: { _, _ in })

        #expect(config.environmentVariables[PersistentSessions.environmentKey] == paneID.uuidString)
    }

    @Test func disabledOrUnavailableRemovesAnInheritedMarker() {
        for (enabled, zmxAvailable) in [(false, true), (true, false)] {
            var config = YEN.SurfaceConfiguration()
            config.environmentVariables[PersistentSessions.environmentKey] = parentID.uuidString
            var owned = 0

            PersistentSessions.prepare(
                &config, paneID: paneID, enabled: enabled, zmxAvailable: zmxAvailable, socketDirectory: socketDirectory,
                resolveBinary: { _, _ in "/z/zmx-test" }, recordOwner: { _, _ in owned += 1 }
            )

            #expect(config.environmentVariables[PersistentSessions.environmentKey] == nil)
            #expect(owned == 0)
        }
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

    @Test func paneStartedForAnExplicitCommandStaysEphemeral() {
        var config = YEN.SurfaceConfiguration()
        config.command = "/usr/bin/top"
        config.environmentVariables[PersistentSessions.environmentKey] = parentID.uuidString
        var owned = 0

        PersistentSessions.prepare(
            &config, paneID: paneID, enabled: true, zmxAvailable: true, socketDirectory: socketDirectory,
            resolveBinary: { _, _ in "/z/zmx-test" }, recordOwner: { _, _ in owned += 1 }
        )

        #expect(config.environmentVariables[PersistentSessions.environmentKey] == nil)
        #expect(config.environmentVariables[PersistentSessions.socketDirectoryEnvironmentKey] == nil)
        #expect(owned == 0)
    }

    @Test func socketPathOverTheUnixLimitStaysEphemeral() {
        let longDirectory = "/Users/" + String(repeating: "u", count: 70) + "/.local/state/yen/zmx"
        var config = YEN.SurfaceConfiguration()

        PersistentSessions.prepare(&config, paneID: paneID, enabled: true, zmxAvailable: true, socketDirectory: longDirectory, resolveBinary: { _, _ in "/z/zmx-test" }, recordOwner: { _, _ in })

        #expect(PersistentSessions.socketPath(for: paneID, socketDirectory: longDirectory).utf8.count > PersistentSessions.maxSocketPathLength)
        #expect(config.environmentVariables[PersistentSessions.environmentKey] == nil)
    }

    @MainActor @Test func departedPaneEndsAfterUndoUnlessAWindowHoldsItAgain() async throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("yen-persistent-left-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let undoneID = UUID()
        let closedID = UUID()
        let ephemeralID = UUID()
        for id in [undoneID, closedID] {
            FileManager.default.createFile(atPath: directory.appendingPathComponent(id.uuidString).path, contents: Data())
        }

        var closed: [UUID] = []
        for id in [undoneID, closedID, ephemeralID] {
            PersistentSessions.paneLeftTree(
                id,
                undoExpiration: .zero,
                socketDirectory: directory.path,
                isStillPresent: { $0 == undoneID },
                close: { closed.append($0) }
            )
        }

        #expect(closed.isEmpty)
        try await Task.sleep(for: PersistentSessions.closeGrace + .milliseconds(800))
        #expect(closed == [closedID])
    }

    @MainActor @Test func quittingInsideTheUndoWindowEndsTheSessionOfAClosedPane() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("yen-persistent-quit-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let closedID = UUID()
        let undoneID = UUID()
        for id in [closedID, undoneID] {
            FileManager.default.createFile(atPath: directory.appendingPathComponent(id.uuidString).path, contents: Data())
        }

        // Both panes left their windows a moment ago; undo brought one back.
        var closed: [UUID] = []
        for id in [closedID, undoneID] {
            PersistentSessions.paneLeftTree(
                id,
                undoExpiration: .seconds(600),
                socketDirectory: directory.path,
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
        // Short on purpose: a socket path over 103 bytes keeps a pane ephemeral.
        let directory = URL(fileURLWithPath: "/tmp/yps-\(UUID().uuidString.prefix(8))")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        FileManager.default.createFile(atPath: directory.appendingPathComponent(paneID.uuidString).path, contents: Data())

        var restored = YEN.SurfaceConfiguration()
        PersistentSessions.prepare(
            &restored, paneID: paneID, enabled: false, zmxAvailable: true,
            socketDirectory: directory.path, resolveBinary: { _, _ in "/z/zmx-test" }
        )
        #expect(restored.environmentVariables[PersistentSessions.environmentKey] == paneID.uuidString)

        var fresh = YEN.SurfaceConfiguration()
        PersistentSessions.prepare(
            &fresh, paneID: UUID(), enabled: false, zmxAvailable: true,
            socketDirectory: directory.path, resolveBinary: { _, _ in "/z/zmx-test" }
        )
        #expect(fresh.environmentVariables[PersistentSessions.environmentKey] == nil)
    }

    @Test func aPaneRecordsTheCopyOfTheAppThatShowsIt() throws {
        // Short on purpose, like the socket directory it stands in for.
        let directory = URL(fileURLWithPath: "/tmp/yps-\(UUID().uuidString.prefix(8))")
        defer { try? FileManager.default.removeItem(at: directory) }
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
        // Short on purpose: a Unix socket path must stay under 104 bytes.
        let directory = "/tmp/yps-\(UUID().uuidString.prefix(8))"
        try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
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

    @Test func failedSessionEndPreservesRecoveryRecords() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let socket = directory.appendingPathComponent(paneID.uuidString)
        try Data().write(to: socket)
        let binary = socket.appendingPathExtension("zmx")
        let tty = socket.appendingPathExtension("tty")
        try "/usr/bin/false".write(to: binary, atomically: true, encoding: .utf8)
        try "/dev/tty".write(to: tty, atomically: true, encoding: .utf8)

        PersistentSessions.paneDidClose(paneID, socketDirectory: directory.path, zmxPath: "/usr/bin/false", terminating: false)
        #expect(FileManager.default.fileExists(atPath: binary.path))
        #expect(FileManager.default.fileExists(atPath: tty.path))
    }

    @Test func quittingAsksOnlyAboutPanesWithoutALiveSession() {
        #expect(PersistentSessions.quitKillsProcess(needsConfirmQuit: true, paneID: paneID, hasSession: { _ in false }))
        #expect(!PersistentSessions.quitKillsProcess(needsConfirmQuit: true, paneID: paneID, hasSession: { _ in true }))
        #expect(!PersistentSessions.quitKillsProcess(needsConfirmQuit: false, paneID: paneID, hasSession: { _ in false }))
    }

    @Test func closingAPaneEndsOnlyAnExistingSessionAndNeverDuringQuit() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("yen-persistent-sessions-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }

        var calls: [(String, [String], [String: String])] = []
        let record: (String, [String], [String: String]) -> Void = { calls.append(($0, $1, $2)) }

        PersistentSessions.paneDidClose(paneID, socketDirectory: directory.path, zmxPath: "/z/zmx", terminating: false, run: record)
        #expect(calls.isEmpty)

        FileManager.default.createFile(atPath: directory.appendingPathComponent(paneID.uuidString).path, contents: Data())

        PersistentSessions.paneDidClose(paneID, socketDirectory: directory.path, zmxPath: "/z/zmx", terminating: true, run: record)
        #expect(calls.isEmpty)

        PersistentSessions.paneDidClose(paneID, socketDirectory: directory.path, zmxPath: "/z/zmx", terminating: false, run: record)
        #expect(calls.count == 1)
        #expect(calls.first?.0 == "/z/zmx")
        #expect(calls.first?.1 == ["kill", paneID.uuidString])
        // zmx creates logs/ with its own default (0750) unless told otherwise.
        #expect(calls.first?.2 == [
            PersistentSessions.socketDirectoryEnvironmentKey: directory.path,
            PersistentSessions.socketDirectoryModeEnvironmentKey: "0700",
        ])
    }

    @Test func everyAppSideZmxRunGetsTheDirectoryMode() {
        #expect(PersistentSessions.zmxEnvironment(socketDirectory: "/tmp/yz") == ["ZMX_DIR": "/tmp/yz", "ZMX_DIR_MODE": "0700"])
    }

    /// A short /tmp path, as the socket limit needs, never the user's state.
    private func scratchDirectory() throws -> String {
        let path = "/tmp/yps-\(UUID().uuidString.prefix(8))"
        try FileManager.default.createDirectory(atPath: path, withIntermediateDirectories: true)
        return path
    }

    private func mode(_ path: String) -> Int? {
        (try? FileManager.default.attributesOfItem(atPath: path)[.posixPermissions] as? NSNumber)?.intValue
    }

    @Test func anExistingSessionDirectoryIsMadePrivate() throws {
        let root = try scratchDirectory()
        defer { try? FileManager.default.removeItem(atPath: root) }
        let directory = root + "/zmx"
        for path in [directory, directory + "/logs", directory + "/bin"] {
            try FileManager.default.createDirectory(atPath: path, withIntermediateDirectories: true)
            chmod(path, 0o750)
        }
        PersistentSessions.secureSocketDirectory(directory)
        #expect(mode(directory) == 0o700)
        #expect(mode(directory + "/logs") == 0o700)
        #expect(mode(directory + "/bin") == 0o700)
    }

    @Test func theRepairNeverFollowsASymlinkAndNeverFails() throws {
        let root = try scratchDirectory()
        defer { try? FileManager.default.removeItem(atPath: root) }
        let elsewhere = root + "/elsewhere"
        let logsElsewhere = root + "/logs-elsewhere"
        for path in [elsewhere, logsElsewhere, root + "/real"] {
            try FileManager.default.createDirectory(atPath: path, withIntermediateDirectories: true)
            chmod(path, 0o755)
        }
        // The session directory itself is a symlink: leave both alone.
        try FileManager.default.createSymbolicLink(atPath: root + "/linked", withDestinationPath: elsewhere)
        PersistentSessions.secureSocketDirectory(root + "/linked")
        #expect(mode(elsewhere) == 0o755)
        // logs/ is a symlink inside a real directory: repair the directory only.
        try FileManager.default.createSymbolicLink(atPath: root + "/real/logs", withDestinationPath: logsElsewhere)
        PersistentSessions.secureSocketDirectory(root + "/real")
        #expect(mode(root + "/real") == 0o700)
        #expect(mode(logsElsewhere) == 0o755)
        // A missing directory is not an error.
        PersistentSessions.secureSocketDirectory(root + "/missing")
        #expect(!FileManager.default.fileExists(atPath: root + "/missing"))
    }

    @Test func claimingAPaneCreatesAPrivateDirectory() throws {
        let root = try scratchDirectory()
        defer { try? FileManager.default.removeItem(atPath: root) }
        let directory = root + "/zmx"
        PersistentSessions.claim(paneID, socketDirectory: directory)
        #expect(mode(directory) == 0o700)
        try? FileManager.default.removeItem(atPath: directory)
        try FileManager.default.createDirectory(atPath: directory + "/logs", withIntermediateDirectories: true)
        chmod(directory, 0o750)
        chmod(directory + "/logs", 0o750)
        PersistentSessions.claim(paneID, socketDirectory: directory)
        #expect(mode(directory) == 0o700)
        #expect(mode(directory + "/logs") == 0o700)
    }
}
