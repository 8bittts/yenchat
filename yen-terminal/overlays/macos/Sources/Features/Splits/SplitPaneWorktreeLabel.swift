// Worktree-derived split pane labels.
//
// When "Name Panes After Worktree" is on, a split pane whose working directory sits inside a
// git worktree labels itself after that worktree instead of the surface title. The value slots
// BELOW a hand-typed label in `SplitPaneLabelRules.displayTitle`, so renaming a pane still wins
// and clearing the label hands the pane back to automatic naming.
//
// Resolution is cached per directory and runs git off the main actor through the same read-only,
// timeout-bounded client the git drawer uses. Every directory a visible label shows watches its
// repository's HEAD file, so a branch switch or a removed worktree reaches the pill without waiting
// for an unrelated redraw, and an idle repository costs no git call.
#if os(macOS)
import Combine
import Darwin
import Foundation

/// Pure naming rules. Kept free of git and AppKit so the label text is testable on its own.
enum SplitPaneWorktreeLabelRules {
    /// Directory names that describe a worktree's role rather than its work. `git worktree add`
    /// accepts any path, and a scratch `wt` or `tmp` directory tells the reader nothing, so the
    /// branch is the better label there.
    static let uninformativeDirectoryNames: Set<String> = [
        "checkout",
        "clone",
        "code",
        "repo",
        "repos",
        "src",
        "temp",
        "tmp",
        "work",
        "worktree",
        "worktrees",
        "wt",
    ]

    /// A leaf is informative when it names the work. Dot-directories, path separators, and the
    /// generic names above are not.
    static func isInformativeDirectoryName(_ name: String) -> Bool {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != "/", !trimmed.hasPrefix(".") else { return false }
        return !uninformativeDirectoryNames.contains(trimmed.lowercased())
    }

    /// Worktree folder name, with the branch as the fallback when the folder name says nothing.
    ///
    /// A bare repository reports no worktree root, so it labels from the branch. When neither
    /// source is usable the caller gets `nil` and the pane keeps its existing fallback chain.
    static func label(worktreeRoot: String?, branch: String?) -> String? {
        let normalizedBranch = normalized(branch)
        guard let root = normalized(worktreeRoot) else { return normalizedBranch }

        let leaf = URL(fileURLWithPath: root).lastPathComponent
        if isInformativeDirectoryName(leaf) {
            return leaf
        }
        return normalizedBranch ?? normalized(leaf)
    }

    private static func normalized(_ value: String?) -> String? {
        let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? nil : trimmed
    }
}

/// What git reported for one working directory.
struct SplitPaneWorktreeContext: Equatable, Sendable {
    let root: String?
    let branch: String?
    /// The repository's git directory. For a linked worktree git follows the worktree's `.git`
    /// file to its own directory under the main repository, so this holds that worktree's HEAD.
    let gitDirectory: String?

    init(root: String?, branch: String?, gitDirectory: String? = nil) {
        self.root = root
        self.branch = branch
        self.gitDirectory = gitDirectory
    }

    var label: String? {
        SplitPaneWorktreeLabelRules.label(worktreeRoot: root, branch: branch)
    }

    /// The file git rewrites on every branch switch and detach.
    var headPath: String? {
        gitDirectory.map { URL(fileURLWithPath: $0).appendingPathComponent("HEAD").path }
    }
}

enum SplitPaneWorktreeLabelResolver {
    /// Read the git directory first: the label watches it, and a folder outside a repository costs
    /// that one call. Read the root next, and a branch only when the root's folder name says
    /// nothing or the repository is bare.
    static func resolve<Runner: GitDrawerCommandRunning>(
        workingDirectory: String,
        runner: Runner
    ) async -> SplitPaneWorktreeContext? {
        guard let gitDirectory = await optionalLine(
            ["rev-parse", "--absolute-git-dir"],
            in: workingDirectory,
            runner: runner
        ) else { return nil }
        let root = await optionalLine(["rev-parse", "--show-toplevel"], in: workingDirectory, runner: runner)

        if let root, SplitPaneWorktreeLabelRules.isInformativeDirectoryName(
            URL(fileURLWithPath: root).lastPathComponent) {
            return SplitPaneWorktreeContext(root: root, branch: nil, gitDirectory: gitDirectory)
        }

        let branch = await GitBranchResolver.resolve(in: workingDirectory, runner: runner)
        return SplitPaneWorktreeContext(root: root, branch: branch, gitDirectory: gitDirectory)
    }

    private static func optionalLine<Runner: GitDrawerCommandRunning>(
        _ arguments: [String],
        in workingDirectory: String,
        runner: Runner
    ) async -> String? {
        do {
            let output = try await runner.run(
                GitDrawerGitCommand(arguments: arguments),
                currentDirectory: workingDirectory,
                timeout: GitDrawerShellClient.defaultTimeout,
                stdoutLimit: 8 * 1024,
                stderrLimit: 4 * 1024
            )
            let trimmed = output.stdout.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        } catch {
            return nil
        }
    }
}

/// Calls `changed` once when a file is written, replaced, moved or deleted, then stops.
///
/// git switches a branch by renaming `HEAD.lock` over `HEAD`, which deletes the watched file, and
/// other tools write `HEAD` in place. Either way the watch ends after one call, and its owner
/// opens a new one on the file that is there now. The descriptor closes in the cancel handler,
/// after the source has stopped using it.
final class SplitPaneWorktreeHeadWatch {
    let path: String
    private let source: any DispatchSourceFileSystemObject

    init?(path: String, queue: DispatchQueue, changed: @escaping @Sendable () -> Void) {
        let descriptor = open(path, O_EVTONLY | O_CLOEXEC)
        guard descriptor >= 0 else { return nil }
        let source = DispatchSource.makeFileSystemObjectSource(
            fileDescriptor: descriptor,
            eventMask: [.write, .extend, .delete, .rename, .revoke],
            queue: queue
        )
        source.setEventHandler { [weak source] in
            source?.cancel()
            changed()
        }
        source.setCancelHandler {
            close(descriptor)
        }
        self.path = path
        self.source = source
        source.activate()
    }

    deinit {
        source.cancel()
    }
}

/// Per-directory cache of worktree labels, refreshed off the main actor.
///
/// A pane that changes directory reads a different cache key, so a `cd` refreshes immediately.
/// A pane that stays put cannot rely on reads: SwiftUI only re-reads the label when something
/// else redraws the pill, and an idle pane never does. Visible labels therefore `watch` their
/// directory, and each watched directory re-resolves when its repository's HEAD file changes.
/// A branch switch in the pane or in any other terminal rewrites that file, so both reach the
/// label; a folder outside a repository has no HEAD file and holds no watch.
@MainActor
final class SplitPaneWorktreeLabelStore: ObservableObject {
    static let shared = SplitPaneWorktreeLabelStore()

    private struct PathEntry {
        let directory: String?
        let refreshedAt: Date
    }

    private struct CacheEntry {
        let label: String?
        let headPath: String?
        let refreshedAt: Date
    }

    /// Bumped whenever a resolution changes a label, so observing labels recompute.
    @Published private(set) var revision: Int = 0

    /// How long a label read without a watch, and a normalized path, stay cached.
    private let refreshInterval: TimeInterval
    private let maximumEntries: Int
    private let normalizePath: @MainActor (String?) -> String?
    private let now: @MainActor () -> Date
    private var paths: [String: PathEntry] = [:]
    private let resolve: @Sendable (String) async -> SplitPaneWorktreeContext?
    private let watchQueue = DispatchQueue(label: "com.yenchat.yen.worktree-label-head", qos: .utility)

    private var entries: [String: CacheEntry] = [:]
    private var inFlight: Set<String> = []
    /// Directories whose HEAD changed while a resolution was running; they resolve again.
    private var staleInFlight: Set<String> = []
    /// How many visible labels show each directory. Two panes in one directory share one watch.
    private var watcherCounts: [String: Int] = [:]
    private var headWatches: [String: SplitPaneWorktreeHeadWatch] = [:]

    /// True while at least one visible label is watching a directory.
    var isWatching: Bool {
        !watcherCounts.isEmpty
    }

    /// How many HEAD files are watched now.
    var headWatchCount: Int {
        headWatches.count
    }

    init(
        refreshInterval: TimeInterval = 5,
        maximumEntries: Int = 128,
        now: @escaping @MainActor () -> Date = { Date() },
        normalizePath: @escaping @MainActor (String?) -> String? = { TabSidebarController.trustedWorkingDirectory(from: $0) },
        resolve: @escaping @Sendable (String) async -> SplitPaneWorktreeContext? = { directory in
            await SplitPaneWorktreeLabelResolver.resolve(
                workingDirectory: directory,
                runner: GitDrawerShellClient()
            )
        }
    ) {
        self.refreshInterval = refreshInterval
        self.maximumEntries = maximumEntries
        self.normalizePath = normalizePath
        self.now = now
        self.resolve = resolve
    }

    /// Cached label for a pane's working directory, scheduling a refresh when it is missing or
    /// stale. Returns nil until the first resolution lands, so the pane shows its usual fallback
    /// rather than flickering through a placeholder.
    ///
    /// A watched directory is refreshed by its HEAD watch alone. A pane running an agent redraws
    /// many times a second, and a read-triggered refresh would run git on each stale read.
    func label(forWorkingDirectory rawPath: String?) -> String? {
        guard let directory = cachedDirectory(rawPath) else {
            return nil
        }

        if let cached = entries[directory],
           watcherCounts[directory] != nil
            || Date().timeIntervalSince(cached.refreshedAt) < refreshInterval {
            return cached.label
        }

        refresh(directory)
        return entries[directory]?.label
    }

    /// Rendering and watcher setup share bounded normalization, including missing paths.
    private func cachedDirectory(_ rawPath: String?) -> String? {
        guard let rawPath else { return nil }
        let referenceDate = now()
        if let cached = paths[rawPath], referenceDate.timeIntervalSince(cached.refreshedAt) < refreshInterval {
            return cached.directory
        }
        let directory = normalizePath(rawPath)
        paths[rawPath] = PathEntry(directory: directory, refreshedAt: referenceDate)
        let retained = TabSidebarGitContextCachePolicy.retainedKeys(
            refreshDates: paths.mapValues(\.refreshedAt), referenceDate: referenceDate,
            refreshInterval: refreshInterval, maximumEntries: maximumEntries)
        paths = paths.filter { retained.contains($0.key) }
        return directory
    }

    /// Keeps `rawPath`'s label current until the calling task is cancelled.
    ///
    /// A label view runs this from `.task(id:)`, which SwiftUI cancels when the pill leaves the
    /// screen, the pane changes directory, or worktree naming turns off. HEAD files are therefore
    /// watched only for directories a visible label shows, and the last label ends the watch.
    func watch(workingDirectory rawPath: String?) async {
        guard let directory = cachedDirectory(rawPath) else {
            return
        }

        startWatching(directory)
        defer { stopWatching(directory) }
        await Self.waitForCancellation()
    }

    /// Returns when the calling task is cancelled, without a timer.
    private static func waitForCancellation() async {
        let (cancelled, continuation) = AsyncStream<Never>.makeStream()
        await withTaskCancellationHandler {
            for await _ in cancelled {}
        } onCancel: {
            continuation.finish()
        }
    }

    private func startWatching(_ directory: String) {
        watcherCounts[directory, default: 0] += 1
        guard watcherCounts[directory] == 1 else { return }
        // The cached label may predate the watch, so the first watcher watches the cached HEAD
        // file at once and resolves again.
        watchHead(entries[directory]?.headPath, for: directory)
        refresh(directory)
    }

    private func stopWatching(_ directory: String) {
        guard let count = watcherCounts[directory] else { return }
        watcherCounts[directory] = count > 1 ? count - 1 : nil
        guard watcherCounts[directory] == nil else { return }
        headWatches[directory] = nil
    }

    /// Opens a watch on `headPath` for `directory`, replacing one on another file.
    private func watchHead(_ headPath: String?, for directory: String) {
        guard watcherCounts[directory] != nil, let headPath else {
            headWatches[directory] = nil
            return
        }
        if headWatches[directory]?.path == headPath { return }
        headWatches[directory] = SplitPaneWorktreeHeadWatch(path: headPath, queue: watchQueue) { [weak self] in
            Task { @MainActor in
                self?.headDidChange(headPath, in: directory)
            }
        }
    }

    /// The watch on `headPath` fired and stopped. A new watch opens on the file that replaced it
    /// before git runs, so a change during the resolution is not lost.
    private func headDidChange(_ headPath: String, in directory: String) {
        guard headWatches[directory]?.path == headPath else { return }
        headWatches[directory] = nil
        guard watcherCounts[directory] != nil else { return }
        watchHead(headPath, for: directory)
        if inFlight.contains(directory) {
            staleInFlight.insert(directory)
        } else {
            refresh(directory)
        }
    }

    private func refresh(_ directory: String) {
        guard !inFlight.contains(directory) else { return }
        inFlight.insert(directory)

        let resolve = resolve
        Task { [weak self] in
            let context = await resolve(directory)
            await MainActor.run {
                self?.store(context, for: directory)
            }
        }
    }

    private func store(_ context: SplitPaneWorktreeContext?, for directory: String) {
        inFlight.remove(directory)
        let label = context?.label
        let previous = entries[directory]?.label
        entries[directory] = CacheEntry(label: label, headPath: context?.headPath, refreshedAt: Date())
        prune()
        watchHead(context?.headPath, for: directory)
        if staleInFlight.remove(directory) != nil {
            refresh(directory)
        }
        guard previous != label || revision == 0 else { return }
        revision &+= 1
    }

    private func prune() {
        let retained = TabSidebarGitContextCachePolicy.retainedKeys(
            refreshDates: entries.mapValues(\.refreshedAt),
            referenceDate: Date(),
            refreshInterval: refreshInterval,
            maximumEntries: maximumEntries
        )
        entries = entries.filter { retained.contains($0.key) || watcherCounts[$0.key] != nil }
    }
}
#endif
