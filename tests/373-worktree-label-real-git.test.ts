import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";

// The worktree label store against real git, outside the app. A driver
// compiles the store with its git client and runs each case the HEAD watch
// must cover: a branch switch made by another process, a detached HEAD, a
// linked worktree, a folder outside a repository, and no git call while a
// repository is idle or after the last label stops watching.

const repoRoot = process.cwd();
const sources = "yen-terminal/overlays/macos/Sources";

const STORE_SOURCES = [
	"Helpers/HelperProcess.swift",
	"Helpers/LocalPathResolver.swift",
	"Helpers/String+Trimmed.swift",
	"Features/Git/GitBranchResolver.swift",
	"Features/Git/GitClient.swift",
	"Features/Splits/SplitPaneWorktreeLabel.swift",
];

/** The two sidebar helpers the store calls, taken from the sidebar sources so they cannot drift. */
function sidebarHelpers(): string {
	const cache = readFileSync(
		join(
			repoRoot,
			sources,
			"Features/TabSidebar/TabSidebarGitContextCache.swift",
		),
		"utf8",
	);
	const start = cache.indexOf("enum TabSidebarGitContextCachePolicy {");
	const end = cache.indexOf("\n}\n", start);
	expect(start).toBeGreaterThanOrEqual(0);
	expect(end).toBeGreaterThan(start);
	const controller = readFileSync(
		join(repoRoot, sources, "Features/TabSidebar/TabSidebarController.swift"),
		"utf8",
	);
	const trust =
		"static func trustedWorkingDirectory(from rawPath: String?) -> String? {\n        LocalPathResolver.canonicalPath(rawPath)\n    }";
	expect(controller).toContain(trust);
	return `import Foundation\n${cache.slice(start, end + 3)}\nenum TabSidebarController {\n    ${trust}\n}\n`;
}

const DRIVER = `
import Foundation

@MainActor
func waitFor(_ what: String, _ condition: () -> Bool) async -> Bool {
    let deadline = Date().addingTimeInterval(60)
    while Date() < deadline {
        if condition() { return true }
        try? await Task.sleep(nanoseconds: 10_000_000)
    }
    print("timeout", what)
    return condition()
}

/** Another process changes the repository, as a second terminal would. */
func git(_ arguments: [String], in directory: String) {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
    process.arguments = ["-c", "user.name=yen", "-c", "user.email=yen@example.invalid", "-C", directory] + arguments
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try? process.run()
    process.waitUntilExit()
}

final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    func increment() { lock.lock(); count += 1; lock.unlock() }
    var value: Int { lock.lock(); defer { lock.unlock() }; return count }
}

@main
struct Driver {
    @MainActor
    static func main() async {
        let root = CommandLine.arguments[1]
        let repository = root + "/wt"
        let linked = root + "/tmp"
        let plain = root + "/plain"
        try? FileManager.default.createDirectory(atPath: repository, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(atPath: plain, withIntermediateDirectories: true)
        git(["init", "-q", "-b", "main"], in: repository)
        git(["commit", "-q", "--allow-empty", "-m", "first"], in: repository)

        let calls = Counter()
        let store = SplitPaneWorktreeLabelStore(resolve: { directory in
            calls.increment()
            return await SplitPaneWorktreeLabelResolver.resolve(workingDirectory: directory, runner: GitClient())
        })
        func label(_ directory: String) -> String? { store.label(forWorkingDirectory: directory) }

        let watcher = Task { await store.watch(workingDirectory: repository) }
        print("start", await waitFor("start") { label(repository) == "main" && store.headWatchCount == 1 })

        let idleCalls = calls.value
        try? await Task.sleep(nanoseconds: 700_000_000)
        print("idle-calls", calls.value - idleCalls)

        git(["checkout", "-q", "-b", "feature"], in: repository)
        print("switch", await waitFor("switch") { label(repository) == "feature" })

        git(["checkout", "-q", "--detach"], in: repository)
        print("detached", await waitFor("detached") { label(repository)?.hasPrefix("detached@") == true })
        git(["checkout", "-q", "main"], in: repository)
        print("back", await waitFor("back") { label(repository) == "main" })

        git(["worktree", "add", "-q", "-b", "other", linked], in: repository)
        let linkedWatcher = Task { await store.watch(workingDirectory: linked) }
        print("linked", await waitFor("linked") { label(linked) == "other" && store.headWatchCount == 2 })
        git(["checkout", "-q", "-b", "other-next"], in: linked)
        print("linked-switch", await waitFor("linked-switch") { label(linked) == "other-next" })
        print("main-unchanged", label(repository) == "main")

        let plainCalls = calls.value
        let plainWatcher = Task { await store.watch(workingDirectory: plain) }
        _ = await waitFor("plain") { calls.value > plainCalls }
        try? await Task.sleep(nanoseconds: 200_000_000)
        print("plain", label(plain) == nil && store.headWatchCount == 2)

        for task in [watcher, linkedWatcher, plainWatcher] {
            task.cancel()
            await task.value
        }
        print("stopped", !store.isWatching && store.headWatchCount == 0)
        try? await Task.sleep(nanoseconds: 200_000_000)
        let stoppedCalls = calls.value
        git(["checkout", "-q", "-b", "after"], in: repository)
        try? await Task.sleep(nanoseconds: 700_000_000)
        print("stopped-calls", calls.value - stoppedCalls)
        print("end")
    }
}
`;

describe("worktree labels against real git", () => {
	test("each case the HEAD watch covers reaches the label, and idle costs no git call", () => {
		const root = realpathSync(
			mkdtempSync(join(tmpdir(), "yen-worktree-label-")),
		);
		try {
			const helpers = join(root, "helpers.swift");
			const driver = join(root, "driver.swift");
			writeFileSync(helpers, sidebarHelpers(), "utf8");
			writeFileSync(driver, DRIVER, "utf8");
			const binary = join(root, "worktree-labels");
			const built = spawnSync(
				"/usr/bin/xcrun",
				[
					"swiftc",
					"-parse-as-library",
					"-swift-version",
					"6",
					"-module-cache-path",
					join(root, "modules"),
					"-o",
					binary,
					helpers,
					...STORE_SOURCES.map((rel) => join(repoRoot, sources, rel)),
					driver,
				],
				{ encoding: "utf8" },
			);
			expect(built.status, built.stderr).toBe(0);
			const work = join(root, "work");
			const ran = spawnSync(binary, [work], {
				encoding: "utf8",
				timeout: 500_000,
				env: {
					NODE_ENV: "test",
					PATH: process.env.PATH,
					HOME: root,
					TMPDIR: root,
					GIT_CONFIG_NOSYSTEM: "1",
					LIBDISPATCH_STRICT: "1",
				},
			});
			expect(ran.status, `${ran.stdout}${ran.stderr}`).toBe(0);
			expect(ran.stdout.trim().split("\n")).toEqual([
				"start true",
				"idle-calls 0",
				"switch true",
				"detached true",
				"back true",
				"linked true",
				"linked-switch true",
				"main-unchanged true",
				"plain true",
				"stopped true",
				"stopped-calls 0",
				"end",
			]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}, 600_000);

	// A descriptor closed while its source still watches it can belong to another
	// file by then. The run above passes with such a close, so this reads the
	// source: every close sits in a cancel handler.
	test("a descriptor closes only in its source's cancel handler", () => {
		const store = readFileSync(
			join(repoRoot, sources, "Features/Splits/SplitPaneWorktreeLabel.swift"),
			"utf8",
		).replace(/\/\/.*$/gm, "");
		const closes = (text: string) => text.match(/\bclose\(/g)?.length ?? 0;
		expect(closes(store)).toBeGreaterThan(0);
		expect(closes(swiftBlock(store, "setCancelHandler"))).toBe(closes(store));
	});

	test("worktree naming stays off by default, so a new install runs no git for a label", () => {
		expect(
			readFileSync(
				join(
					repoRoot,
					sources,
					"Features/Settings/SettingsPreferenceTypes.swift",
				),
				"utf8",
			),
		).toContain("static let defaultWorktreeNamingEnabled = false");
	});
});
