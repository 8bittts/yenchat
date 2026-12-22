// The release gate library names every file YEN.app may hold at the top of
// each of its folders and every executable file, so a file that a build adds
// without a decision fails before the app is signed.

import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const REPO = join(import.meta.dir, "..");
setDefaultTimeout(30_000);
const LIB = join(REPO, "scripts/lib/bundle-entries.sh");
const LIST = join(REPO, "scripts/lib/bundle-entries.txt");
const listed = readFileSync(LIST, "utf8")
	.split("\n")
	.filter((l) => l && !l.startsWith("#"));
const scratch = mkdtempSync(join(tmpdir(), "yen-bundle-entries-"));
afterAll(() => rmSync(scratch, { recursive: true }));

/** An app that holds one executable file at every listed path. */
function app(name: string): string {
	const root = join(scratch, name, "YEN.app");
	const isFolder = (p: string) => listed.some((q) => q.startsWith(`${p}/`));
	for (const p of listed) if (!isFolder(p)) put(root, p, 0o755);
	return root;
}

function put(root: string, path: string, mode: number): void {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), "x\n");
	chmodSync(join(root, path), mode);
}

function check(root: string, list = LIST): { status: number; lines: string[] } {
	const r = spawnSync(
		"/bin/bash",
		[
			"-c",
			`source "$1" && verify_bundle_entries "$2" "$3"`,
			"_",
			LIB,
			root,
			list,
		],
		{ encoding: "utf8" },
	);
	return {
		status: r.status ?? -1,
		lines: `${r.stdout}${r.stderr}`.trim().split("\n"),
	};
}

describe("verify_bundle_entries", () => {
	test("an app that holds only listed entries passes, with its counts", () => {
		const r = check(app("listed"));
		expect(r.status).toBe(0);
		expect(r.lines).toHaveLength(1);
		expect(r.lines[0]).toMatch(
			/^Verified bundle entries: [1-9]\d* top-level entries and [1-9]\d* executable files\.$/,
		);
	});

	test("control: an unlisted plain file at the top of a folder fails, named", () => {
		for (const path of [
			"Contents/Extra.txt",
			"Contents/MacOS/Extra.txt",
			"Contents/Frameworks/Extra.framework/Extra",
			"Contents/Resources/.hidden",
			"Contents/Resources/bin/two words",
		]) {
			const root = app(`top-${path.replace(/\W/g, "-")}`);
			put(root, path, 0o644);
			const r = check(root);
			expect(r.status).toBe(1);
			expect(r.lines).toContain(
				`ERROR: unlisted entry: ${path.replace(/(framework)\/.*/, "$1")}`,
			);
		}
	});

	test("control: an unlisted executable below a listed folder fails, and a plain file there passes", () => {
		const root = app("deep");
		put(root, "Contents/Resources/commands/core/notes.txt", 0o644);
		expect(check(root).status).toBe(0);
		put(root, "Contents/Resources/commands/core/tool", 0o755);
		const r = check(root);
		expect(r.status).toBe(1);
		expect(r.lines).toContain(
			"ERROR: unlisted executable: Contents/Resources/commands/core/tool",
		);
	});

	test("an absent app, an app with no entry and an absent or empty list fail", () => {
		const root = app("closed");
		expect(check(join(scratch, "none.app")).status).toBe(1);
		const bare = join(scratch, "bare.app");
		mkdirSync(join(bare, "Contents"), { recursive: true });
		expect(check(bare).status).toBe(1);
		expect(check(root, join(scratch, "none.txt")).status).toBe(1);
		const empty = join(scratch, "empty.txt");
		writeFileSync(empty, "# nothing\n");
		expect(check(root, empty).status).toBe(1);
	});
});

describe("the list", () => {
	test("names each resource the project declares and each executable of the shell CLI", () => {
		const model = JSON.parse(
			readFileSync(join(REPO, "rebuild/tracked/project-model.json"), "utf8"),
		) as { bundle: { resources: { name: string; type: string }[] } };
		const folders = model.bundle.resources
			.filter((r) => r.type === "folder")
			.map((r) => `Contents/Resources/${r.name}`);
		const cli = spawnSync("git", ["ls-files", "-s", "yen-cli"], {
			cwd: REPO,
			encoding: "utf8",
		})
			.stdout.split("\n")
			.filter((l) => l.startsWith("100755"))
			.map((l) => l.split("\t")[1] as string)
			.filter((p) => /^yen-cli\/(commands|lib)\//.test(p))
			.map((p) => p.replace("yen-cli/", "Contents/Resources/"));
		expect(folders.length).toBeGreaterThan(5);
		expect(cli.length).toBeGreaterThan(5);
		expect([...folders, ...cli].filter((p) => !listed.includes(p))).toEqual([]);
	});

	test("names every path once", () => {
		expect(new Set(listed).size).toBe(listed.length);
	});
});

describe("the release gate runs the check", () => {
	test("05-detect-failures fails on it, and on a pass without a count, before the release artifacts", () => {
		const s = readFileSync(join(REPO, "scripts/05-detect-failures.sh"), "utf8");
		expect(s).toContain('source "$REPO_ROOT/scripts/lib/bundle-entries.sh"');
		const call = s.search(
			/if ! BUNDLE_ENTRIES_OUT=\$\(verify_bundle_entries "\$BUILT_APP" 2>&1\); then\n\s*fail /,
		);
		expect(call).toBeGreaterThan(s.indexOf("# Check 1: Build Artifacts"));
		expect(call).toBeLessThan(s.indexOf("# Release artifacts"));
		expect(s).toMatch(
			/\[ -n "\$BUNDLE_ENTRIES_RECEIPT" \] \|\| fail "Bundle entry check passed but printed no count"/,
		);
		expect(s).toMatch(
			/^gate_unit_ran build-artifacts ".*\$\{BUNDLE_ENTRIES_RECEIPT:-bundle_entries=unchecked\}.*"$/m,
		);
	});
});
