import AppKit
import CryptoKit
import Foundation

/// Persistent sessions: a pane runs inside the bundled zmx so its shell keeps
/// running when the app quits, crashes or updates (_docs/01-architecture.md ->
/// Persistent sessions).
///
/// The app only marks a pane. `prepare` sets `YEN_PERSISTENT_SESSION=<pane UUID>`
/// and the socket directory; the engine (`src/termio/yen_session.zig`) wraps the
/// final shell command in `zmx attach <pane UUID>` after shell integration, so
/// integration still applies to the shell zmx starts. A restored pane keeps its
/// UUID, so the same call reattaches it.
///
/// Lifecycle: closing a pane ends its session; quitting, crashing or updating
/// the app only detaches. A pane that leaves its split tree or window
/// (`paneLeftTree`) is checked once the undo-close window has expired, and its
/// session ends if no terminal window holds it any more. The release of a
/// pane's view ends nothing: a window restore that fails releases panes nobody
/// closed, and the reaper reopens those. The check is ignored after
/// `applicationWillTerminate`, and a crash never runs it. A quit inside the undo
/// window ends the panes that already left (`endDepartedPanes`), because the
/// delayed check would never run.
///
/// Ownership: `prepare` records the copy of the app that shows a pane in
/// `<UUID>.owner`. The reaper reopens a detached session in a window only for
/// the copy that was showing it, so a session another copy started stays
/// detached.
enum PersistentSessions {
    static let enabledDefaultsKey = "com.yenchat.yen.persistentSessions"
    static let environmentKey = "YEN_PERSISTENT_SESSION"
    static let socketDirectoryEnvironmentKey = "ZMX_DIR"
    static let socketDirectoryModeEnvironmentKey = "ZMX_DIR_MODE"
    static let socketDirectoryMode = "0700"
    /// zmx takes Ctrl+\ as its own detach key unless this is set, and a
    /// detached client closes the pane.
    static let noDetachKeyEnvironmentKey = "ZMX_NO_DETACH_KEY"
    /// The zmx build that attaches this pane's session (yen_session.zig).
    static let binaryEnvironmentKey = "YEN_PERSISTENT_SESSION_ZMX"

    /// A Unix socket path holds at most 104 bytes including its terminator on
    /// macOS; zmx refuses a longer `<dir>/<name>` with `NameTooLong`.
    static let maxSocketPathLength = 103

    /// The release app keeps sessions by default. Any other identity (the Debug
    /// build, the verify copy) needs the preference set. A test host keeps none,
    /// so a test run never starts sessions in the user's state directory.
    static let releaseBundleIdentifier = "com.yenchat.yen"

    static var isEnabled: Bool {
        !isRunningUnderXCTest() &&
            isEnabled(defaults: .standard, bundleIdentifier: Bundle.main.bundleIdentifier)
    }

    nonisolated static func isEnabled(defaults: UserDefaults, bundleIdentifier: String?) -> Bool {
        if let value = defaults.object(forKey: enabledDefaultsKey) as? Bool { return value }
        return bundleIdentifier == releaseBundleIdentifier
    }

    /// Sessions live under the user's state directory, not `$TMPDIR` or `/tmp`,
    /// which macOS clears of old files on a schedule.
    nonisolated static func socketDirectory(home: String = NSHomeDirectory()) -> String {
        (home as NSString).appendingPathComponent(".local/state/yen/zmx")
    }

    nonisolated static func zmxPath(resourcePath: String? = Bundle.main.resourcePath) -> String? {
        guard let resourcePath else { return nil }
        let path = (resourcePath as NSString).appendingPathComponent("bin/zmx")
        return FileManager.default.isExecutableFile(atPath: path) ? path : nil
    }

    nonisolated static func sessionName(for paneID: UUID) -> String {
        paneID.uuidString
    }

    /// The patched zmx daemon records a session's inner pty path here; the
    /// engine reads it for password-prompt detection (yen_session.zig), and a
    /// session pane reads its foreground program from it (PaneActivity).
    nonisolated static func ttyRecordPath(for paneID: UUID, socketDirectory: String) -> String {
        socketPath(for: paneID, socketDirectory: socketDirectory) + ".tty"
    }

    /// Which zmx build started a session. A Sparkle update or vendor bump can
    /// ship a zmx with another protocol, so a session is always attached and
    /// ended with the build that created it.
    nonisolated static func binaryRecordPath(for paneID: UUID, socketDirectory: String) -> String {
        socketPath(for: paneID, socketDirectory: socketDirectory) + ".zmx"
    }

    nonisolated static func binaryDirectory(socketDirectory: String) -> String {
        (socketDirectory as NSString).appendingPathComponent("bin")
    }

    nonisolated static func recordedBinary(for paneID: UUID, socketDirectory: String) -> String? {
        let record = binaryRecordPath(for: paneID, socketDirectory: socketDirectory)
        guard let path = try? String(contentsOfFile: record, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines),
              path.hasPrefix("/"), FileManager.default.isExecutableFile(atPath: path) else { return nil }
        return path
    }

    nonisolated(unsafe) private static var binaryCopyCache: (key: String, path: String)?
    private static let binaryCopyLock = NSLock()

    /// `bin/current`: the key of the bundled build last hashed and the name of
    /// its digest copy, so a launch does not hash the bundled build again.
    static let binaryCopyRecordName = "current"

    /// The bundled build's identity without reading it: its path, file number,
    /// size and modification time. Nil when any is unknown, which forces a hash.
    nonisolated static func binaryCopyKey(bundled: String, attributes: [FileAttributeKey: Any]?) -> String? {
        guard let attributes,
              let fileNumber = (attributes[.systemFileNumber] as? NSNumber)?.uint64Value,
              let size = (attributes[.size] as? NSNumber)?.int64Value,
              let modified = (attributes[.modificationDate] as? Date)?.timeIntervalSince1970 else { return nil }
        return "\(fileNumber) \(size) \(modified) \(bundled)"
    }

    /// A digest copy's file name: `zmx-` and 16 lowercase hex digits.
    nonisolated static func isBinaryCopyName(_ name: String) -> Bool {
        let digest = name.dropFirst(4)
        return name.hasPrefix("zmx-") && digest.utf8.count == 16
            && digest.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    nonisolated static func binaryCopyRecord(key: String, copyName: String) -> String {
        "\(key)\n\(copyName)\n"
    }

    /// The copy name a record holds for `key`, or nil when the record is for
    /// another build or names anything but a digest copy.
    nonisolated static func recordedCopyName(_ record: String, key: String) -> String? {
        let lines = record.split(separator: "\n", omittingEmptySubsequences: false)
        guard lines.count >= 2, lines[0] == key else { return nil }
        let name = String(lines[1])
        return isBinaryCopyName(name) ? name : nil
    }

    /// A digest-named copy of the bundled zmx under the socket directory. It
    /// outlives the app bundle, so an update cannot remove the build a running
    /// session needs.
    nonisolated static func currentBinaryCopy(bundled: String, socketDirectory: String) -> String? {
        let key = binaryCopyKey(bundled: bundled, attributes: try? FileManager.default.attributesOfItem(atPath: bundled))
        let directory = binaryDirectory(socketDirectory: socketDirectory)
        let cacheKey = key.map { [$0, socketDirectory].joined(separator: "\u{0}") }
        if let cacheKey,
           let cached = binaryCopyLock.withLock({ binaryCopyCache.flatMap { $0.key == cacheKey ? $0.path : nil } }),
           FileManager.default.isExecutableFile(atPath: cached) {
            return cached
        }
        let target: String
        if let key, let recorded = recordedBinaryCopy(key: key, directory: directory) {
            target = recorded
        } else {
            guard let made = makeBinaryCopy(bundled: bundled, directory: directory) else { return nil }
            target = made
            if let key {
                let record = (directory as NSString).appendingPathComponent(binaryCopyRecordName)
                try? binaryCopyRecord(key: key, copyName: (made as NSString).lastPathComponent)
                    .write(toFile: record, atomically: true, encoding: .utf8)
            }
        }
        if let cacheKey { binaryCopyLock.withLock { binaryCopyCache = (cacheKey, target) } }
        return target
    }

    nonisolated private static func recordedBinaryCopy(key: String, directory: String) -> String? {
        let record = (directory as NSString).appendingPathComponent(binaryCopyRecordName)
        guard let text = try? String(contentsOfFile: record, encoding: .utf8),
              let name = recordedCopyName(text, key: key) else { return nil }
        let target = (directory as NSString).appendingPathComponent(name)
        return FileManager.default.isExecutableFile(atPath: target) ? target : nil
    }

    /// Hash the bundled build and copy it to `zmx-<digest>` unless that copy exists.
    nonisolated private static func makeBinaryCopy(bundled: String, directory: String) -> String? {
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: bundled), options: .mappedIfSafe) else { return nil }
        let digest = SHA256.hash(data: data).prefix(8).map { String(format: "%02x", $0) }.joined()
        let target = (directory as NSString).appendingPathComponent("zmx-\(digest)")
        let manager = FileManager.default
        if !manager.isExecutableFile(atPath: target) {
            do {
                try manager.createDirectory(atPath: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
                let staging = (directory as NSString).appendingPathComponent(".zmx-\(UUID().uuidString)")
                // Whatever fails below, such as a full disk, leaves no copy behind.
                defer { try? manager.removeItem(atPath: staging) }
                try manager.copyItem(atPath: bundled, toPath: staging)
                try manager.setAttributes([.posixPermissions: 0o755], ofItemAtPath: staging)
                guard rename(staging, target) == 0 || manager.isExecutableFile(atPath: target) else { return nil }
            } catch {
                return nil
            }
        }
        return target
    }

    /// The build that should attach this pane. A session that answers keeps the build
    /// recorded for it; a session without a record predates the record and uses
    /// the current build; a new session records the current build.
    nonisolated static func sessionBinary(
        for paneID: UUID,
        socketDirectory: String,
        bundled: String? = zmxPath()
    ) -> String? {
        let answers = sessionAnswers(paneID, socketDirectory: socketDirectory)
        if answers, let recorded = recordedBinary(for: paneID, socketDirectory: socketDirectory) {
            return recorded
        }
        guard let bundled, let current = currentBinaryCopy(bundled: bundled, socketDirectory: socketDirectory) else {
            return nil
        }
        if !answers {
            try? current.write(
                toFile: binaryRecordPath(for: paneID, socketDirectory: socketDirectory),
                atomically: true,
                encoding: .utf8
            )
        }
        return current
    }

    nonisolated static func socketPath(for paneID: UUID, socketDirectory: String) -> String {
        (socketDirectory as NSString).appendingPathComponent(sessionName(for: paneID))
    }

    // MARK: - Ownership

    static let ownerRecordSuffix = ".owner"

    /// The copy of the app that last showed a pane's session: its identifier,
    /// where its bundle is, and the process that attached the pane.
    struct Owner: Equatable {
        let bundleIdentifier: String
        let bundlePath: String
        let processID: Int32

        /// This process, or nil when it has no bundle identifier.
        static var current: Owner? {
            Bundle.main.bundleIdentifier.map {
                Owner(
                    bundleIdentifier: $0,
                    bundlePath: Bundle.main.bundleURL.resolvingSymlinksInPath().path,
                    processID: ProcessInfo.processInfo.processIdentifier
                )
            }
        }

        init(bundleIdentifier: String, bundlePath: String, processID: Int32) {
            self.bundleIdentifier = bundleIdentifier
            self.bundlePath = bundlePath
            self.processID = processID
        }

        /// Three lines: the bundle identifier, the bundle path, the process identifier.
        init?(record: String) {
            let lines = record.split(separator: "\n", omittingEmptySubsequences: true)
            guard lines.count == 3, let processID = Int32(lines[2]), processID > 0 else { return nil }
            self.init(bundleIdentifier: String(lines[0]), bundlePath: String(lines[1]), processID: processID)
        }

        var record: String {
            "\(bundleIdentifier)\n\(bundlePath)\n\(processID)\n"
        }

        /// The same installed copy: an update keeps both, a local build or a
        /// test copy differs in at least one.
        func isSameCopy(as other: Owner) -> Bool {
            bundleIdentifier == other.bundleIdentifier && bundlePath == other.bundlePath
        }
    }

    /// The environment for running zmx against `socketDirectory`. zmx creates
    /// the directory and logs/ with 0750 unless ZMX_DIR_MODE says otherwise,
    /// and its logs record working directories and environment values.
    nonisolated static func zmxEnvironment(socketDirectory: String) -> [String: String] {
        [socketDirectoryEnvironmentKey: socketDirectory, socketDirectoryModeEnvironmentKey: socketDirectoryMode]
    }

    /// Take group and other access off an existing session directory and its
    /// `logs/` and `bin/`, as zmx with ZMX_DIR_MODE would have created them. Each is opened
    /// without following a symlink and changed only when the user owns it;
    /// a failure leaves it as it was and never stops a session.
    nonisolated static func secureSocketDirectory(_ socketDirectory: String) {
        guard makePrivate(socketDirectory) else { return }
        for name in ["logs", "bin"] {
            _ = makePrivate((socketDirectory as NSString).appendingPathComponent(name))
        }
    }

    /// Keep other accounts out of YEN's own state and cache folders. The engine
    /// writes crash records there, which hold app memory and so terminal text,
    /// with the default 0755 folder and 0644 file modes.
    nonisolated static func secureUserFolders(
        home: String = NSHomeDirectory(),
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) {
        let stateHome = environment["XDG_STATE_HOME"].flatMap { $0.isEmpty ? nil : $0 } ?? home + "/.local/state"
        var folders = [stateHome + "/yen"]
        // With XDG_CACHE_HOME set, the engine uses ~/Library/Caches, which is already private.
        if (environment["XDG_CACHE_HOME"] ?? "").isEmpty { folders.append(home + "/.cache/yen") }
        for folder in folders {
            try? FileManager.default.createDirectory(
                atPath: folder,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
            _ = makePrivate(folder)
        }
    }

    /// True when `path` is now a private directory the user owns.
    nonisolated private static func makePrivate(_ path: String) -> Bool {
        let descriptor = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard descriptor >= 0 else { return false }
        defer { close(descriptor) }
        var info = stat()
        guard fstat(descriptor, &info) == 0, info.st_uid == getuid(), (info.st_mode & S_IFMT) == S_IFDIR else { return false }
        // Remove group and other access; never add any (a 0700 result for the
        // usual 0750, and a deliberately locked 0000 stays 0000).
        if info.st_mode & 0o077 != 0 {
            guard fchmod(descriptor, info.st_mode & 0o700) == 0 else { return false }
        }
        return true
    }

    nonisolated static func ownerRecordPath(for paneID: UUID, socketDirectory: String) -> String {
        socketPath(for: paneID, socketDirectory: socketDirectory) + ownerRecordSuffix
    }

    /// Record this process as the one showing a pane's session.
    nonisolated static func claim(_ paneID: UUID, socketDirectory: String, owner: Owner? = .current) {
        guard let owner else { return }
        // zmx creates the directory only when the pane's shell starts.
        try? FileManager.default.createDirectory(
            atPath: socketDirectory,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        // A directory an older YEN, the CLI or zmx's default made is 0750.
        secureSocketDirectory(socketDirectory)
        try? owner.record.write(
            toFile: ownerRecordPath(for: paneID, socketDirectory: socketDirectory),
            atomically: true,
            encoding: .utf8
        )
    }

    /// The owner recorded for each pane session, by session name.
    nonisolated static func owners(socketDirectory: String = socketDirectory()) -> [String: Owner] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: socketDirectory)) ?? []
        var owners: [String: Owner] = [:]
        for file in names where file.hasSuffix(ownerRecordSuffix) {
            let name = String(file.dropLast(ownerRecordSuffix.count))
            let path = (socketDirectory as NSString).appendingPathComponent(file)
            guard UUID(uuidString: name) != nil,
                  let record = try? String(contentsOfFile: path, encoding: .utf8),
                  let owner = Owner(record: record) else { continue }
            owners[name] = owner
        }
        return owners
    }

    /// True while the recorded owner is a running instance of that app. A
    /// process identifier reused by another program is not the owner.
    nonisolated static func ownerIsRunning(_ owner: Owner) -> Bool {
        guard kill(owner.processID, 0) == 0 else { return false }
        return NSRunningApplication(processIdentifier: owner.processID)?.bundleIdentifier == owner.bundleIdentifier
    }

    /// Mark a new or restored pane to run inside its own session.
    ///
    /// The marker is always overwritten or removed: a split or tab inherits its
    /// parent's environment, and an inherited marker would attach the new pane
    /// to the parent's session.
    static func prepare(
        _ config: inout YEN.SurfaceConfiguration,
        paneID: UUID,
        enabled: Bool = isEnabled,
        zmxAvailable: Bool = zmxPath() != nil,
        socketDirectory: String = socketDirectory(),
        resolveBinary: (UUID, String) -> String? = { sessionBinary(for: $0, socketDirectory: $1) },
        recordOwner: (UUID, String) -> Void = { claim($0, socketDirectory: $1) }
    ) {
        // The engine patch calls this once per new surface, so remote panes
        // hook in here: an opened or restored remote pane gets its attach
        // command first and is then skipped below like any pane with a command.
        RemotePanes.prepare(&config, paneID: paneID)
        PaneSessionRecords.setLive(paneID, false)
        config.environmentVariables.removeValue(forKey: environmentKey)
        config.environmentVariables.removeValue(forKey: binaryEnvironmentKey)

        // A pane started for an explicit command (AppleScript, a palette
        // action, a file opener) stays ephemeral: its command is the point.
        // Turning the preference off only affects new panes: a pane whose
        // session is still alive keeps attaching, so nothing is stranded.
        guard enabled || sessionAnswers(paneID, socketDirectory: socketDirectory),
              zmxAvailable, config.command == nil else { return }
        guard socketPath(for: paneID, socketDirectory: socketDirectory).utf8.count <= maxSocketPathLength else { return }

        config.environmentVariables[environmentKey] = sessionName(for: paneID)
        config.environmentVariables[socketDirectoryEnvironmentKey] = socketDirectory
        config.environmentVariables[socketDirectoryModeEnvironmentKey] = socketDirectoryMode
        config.environmentVariables[noDetachKeyEnvironmentKey] = "1"
        if let binary = resolveBinary(paneID, socketDirectory) {
            config.environmentVariables[binaryEnvironmentKey] = binary
        }
        recordOwner(paneID, socketDirectory)
        PaneSessionRecords.setLive(paneID, true)
    }

    /// True when the pane's session has a socket on disk, dead or alive.
    nonisolated static func hasSession(_ paneID: UUID, socketDirectory: String = socketDirectory()) -> Bool {
        FileManager.default.fileExists(atPath: socketPath(for: paneID, socketDirectory: socketDirectory))
    }

    /// True when the pane's session has a daemon behind its socket. A restart of
    /// the Mac or a killed daemon leaves the socket on disk, and connecting to
    /// it is then refused at once.
    nonisolated static func sessionAnswers(_ paneID: UUID, socketDirectory: String) -> Bool {
        checkSession(paneID, socketDirectory: socketDirectory, uncertain: true) { _ in true }
    }

    /// A 1.313 daemon can answer the current client, and the build record can
    /// be stale or absent. Verify the listener before ending an orphan.
    nonisolated static func canExpire(_ paneID: UUID, socketDirectory: String, bundled: String) -> Bool {
        if let binary = recordedBinary(for: paneID, socketDirectory: socketDirectory),
           !FileManager.default.contentsEqual(atPath: binary, andPath: bundled) { return false }
        return checkSession(paneID, socketDirectory: socketDirectory, uncertain: false) { descriptor in
            var pid: pid_t = 0
            var length = socklen_t(MemoryLayout<pid_t>.size)
            var path = [CChar](repeating: 0, count: Int(MAXPATHLEN))
            guard getsockopt(descriptor, SOL_LOCAL, LOCAL_PEERPID, &pid, &length) == 0, pid > 0,
                  proc_pidpath(pid, &path, UInt32(path.count)) > 0 else { return false }
            return FileManager.default.contentsEqual(atPath: String(cString: path), andPath: bundled)
        }
    }

    nonisolated private static func checkSession(
        _ paneID: UUID, socketDirectory: String, uncertain: Bool, connectedTo: (Int32) -> Bool
    ) -> Bool {
        guard hasSession(paneID, socketDirectory: socketDirectory) else { return false }
        let path = Array(socketPath(for: paneID, socketDirectory: socketDirectory).utf8)
        guard path.count <= maxSocketPathLength else { return uncertain }
        let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
        guard descriptor >= 0 else { return uncertain }
        defer { close(descriptor) }
        _ = fcntl(descriptor, F_SETFD, FD_CLOEXEC)
        _ = fcntl(descriptor, F_SETFL, O_NONBLOCK)
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path) }
        let connected = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        return connected == 0 ? connectedTo(descriptor) : uncertain && errno != ECONNREFUSED
    }

    /// Quitting kills a pane's process only when the pane is not in a live
    /// session; a session survives the quit, so it needs no confirmation. A
    /// remote pane's session lives on the peer: quitting ends only the local
    /// client, and restore reattaches it.
    nonisolated static func quitKillsProcess(
        needsConfirmQuit: Bool,
        paneID: UUID,
        hasSession: (UUID) -> Bool = { sessionAnswers($0, socketDirectory: socketDirectory()) },
        isRemote: (UUID) -> Bool = { RemotePanes.identity(for: $0) != nil }
    ) -> Bool {
        needsConfirmQuit && !hasSession(paneID) && !isRemote(paneID)
    }

    // MARK: - Lifecycle

    private static let terminationLock = NSLock()
    nonisolated(unsafe) private static var terminating = false

    /// Called from `applicationWillTerminate`: from here on a pane teardown is
    /// the app going away, not the user closing the pane.
    nonisolated static func markTerminating() {
        terminationLock.withLock { terminating = true }
    }

    nonisolated static var isTerminating: Bool {
        terminationLock.withLock { terminating }
    }

    /// End the session of a pane the user closed. Safe from any thread and for
    /// a pane that never had a session: it only acts when the session's socket
    /// exists.
    nonisolated static func paneDidClose(
        _ paneID: UUID,
        socketDirectory: String = socketDirectory(),
        zmxPath: String? = zmxPath(),
        terminating: Bool = isTerminating,
        run: (String, [String], [String: String]) -> Void = launchDetached
    ) {
        guard !terminating, let zmxPath else { return }
        guard hasSession(paneID, socketDirectory: socketDirectory) else { return }
        let binary = recordedBinary(for: paneID, socketDirectory: socketDirectory) ?? zmxPath
        run(binary, ["kill", sessionName(for: paneID)], zmxEnvironment(socketDirectory: socketDirectory))
        // The reaper removes recovery records after the daemon releases its socket.
    }

    /// Pane sessions named in a listing of the socket directory. Records
    /// (`<UUID>.tty`, `<UUID>.zmx`), `bin/` and foreign names are not sessions.
    nonisolated static func sessionIDs(in fileNames: [String]) -> [UUID] {
        fileNames.compactMap { UUID(uuidString: $0) }.sorted { $0.uuidString < $1.uuidString }
    }

    /// Pane sessions whose socket exists now, open in a window or not.
    nonisolated static func liveSessionIDs(socketDirectory: String = socketDirectory()) -> [UUID] {
        let manager = FileManager.default
        let names = (try? manager.contentsOfDirectory(atPath: socketDirectory)) ?? []
        return sessionIDs(in: names).filter { id in
            let path = socketPath(for: id, socketDirectory: socketDirectory)
            return (try? manager.attributesOfItem(atPath: path)[.type] as? FileAttributeType) == .typeSocket
        }
    }

    /// End every pane session (Settings > General > End All Sessions). A pane
    /// still open in a window loses its shell, exactly as if it exited.
    @discardableResult
    nonisolated static func endAllSessions(
        socketDirectory: String = socketDirectory(),
        zmxPath: String? = zmxPath(),
        run: (String, [String], [String: String]) -> Void = launchDetached
    ) -> Int {
        let ids = liveSessionIDs(socketDirectory: socketDirectory)
        for id in ids {
            paneDidClose(id, socketDirectory: socketDirectory, zmxPath: zmxPath, terminating: false, run: run)
        }
        return ids.count
    }

    /// Grace added to the undo timeout before a departed pane is judged closed.
    static let closeGrace: Duration = .seconds(2)

    /// One close of a pane. Undo can bring the pane back and a person can close
    /// it again, so a later close replaces an earlier one.
    nonisolated private struct Departure: Equatable {
        let id = UUID()
        let endsSession: Bool
    }

    /// Panes that left a tree or a closing window and wait for the undo window
    /// to end. A quit judges them at once (`endDepartedPanes`).
    private static let departedLock = NSLock()
    nonisolated(unsafe) private static var departed: [UUID: Departure] = [:]

    /// Take a pane out of the waiting set; false when a later close replaced
    /// this one or a quit already judged it.
    nonisolated private static func takeDeparted(_ paneID: UUID, _ departure: Departure) -> Bool {
        departedLock.withLock {
            guard departed[paneID] == departure else { return false }
            departed[paneID] = nil
            return true
        }
    }

    /// A pane left its split tree or its window closed. Once undo can no longer
    /// bring it back, forget its remote identity and end its session, unless a
    /// terminal window holds it again (an undone close, or a pane moved to
    /// another window). When the pane's client ended first, nobody closed the
    /// pane, so a session that outlived its client keeps running. A new pane
    /// has a session before the session has a socket.
    static func paneLeftTree(
        _ paneID: UUID,
        clientEnded: Bool = false,
        undoExpiration: Duration,
        socketDirectory: String = socketDirectory(),
        isStillPresent: @escaping @MainActor (UUID) -> Bool = paneIsInAnyTerminalWindow,
        close: @escaping @MainActor (UUID) -> Void = { paneDidClose($0) }
    ) {
        let isInSession = PaneSessionRecords.isLive(paneID) || hasSession(paneID, socketDirectory: socketDirectory)
        let departure = Departure(endsSession: isInSession && !clientEnded)
        departedLock.withLock { departed[paneID] = departure }
        let delay = (undoExpiration + closeGrace) / .seconds(1)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
            guard takeDeparted(paneID, departure), !isTerminating, !isStillPresent(paneID) else { return }
            RemotePanes.forget(paneID)
            if departure.endsSession { close(paneID) }
        }
    }

    /// True when this process created the pane and nobody closed it since.
    static func isOpen(_ paneID: UUID) -> Bool {
        PaneSessionRecords.isLive(paneID) && departedLock.withLock { departed[paneID] == nil }
    }

    /// Called when the app quits, before `markTerminating`: end the sessions of
    /// panes that already left their windows. Undo can no longer bring them
    /// back, and a session left running would reopen in a window at the next
    /// launch. A pane that undo or a move put back in a window keeps its session.
    @MainActor static func endDepartedPanes(
        isStillPresent: @MainActor (UUID) -> Bool = paneIsInAnyTerminalWindow,
        close: @MainActor (UUID) -> Void = { paneDidClose($0) }
    ) {
        let waiting = departedLock.withLock {
            defer { departed.removeAll() }
            return departed.filter(\.value.endsSession).keys
        }
        for paneID in waiting.sorted(by: { $0.uuidString < $1.uuidString }) where !isStillPresent(paneID) {
            close(paneID)
        }
    }

    /// A terminal window is closing; each of its panes is judged like a pane
    /// that left its tree, because undo can reopen the window.
    static func panesLeftClosingWindow(_ panes: [(id: UUID, clientEnded: Bool)], undoExpiration: Duration) {
        for pane in panes {
            paneLeftTree(pane.id, clientEnded: pane.clientEnded, undoExpiration: undoExpiration)
        }
    }

    static func paneIsInAnyTerminalWindow(_ paneID: UUID) -> Bool {
        NSApp.windows
            .compactMap { $0.windowController as? BaseTerminalController }
            .contains { controller in controller.surfaceTree.contains { $0.id == paneID } }
    }

    /// Starts a helper that must outlive the app, so nothing waits for it or stops it.
    nonisolated private static func launchDetached(_ path: String, _ arguments: [String], _ environment: [String: String]) {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: path)
        process.arguments = arguments
        process.environment = ProcessInfo.processInfo.environment.merging(environment) { _, new in new }
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try? process.run()
    }
}
