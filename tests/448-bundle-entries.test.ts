// The release gate library names every file YEN.app may hold at the top of
// each of its folders and every executable file, so a file that a build adds
// without a decision fails before the app is signed. tests/443 proves that gate
// 05 runs both checks, and tests/546 that the first finalize phase does.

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

	test("names each unlisted entry at the top of a folder and each unlisted executable below, and no plain file there", () => {
		const root = app("unlisted");
		const top = [
			"Contents/Extra.txt",
			"Contents/MacOS/Extra.txt",
			"Contents/Frameworks/Extra.framework",
			"Contents/Resources/.hidden",
			"Contents/Resources/bin/two words",
		];
		for (const path of top)
			put(root, path.replace(/framework$/, "framework/Extra"), 0o644);
		put(root, "Contents/Resources/commands/core/notes.txt", 0o644);
		put(root, "Contents/Resources/commands/core/tool", 0o755);
		const r = check(root);
		expect(r.status).toBe(1);
		expect(r.lines.sort()).toEqual(
			[
				...top.map((path) => `ERROR: unlisted entry: ${path}`),
				"ERROR: unlisted executable: Contents/Resources/commands/core/tool",
				`ERROR: 6 bundle entry checks failed; the list is ${LIST}`,
			].sort(),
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
	const CORE = "Contents/Resources/commands/core";
	const PLAIN = `${CORE}/two words.txt`;
	const mac = process.platform === "darwin";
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
	const mark = (path: string, name: string) =>
		run(
			"/usr/bin/xattr",
			"-wx",
			name,
			"01 02 00 00 00 00 00 00 00 00 00",
			path,
		);

	test("an app with plain modes, a plain link and the system's own mark passes, with the count of its files", () => {
		const root = plainApp("modes");
		symlinkSync("commands", join(root, "Contents/Resources/link"));
		if (mac) mark(join(root, PLAIN), "com.apple.provenance");
		const r = modes(root);
		expect(r.out).toMatch(/^Verified bundle modes: [1-9]\d* files\.\n$/);
		expect(r.status).toBe(0);
	});

	test("names each file and folder with a wrong mode, the app's own folder too", () => {
		const root = plainApp("wrong");
		const wrong: [string, number][] = [
			["set-user-id", 0o4755],
			["set-group-id", 0o2755],
			["group-writable", 0o664],
			["world-writable", 0o646],
			["owner-only", 0o600],
			["not-for-others", 0o640],
		];
		for (const [name, mode] of wrong) put(root, `${CORE}/${name}`, mode);
		chmodSync(join(root, CORE), 0o777);
		chmodSync(root, 0o777);
		const closed = "Contents/Resources/closed";
		mkdirSync(join(root, closed));
		chmodSync(join(root, closed), 0o744);
		const r = modes(root);
		const named = [
			root,
			CORE,
			closed,
			...wrong.map(([name]) => `${CORE}/${name}`),
		];
		expect(r.out.trimEnd().split("\n").sort()).toEqual(
			[
				...named.map((path) => `ERROR: mode or access list: ${path}`),
				"ERROR: 9 bundle mode checks failed",
			].sort(),
		);
		expect(r.status).toBe(1);
	});

	test.skipIf(!mac)(
		"names each access list, a link's too, and each attribute, also one that ends as the system's mark does",
		() => {
			const root = plainApp("lists");
			const link = "Contents/Resources/link";
			symlinkSync("commands", join(root, link));
			run("/bin/chmod", "-h", "+a", "everyone allow write", join(root, link));
			run("/bin/chmod", "+a", "everyone allow write", join(root, PLAIN));
			mark(join(root, PLAIN), "com.apple.quarantine");
			// The same line as a marked file of this name would give.
			put(root, `${PLAIN}: evil`, 0o644);
			mark(join(root, PLAIN), "evil: com.apple.provenance");
			const r = modes(root);
			const lines = r.out.trimEnd().split("\n");
			expect(lines.filter((l) => l.includes("access list")).sort()).toEqual([
				`ERROR: mode or access list: ${PLAIN}`,
				`ERROR: mode or access list: ${link}`,
			]);
			for (const name of ["com.apple.quarantine", "evil: com.apple.provenance"])
				expect(lines).toContain(`ERROR: extended attribute: ${PLAIN}: ${name}`);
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
