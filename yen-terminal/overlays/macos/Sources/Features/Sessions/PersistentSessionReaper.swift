import AppKit
import Foundation

/// Ends persistent sessions that no pane holds any more (_docs/01-architecture.md
/// -> Persistent sessions).
///
/// An orphan is a session named by a pane UUID, with no attached client, that
/// no terminal window holds. It appears when restore state is lost, the
/// preference is turned off before a relaunch, the app crashes between a close
/// and its delayed kill, or another copy of the app leaves a session behind.
///
/// On the first sweep after launch, the orphans this copy of the app was
/// showing are reopened in windows (`adoptionCandidates`), so a crash or lost
/// restore state does not strand them. An orphan another copy was showing, or
/// one with no owner record, opens no window: it is not this app's to show.
///
/// A detached session may still be running work the user cares about, so an
/// orphan is ended only after it has been seen orphaned continuously for
/// `orphanGrace`. Sightings persist across launches but reset when the previous
/// sweep is older than `observationGap` intervals, because a session detached
/// while YEN was quit was never observed. Only an app with the preference on
/// sweeps, so a Debug build or test host sharing the socket directory never
/// ends the release app's sessions.
enum PersistentSessionReaper {
    struct Session: Equatable {
        let name: String
        let clients: Int
    }

    static let firstSeenDefaultsKey = "com.yenchat.yen.persistentSessionOrphansFirstSeen"
    static let lastSweepDefaultsKey = "com.yenchat.yen.persistentSessionReaperLastSweep"
    /// Sweeps further apart than this many intervals break continuous observation.
    static let observationGap: Double = 3
    static let graceDefaultsKey = "com.yenchat.yen.persistentSessionOrphanGraceSeconds"
    static let intervalDefaultsKey = "com.yenchat.yen.persistentSessionReaperIntervalSeconds"
    static let defaultOrphanGrace: TimeInterval = 24 * 60 * 60
    static let defaultInterval: TimeInterval = 10 * 60
    /// Restore recreates windows asynchronously; give it time before the first sweep.
    static let launchSettle: TimeInterval = 30

    /// Parse `zmx ls`. Rows carrying `err=` describe a socket zmx could not
    /// reach and are skipped, so an unreachable session is never ended here.
    nonisolated static func parseList(_ output: String) -> [Session] {
        output.split(separator: "\n").compactMap { line in
            guard let start = line.range(of: "name=") else { return nil }
            var fields: [String: String] = [:]
            for field in line[start.lowerBound...].split(separator: "\t") {
                guard let eq = field.firstIndex(of: "=") else { continue }
                fields[String(field[..<eq])] = String(field[field.index(after: eq)...])
            }
            guard fields["err"] == nil,
                  let name = fields["name"], !name.isEmpty,
                  let clients = fields["clients"].flatMap(Int.init) else { return nil }
            return Session(name: name, clients: clients)
        }
    }

    /// Decide which sessions to end and the first-seen record to keep.
    nonisolated static func sweep(
        sessions: [Session],
        heldPaneIDs: Set<String>,
        firstSeen: [String: Date],
        lastSweep: Date?,
        now: Date,
        grace: TimeInterval,
        interval: TimeInterval
    ) -> (kill: [String], firstSeen: [String: Date]) {
        // Without an unbroken run of sweeps, no orphan was watched; start over.
        let watched = lastSweep.map { now.timeIntervalSince($0) <= interval * observationGap } ?? false
        let firstSeen = watched ? firstSeen : [:]
        var next: [String: Date] = [:]
        var kill: [String] = []
        for session in sessions {
            // Only YEN pane sessions; anything else in the directory is not ours to end.
            guard UUID(uuidString: session.name) != nil else { continue }
            guard session.clients == 0, !heldPaneIDs.contains(session.name) else { continue }
            let seen = firstSeen[session.name] ?? now
            if now.timeIntervalSince(seen) >= grace {
                kill.append(session.name)
            } else {
                next[session.name] = seen
            }
        }
        return (kill.sorted(), next)
    }

    static let recordSuffixes = [".tty", ".zmx", PersistentSessions.ownerRecordSuffix]

    /// `.tty`, `.zmx` and `.owner` records whose session socket is gone: zmx deletes
    /// its socket when a shell exits but knows nothing of YEN's records beside it.
    nonisolated static func staleSessionRecords(in fileNames: [String]) -> [String] {
        let names = Set(fileNames)
        return fileNames.filter { file in
            guard let suffix = recordSuffixes.first(where: { file.hasSuffix($0) }) else { return false }
            let name = String(file.dropLast(suffix.count))
            return UUID(uuidString: name) != nil && !names.contains(name)
        }.sorted()
    }

    /// zmx copies under `bin/` that no live session records and that are not
    /// the current build.
    nonisolated static func unusedBinaryCopies(_ copies: [String], referenced: Set<String>, current: String?) -> [String] {
        // A record may spell the same directory through a filesystem alias.
        let keptNames = Set(referenced.map { ($0 as NSString).lastPathComponent })
        let currentName = current.map { ($0 as NSString).lastPathComponent }
        return copies.filter { path in
            let name = (path as NSString).lastPathComponent
            return PersistentSessions.isBinaryCopyName(name) && !keptNames.contains(name) && name != currentName
        }.sorted()
    }

    /// Most windows reopened for orphans at one launch; the rest wait for the reaper.
    static let adoptionLimit = 8

    /// Orphans to reopen in windows on the first sweep after launch. A crash or
    /// lost restore state leaves live sessions with no pane; reopening each in
    /// a window under its own UUID reattaches it instead of letting it age out.
    /// Only the sessions this copy (`app`) was showing qualify: in an earlier
    /// run, or in this one when a window restore failed. A session another copy
    /// of the app started, or one a second running instance still owns, is not
    /// this process's to open.
    nonisolated static func adoptionCandidates(
        sessions: [Session],
        heldPaneIDs: Set<String>,
        owners: [String: PersistentSessions.Owner],
        app: PersistentSessions.Owner?,
        ownerIsRunning: (PersistentSessions.Owner) -> Bool,
        limit: Int = adoptionLimit
    ) -> [UUID] {
        guard let app else { return [] }
        return Array(
            sessions
                .filter { session in
                    guard session.clients == 0, !heldPaneIDs.contains(session.name),
                          let owner = owners[session.name] else { return false }
                    return owner.isSameCopy(as: app) && !ownerIsRunning(owner)
                }
                .compactMap { UUID(uuidString: $0.name) }
                .sorted { $0.uuidString < $1.uuidString }
                .prefix(limit)
        )
    }

    // MARK: - Runner

    @MainActor private static var adoptedThisLaunch = false

    @MainActor private static var timer: Timer?

    /// Start periodic sweeps; the first runs after restore has settled.
    @MainActor static func start() {
        let defaults = UserDefaults.standard
        guard timer == nil, PersistentSessions.isEnabled, PersistentSessions.zmxPath() != nil else { return }
        let interval = positive(defaults.double(forKey: intervalDefaultsKey)) ?? defaultInterval
        DispatchQueue.main.asyncAfter(deadline: .now() + min(launchSettle, interval)) {
            runOnce()
            timer = Timer.scheduledTimer(withTimeInterval: interval, repeats: true) { _ in
                MainActor.assumeIsolated { runOnce() }
            }
            // A sweep minutes apart needs no precision; let the system coalesce it.
            timer?.tolerance = interval * 0.2
        }
    }

    @MainActor static func runOnce() {
        guard !PersistentSessions.isTerminating, PersistentSessions.isEnabled, let zmx = PersistentSessions.zmxPath() else { return }
        let directory = PersistentSessions.socketDirectory()
        guard FileManager.default.fileExists(atPath: directory) else { return }
        let grace = positive(UserDefaults.standard.double(forKey: graceDefaultsKey)) ?? defaultOrphanGrace
        let interval = positive(UserDefaults.standard.double(forKey: intervalDefaultsKey)) ?? defaultInterval
        let held = Set(heldPaneIDs())

        Task.detached(priority: .utility) {
            PersistentSessions.secureSocketDirectory(directory)
            cleanRecoveryFiles(in: directory, bundled: zmx)
            guard let helper = Bundle.main.path(forResource: "list-pane-sessions", ofType: "sh", inDirectory: "lib"),
                  let sessions = await listSessions(in: directory, held: held, helper: helper, zmx: zmx) else { return }
            let owners = sessions.isEmpty ? [:] : PersistentSessions.owners(socketDirectory: directory)
            let kill: [String] = await MainActor.run {
                guard !PersistentSessions.isTerminating else { return [] }
                if !adoptedThisLaunch {
                    adoptedThisLaunch = true
                    let ownProcess = getpid()
                    let closed = owners.filter { name, owner in
                        owner.processID == ownProcess && UUID(uuidString: name).map(PersistentSessions.isOpen) != true
                    }.keys
                    let stranded = adoptionCandidates(
                        sessions: sessions,
                        heldPaneIDs: Set(heldPaneIDs().map(\.uuidString)).union(closed),
                        owners: owners,
                        app: .current,
                        ownerIsRunning: { $0.processID != ownProcess && PersistentSessions.ownerIsRunning($0) }
                    )
                    for paneID in stranded {
                        reopen(paneID)
                    }
                }
                let held = Set(heldPaneIDs().map(\.uuidString))
                let defaults = UserDefaults.standard
                let firstSeen = (defaults.dictionary(forKey: firstSeenDefaultsKey) as? [String: Date]) ?? [:]
                let lastSweep = defaults.object(forKey: lastSweepDefaultsKey) as? Date
                let now = Date()
                let result = sweep(
                    sessions: sessions, heldPaneIDs: held, firstSeen: firstSeen,
                    lastSweep: lastSweep, now: now, grace: grace, interval: interval
                )
                defaults.set(result.firstSeen, forKey: firstSeenDefaultsKey)
                defaults.set(now, forKey: lastSweepDefaultsKey)
                return result.kill
            }
            await end(kill, in: directory, helper: helper, zmx: zmx)
        }
    }

    /// Looks at each one again first: a kill can take until its deadline, and
    /// someone can attach to the next session in that time.
    nonisolated static func end(_ orphans: [String], in directory: String, helper: String, zmx: String) async {
        for name in orphans where !PersistentSessions.isTerminating {
            let sessions = await listSessions(in: directory, held: [], helper: helper, zmx: zmx) ?? []
            guard sessions.contains(Session(name: name, clients: 0)), !PersistentSessions.isTerminating else { continue }
            let binary = UUID(uuidString: name).flatMap {
                PersistentSessions.recordedBinary(for: $0, socketDirectory: directory)
            } ?? zmx
            _ = await run(binary, ["kill", name], in: directory)
        }
    }

    /// Nil when the listing failed; status 2 means only some builds answered.
    /// With every session in a window there is no orphan to look for, so the
    /// usual sweep starts no process.
    nonisolated static func listSessions(in directory: String, held: Set<UUID>, helper: String, zmx: String) async -> [Session]? {
        guard !held.isSuperset(of: PersistentSessions.liveSessionIDs(socketDirectory: directory)) else { return [] }
        let listing = await run("/bin/bash", [helper, directory, zmx], in: directory)
        guard listing.status == 0 || listing.status == 2 else { return nil }
        return parseList(String(decoding: listing.stdout, as: UTF8.self))
    }

    /// `zmx kill` waits for its daemon without a limit, so each helper has a deadline.
    nonisolated private static func run(_ path: String, _ arguments: [String], in directory: String) async -> HelperProcess.Outcome {
        await HelperProcess.run(
            path, arguments,
            environment: HelperProcess.environment(adding: PersistentSessions.zmxEnvironment(socketDirectory: directory)),
            timeout: .seconds(30)
        )
    }

    /// A new pane writes its binary record before the daemon binds its socket.
    /// Give it one normal sweep interval to finish starting.
    nonisolated static func cleanRecoveryFiles(in directory: String, bundled: String, now: Date = Date()) {
        let manager = FileManager.default
        let root = URL(fileURLWithPath: directory, isDirectory: true)
        guard let files = try? manager.contentsOfDirectory(atPath: directory) else { return }
        for record in staleSessionRecords(in: files) {
            let url = root.appendingPathComponent(record)
            guard let metadata = try? url.resourceValues(forKeys: [.contentModificationDateKey, .isRegularFileKey]),
                  metadata.isRegularFile == true, let modified = metadata.contentModificationDate,
                  now.timeIntervalSince(modified) >= defaultInterval,
                  !manager.fileExists(atPath: url.deletingPathExtension().path) else { continue }
            try? manager.removeItem(at: url)
        }

        // An incomplete inventory cannot establish which builds are unused.
        guard let remaining = try? manager.contentsOfDirectory(atPath: directory),
              let current = PersistentSessions.currentBinaryCopy(bundled: bundled, socketDirectory: directory) else { return }
        var referenced: Set<String> = []
        for file in remaining where file.hasSuffix(".zmx") && UUID(uuidString: String(file.dropLast(4))) != nil {
            let record = root.appendingPathComponent(file)
            guard (try? manager.attributesOfItem(atPath: record.path)[.type] as? FileAttributeType) == .typeRegular,
                  let path = try? String(contentsOf: record, encoding: .utf8) else { return }
            referenced.insert(path.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        let bin = root.appendingPathComponent("bin", isDirectory: true)
        guard let copies = try? manager.contentsOfDirectory(at: bin, includingPropertiesForKeys: nil) else { return }
        for path in unusedBinaryCopies(copies.map(\.path), referenced: referenced, current: current) {
            guard (try? manager.attributesOfItem(atPath: path)[.type] as? FileAttributeType) == .typeRegular else { continue }
            try? manager.removeItem(atPath: path)
        }
    }

    /// Open a window whose pane has the session's UUID; `PersistentSessions.prepare`
    /// then attaches it to that session.
    @MainActor static func reopen(_ paneID: UUID) {
        guard let yen = (NSApp.delegate as? AppDelegate)?.yen, let app = yen.app else { return }
        let view = YEN.SurfaceView(app, baseConfig: nil, uuid: paneID)
        _ = TerminalController.newWindow(yen, tree: SplitTree(view: view))
    }

    @MainActor static func heldPaneIDs() -> [UUID] {
        NSApp.windows
            .compactMap { $0.windowController as? BaseTerminalController }
            .flatMap { controller in controller.surfaceTree.map(\.id) }
    }

    nonisolated private static func positive(_ value: Double) -> TimeInterval? {
        value > 0 ? value : nil
    }
}
