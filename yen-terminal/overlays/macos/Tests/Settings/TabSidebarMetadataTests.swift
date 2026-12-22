import AppKit
import Testing
@testable import YEN

@MainActor
struct TabSidebarMetadataTests {
    @Test func dockedFallbackTickKeepsUnchangedPathMetadataCached() async throws {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 600),
            styleMask: [.titled], backing: .buffered, defer: false)
        let model = DockedTabSidebarModel(isOnScreen: { _ in true })
        defer { model.setVisible(false); window.orderOut(nil); TabSidebarController.testingResetMetadataCache() }
        TabSidebarController.testingResetMetadataCache()
        model.attach(to: window)
        let initialCount = TabSidebarController.testingMetadataCacheBuildCount
        #expect(initialCount > 0)
        try await Task.sleep(for: .milliseconds(2600))
        #expect(TabSidebarController.testingMetadataCacheBuildCount == initialCount)
        #expect(model.tabs.count == 1)
    }

    @Test func dockedObserverCallbackDoesNotRescanMetadata() async throws {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 600),
            styleMask: [.titled], backing: .buffered, defer: false)
        let model = DockedTabSidebarModel(isOnScreen: { _ in true })
        defer { model.setVisible(false); window.orderOut(nil); TabSidebarController.testingResetMetadataCache() }
        model.attach(to: window)
        let scans = model.testingMetadataScanCount
        window.title = "Updated title"
        try await Task.sleep(for: .milliseconds(100))
        #expect(model.tabs.first?.title == "Updated title")
        #expect(model.testingMetadataScanCount == scans + 1)
    }

    /// A pane clears its bell on each key press and a program repeats its
    /// progress report, so an equal value must not read and build the rows again.
    @Test func aRepeatedPaneValueDoesNotRefreshTheRows() async throws {
        var config = YEN.SurfaceConfiguration()
        config.command = "/bin/sleep 60"
        let controller = TerminalController(try Self.requireAppDelegate().yen, withBaseConfig: config)
        defer { Self.closeTerminalController(controller) }
        let surface = try #require(controller.surfaceTree.first)
        var refreshes = 0
        let session = TabSidebarObservationSession { refreshes += 1 }
        session.attach(to: try #require(controller.window))
        defer { session.detach() }

        // A new pane sets its title and directory by itself first.
        var settled = -1
        while settled != refreshes {
            settled = refreshes
            try await Task.sleep(for: .milliseconds(800))
        }
        func waitForRefresh(_ count: Int) async throws {
            for _ in 0..<200 where refreshes < settled + count { try await Task.sleep(for: .milliseconds(20)) }
        }

        surface.progressReport = YEN.Action.ProgressReport(state: .set, progress: 42)
        try await waitForRefresh(1)
        #expect(refreshes == settled + 1)

        surface.progressReport = YEN.Action.ProgressReport(state: .set, progress: 42)
        try await Task.sleep(for: .milliseconds(100))
        #expect(refreshes == settled + 1)

        surface.keyDown(with: try #require(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0,
            context: nil, characters: "a", charactersIgnoringModifiers: "a", isARepeat: false, keyCode: 0
        )))
        try await Task.sleep(for: .milliseconds(100))
        #expect(refreshes == settled + 1)

        surface.progressReport = YEN.Action.ProgressReport(state: .set, progress: 43)
        try await waitForRefresh(2)
        #expect(refreshes == settled + 2)
        surface.progressReport = nil
        try await waitForRefresh(3)
        #expect(refreshes == settled + 3)
    }

    @Test func aRailOffScreenDoesNoWorkAndCatchesUpWhenItShows() async throws {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 600),
            styleMask: [.titled], backing: .buffered, defer: false)
        window.title = "First"
        var onScreen = false
        let model = DockedTabSidebarModel(isOnScreen: { _ in onScreen })
        defer { model.setVisible(false); window.orderOut(nil) }
        func show(_ shown: Bool) {
            onScreen = shown
            NotificationCenter.default.post(name: NSWindow.didChangeOcclusionStateNotification, object: window)
        }
        // A new rail has its rows before its window appears.
        model.attach(to: window)
        #expect(model.tabs.map(\.title) == ["First"])
        let scans = model.testingMetadataScanCount
        window.title = "Second"
        try await Task.sleep(for: .milliseconds(2600))
        #expect(model.testingMetadataScanCount == scans)

        show(true)
        #expect(model.tabs.map(\.title) == ["Second"])
        window.title = "Third"
        for _ in 0..<200 where model.tabs.first?.title != "Third" { try await Task.sleep(for: .milliseconds(20)) }
        #expect(model.tabs.map(\.title) == ["Third"])

        show(false)
        let hidden = model.testingMetadataScanCount
        window.title = "Fourth"
        try await Task.sleep(for: .milliseconds(2600))
        #expect(model.testingMetadataScanCount == hidden)
        // The rows stay, so a rail that comes back is never empty.
        #expect(model.tabs.map(\.title) == ["Third"])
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
        var config = YEN.SurfaceConfiguration()
        config.command = "/bin/sleep 60"
        config.workingDirectory = directory.path
        let controller = TerminalController(try Self.requireAppDelegate().yen, withBaseConfig: config)
        defer {
            TabSidebarController.testingResetMetadataCache()
            Self.closeTerminalController(controller)
            try? FileManager.default.removeItem(at: directory)
        }
        let window = try #require(controller.window)
        let surface = try #require(controller.surfaceTree.first)
        controller.focusedSurface = surface
        surface.pwd = directory.path
        var clock = Date(timeIntervalSince1970: 1_000_000)
        let probe = SidebarSnapshotProbe()
        let git = TabSidebarGitContextCache(now: { clock }, resolve: { await probe.resolve($0) })
        let builds = TabSidebarBuildStatusStore(now: { clock })
        _ = builds.signal(for: nil)
        builds.record(Notification(name: .yenBuildNotification, object: "YEN Build completed",
            userInfo: [ServiceNotificationRouteMetadata.surfaceIDPayloadKey: surface.id.uuidString]))
        #expect(builds.signal(for: surface.id)?.summary == "Build complete")
        TabSidebarController.testingResetMetadataCache()
        func row() -> TabSidebarItem? {
            TabSidebarController.items(for: window, referenceDate: clock,
                gitContextCache: git, buildStatusStore: builds).first
        }
        _ = row()
        for _ in 0..<100 {
            if row()?.gitSummary == "branch-1" { break }
            await Task.yield()
        }
        #expect(row()?.gitSummary == "branch-1")
        #expect(row()?.statusSummary == "Build complete")
        let cachedCount = TabSidebarController.testingMetadataCacheBuildCount
        surface.progressReport = YEN.Action.ProgressReport(state: .set, progress: 42)
        #expect(row()?.statusSummary == "Task 42%")
        #expect(TabSidebarController.testingMetadataCacheBuildCount == cachedCount)
        surface.progressReport = nil
        clock = clock.addingTimeInterval(14)
        #expect(row()?.gitSummary == "branch-1")
        #expect(await probe.calls == 1)
        clock = clock.addingTimeInterval(2)
        _ = row()
        for _ in 0..<100 {
            if row()?.gitSummary == "branch-2" { break }
            await Task.yield()
        }
        #expect(row()?.gitSummary == "branch-2")
        #expect(await probe.calls == 2)
        clock = Date(timeIntervalSince1970: 1_000_119)
        #expect(row()?.statusSummary == "Build complete")
        let beforeExpiry = TabSidebarController.testingMetadataCacheBuildCount
        clock = clock.addingTimeInterval(2)
        #expect(row()?.statusSummary == nil)
        #expect(TabSidebarController.testingMetadataCacheBuildCount == beforeExpiry)
        try FileManager.default.removeItem(at: directory)
        clock = clock.addingTimeInterval(15)
        #expect(row()?.cwdSummary == nil)
        #expect(TabSidebarController.testingMetadataCacheBuildCount > beforeExpiry)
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
        func read(_ calls: Int) async throws {
            _ = git.snapshot(forTrustedDirectory: directory)
            while await probe.calls < calls { await Task.yield() }
            try await Task.sleep(for: .milliseconds(20))
            clock = clock.addingTimeInterval(16)
        }
        try await read(1)
        #expect(announced == 1)
        try await read(2)
        #expect(announced == 1)
        try await read(3)
        #expect(announced == 2)
    }

    @Test func entryBuiltOnALaterClockDoesNotOutliveAnEarlierReferenceDate() {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 600),
            styleMask: [.titled], backing: .buffered, defer: false)
        TabSidebarController.testingResetMetadataCache()
        defer { window.orderOut(nil); TabSidebarController.testingResetMetadataCache() }

        // An observer scan stamps the entry with the wall clock.
        _ = TabSidebarController.cachedWorkingDirectory(for: window)
        let afterObserverScan = TabSidebarController.testingMetadataCacheBuildCount

        // A row read on an earlier clock must not reuse that entry, or it never
        // expires on the reader's clock.
        _ = TabSidebarController.items(for: window, referenceDate: Date(timeIntervalSince1970: 1_000_000))
        #expect(TabSidebarController.testingMetadataCacheBuildCount == afterObserverScan + 1)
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

	@Test func itemsReusePerWindowMetadata() {
		let firstWindow = NSWindow(
			contentRect: NSRect(x: 0, y: 0, width: 900, height: 700),
			styleMask: [.titled, .closable, .resizable],
			backing: .buffered,
			defer: false
		)
		let secondWindow = NSWindow(
			contentRect: NSRect(x: 0, y: 0, width: 900, height: 700),
			styleMask: [.titled, .closable, .resizable],
			backing: .buffered,
			defer: false
		)
		defer {
			TabSidebarController.testingResetMetadataCache()
			firstWindow.orderOut(nil)
			secondWindow.orderOut(nil)
		}

		TabSidebarController.testingResetMetadataCache()

		_ = TabSidebarController.items(for: firstWindow)
		_ = TabSidebarController.items(for: firstWindow)
		#expect(TabSidebarController.testingMetadataCacheBuildCount == 1)

		_ = TabSidebarController.items(for: secondWindow)
		_ = TabSidebarController.items(for: firstWindow)
		#expect(TabSidebarController.testingMetadataCacheBuildCount == 2)
	}

	@Test func trustedWorkingDirectoryRequiresExistingLocalPath() {
		let existingPath = FileManager.default.temporaryDirectory.standardizedFileURL.path
		let missingPath = FileManager.default.temporaryDirectory
			.appendingPathComponent(UUID().uuidString)
			.path

		#expect(TabSidebarController.trustedWorkingDirectory(from: existingPath) == existingPath)
		#expect(TabSidebarController.trustedWorkingDirectory(from: "relative/path") == nil)
		#expect(TabSidebarController.trustedWorkingDirectory(from: missingPath) == nil)
	}

	@Test func trustedWorkingDirectoryCanonicalizesSymlinks() throws {
		let root = FileManager.default.temporaryDirectory
			.appendingPathComponent(UUID().uuidString, isDirectory: true)
		let target = root.appendingPathComponent("target", isDirectory: true)
		let link = root.appendingPathComponent("link", isDirectory: true)

		try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
		try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target)
		defer {
			try? FileManager.default.removeItem(at: root)
		}

		#expect(
			TabSidebarController.trustedWorkingDirectory(from: link.path)
				== target.resolvingSymlinksInPath().standardizedFileURL.path
		)
	}

	private static func requireAppDelegate() throws -> AppDelegate {
		try #require(NSApp.delegate as? AppDelegate)
	}

	private static func closeTerminalController(_ controller: TerminalController) {
		controller.window?.close()
		RunLoop.main.run(until: Date().addingTimeInterval(0.02))
	}
}

private actor SidebarGitFixture: GitDrawerCommandRunning {
    let responses: [String: String]
    var commands: [String] = []
    init(responses: [String: String]) { self.responses = responses }
    func run(_ command: GitDrawerGitCommand, currentDirectory: String, timeout: TimeInterval,
             stdoutLimit: Int, stderrLimit: Int) async throws -> GitDrawerCommandOutput {
        #expect(timeout == 2)
        let key = command.arguments.joined(separator: " ")
        commands.append(key)
        guard let response = responses[key] else { throw GitDrawerShellError.commandFailed(key) }
        return GitDrawerCommandOutput(stdout: response, stderr: "", wasTruncated: false)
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
