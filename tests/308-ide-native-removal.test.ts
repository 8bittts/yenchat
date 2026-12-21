import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Version 2.000 ships without the IDE features (`_docs/todos.md` → IDE removal).
// These are the native contracts of that removal, read from the overlay sources:
// the command palette lists YEN and terminal actions only, the review
// workspaces are gone, no native code reads the IDE state folders, and the
// reference pipeline deletes the stale copies of every removed overlay file.

const repoRoot = process.cwd();
const macos = join(repoRoot, "yen-terminal/overlays/macos");
const palette = join(macos, "Sources/Features/Command Palette");

/** Every overlay file the removal deletes, as a path under `yen-terminal/overlays/`. */
const REMOVED_FILES = [
	...[
		"IDEBlockingProcessRunner",
		"IDEDiffPreview",
		"IDESemanticLocation",
		"MergeConflictController",
		"MergeConflictView",
		"MergeConflictWorkspace",
		"PRReviewAuditWriter",
		"PRReviewController",
		"PRReviewDiffParser",
		"PRReviewDraftFormatter",
		"PRReviewEvidenceContext",
		"PRReviewShellClient",
		"PRReviewTypes",
		"PRReviewView",
		"PRReviewWorkspace",
		"ReviewUtilityWindow",
		"ReviewWorkingDirectory",
	].map((name) => `macos/Sources/Features/Review/${name}.swift`),
	...[
		"ContentResults",
		"DiagnosticsResults",
		"FileResults",
		"FileSearch",
		"HistoryResults",
		"ProjectContextResolver",
		"SearchCache",
		"SearchIndex",
		"SymbolResults",
		"Trust",
	].map(
		(name) =>
			`macos/Sources/Features/Command Palette/TerminalCommandPalette${name}.swift`,
	),
	...[
		"IDEBlockingProcessRunnerTests",
		"MergeConflictWorkspaceTests",
		"PRReviewWorkspaceTests",
		"ReviewWorkingDirectoryTests",
	].map((name) => `macos/Tests/Review/${name}.swift`),
];

/** Text no native source may hold once the IDE surfaces are gone. */
const FORBIDDEN_TEXT: [RegExp, string][] = [
	[/"IDE: /, "an `IDE:` palette title"],
	[/"ide:[a-z]/, "an `ide:` palette action id"],
	[/"review:[a-z]/, "a `review:` palette action id"],
	[/\byen (?:ide|agents)\b/, "a `yen ide` or `yen agents` command"],
	[/YEN_IDE_STATE_DIR/, "the IDE state folder override"],
	[/\.config\/yen\/(?:ide|agents)\b/, "an IDE or agents state folder"],
	[/appendingPathComponent\("(?:ide|agents)"/, "an IDE or agents path part"],
	[/trusted-workflow-projects/, "the IDE workflow trust file"],
	[/\bIDE[A-Z][A-Za-z]*/, "an `IDE`-prefixed type"],
	[/\bPullRequestReview[A-Z]?[A-Za-z]*/, "a pull request review type"],
	[/\bMergeConflict[A-Z][A-Za-z]*/, "a merge conflict workspace type"],
];

function swiftSources(dir: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) Object.assign(out, swiftSources(full));
		else if (entry.name.endsWith(".swift"))
			out[full.slice(macos.length + 1)] = readFileSync(full, "utf8");
	}
	return out;
}

function retiredPaths(group: string): string[] {
	return readFileSync(
		join(repoRoot, "scripts/lib/overlay-data/retired-paths.tsv"),
		"utf8",
	)
		.trim()
		.split("\n")
		.map((row) => row.split("\t"))
		.filter(([g]) => g === group)
		.map(([, path]) => path ?? "");
}

function enumCases(source: string, name: string): string[] {
	const start = source.indexOf(`enum ${name}`);
	expect(start, `enum ${name} is declared`).toBeGreaterThanOrEqual(0);
	const body = source.slice(start, source.indexOf("\n}", start));
	return [...body.matchAll(/^\s+case\s+([a-z][A-Za-z]*)/gm)].map(
		(m) => m[1] ?? "",
	);
}

describe("IDE removal: native surfaces", () => {
	const sources = swiftSources(macos);

	test("the scan has a file set and an identifier list", () => {
		expect(Object.keys(sources).length).toBeGreaterThan(300);
		expect(REMOVED_FILES.length).toBe(31);
		expect(FORBIDDEN_TEXT.length).toBeGreaterThan(5);
	});

	test("no overlay Swift source holds a removed palette entry, command, state path or type", () => {
		const hits: string[] = [];
		for (const [path, text] of Object.entries(sources)) {
			text.split("\n").forEach((line, index) => {
				for (const [pattern, label] of FORBIDDEN_TEXT) {
					if (pattern.test(line)) hits.push(`${path}:${index + 1} ${label}`);
				}
			});
		}
		expect(hits).toEqual([]);
	});

	test("every removed overlay file is gone and the review folders do not exist", () => {
		expect(
			REMOVED_FILES.filter((rel) =>
				existsSync(join(repoRoot, "yen-terminal/overlays", rel)),
			),
		).toEqual([]);
		expect(existsSync(join(macos, "Sources/Features/Review"))).toBe(false);
		expect(existsSync(join(macos, "Tests/Review"))).toBe(false);
	});

	test("a palette search result is an action and nothing else", () => {
		const search = readFileSync(
			join(palette, "TerminalCommandPaletteSearch.swift"),
			"utf8",
		);
		expect(enumCases(search, "TerminalCommandPaletteResultSource")).toEqual([
			"action",
		]);
		expect(enumCases(search, "TerminalCommandPaletteExecutionTarget")).toEqual([
			"action",
		]);
	});

	test("the palette search reads no file and starts no background task", () => {
		for (const name of [
			"TerminalCommandPaletteSearch.swift",
			"TerminalCommandPaletteSearchModel.swift",
			"TerminalCommandPaletteActionResults.swift",
		]) {
			const text = readFileSync(join(palette, name), "utf8");
			expect(text, name).not.toMatch(/FileManager|FileHandle|contentsOfFile/);
			expect(text, name).not.toMatch(/Task\.detached|Task\s*\{/);
		}
	});

	test("the Git drawer keeps its process runner under a name without IDE", () => {
		const runner = join(
			macos,
			"Sources/Features/GitDrawer/BlockingProcessRunner.swift",
		);
		const runnerTest = join(
			macos,
			"Tests/GitDrawer/BlockingProcessRunnerTests.swift",
		);
		expect(existsSync(runner)).toBe(true);
		expect(existsSync(runnerTest)).toBe(true);
		expect(readFileSync(runner, "utf8")).toContain(
			"enum BlockingProcessRunner {",
		);
		expect(readFileSync(runnerTest, "utf8")).toContain(
			"struct BlockingProcessRunnerTests {",
		);
		expect(
			readFileSync(
				join(
					macos,
					"Sources/Features/GitDrawer/GitDrawerSnapshotService.swift",
				),
				"utf8",
			),
		).toContain("BlockingProcessRunner.run(");
	});

	test("the reference pipeline deletes the stale copy of every removed overlay file", () => {
		const declared = retiredPaths("ide-native");
		expect(declared.sort()).toEqual(
			REMOVED_FILES.map((rel) => `ghostty/${rel}`).sort(),
		);
		const copyPhase = readFileSync(
			join(repoRoot, "scripts/lib/overlay-phases/06-copy.sh"),
			"utf8",
		);
		expect(copyPhase).toMatch(/^remove_overlay_retired_files ide-native$/m);
	});
});
