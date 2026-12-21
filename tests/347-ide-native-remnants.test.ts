import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Version 2.000 ships without the IDE features (`_docs/todos.md` → IDE removal).
// With the review workspaces gone, the Git drawer's snapshot model, its diff
// view and the lazygit launcher had no caller left. These contracts state that
// the dead code is gone, that each live Git helper the tab sidebar and the split
// labels use still exists, and that the build notification stream stays while
// repository tools still post it.

const repoRoot = process.cwd();
const macos = join(repoRoot, "yen-terminal/overlays/macos");
const SCAN_ROOTS = [
	"yen-terminal/overlays",
	"yen-terminal/customizations",
	"yen-app",
	"yen-vt",
	"yen-cli",
	"scripts",
];
const NATIVE_ROOTS = ["yen-terminal/overlays", "yen-app", "yen-vt"];

/** Overlay files the removal deletes, as a path under `yen-terminal/overlays/`. */
const REMOVED_FILES = [
	"macos/Sources/Features/GitDrawer/GitDrawerSnapshot.swift",
	"macos/Sources/Features/GitDrawer/GitDrawerPresentation.swift",
	"macos/Sources/Features/GitDrawer/GitDrawerDiffTextView.swift",
	"macos/Tests/GitDrawer/GitDrawerPresentationTests.swift",
	"macos/Tests/GitDrawer/GitDrawerDiffAttributedStringTests.swift",
	"macos/Tests/GitDrawer/GitDrawerDiffFocusProbeTests.swift",
	"macos/Tests/GitDrawer/GitDrawerDiffCopyOnSelectIntegrationTests.swift",
];

/** Declarations that had no product caller once the review workspaces went. */
const REMOVED_SYMBOLS = [
	"GitDrawerSnapshot",
	"GitDrawerSnapshotParser",
	"GitDrawerSnapshotResolver",
	"GitDrawerSnapshotRequest",
	"GitDrawerStashEntry",
	"GitDrawerStashFile",
	"GitDrawerFileChange",
	"GitDrawerFileStatus",
	"GitDrawerChangeStage",
	"GitDrawerNumstat",
	"GitDrawerStatusEntry",
	"GitDrawerSemanticColors",
	"GitDrawerDiffLineRole",
	"GitDrawerDiffLineClassifier",
	"GitDrawerDiffTextView",
	"GitDrawerDiffFocusProbe",
	"GitDrawerDiffAttributedString",
	"SelectableDiffTextView",
	"SelectableDiffTextRenderingMode",
	"SelectableDiffTextLineClassifier",
	"launchGitTUI",
	"gitTUICommand",
];

const REMOVED_SUITES = [
	"GitDrawerPresentationTests",
	"GitDrawerDiffAttributedStringTests",
	"GitDrawerDiffFocusProbeTests",
	"GitDrawerDiffCopyOnSelectIntegrationTests",
];

function gitGrep(args: string[], roots: string[]): string[] {
	const run = spawnSync("git", ["grep", "-n", "-I", ...args, "--", ...roots], {
		cwd: repoRoot,
		encoding: "utf8",
	});
	if (run.status === 1) return [];
	expect(run.status, run.stderr).toBe(0);
	return run.stdout.trim().split("\n");
}

function trackedFileCount(roots: string[]): number {
	const run = spawnSync("git", ["ls-files", "--", ...roots], {
		cwd: repoRoot,
		encoding: "utf8",
	});
	expect(run.status, run.stderr).toBe(0);
	return run.stdout.trim().split("\n").filter(Boolean).length;
}

function source(rel: string): string {
	return readFileSync(join(macos, rel), "utf8");
}

describe("IDE-era native remnants", () => {
	test("the dead Git drawer files are gone", () => {
		for (const rel of REMOVED_FILES)
			expect(existsSync(join(macos, "..", rel)), rel).toBe(false);
	});

	test("no removed symbol has a reference left", () => {
		expect(REMOVED_SYMBOLS.length).toBeGreaterThan(20);
		expect(trackedFileCount(SCAN_ROOTS)).toBeGreaterThan(1000);
		// The retired-paths list names each deleted file so the reference
		// pipeline can remove its stale copy; that is the one expected mention.
		const roots = [
			...SCAN_ROOTS,
			":!scripts/lib/overlay-data/retired-paths.tsv",
		];
		for (const symbol of REMOVED_SYMBOLS)
			expect(gitGrep(["-w", "-F", "-e", symbol], roots), symbol).toEqual([]);
		expect(gitGrep(["-w", "-F", "-e", "bareRepository"], NATIVE_ROOTS)).toEqual(
			[],
		);
	});

	test("no run list names a removed suite", () => {
		const lists = [
			"scripts/native/01-macos-smoke.sh",
			"scripts/03-verify-components.sh",
		].map((rel) => readFileSync(join(repoRoot, rel), "utf8"));
		for (const suite of REMOVED_SUITES)
			for (const list of lists)
				expect(list, suite).not.toContain(`YENTests/${suite}`);
	});

	test("the live Git helpers and their callers stay", () => {
		const service = source(
			"Sources/Features/GitDrawer/GitDrawerSnapshotService.swift",
		);
		for (const declaration of [
			"struct GitDrawerGitCommand:",
			"struct GitDrawerCommandOutput:",
			"enum GitDrawerShellError:",
			"protocol GitDrawerCommandRunning:",
			"struct GitDrawerShellClient:",
			"enum DeveloperToolAvailability {",
			"BlockingProcessRunner.run(",
		])
			expect(service, declaration).toContain(declaration);
		const resolver = source(
			"Sources/Features/GitDrawer/GitBranchResolver.swift",
		);
		expect(resolver).toContain("enum GitBranchResolver {");
		expect(resolver).toContain("struct GitStatusPorcelainV2:");
		expect(
			source("Sources/Features/GitDrawer/BlockingProcessRunner.swift"),
		).toContain("enum BlockingProcessRunner {");
		expect(
			source("Sources/Features/TabSidebar/TabSidebarGitContextCache.swift"),
		).toContain("GitDrawerShellClient(");
		expect(
			source("Sources/Features/Splits/SplitPaneWorktreeLabel.swift"),
		).toContain("GitBranchResolver.");
		expect(
			source("Sources/Features/Terminal/TerminalSurfaceCommandLauncher.swift"),
		).toContain("static func launchFileBrowser(");
	});

	test("the live helpers keep their native tests", () => {
		const tests = source("Tests/GitDrawer/GitDrawerSnapshotTests.swift");
		for (const name of [
			"porcelainV2PreservesUnusualPathsAndSubmoduleModes",
			"porcelainV2RejectsIncompleteStatusInsteadOfReportingClean",
			"commandPlanRejectsMutatingGitSubcommands",
			"shellClientStartsGitOnlyWhenTheDeveloperToolsAreInstalled",
			"developerToolAvailabilityFollowsTheSelectedDirectory",
		])
			expect(tests, name).toContain(`@Test func ${name}()`);
		expect(
			readFileSync(join(repoRoot, "scripts/native/01-macos-smoke.sh"), "utf8"),
		).toContain("-only-testing:YENTests/GitDrawerSnapshotParserTests");
	});

	test("the build notification stream stays while repository tools post it", () => {
		const name = "com.yenchat.yen.buildNotification";
		const senders = [
			".claude/hooks/notify-complete.sh",
			"scripts/lib/zip-notify.sh",
		];
		for (const rel of senders)
			expect(readFileSync(join(repoRoot, rel), "utf8"), rel).toContain(name);
		expect(source("Sources/YEN/YENCustomNotifications.swift")).toContain(
			`static let build = "${name}"`,
		);
		expect(source("Sources/App/AppDelegate+Build.swift")).toContain(
			"name: .yenBuildNotification",
		);
		expect(
			source("Sources/Features/TabSidebar/TabSidebarBuildStatusStore.swift"),
		).toContain("registerObserver(.yenBuildNotification)");
	});

	test("the reference pipeline deletes the stale copy of every removed file", () => {
		const declared = readFileSync(
			join(repoRoot, "scripts/lib/overlay-data/retired-paths.tsv"),
			"utf8",
		)
			.trim()
			.split("\n")
			.map((row) => row.split("\t"))
			.filter(([group]) => group === "git-drawer")
			.map(([, path]) => path ?? "");
		for (const rel of REMOVED_FILES)
			expect(declared, rel).toContain(`ghostty/${rel}`);
		expect(
			readFileSync(
				join(repoRoot, "scripts/lib/overlay-phases/06-copy.sh"),
				"utf8",
			),
		).toMatch(/^remove_overlay_retired_files git-drawer$/m);
	});

	test("no native code reads or writes the IDE or agents state folders", () => {
		expect(trackedFileCount(NATIVE_ROOTS)).toBeGreaterThan(500);
		for (const pattern of [
			"config/yen/ide",
			"config/yen/agents",
			'appendingPathComponent("ide")',
			'appendingPathComponent("agents")',
			"YEN_IDE_STATE_DIR",
		])
			expect(gitGrep(["-F", "-e", pattern], NATIVE_ROOTS), pattern).toEqual([]);
	});
});
