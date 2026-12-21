import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Version 2.000 names a pane after its worktree without a `git` poll
// (`_docs/todos.md` → 2.000 trim). A visible label resolves its directory
// once with `git`, then watches that repository's `HEAD` file with a
// file-system event source and resolves again only when `HEAD` changes.
// A branch switch in the pane or in any other terminal rewrites `HEAD`, so
// both reach the label; a folder outside a repository holds no watch.

const repoRoot = process.cwd();
const macos = "yen-terminal/overlays/macos";
const labelSource = `${macos}/Sources/Features/Splits/SplitPaneWorktreeLabel.swift`;
const labelTests = `${macos}/Tests/Splits/SplitPaneWorktreeLabelTests.swift`;

function read(rel: string): string {
	return readFileSync(join(repoRoot, rel), "utf8");
}

/** Code without line comments, so a comment cannot satisfy or break a check. */
function code(rel: string): string {
	return read(rel)
		.split("\n")
		.filter((line) => !line.trim().startsWith("//"))
		.map((line) => line.replace(/\s\/\/.*$/, ""))
		.join("\n");
}

/** Each block that opens after `marker`, to its closing brace. */
function blocks(text: string, marker: string): string[] {
	const found: string[] = [];
	let from = 0;
	for (;;) {
		const start = text.indexOf(marker, from);
		if (start < 0) return found;
		const open = text.indexOf("{", start);
		let depth = 0;
		for (let i = open; i < text.length; i++) {
			if (text[i] === "{") depth++;
			if (text[i] === "}") depth--;
			if (depth === 0) {
				found.push(text.slice(start, i + 1));
				from = i + 1;
				break;
			}
		}
	}
}

describe("worktree labels without a git poll", () => {
	test("no timer, sleep loop or poll remains", () => {
		const text = code(labelSource);
		for (const timer of [
			"Task.sleep",
			"Timer",
			"asyncAfter",
			"makeTimerSource",
			"pollTask",
			"pollWatchedDirectories",
			"isPolling",
		])
			expect(text, timer).not.toContain(timer);
	});

	test("a visible label watches the repository's HEAD file", () => {
		const text = code(labelSource);
		expect(text).toContain("DispatchSource.makeFileSystemObjectSource(");
		expect(text).toContain("O_EVTONLY");
		expect(text).toMatch(/appendingPathComponent\("HEAD"\)/);
		// git resolves a linked worktree's `.git` file to its own directory under the main repository.
		expect(text).toContain('"rev-parse", "--absolute-git-dir"');
	});

	test("a descriptor closes only in its source's cancel handler", () => {
		const text = code(labelSource);
		const closes = text.match(/\bclose\(/g)?.length ?? 0;
		expect(closes).toBeGreaterThan(0);
		const inHandlers = blocks(text, "setCancelHandler")
			.map((handler) => handler.match(/\bclose\(/g)?.length ?? 0)
			.reduce((sum, count) => sum + count, 0);
		expect(inHandlers).toBe(closes);
	});

	test("native tests drive a real HEAD file through each case the design covers", () => {
		const tests = read(labelTests);
		for (const name of [
			"aBranchSwitchRewritingHEADReachesAnIdleLabel",
			"aHEADWrittenInPlaceReachesTheLabel",
			"theWatchEndsWithTheLastLabelInADirectory",
			"aFolderOutsideARepositoryHoldsNoWatch",
			"aLinkedWorktreeWatchesItsOwnGitDirectory",
			"detachedHeadResolvesToShortSha",
		])
			expect(tests, name).toContain(`func ${name}(`);
		expect(tests).not.toContain("isPolling");
	});

	test("worktree naming stays off by default", () => {
		expect(
			read(`${macos}/Sources/Features/Settings/SettingsPreferenceTypes.swift`),
		).toContain("static let defaultWorktreeNamingEnabled = false");
	});
});
