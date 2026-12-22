// The release gate library names every file YEN.app may hold at the top of
// each of its folders and every executable file, so a file that a build adds
// without a decision fails before the app is signed.

import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	chownSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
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
// A file takes the group of its folder, and chmod drops the set-group-id bit of a
// group that this user is not in.
chownSync(scratch, process.getuid?.() ?? -1, process.getgid?.() ?? -1);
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

describe("verify_bundle_modes", () => {
	const PLAIN = "Contents/Resources/commands/core/two words.txt";
	const plainApp = (name: string) => {
		const root = app(name);
		put(root, PLAIN, 0o644);
		return root;
	};
	const modes = (root: string) => {
		const r = spawnSync(
			"/bin/bash",
			["-c", `source "$1" && verify_bundle_modes "$2"`, "_", LIB, root],
			{ encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL" },
		);
		return { status: r.status, out: `${r.stdout}${r.stderr}` };
	};
	const run = (...args: string[]) =>
		expect(spawnSync(args[0] as string, args.slice(1)).status).toBe(0);

	test("an app with plain modes passes, with the count of its files", () => {
		const r = modes(plainApp("modes"));
		expect(r.out).toMatch(/^Verified bundle modes: [1-9]\d* files\.\n$/);
		expect(r.status).toBe(0);
	});

	test.each([
		["set-user-id", 0o4755],
		["set-group-id", 0o2755],
		["group-writable", 0o664],
		["world-writable", 0o646],
	])("a %s file fails, named", (_, mode) => {
		const root = plainApp(`mode-${mode}`);
		chmodSync(join(root, PLAIN), mode);
		const r = modes(root);
		expect(r.out).toContain(`mode or access list: ${PLAIN}\n`);
		expect(r.status).toBe(1);
	});

	test("a folder that others can write fails, the app's own folder too", () => {
		for (const path of ["Contents/Resources", ""]) {
			const root = plainApp(`folder-${path.length}`);
			chmodSync(join(root, path), 0o777);
			const r = modes(root);
			expect(r.out).toContain("ERROR: mode or access list: ");
			expect(r.status).toBe(1);
		}
	});

	test.skipIf(process.platform !== "darwin")(
		"an access list and an unexpected attribute fail, and the system's own mark passes",
		() => {
			const listedAccess = plainApp("acl");
			run(
				"/bin/chmod",
				"+a",
				"everyone allow write",
				join(listedAccess, PLAIN),
			);
			expect(modes(listedAccess).out).toContain(PLAIN);
			expect(modes(listedAccess).status).toBe(1);

			const quarantined = plainApp("xattr");
			const mark = "01 02 00 00 00 00 00 00 00 00 00";
			run(
				"/usr/bin/xattr",
				"-wx",
				"com.apple.provenance",
				mark,
				join(quarantined, PLAIN),
			);
			expect(modes(quarantined).status).toBe(0);
			run(
				"/usr/bin/xattr",
				"-w",
				"com.apple.quarantine",
				"x",
				join(quarantined, PLAIN),
			);
			const r = modes(quarantined);
			expect(r.out).toContain("ERROR: extended attribute: ");
			expect(r.out).toContain(`${PLAIN}: com.apple.quarantine`);
			expect(r.status).toBe(1);
		},
	);

	test.skipIf(process.platform !== "darwin")(
		"a link with an access list fails, and a plain link passes",
		() => {
			const root = plainApp("link");
			const link = join(root, "Contents/Resources/link");
			symlinkSync("commands", link);
			expect(modes(root).status).toBe(0);
			run("/bin/chmod", "-h", "+a", "everyone allow write", link);
			const r = modes(root);
			expect(r.out).toContain("mode or access list: Contents/Resources/link\n");
			expect(r.status).toBe(1);
		},
	);

	test.skipIf(process.platform !== "darwin")(
		"an attribute whose name ends as the system's mark does fails",
		() => {
			const root = plainApp("mark");
			// The same line as a marked file of this name would give.
			put(root, `${PLAIN}: evil`, 0o644);
			const name = "evil: com.apple.provenance";
			run("/usr/bin/xattr", "-w", name, "x", join(root, PLAIN));
			const r = modes(root);
			expect(r.out).toContain(`extended attribute: ${PLAIN}: ${name}\n`);
			expect(r.status).toBe(1);
		},
	);

	test("a named pipe fails at once, named", () => {
		const root = plainApp("pipe");
		run("mkfifo", "-m", "644", join(root, "Contents/Resources/pipe"));
		const r = modes(root);
		expect(r.out).toContain(
			"ERROR: not a file, a folder or a link: Contents/Resources/pipe\n",
		);
		expect(r.status).toBe(1);
	});

	test("an absent app, an app with no file and an unreadable folder fail", () => {
		expect(modes(join(scratch, "none.app")).status).toBe(1);
		const bare = join(scratch, "bare-modes.app");
		mkdirSync(join(bare, "Contents"), { recursive: true });
		expect(modes(bare).status).toBe(1);
		const closed = plainApp("unreadable");
		const folder = join(closed, "Contents/Resources/commands");
		chmodSync(folder, 0o000);
		const r = modes(closed);
		chmodSync(folder, 0o755);
		expect(r.status).toBe(1);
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
		const modes = s.search(
			/if ! BUNDLE_MODES_OUT=\$\(verify_bundle_modes "\$BUILT_APP" 2>&1\); then\n\s*fail /,
		);
		expect(modes).toBeGreaterThan(call);
		expect(modes).toBeLessThan(s.indexOf("# Release artifacts"));
		expect(s).toMatch(
			/\[ -n "\$BUNDLE_MODES_RECEIPT" \] \|\| fail "Bundle mode check passed but printed no count"/,
		);
		expect(s).toMatch(
			/^gate_unit_ran build-artifacts ".*\$\{BUNDLE_MODES_RECEIPT:-bundle_modes=unchecked\}.*"$/m,
		);
		expect(s).toMatch(
			/^gate_unit_ran build-artifacts ".*\$\{BUNDLE_ENTRIES_RECEIPT:-bundle_entries=unchecked\}.*"$/m,
		);
	});
});
