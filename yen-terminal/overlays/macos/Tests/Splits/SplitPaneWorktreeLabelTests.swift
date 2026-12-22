import Foundation
import os
import Testing
@testable import YEN

// `tests/373-worktree-label-real-git.test.ts` runs the store against real git: a branch switch,
// a detached HEAD, a linked worktree, a plain folder, and no git call while a repository is idle.

struct SplitPaneWorktreeLabelRulesTests {
    @Test func aFolderNameThatSaysNothingGivesWayToTheBranch() {
        let cases: [(root: String?, branch: String?, label: String?)] = [
            ("/Users/dev/yenchat/.worktrees/split-labels-7f3a", "feat/split-labels", "split-labels-7f3a"),
            ("/Users/dev/scratch/TMP", "main", "main"),
            ("/Users/dev/yenchat/.worktrees", "main", "main"),
            ("/", "main", "main"),
            ("/Users/dev/scratch/tmp", nil, "tmp"),
            (nil, nil, nil),
            ("   ", "  ", nil),
        ]
        for (root, branch, label) in cases {
            #expect(SplitPaneWorktreeLabelRules.label(worktreeRoot: root, branch: branch) == label)
        }
    }

    @Test func aFolderCostsOnlyTheGitCallsItsLabelNeeds() async {
        let gitDirectory = "rev-parse --absolute-git-dir"
        let root = "rev-parse --show-toplevel"
        let branch = "symbolic-ref --quiet --short HEAD"
        let commit = "rev-parse --short HEAD"
        // A command git fails on is missing from its answers.
        let cases: [(name: String, git: [String: String], label: String?, head: String?, calls: [String])] = [
            (
                "a linked worktree has its own HEAD",
                [
                    gitDirectory: "/Users/dev/yenchat/.git/worktrees/feature-x\n",
                    root: "/Users/dev/yenchat/.worktrees/feature-x\n", branch: "feat/x\n",
                ],
                "feature-x", "/Users/dev/yenchat/.git/worktrees/feature-x/HEAD", [gitDirectory, root]
            ),
            (
                "a detached HEAD in a folder without a telling name",
                [gitDirectory: "/Users/dev/wt/.git\n", root: "/Users/dev/wt\n", commit: "9f8f975\n"],
                "detached@9f8f975", "/Users/dev/wt/.git/HEAD", [gitDirectory, root, branch, commit]
            ),
            (
                "a branch without a commit",
                [gitDirectory: "/Users/dev/tmp/.git\n", root: "/Users/dev/tmp\n"],
                "tmp", "/Users/dev/tmp/.git/HEAD", [gitDirectory, root, branch, commit]
            ),
            (
                "a bare repository",
                [gitDirectory: "/Users/dev/yenchat.git\n", branch: "main\n"],
                "main", "/Users/dev/yenchat.git/HEAD", [gitDirectory, root, branch]
            ),
            ("a folder outside a repository", [:], nil, nil, [gitDirectory]),
        ]
        for folder in cases {
            let runner = FakeWorktreeGitRunner(outputs: folder.git)
            let context = await SplitPaneWorktreeLabelResolver.resolve(workingDirectory: "/Users/dev", runner: runner)
            #expect(context?.label == folder.label, "\(folder.name)")
            #expect(context?.headPath == folder.head, "\(folder.name)")
            #expect(await runner.calls == folder.calls, "\(folder.name)")
        }
    }
}

private actor FakeWorktreeGitRunner: GitRunning {
    private let outputs: [String: String]
    private(set) var calls: [String] = []

    init(outputs: [String: String]) {
        self.outputs = outputs
    }

    func run(_ arguments: [String], in directory: String) -> String? {
        let command = arguments.joined(separator: " ")
        calls.append(command)
        return outputs[command]
    }
}

@Suite(.serialized)
@MainActor
struct SplitPaneWorktreeLabelStoreTests {
    private let resolutions = OSAllocatedUnfairLock(initialState: 0)

    /// A busy pane redraws its label many times a second.
    @Test func manyReadsAndAWatchResolveTheFolderOnce() async {
        var pathReads = 0
        let directory = NSTemporaryDirectory()
        let store = SplitPaneWorktreeLabelStore(refreshInterval: 600, normalizePath: { path in
            pathReads += 1
            return TabSidebarController.trustedWorkingDirectory(from: path)
        }, resolve: { [resolutions] _ in
            resolutions.withLock { $0 += 1 }
            return SplitPaneWorktreeContext(root: "/repos/yenchat", branch: "main")
        })

        // The pane keeps its own name until git answers.
        #expect(store.label(forWorkingDirectory: directory) == nil)
        for _ in 0..<100 { _ = store.label(forWorkingDirectory: directory) }
        #expect(await firstLabel(store, directory) == "yenchat")
        for _ in 0..<100 { _ = store.label(forWorkingDirectory: directory) }
        #expect(resolutions.withLock { $0 } == 1)

        let watcher = Task { await store.watch(workingDirectory: directory) }
        #expect(await waitUntil { store.isWatching })
        #expect(pathReads == 1)
        watcher.cancel()
        await watcher.value
        #expect(!store.isWatching)
    }

    @Test func cachedPathsExpireForSymlinkRetargetsAndDeletedDirectories() async throws {
        let root = try temporaryFolder()
        defer { try? FileManager.default.removeItem(at: root) }
        let first = root.appendingPathComponent("first")
        let second = root.appendingPathComponent("second")
        let link = root.appendingPathComponent("link")
        try FileManager.default.createDirectory(at: first, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: second, withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: first)
        var clock = Date()
        let store = SplitPaneWorktreeLabelStore(now: { clock },
            resolve: { SplitPaneWorktreeContext(root: $0, branch: "main") })
        #expect(await firstLabel(store, link.path) == "first")
        try FileManager.default.removeItem(at: link)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: second)
        #expect(store.label(forWorkingDirectory: link.path) == "first")
        clock = clock.addingTimeInterval(6)
        #expect(await firstLabel(store, link.path) == "second")
        try FileManager.default.removeItem(at: second)
        clock = clock.addingTimeInterval(6)
        #expect(store.label(forWorkingDirectory: link.path) == nil)
        try FileManager.default.createDirectory(at: second, withIntermediateDirectories: true)
        #expect(store.label(forWorkingDirectory: link.path) == nil)
        clock = clock.addingTimeInterval(6)
        #expect(await firstLabel(store, link.path) == "second")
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

    @Test func aPathThatIsNoFolderNeverReachesGitOrHoldsAWatch() async {
        let store = SplitPaneWorktreeLabelStore(resolve: { [resolutions] _ in
            resolutions.withLock { $0 += 1 }
            return SplitPaneWorktreeContext(root: "/repos/yenchat", branch: "main")
        })
        for path in [nil, "", "relative/path", "/no/such/directory/here"] {
            #expect(store.label(forWorkingDirectory: path) == nil)
            var returned = false
            let watch = Task {
                await store.watch(workingDirectory: path)
                returned = true
            }
            #expect(await waitUntil { returned }, "\(path ?? "nil") holds a watch")
            watch.cancel()
        }
        #expect(!store.isWatching)
        try? await Task.sleep(for: .milliseconds(50))
        #expect(resolutions.withLock { $0 } == 0)
    }

    /// git renames a new file over HEAD; other tools write into the one that is there.
    @Test func aHEADWrittenInPlaceReachesTheLabel() async throws {
        let directory = NSTemporaryDirectory()
        let repository = try temporaryFolder()
        defer { try? FileManager.default.removeItem(at: repository) }
        let head = repository.appendingPathComponent("HEAD")
        try Data("main".utf8).write(to: head)
        let store = SplitPaneWorktreeLabelStore(resolve: { _ in
            SplitPaneWorktreeContext(
                root: "/repos/tmp", branch: try? String(contentsOf: head, encoding: .utf8), gitDirectory: repository.path
            )
        })

        let watcher = Task { await store.watch(workingDirectory: directory) }
        #expect(await waitUntil { store.label(forWorkingDirectory: directory) == "main" && store.headWatchCount == 1 })
        let file = try FileHandle(forWritingTo: head)
        try file.write(contentsOf: Data("next".utf8))
        try file.close()
        #expect(await waitUntil { store.label(forWorkingDirectory: directory) == "next" })

        watcher.cancel()
        await watcher.value
    }

    @Test func theWatchEndsWithTheLastLabelInADirectory() async throws {
        let directory = NSTemporaryDirectory()
        let repository = try temporaryFolder()
        defer { try? FileManager.default.removeItem(at: repository) }
        let head = repository.appendingPathComponent("HEAD")
        try Data("main".utf8).write(to: head)
        let store = SplitPaneWorktreeLabelStore(resolve: { [resolutions] _ in
            resolutions.withLock { $0 += 1 }
            return SplitPaneWorktreeContext(root: "/repos/yenchat", branch: "main", gitDirectory: repository.path)
        })

        let first = Task { await store.watch(workingDirectory: directory) }
        let second = Task { await store.watch(workingDirectory: directory) }
        #expect(await waitUntil { store.headWatchCount == 1 })

        first.cancel()
        await first.value
        #expect(store.headWatchCount == 1)
        let before = resolutions.withLock { $0 }
        try Data("next".utf8).write(to: head, options: .atomic)
        #expect(await waitUntil { resolutions.withLock { $0 } > before })

        second.cancel()
        await second.value
        #expect(!store.isWatching)
        #expect(store.headWatchCount == 0)
    }

    private func temporaryFolder() throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("yen-worktree-label-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    /// `Task.sleep` yields the main actor, which the store's answer needs; a nested run loop does not.
    private func waitUntil(_ condition: () -> Bool) async -> Bool {
        let deadline = ContinuousClock.now + .seconds(20)
        while !condition(), ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(5))
        }
        return condition()
    }

    private func firstLabel(_ store: SplitPaneWorktreeLabelStore, _ directory: String) async -> String? {
        _ = await waitUntil { store.label(forWorkingDirectory: directory) != nil }
        return store.label(forWorkingDirectory: directory)
    }
}
