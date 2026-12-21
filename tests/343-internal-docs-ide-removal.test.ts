import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// YEN 2.000 ships without the IDE features (_docs/00-foundation.md → Decisions):
// the `yen ide` family and its shell hooks and variables, `yen agents`, the
// `IDE:` palette actions and the palette's project search, and the pull request
// and merge conflict workspaces. No internal owner doc may describe one of them
// as present. A doc may name one only in a line that holds a marker listed in
// ALLOWED: the stated retirement, or a harness row that still drives the 1.313
// app. Each marker must be in exactly one line, so a stale one fails.

const repoRoot = join(import.meta.dir, "..");

const RETIRED = [
	"yen ide",
	"yen agents",
	"yenide",
	"yenwhy",
	"YEN_IDE_",
	"YEN_PROJECT_",
	"YEN_AGENTS_",
	"commands/core/ide",
	"commands/core/agents",
	"lib/ide",
	"ide-benchmark",
	"yen-cli/fixtures",
	".config/yen/ide",
	".config/yen/agents",
	"IDE:",
	"IDE quick actions",
	"IDE search",
	"IDE Lifecycle",
	"Review Pull Request",
	"Resolve Merge Conflicts",
	"PR Review",
	"PR review",
	"PRReview",
	"Merge Conflict",
	"merge-conflict",
	"MergeConflict",
	"Features/Review",
	"IDEBlockingProcessRunner",
	"trusted-lsp-projects",
	"test:ide-integration",
	// The Git drawer has no window and no shortcut; its old fixed shortcut.
	"Cmd + Shift + G",
];

// Each excluded file records the removal, or another check owns its text.
const EXCLUDED = new Map<string, string>([
	["_docs/00-foundation.md", "the decision record"],
	["_docs/16-rebuild.md", "the rebuild record, owned by the rebuild rows"],
	["_docs/todos.md", "the backlog that holds the removal work"],
	[
		"yen-cli/00-core-readme.md",
		"public; tests/154-documentation-contracts.policy.ts checks it",
	],
]);

const ALLOWED = new Map<string, string[]>([
	[
		"_docs/12-commands.md",
		[
			"`yen ide` and `yen agents`, with any arguments, print `<name>: retired YEN command; use the dedicated app or current workflow instead` on standard error and exit 127; they print nothing on standard output and start no other process (`tests/340-retired-cli-commands.test.ts`).",
			"In YEN shells, `yenide` and `yenwhy` print the same line and return 127.",
			"YEN and its CLI never read, write, move or delete `~/.config/yen/ide` or `~/.config/yen/agents`.",
		],
	],
	[
		"scripts/00-scripts-readme.md",
		[
			"Runs shells, `yen ide`, resize, loopback attach and cycles, or AppleScript, undo-close and saved windows, of one app in a guest clone (`tests/252`)",
		],
	],
]);

const OWNER_DOCS = [
	"_docs/00-docs-map.md",
	"_docs/04-security.md",
	"_docs/12-commands.md",
	"_docs/13-desktop-features.md",
	"_docs/14-file-browser.md",
	"AGENTS.md",
	"CONTRIBUTING.md",
	"scripts/00-scripts-readme.md",
	".agents/skills/update-yen/SKILL.md",
];

function internalDocs(): string[] {
	const listed = execFileSync(
		"git",
		[
			"ls-files",
			"-z",
			"--",
			":(glob)_docs/*.md",
			"AGENTS.md",
			"CONTRIBUTING.md",
			"scripts/00-scripts-readme.md",
			":(glob).agents/skills/update-yen/**/*.md",
			":(glob)yen-cli/**/*.md",
			":(glob)yen-terminal/**/*.md",
			":(exclude)yen-terminal/ghostty",
		],
		{ cwd: repoRoot, encoding: "utf8" },
	);
	return listed
		.split("\0")
		.filter((path) => path !== "" && !EXCLUDED.has(path))
		.sort();
}

describe("internal docs after the IDE removal", () => {
	const docs = internalDocs();

	test("the scan covers every internal owner doc", () => {
		expect(RETIRED.length).toBeGreaterThan(0);
		expect(docs.length).toBeGreaterThanOrEqual(30);
		for (const path of [...OWNER_DOCS, ...ALLOWED.keys()]) {
			expect(docs, `${path} is not scanned`).toContain(path);
		}
		for (const path of EXCLUDED.keys()) {
			expect(docs).not.toContain(path);
		}
	});

	test("no internal doc describes a retired IDE surface as present", () => {
		const findings: string[] = [];
		for (const path of docs) {
			const markers = ALLOWED.get(path) ?? [];
			const lines = readFileSync(join(repoRoot, path), "utf8").split("\n");
			lines.forEach((line, index) => {
				if (markers.some((marker) => line.includes(marker))) return;
				for (const phrase of RETIRED) {
					if (line.includes(phrase)) {
						findings.push(`${path}:${index + 1} names ${phrase}`);
					}
				}
			});
		}
		expect(findings).toEqual([]);
	});

	test("each allowed marker is in one line, so the retirement contract is stated", () => {
		for (const [path, markers] of ALLOWED) {
			const lines = readFileSync(join(repoRoot, path), "utf8").split("\n");
			for (const marker of markers) {
				const hits = lines.filter((line) => line.includes(marker)).length;
				expect(hits, `${path} holds "${marker}" ${hits} times`).toBe(1);
			}
		}
	});
});
