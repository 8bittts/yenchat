import AppKit
import Testing
@testable import YEN

@MainActor
struct TabSidebarMetadataTests {
    /// A pane clears its bell on each key press and a program repeats its
    /// progress report, so an equal value must not read and build the rows again.
    @Test func theRowsRefreshForWhatTheyShowAndForNothingElse() async throws {
        let folder = FileManager.default.temporaryDirectory.path
        let terminal = try sleepingTerminal()
        defer { closeTerminal(terminal) }
        let window = try #require(terminal.window)
        let surface = try #require(terminal.surfaceTree.first)
        terminal.focusedSurface = surface
        surface.pwd = folder
        var refreshes = 0
        var progress: UInt8?
        let session = TabSidebarObservationSession {
            refreshes += 1
            progress = surface.progressReport?.progress
        }
        defer { session.detach() }
        session.attach(to: window)
        #expect(refreshes == 1)
        try await waitUntilSteady { refreshes }

        func report(_ value: UInt8) {
            surface.progressReport = YEN.Action.ProgressReport(state: .set, progress: value)
        }
        func post(_ name: Notification.Name, _ object: Any?) {
            NotificationCenter.default.post(name: name, object: object)
        }
        let observedFolder = try #require(TabSidebarController.cachedWorkingDirectory(for: window))
        let keyPress = try #require(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0,
            context: nil, characters: "a", charactersIgnoringModifiers: "a", isARepeat: false, keyCode: 0
        ))
        let changes: [(event: Comment, refreshes: Bool, change: () -> Void)] = [
            ("focus", true, { surface.focusInstant = ContinuousClock.now }),
            ("folder", true, { surface.pwd = folder }),
            ("progress", true, { report(42) }),
            ("the same progress", false, { report(42) }),
            ("a key press", false, { surface.keyDown(with: keyPress) }),
            ("no progress", true, { surface.progressReport = nil }),
            ("title", true, { window.title = "Updated title" }),
            ("this folder's branch", true, { post(.yenTabSidebarGitContextDidChange, observedFolder) }),
            ("another folder's branch", false, { post(.yenTabSidebarGitContextDidChange, "/elsewhere") }),
            ("this pane's build", true, { post(.yenTabSidebarBuildStatusDidChange, surface.id) }),
            ("another pane's build", false, { post(.yenTabSidebarBuildStatusDidChange, UUID()) }),
            ("another split has the focus", true, { post(YEN.Notification.yenFocusSplit, nil) }),
            ("the same window", false, { session.attach(to: window) }),
            ("bell", true, { post(.yenBellDidRing, surface) }),
        ]
        for (event, isShown, change) in changes {
            let before = refreshes
            change()
            if isShown { try await waitUntil { refreshes > before } }
            try await Task.sleep(for: .milliseconds(50))
            #expect((refreshes > before) == isShown, event)
        }

        let beforeBurst = refreshes
        surface.focusInstant = ContinuousClock.now
        surface.pwd = folder
        report(12)
        report(43)
        try await waitUntil { refreshes > beforeBurst }
        try await Task.sleep(for: .milliseconds(50))
        #expect(refreshes == beforeBurst + 1)
        #expect(progress == 43)

        let beforeSplit = refreshes
        let undoManager = try #require(terminal.undoManager)
        undoManager.beginUndoGrouping()
        _ = terminal.newSplit(at: surface, direction: .right)
        undoManager.endUndoGrouping()
        try await waitUntil { refreshes > beforeSplit }
        #expect(refreshes > beforeSplit)

        session.detach()
        let last = refreshes
        report(60)
        post(YEN.Notification.yenFocusSplit, nil)
        post(.yenTabSidebarGitContextDidChange, observedFolder)
        try await Task.sleep(for: .milliseconds(50))
        #expect(refreshes == last)
    }

    @Test func aTabAddedToTheWindowIsObservedAfterARescan() async throws {
        let window = offScreenWindow()
        let added = offScreenWindow()
        var refreshes = 0
        let session = TabSidebarObservationSession { refreshes += 1 }
        defer { session.detach() }
        session.attach(to: window)
        window.addTabbedWindow(added, ordered: .above)
        try await waitUntilSteady { refreshes }

        let before = refreshes
        session.rescanObservedWindows()
        #expect(refreshes == before)
        added.title = "Added tab"
        try await waitUntil { refreshes > before }
        #expect(refreshes == before + 1)
    }

    @Test func aTitleChangeReadsTheRailsPathsOnce() async throws {
        let window = offScreenWindow()
        let model = DockedTabSidebarModel(isOnScreen: { _ in true })
        defer { model.attach(to: nil) }
        model.attach(to: window)
        let scans = model.testingMetadataScanCount

        window.title = "Updated title"
        try await waitUntil { model.tabs.first?.title == "Updated title" }
        try await Task.sleep(for: .milliseconds(50))

        #expect(model.tabs.map(\.title) == ["Updated title"])
        #expect(model.testingMetadataScanCount == scans + 1)
    }

    @Test func aRailOffScreenDoesNoWorkAndCatchesUpWhenItShows() async throws {
        let window = offScreenWindow(title: "First")
        var onScreen = false
        let rail = DockedTabSidebarModel(isOnScreen: { _ in onScreen })
        let unseenRail = DockedTabSidebarModel(isOnScreen: { _ in false })
        defer {
            rail.attach(to: nil)
            unseenRail.attach(to: nil)
        }
        func show(_ shown: Bool) {
            onScreen = shown
            NotificationCenter.default.post(name: NSWindow.didChangeOcclusionStateNotification, object: window)
        }
        // A new rail has its rows before its window appears.
        for model in [rail, unseenRail] {
            model.attach(to: window)
            #expect(model.tabs.map(\.title) == ["First"])
            #expect(!model.hostsSection.isShowing)
        }

        window.title = "Second"
        show(true)
        #expect(rail.hostsSection.isShowing)
        #expect(rail.tabs.map(\.title) == ["Second"])
        window.title = "Third"
        try await waitUntil { rail.tabs.first?.title == "Third" }
        #expect(rail.tabs.map(\.title) == ["Third"])

        show(false)
        #expect(!rail.hostsSection.isShowing)
        let scans = [rail, unseenRail].map(\.testingMetadataScanCount)
        window.title = "Fourth"
        // The fallback timer of a rail on screen reads the rows in this time.
        try await Task.sleep(for: .seconds(
            TabSidebarController.metadataFallbackRefreshInterval + TabSidebarController.metadataFallbackRefreshTolerance + 0.2
        ))
        #expect([rail, unseenRail].map(\.testingMetadataScanCount) == scans)
        // The rows stay, so a rail that comes back is never empty.
        #expect(rail.tabs.map(\.title) == ["Third"])
        #expect(unseenRail.tabs.map(\.title) == ["First"])

        show(true)
        rail.attach(to: nil)
        #expect(!rail.hostsSection.isShowing)
        #expect(rail.tabs.isEmpty)
    }

    @Test func aRowDoesNotKeepAClosedWindow() throws {
        var item: TabSidebarItem?
        autoreleasepool {
            let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 600),
                styleMask: [.titled], backing: .buffered, defer: true)
            window.isReleasedWhenClosed = false
            item = TabSidebarItem(id: ObjectIdentifier(window), window: window, title: "", shortcut: nil, color: .none,
                isSelected: false, cwdSummary: nil, gitSummary: nil, statusSummary: nil, statusTone: .idle)
        }
        let row = try #require(item)
        let window: NSWindow? = row.window
        #expect(window == nil)
    }

    @Test func cachedPathsKeepGitRefreshAndBuildExpiryLive() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let terminal = try sleepingTerminal(in: directory)
        defer {
            TabSidebarController.testingResetMetadataCache()
            closeTerminal(terminal)
        }
        let window = try #require(terminal.window)
        let surface = try #require(terminal.surfaceTree.first)
        terminal.focusedSurface = surface
        surface.pwd = directory.path
        var clock = Date(timeIntervalSince1970: 1_000_000)
        let probe = SidebarSnapshotProbe()
        let git = TabSidebarGitContextCache(now: { clock }, resolve: { await probe.resolve($0) })
        let builds = TabSidebarBuildStatusStore(now: { clock })
        _ = builds.signal(for: nil)
        builds.record(Notification(name: .yenBuildNotification, object: "YEN Build completed",
            userInfo: [ServiceNotificationRouteMetadata.surfaceIDPayloadKey: surface.id.uuidString]))
        TabSidebarController.testingResetMetadataCache()
        func row() -> TabSidebarItem? {
            TabSidebarController.items(for: window, referenceDate: clock,
                gitContextCache: git, buildStatusStore: builds).first
        }

        try await waitUntil { row()?.gitSummary == "branch-1" }
        #expect(row()?.gitSummary == "branch-1")
        #expect(row()?.statusSummary == "Build complete")
        let reads = TabSidebarController.testingMetadataCacheBuildCount
        surface.progressReport = YEN.Action.ProgressReport(state: .set, progress: 42)
        #expect(row()?.statusSummary == "Task 42%")
        #expect(TabSidebarController.testingMetadataCacheBuildCount == reads)
        surface.progressReport = nil

        // git is asked again after 15 seconds.
        clock = clock.addingTimeInterval(14)
        #expect(row()?.gitSummary == "branch-1")
        #expect(await probe.calls == 1)
        clock = clock.addingTimeInterval(2)
        try await waitUntil { row()?.gitSummary == "branch-2" }
        #expect(row()?.gitSummary == "branch-2")
        #expect(await probe.calls == 2)

        // A build status shows for 120 seconds.
        clock = Date(timeIntervalSince1970: 1_000_119)
        #expect(row()?.statusSummary == "Build complete")
        let readsBeforeExpiry = TabSidebarController.testingMetadataCacheBuildCount
        clock = clock.addingTimeInterval(2)
        #expect(row()?.statusSummary == nil)
        #expect(TabSidebarController.testingMetadataCacheBuildCount == readsBeforeExpiry)

        try FileManager.default.removeItem(at: directory)
        clock = clock.addingTimeInterval(15)
        #expect(row()?.cwdSummary == nil)
    }

    @Test func aGitReadingIsAnnouncedOnlyWhenItChangesTheRow() async throws {
        let directory = "/repo-\(UUID().uuidString)"
        var clock = Date(timeIntervalSince1970: 1_000_000)
        let probe = SidebarSnapshotProbe(repeats: 2)
        let git = TabSidebarGitContextCache(now: { clock }, resolve: { await probe.resolve($0) })
        var announced = 0
        let observer = NotificationCenter.default.addObserver(forName: .yenTabSidebarGitContextDidChange, object: nil, queue: nil) {
            if $0.object as? String == directory { announced += 1 }
        }
        defer { NotificationCenter.default.removeObserver(observer) }

        // Readings 1 and 2 name one branch, and reading 3 the next.
        for (reading, expected) in [(1, 1), (2, 1), (3, 2)] {
            _ = git.snapshot(forTrustedDirectory: directory)
            for _ in 0..<500 where await probe.calls < reading { try await Task.sleep(for: .milliseconds(10)) }
            try await Task.sleep(for: .milliseconds(50))
            #expect(await probe.calls == reading)
            #expect(announced == expected, "reading \(reading)")
            clock = clock.addingTimeInterval(16)
        }
    }

    /// The sidebar's tab menu offered to close other tabs where there were none.
    @Test func aRowKnowsWhichTabsItsMenuCanClose() {
        let windows = (0..<3).map { _ in offScreenWindow() }
        defer { windows.forEach { $0.close() } }
        let alone = TabSidebarController.items(for: windows[0])
        #expect(alone.map(\.hasOtherTabs) == [false])
        #expect(alone.map(\.hasTabsToTheRight) == [false])

        windows[0].addTabbedWindow(windows[1], ordered: .above)
        windows[1].addTabbedWindow(windows[2], ordered: .above)
        let joined = TabSidebarController.items(for: windows[1])
        #expect(joined.map(\.hasOtherTabs) == [true, true, true])
        #expect(joined.map(\.hasTabsToTheRight) == [true, true, false])
    }

    @Test func aWindowsPathIsReadOnceUntilTheClockMovesBack() {
        let window = offScreenWindow()
        let otherWindow = offScreenWindow()
        TabSidebarController.testingResetMetadataCache()
        defer { TabSidebarController.testingResetMetadataCache() }
        let now = Date(timeIntervalSince1970: 1_000_000)
        func readsAfter(_ window: NSWindow, at date: Date) -> Int {
            _ = TabSidebarController.items(for: window, referenceDate: date)
            return TabSidebarController.testingMetadataCacheBuildCount
        }

        #expect(readsAfter(window, at: now) == 1)
        #expect(readsAfter(otherWindow, at: now) == 2)
        #expect(readsAfter(window, at: now) == 2)
        // An entry from a later clock would never expire on this one.
        #expect(readsAfter(window, at: now.addingTimeInterval(-60)) == 3)
    }

    @Test func theSidebarTrustsOnlyAnAbsoluteFolderThatExists() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("yen-path-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let spaced = root.appendingPathComponent("with space ")
        try FileManager.default.createDirectory(at: spaced, withIntermediateDirectories: true)
        let link = root.appendingPathComponent("link")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: spaced)

        #expect(TabSidebarController.trustedWorkingDirectory(from: link.path) == spaced.resolvingSymlinksInPath().path)
        #expect(TabSidebarController.trustedWorkingDirectory(from: "  \(root.path)  ") == root.resolvingSymlinksInPath().path)
        for path in [nil, "", ".", "relative/path", spaced.path, root.appendingPathComponent("missing").path] {
            #expect(TabSidebarController.trustedWorkingDirectory(from: path) == nil, "\(path ?? "nil")")
        }
    }

    @Test func sharedGitResolverPreservesSidebarStatusAndDetachedFallback() async {
        let runner = SidebarGitFixture(responses: [
            "status --porcelain=v2 -z --branch --untracked-files=no --ignore-submodules=dirty":
                "# branch.oid abc123\0# branch.head (detached)\0# branch.ab +3 -2\0"
                + "1 .M N... 100644 100644 100644 abc def file.swift\0",
            "rev-parse --short HEAD": "abc123",
            "config --list --show-scope --name-only -z": "global\0filter.lfs.clean\0local\0core.bare\0",
        ])
        let snapshot = await TabSidebarGitSnapshotResolver.resolve(workingDirectory: "/repo/sub", runner: runner)
        #expect(snapshot?.summary == "detached@abc123 dirty ↑3 ↓2")
        #expect(await runner.commands == [
            "config --list --show-scope --name-only -z",
            "status --porcelain=v2 -z --branch --untracked-files=no --ignore-submodules=dirty",
            "rev-parse --short HEAD",
        ])
    }

    @Test func repositoryWithItsOwnFilterShowsOnlyItsBranch() async {
        for scope in ["local", "worktree"] {
            for key in ["filter.x.clean", "filter.a.b.process", "filter.\u{301}x.clean", "lfs.extension.x.clean", "lfs.storage"] {
                let runner = SidebarGitFixture(responses: [
                    "config --list --show-scope --name-only -z": "\(scope)\0\(key)\0",
                    "symbolic-ref --quiet --short HEAD": "main",
                ])
                let snapshot = await TabSidebarGitSnapshotResolver.resolve(workingDirectory: "/repo", runner: runner)
                #expect(snapshot?.summary == "main")
                #expect(await !runner.commands.contains { $0.hasPrefix("status") })
            }
        }
    }

    @Test func namedBranchUsesOneStatusCallAndMissingStatusIsNotClean() async {
        let runner = SidebarGitFixture(responses: [
            "config --list --show-scope --name-only -z": "",
            "status --porcelain=v2 -z --branch --untracked-files=no --ignore-submodules=dirty":
                "# branch.oid (initial)\0# branch.head main\0",
        ])
        let snapshot = await TabSidebarGitSnapshotResolver.resolve(workingDirectory: "/repo", runner: runner)
        #expect(snapshot?.summary == "main")
        #expect(await runner.commands.filter { $0.hasPrefix("status") }.count == 1)
        let missing = await TabSidebarGitSnapshotResolver.resolve(
            workingDirectory: "/missing", runner: SidebarGitFixture(responses: [:]))
        #expect(missing == nil)
    }

    @Test func buildStatusSignalsParseCompletedAndFailedTitles() {
        #expect(
            TabSidebarBuildStatusStore.signal(from: "YEN Build completed")
                == TabSidebarStatusSignal(summary: "Build complete", tone: .success)
        )
        #expect(
            TabSidebarBuildStatusStore.signal(from: "YEN Test Run failed (exit 1)")
                == TabSidebarStatusSignal(summary: "Test Run failed", tone: .error)
        )
    }

    @Test func buildStatusStoreIgnoresBuildsUntilTheSidebarFirstReads() {
        let store = TabSidebarBuildStatusStore()
        let surfaceID = UUID()
        let build = Notification(
            name: .yenBuildNotification,
            object: "YEN Build completed",
            userInfo: [
                ServiceNotificationRouteMetadata.surfaceIDPayloadKey: surfaceID.uuidString,
            ]
        )

        store.record(build)
        #expect(store.signal(for: surfaceID) == nil)

        store.record(build)
        #expect(
            store.signal(for: surfaceID)
                == TabSidebarStatusSignal(summary: "Build complete", tone: .success)
        )
    }
}

private actor SidebarGitFixture: GitRunning {
    let responses: [String: String]
    var commands: [String] = []
    init(responses: [String: String]) { self.responses = responses }
    func run(_ arguments: [String], in directory: String) -> String? {
        let key = arguments.joined(separator: " ")
        commands.append(key)
        return responses[key]
    }
}

private actor SidebarSnapshotProbe {
    private(set) var calls = 0
    /// How many readings name one branch before the next.
    private let repeats: Int
    init(repeats: Int = 1) { self.repeats = repeats }
    func resolve(_ directory: String) -> TabSidebarGitSnapshot {
        calls += 1
        return TabSidebarGitSnapshot(branch: "branch-\((calls + repeats - 1) / repeats)", dirty: false, ahead: 0, behind: 0)
    }
}
