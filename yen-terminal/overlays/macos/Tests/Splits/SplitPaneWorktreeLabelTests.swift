import Foundation
import Testing
@testable import YEN

struct SplitPaneWorktreeLabelRulesTests {
    // MARK: - Naming rule

    @Test func worktreeFolderNameWins() {
        #expect(
            SplitPaneWorktreeLabelRules.label(
                worktreeRoot: "/Users/dev/Documents/yenchat/.worktrees/split-labels-7f3a",
                branch: "feat/split-labels"
            ) == "split-labels-7f3a"
        )
    }

    @Test func mainCheckoutUsesItsRepositoryFolderName() {
        #expect(
            SplitPaneWorktreeLabelRules.label(
                worktreeRoot: "/Users/dev/Documents/yenchat",
                branch: "main"
            ) == "yenchat"
        )
    }

    @Test func genericFolderNameFallsBackToBranch() {
        #expect(
            SplitPaneWorktreeLabelRules.label(
                worktreeRoot: "/Users/dev/Documents/yenchat/.worktrees/wt",
                branch: "feat/split-labels"
            ) == "feat/split-labels"
        )
    }

    @Test func genericFolderNameIsMatchedCaseInsensitively() {
        #expect(
            SplitPaneWorktreeLabelRules.label(
                worktreeRoot: "/Users/dev/scratch/TMP",
                branch: "main"
            ) == "main"
        )
    }

    @Test func dotDirectoryFallsBackToBranch() {
        #expect(
            SplitPaneWorktreeLabelRules.label(
                worktreeRoot: "/Users/dev/Documents/yenchat/.worktrees",
                branch: "main"
            ) == "main"
        )
    }

    @Test func genericFolderNameSurvivesWhenNoBranchResolves() {
        // An unborn branch resolves nothing, so a generic leaf still beats showing nothing.
        #expect(
            SplitPaneWorktreeLabelRules.label(
                worktreeRoot: "/Users/dev/scratch/tmp",
                branch: nil
            ) == "tmp"
        )
    }

    @Test func bareRepositoryWithoutWorktreeRootUsesBranch() {
        #expect(
            SplitPaneWorktreeLabelRules.label(worktreeRoot: nil, branch: "main") == "main"
        )
    }

    @Test func noRootAndNoBranchProducesNoLabel() {
        #expect(SplitPaneWorktreeLabelRules.label(worktreeRoot: nil, branch: nil) == nil)
        #expect(SplitPaneWorktreeLabelRules.label(worktreeRoot: "   ", branch: "  ") == nil)
    }

    @Test func filesystemRootIsNotAnInformativeName() {
        #expect(SplitPaneWorktreeLabelRules.isInformativeDirectoryName("/") == false)
        #expect(SplitPaneWorktreeLabelRules.isInformativeDirectoryName("") == false)
        #expect(SplitPaneWorktreeLabelRules.isInformativeDirectoryName("yenchat"))
    }

    // MARK: - Resolver

    @Test func informativeFolderDoesNotQueryAnUnusedBranch() async {
        let runner = FakeWorktreeGitRunner(outputs: [
            "rev-parse --absolute-git-dir": "/Users/dev/Documents/yenchat/.git/worktrees/split-labels-7f3a\n",
            "rev-parse --show-toplevel": "/Users/dev/Documents/yenchat/.worktrees/split-labels-7f3a\n",
            "symbolic-ref --quiet --short HEAD": "feat/split-labels\n",
        ])

        let context = await SplitPaneWorktreeLabelResolver.resolve(
            workingDirectory: "/Users/dev/Documents/yenchat/.worktrees/split-labels-7f3a/app",
            runner: runner
        )

        #expect(context?.root == "/Users/dev/Documents/yenchat/.worktrees/split-labels-7f3a")
        #expect(await runner.invocations() == ["rev-parse --absolute-git-dir", "rev-parse --show-toplevel"])
        #expect(context?.label == "split-labels-7f3a")
    }

    @Test func detachedHeadResolvesToShortSha() async {
        let runner = FakeWorktreeGitRunner(
            outputs: [
                "rev-parse --absolute-git-dir": "/Users/dev/scratch/wt/.git\n",
                "rev-parse --show-toplevel": "/Users/dev/scratch/wt\n",
                "rev-parse --short HEAD": "9f8f975\n",
            ],
            failures: ["symbolic-ref --quiet --short HEAD"]
        )

        let context = await SplitPaneWorktreeLabelResolver.resolve(
            workingDirectory: "/Users/dev/scratch/wt",
            runner: runner
        )

        #expect(context?.branch == "detached@9f8f975")
        #expect(context?.label == "detached@9f8f975")
    }

    @Test func nonRepositoryDirectoryResolvesToNil() async {
        let runner = FakeWorktreeGitRunner(
            outputs: [:],
            failures: ["rev-parse --absolute-git-dir"]
        )

        let context = await SplitPaneWorktreeLabelResolver.resolve(
            workingDirectory: "/Users/dev/Downloads",
            runner: runner
        )

        #expect(context == nil)
        // A plain directory pays one git call and nothing to watch.
        let invocations = await runner.invocations()
        #expect(invocations == ["rev-parse --absolute-git-dir"])
    }

    @Test func bareRepositoryResolvesFromBranchAlone() async {
        let runner = FakeWorktreeGitRunner(
            outputs: [
                "rev-parse --absolute-git-dir": "/Users/dev/mirrors/yenchat.git\n",
                "symbolic-ref --quiet --short HEAD": "main\n",
            ],
            failures: ["rev-parse --show-toplevel"]
        )

        let context = await SplitPaneWorktreeLabelResolver.resolve(
            workingDirectory: "/Users/dev/mirrors/yenchat.git",
            runner: runner
        )

        #expect(context?.root == nil)
        #expect(context?.label == "main")
        #expect(context?.headPath == "/Users/dev/mirrors/yenchat.git/HEAD")
    }

    @Test func unbornBranchInARepositoryStillLabelsFromTheFolder() async {
        let runner = FakeWorktreeGitRunner(
            outputs: [
                "rev-parse --absolute-git-dir": "/Users/dev/new-project/.git\n",
                "rev-parse --show-toplevel": "/Users/dev/new-project\n",
            ],
            failures: ["symbolic-ref --quiet --short HEAD", "rev-parse --short HEAD"]
        )

        let context = await SplitPaneWorktreeLabelResolver.resolve(
            workingDirectory: "/Users/dev/new-project",
            runner: runner
        )

        #expect(context?.branch == nil)
        #expect(context?.label == "new-project")
    }

    @Test func aLinkedWorktreeWatchesItsOwnGitDirectory() async {
        // git follows the worktree's `.git` file to its directory under the main repository.
        let runner = FakeWorktreeGitRunner(outputs: [
            "rev-parse --absolute-git-dir": "/Users/dev/yenchat/.git/worktrees/feature-x\n",
            "rev-parse --show-toplevel": "/Users/dev/yenchat/.worktrees/feature-x\n",
        ])

        let context = await SplitPaneWorktreeLabelResolver.resolve(
            workingDirectory: "/Users/dev/yenchat/.worktrees/feature-x",
            runner: runner
        )

        #expect(context?.label == "feature-x")
        #expect(context?.headPath == "/Users/dev/yenchat/.git/worktrees/feature-x/HEAD")
    }
}

/// Records every command so a test can assert which git calls a directory actually costs.
private actor FakeWorktreeGitRunner: GitDrawerCommandRunning {
    private let outputs: [String: String]
    private let failures: Set<String>
    private var recorded: [String] = []

    init(outputs: [String: String], failures: Set<String> = []) {
        self.outputs = outputs
        self.failures = failures
    }

    func invocations() -> [String] {
        recorded
    }

    func run(
        _ command: GitDrawerGitCommand,
        currentDirectory: String,
        timeout: TimeInterval,
        stdoutLimit: Int,
        stderrLimit: Int
    ) async throws -> GitDrawerCommandOutput {
        let key = command.arguments.joined(separator: " ")
        recorded.append(key)
        if failures.contains(key) {
            throw GitDrawerShellError.commandFailed(key)
        }
        return GitDrawerCommandOutput(
            stdout: outputs[key] ?? "",
            stderr: "",
            wasTruncated: false
        )
    }
}

@Suite(.serialized)
@MainActor
struct SplitPaneWorktreeLabelStoreTests {
    @Test func repeatedLabelReadsAndWatcherShareOnePathResolution() async {
        var pathReads = 0
        let directory = NSTemporaryDirectory()
        let store = SplitPaneWorktreeLabelStore(normalizePath: { path in
            pathReads += 1
            return TabSidebarController.trustedWorkingDirectory(from: path)
        }, resolve: { SplitPaneWorktreeContext(root: $0, branch: "main") })
        for _ in 0..<100 { _ = store.label(forWorkingDirectory: directory) }
        let watcher = Task { await store.watch(workingDirectory: directory) }
        #expect(await waitUntil { store.isWatching })
        #expect(pathReads == 1)
        watcher.cancel()
        await watcher.value
        #expect(!store.isWatching)
    }

    @Test func cachedPathsExpireForSymlinkRetargetsAndDeletedDirectories() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let first = root.appendingPathComponent("first")
        let second = root.appendingPathComponent("second")
        let link = root.appendingPathComponent("link")
        try FileManager.default.createDirectory(at: first, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: second, withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: first)
        defer { try? FileManager.default.removeItem(at: root) }
        var clock = Date()
        let store = SplitPaneWorktreeLabelStore(now: { clock },
            resolve: { SplitPaneWorktreeContext(root: $0, branch: "main") })
        #expect(await waitForLabel(store, directory: link.path) == "first")
        try FileManager.default.removeItem(at: link)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: second)
        #expect(store.label(forWorkingDirectory: link.path) == "first")
        clock = clock.addingTimeInterval(6)
        #expect(await waitForLabel(store, directory: link.path) == "second")
        try FileManager.default.removeItem(at: second)
        clock = clock.addingTimeInterval(6)
        #expect(store.label(forWorkingDirectory: link.path) == nil)
        try FileManager.default.createDirectory(at: second, withIntermediateDirectories: true)
        #expect(store.label(forWorkingDirectory: link.path) == nil)
        clock = clock.addingTimeInterval(6)
        #expect(await waitForLabel(store, directory: link.path) == "second")
    }

    @Test func pathCacheEvictsOldEntriesAtTheConfiguredLimit() {
        var reads = 0
        var clock = Date()
        let store = SplitPaneWorktreeLabelStore(maximumEntries: 2, now: { clock }, normalizePath: { _ in
            reads += 1
            return nil
        }, resolve: { _ in nil })
        for path in ["/first", "/second", "/third"] {
            _ = store.label(forWorkingDirectory: path)
            clock = clock.addingTimeInterval(0.1)
        }
        _ = store.label(forWorkingDirectory: "/third")
        #expect(reads == 3)
        _ = store.label(forWorkingDirectory: "/first")
        #expect(reads == 4)
    }

    @Test func firstReadMissesThenCachesOneResolutionPerDirectory() async {
        let directory = NSTemporaryDirectory()
        #expect(TabSidebarController.trustedWorkingDirectory(from: directory) != nil)

        let counter = ResolveCounter()
        let store = SplitPaneWorktreeLabelStore(
            refreshInterval: 60,
            resolve: { _ in
                counter.increment()
                return SplitPaneWorktreeContext(
                    root: "/repos/yenchat/.worktrees/split-labels-7f3a",
                    branch: "feat/split-labels"
                )
            }
        )

        // Nothing is cached yet, so the pane keeps its own fallback for one frame.
        #expect(store.label(forWorkingDirectory: directory) == nil)

        let resolved = await waitForLabel(store, directory: directory)
        #expect(resolved == "split-labels-7f3a")
        #expect(store.label(forWorkingDirectory: directory) == "split-labels-7f3a")
        #expect(counter.value == 1)
    }

    @Test func repeatedReadsBeforeTheFirstResolutionLandsRunGitOnce() async {
        let directory = NSTemporaryDirectory()
        let counter = ResolveCounter()
        let store = SplitPaneWorktreeLabelStore(
            refreshInterval: 60,
            resolve: { _ in
                counter.increment()
                return SplitPaneWorktreeContext(root: "/repos/yenchat", branch: "main")
            }
        )

        // A re-render storm must not fan out into one git process per frame.
        for _ in 0..<5 {
            _ = store.label(forWorkingDirectory: directory)
        }

        #expect(await waitForLabel(store, directory: directory) == "yenchat")
        #expect(counter.value == 1)
    }

    @Test func aDirectoryChangeResolvesWithoutWaitingOutTheTTL() async {
        let home = NSHomeDirectory()
        let temporary = NSTemporaryDirectory()
        let store = SplitPaneWorktreeLabelStore(
            refreshInterval: 3600,
            resolve: { directory in
                SplitPaneWorktreeContext(root: directory, branch: "main")
            }
        )

        let firstLabel = await waitForLabel(store, directory: home)
        // A `cd` reads a different cache key, so the long TTL cannot pin the old value.
        let secondLabel = await waitForLabel(store, directory: temporary)

        #expect(firstLabel != nil)
        #expect(secondLabel != nil)
        #expect(firstLabel != secondLabel)
    }

    @Test func anUntrustedPathNeverReachesGit() async {
        let counter = ResolveCounter()
        let store = SplitPaneWorktreeLabelStore(
            resolve: { _ in
                counter.increment()
                return SplitPaneWorktreeContext(root: "/repos/yenchat", branch: "main")
            }
        )

        #expect(store.label(forWorkingDirectory: nil) == nil)
        #expect(store.label(forWorkingDirectory: "") == nil)
        #expect(store.label(forWorkingDirectory: "relative/path") == nil)
        #expect(store.label(forWorkingDirectory: "/no/such/directory/here") == nil)

        try? await Task.sleep(nanoseconds: 50_000_000)
        #expect(counter.value == 0)
    }

    @Test func aBranchSwitchRewritingHEADReachesAnIdleLabel() async throws {
        let directory = NSTemporaryDirectory()
        let repository = try FakeRepository()
        defer { repository.remove() }
        let branch = LockedBranch("feat/alpha")
        let counter = ResolveCounter()
        let store = SplitPaneWorktreeLabelStore(resolve: { _ in
            counter.increment()
            return SplitPaneWorktreeContext(
                root: "/repos/yenchat/.worktrees/wt", branch: branch.value, gitDirectory: repository.gitDirectory
            )
        })

        let watcher = Task { await store.watch(workingDirectory: directory) }
        #expect(await waitUntil { store.label(forWorkingDirectory: directory) == "feat/alpha" })
        #expect(await waitUntil { store.headWatchCount == 1 })

        // An idle repository costs no git call.
        let resolvesWhileIdle = counter.value
        try? await Task.sleep(nanoseconds: 300_000_000)
        #expect(counter.value == resolvesWhileIdle)

        // git, in this pane or in any other terminal, renames HEAD.lock over HEAD.
        let revisionBeforeSwitch = store.revision
        branch.set("feat/beta")
        try repository.replaceHEAD(with: "ref: refs/heads/feat/beta\n")
        #expect(await waitUntil { store.revision > revisionBeforeSwitch })
        #expect(store.label(forWorkingDirectory: directory) == "feat/beta")

        // The watch moved to the new file, so a second switch arrives too.
        let revisionBeforeDetach = store.revision
        branch.set("detached@9f8f975")
        try repository.replaceHEAD(with: "9f8f975aa0d1c3e4b5f60718293a4b5c6d7e8f90\n")
        #expect(await waitUntil { store.revision > revisionBeforeDetach })
        #expect(store.label(forWorkingDirectory: directory) == "detached@9f8f975")

        watcher.cancel()
        await watcher.value
    }

    @Test func aHEADWrittenInPlaceReachesTheLabel() async throws {
        let directory = NSTemporaryDirectory()
        let repository = try FakeRepository()
        defer { repository.remove() }
        let branch = LockedBranch("main")
        let store = SplitPaneWorktreeLabelStore(resolve: { _ in
            SplitPaneWorktreeContext(root: "/repos/tmp", branch: branch.value, gitDirectory: repository.gitDirectory)
        })

        let watcher = Task { await store.watch(workingDirectory: directory) }
        #expect(await waitUntil { store.label(forWorkingDirectory: directory) == "main" })
        #expect(await waitUntil { store.headWatchCount == 1 })

        let revisionBeforeWrite = store.revision
        branch.set("release")
        try repository.writeHEADInPlace("ref: refs/heads/release\n")
        #expect(await waitUntil { store.revision > revisionBeforeWrite })
        #expect(store.label(forWorkingDirectory: directory) == "release")

        watcher.cancel()
        await watcher.value
    }

    @Test func theWatchEndsWithTheLastLabelInADirectory() async throws {
        let directory = NSTemporaryDirectory()
        let repository = try FakeRepository()
        defer { repository.remove() }
        let counter = ResolveCounter()
        let store = SplitPaneWorktreeLabelStore(resolve: { _ in
            counter.increment()
            return SplitPaneWorktreeContext(root: "/repos/yenchat", branch: "main", gitDirectory: repository.gitDirectory)
        })

        let first = Task { await store.watch(workingDirectory: directory) }
        let second = Task { await store.watch(workingDirectory: directory) }
        #expect(await waitUntil { store.headWatchCount == 1 })

        // One pane leaving must not end the watch the other pane in that directory relies on.
        first.cancel()
        await first.value
        #expect(store.headWatchCount == 1)
        let resolvesWithOneWatcher = counter.value
        try repository.replaceHEAD(with: "ref: refs/heads/next\n")
        #expect(await waitUntil { counter.value > resolvesWithOneWatcher })

        second.cancel()
        await second.value
        #expect(!store.isWatching)
        #expect(store.headWatchCount == 0)

        // Let a resolution already started land, then prove git stays quiet.
        try? await Task.sleep(nanoseconds: 100_000_000)
        let resolvesAfterStop = counter.value
        try repository.replaceHEAD(with: "ref: refs/heads/main\n")
        try? await Task.sleep(nanoseconds: 300_000_000)
        #expect(counter.value == resolvesAfterStop)
    }

    @Test func aFolderOutsideARepositoryHoldsNoWatch() async {
        let directory = NSTemporaryDirectory()
        let counter = ResolveCounter()
        let store = SplitPaneWorktreeLabelStore(resolve: { _ in
            counter.increment()
            return nil
        })

        let watcher = Task { await store.watch(workingDirectory: directory) }
        #expect(await waitUntil { counter.value == 1 })
        try? await Task.sleep(nanoseconds: 100_000_000)
        #expect(store.isWatching)
        #expect(store.headWatchCount == 0)
        #expect(store.label(forWorkingDirectory: directory) == nil)

        watcher.cancel()
        await watcher.value
    }

    @Test func anUntrustedPathNeverStartsWatching() async {
        let store = SplitPaneWorktreeLabelStore(resolve: { _ in nil })

        // Both return at once instead of parking, so a pane without a directory holds no watch.
        await store.watch(workingDirectory: nil)
        await store.watch(workingDirectory: "/no/such/directory/here")

        #expect(!store.isWatching)
    }

    private func waitUntil(
        timeout: TimeInterval = 5,
        _ condition: () -> Bool
    ) async -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() {
                return true
            }
            try? await Task.sleep(nanoseconds: 5_000_000)
        }
        return condition()
    }

    /// Polls until the store's background resolution lands. `Task.sleep` yields the main actor,
    /// which a `RunLoop.run` drain does not — the store's continuation is main-actor isolated.
    private func waitForLabel(
        _ store: SplitPaneWorktreeLabelStore,
        directory: String,
        timeout: TimeInterval = 5
    ) async -> String? {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let label = store.label(forWorkingDirectory: directory) {
                return label
            }
            try? await Task.sleep(nanoseconds: 5_000_000)
        }
        return store.label(forWorkingDirectory: directory)
    }
}

/// A git directory holding only a HEAD file, changed the two ways tools change it.
private struct FakeRepository {
    let gitDirectory: String

    init() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("yen-worktree-label-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        gitDirectory = root.path
        try Data("ref: refs/heads/main\n".utf8).write(to: URL(fileURLWithPath: headPath))
    }

    var headPath: String { (gitDirectory as NSString).appendingPathComponent("HEAD") }

    /// What git does: write `HEAD.lock`, then rename it over `HEAD`.
    func replaceHEAD(with contents: String) throws {
        let lock = (gitDirectory as NSString).appendingPathComponent("HEAD.lock")
        try Data(contents.utf8).write(to: URL(fileURLWithPath: lock))
        guard rename(lock, headPath) == 0 else { throw POSIXError(.EIO) }
    }

    func writeHEADInPlace(_ contents: String) throws {
        let handle = try FileHandle(forWritingTo: URL(fileURLWithPath: headPath))
        defer { try? handle.close() }
        try handle.truncate(atOffset: 0)
        try handle.write(contentsOf: Data(contents.utf8))
    }

    func remove() {
        try? FileManager.default.removeItem(atPath: gitDirectory)
    }
}

/// A branch the test can switch while the store's resolver reads it from another thread.
private final class LockedBranch: @unchecked Sendable {
    private let lock = NSLock()
    private var branch: String

    init(_ branch: String) {
        self.branch = branch
    }

    func set(_ newValue: String) {
        lock.lock()
        branch = newValue
        lock.unlock()
    }

    var value: String {
        lock.lock()
        defer { lock.unlock() }
        return branch
    }
}

/// Counts resolver invocations from whatever thread the store's task runs on.
private final class ResolveCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0

    func increment() {
        lock.lock()
        count += 1
        lock.unlock()
    }

    var value: Int {
        lock.lock()
        defer { lock.unlock() }
        return count
    }
}
