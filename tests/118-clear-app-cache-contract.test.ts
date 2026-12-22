// `clear-app-cache.sh` removes only what is YEN's, and brings back every file
// that the user wrote. Each case runs the script in a temporary home. PATH
// holds only stubs and the file tools named below, so a command without a stub
// is not found and cannot reach this Mac; the paths outside the home point into
// the folder too.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const repoRoot = join(import.meta.dir, "..");
const SCRIPT = "yen-terminal/customizations/clear-app-cache.sh";
const OWN = "com.yenchat.yen";
const LIBRARY = "home/Library";
const DATA = `${LIBRARY}/Application Support/${OWN}`;
const BACKUPS = `${LIBRARY}/Application Support/yen-config-backups`;
const REPORTS = "Library/Logs/DiagnosticReports";
const TOOLS = [
	..."/bin/cp /bin/date /bin/ls /bin/mkdir /bin/rm /bin/rmdir".split(" "),
	..."awk basename cksum dirname find grep head sort tail touch tr wc xargs"
		.split(" ")
		.map((name) => `/usr/bin/${name}`),
];
const STUBS =
	"defaults killall lsregister osascript pgrep pkill sleep xattr".split(" ");

const roots: string[] = [];
afterAll(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** `quit` is the shell text of what YEN does when it is asked to quit. */
function home(files: Record<string, string>, quit = "") {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-cache-clear-")));
	roots.push(dir);
	const at = (path: string) => join(dir, path);
	const put = (path: string, text = "x", mode = 0o644) => {
		mkdirSync(dirname(at(path)), { recursive: true });
		writeFileSync(at(path), text, { mode });
	};
	const install = (path: string, edit = (text: string) => text) => {
		const text = edit(readFileSync(join(repoRoot, path), "utf8"));
		put(`repo/${path}`, text);
		return text
			.replaceAll(dir, "sandbox")
			.replace(/^\s*#.*$/gm, "")
			.match(/(?<=[\s"'=])\/(?!dev\/null)[A-Za-z][\w.-]*\/[\w./-]+/g);
	};
	const foreign = install(SCRIPT, (text) =>
		text
			.replaceAll('"/Applications/', `"${dir}/Applications/`)
			.replaceAll(" /Library/Logs/", ` ${dir}/Library/Logs/`)
			.replace(/LSREGISTER="[^"]*"/, 'LSREGISTER="lsregister"'),
	);
	// A path that still names this Mac stops the test before the run.
	expect(foreign).toBeNull();
	install("scripts/lib/yen-cli-resolve.sh");
	install("scripts/lib/host-app.sh");

	mkdirSync(at("bin"));
	for (const tool of TOOLS) symlinkSync(tool, at(`bin/${basename(tool)}`));
	for (const name of STUBS)
		put(
			`bin/${name}`,
			`#!/bin/bash\nprintf '%s\\n' "${name} $*" >> "${at("calls")}"\n${name === "osascript" ? quit : ""}\n`,
			0o755,
		);
	put("Applications/YEN.app/Contents/Info.plist");
	for (const [path, text] of Object.entries(files)) put(path, text);

	const clear = (...args: string[]) => {
		const run = spawnSync("/bin/bash", [at(`repo/${SCRIPT}`), ...args], {
			cwd: dir,
			encoding: "utf8",
			env: {
				HOME: at("home"),
				NODE_ENV: "test",
				PATH: at("bin"),
				SHELL: "/bin/zsh",
			},
		});
		return { status: run.status, out: `${run.stdout}${run.stderr}` };
	};
	const read = (folder: string, names: string[]) =>
		Object.fromEntries(
			names.map((name) => {
				const path = at(`${folder}/${name}`);
				return [name, existsSync(path) ? readFileSync(path, "utf8") : null];
			}),
		);
	return { at, clear, read };
}

/** What a user can write into YEN's own folder. */
const WRITTEN: Record<string, string> = {
	"config.yen":
		"theme = mine\nconfig-file = more.conf\nbackground-image = backgrounds/a.png\n",
	config: "font-size = 14\n",
	"more.conf": "custom-shader = shaders/mine.glsl\n",
	"shaders/mine.glsl": "void mainImage() {}\n",
	"backgrounds/a.png": "image",
	"scratchpad.txt": "my notes\n",
	"scratchpad-changed.txt": "the notes of another copy\n",
	"scratchpad-unreadable-2.txt": "bytes\n",
};
const NAMES = Object.keys(WRITTEN);
const inData = (files: Record<string, string>) =>
	Object.fromEntries(
		Object.entries(files).map(([name, text]) => [`${DATA}/${name}`, text]),
	);

describe("clear-app-cache keeps what the user wrote", () => {
	test("brings every such file back, and a link as a link", () => {
		const yen = home(inData(WRITTEN));
		writeFileSync(yen.at("home/dotfile"), "mine\n");
		symlinkSync(yen.at("home/dotfile"), yen.at(`${DATA}/linked.conf`));
		const r = yen.clear();
		expect(r.status, r.out).toBe(0);
		expect(yen.read(DATA, NAMES)).toEqual(WRITTEN);
		expect(readlinkSync(yen.at(`${DATA}/linked.conf`))).toBe(
			yen.at("home/dotfile"),
		);
		// A second run copies into folders that exist, and must not nest them.
		expect(yen.clear().status).toBe(0);
		expect(yen.read(DATA, NAMES)).toEqual(WRITTEN);
		expect(existsSync(yen.at(`${DATA}/backgrounds/backgrounds`))).toBe(false);
	});

	test("brings the Scratchpad back without a config file", () => {
		const yen = home(inData({ "scratchpad.txt": "my notes\n" }));
		const r = yen.clear();
		expect(r.status, r.out).toBe(0);
		expect(yen.read(DATA, ["scratchpad.txt", "config.yen"])).toEqual({
			"scratchpad.txt": "my notes\n",
			"config.yen": null,
		});
	});

	test("brings nothing back with --fresh, and keeps the copy", () => {
		const yen = home(inData(WRITTEN));
		const r = yen.clear("--fresh");
		expect(r.status, r.out).toBe(0);
		expect(existsSync(yen.at(DATA))).toBe(false);
		const [backup, ...others] = readdirSync(yen.at(BACKUPS));
		expect(others).toEqual([]);
		expect(yen.read(`${BACKUPS}/${backup}`, NAMES)).toEqual(WRITTEN);
		expect(r.out).toContain(yen.at(`${BACKUPS}/${backup}`));
	});

	test("copies after YEN quits, because it writes its last edits then", () => {
		const yen = home(
			inData(WRITTEN),
			`echo "font-size = 20" >> "$HOME/Library/Application Support/${OWN}/config.yen"`,
		);
		expect(yen.clear().status).toBe(0);
		expect(yen.read(DATA, ["config.yen"])).toEqual({
			"config.yen": `${WRITTEN["config.yen"]}font-size = 20\n`,
		});
	});

	test("removes nothing when it cannot make the copy", () => {
		const cache = `${LIBRARY}/Caches/${OWN}/feed`;
		const yen = home({
			...inData(WRITTEN),
			[cache]: "x",
			[BACKUPS]: "a file where the folder goes",
		});
		const r = yen.clear();
		expect(r.status).toBe(1);
		expect(r.out).toContain("Backup FAILED");
		expect(yen.read(DATA, NAMES)).toEqual(WRITTEN);
		expect(existsSync(yen.at(cache))).toBe(true);
	});

	test("keeps the newest 10 copies, its own among them", () => {
		const old = Array.from({ length: 11 }, (_, n) => `202001${n + 10}-000000`);
		const yen = home({
			...inData(WRITTEN),
			...Object.fromEntries(
				old.map((name) => [`${BACKUPS}/${name}/config.yen`, "old\n"]),
			),
		});
		expect(yen.clear().status).toBe(0);
		const left = readdirSync(yen.at(BACKUPS)).sort();
		expect(left.slice(0, 9)).toEqual(old.slice(2));
		expect(left.length).toBe(10);
		expect(yen.read(`${BACKUPS}/${left[9]}`, NAMES)).toEqual(WRITTEN);
	});
});

describe("clear-app-cache removes only what is YEN's", () => {
	const kept = [
		`${LIBRARY}/Application Support/Ghostty/state`,
		`${LIBRARY}/Application Support/YEN Release Symbols/1.dSYM`,
		`${LIBRARY}/Application Support/com.mitchellh.ghostty/config`,
		`${LIBRARY}/Application Support/com.yenchat.yenverify/appcast.xml`,
		`${LIBRARY}/Caches/Ghostty/cache`,
		`${LIBRARY}/Caches/com.apple.iconservices.store/icons`,
		`${LIBRARY}/Caches/com.mitchellh.ghostty/cache`,
		`${LIBRARY}/Caches/com.yenchat.yenverify/appcast.xml`,
		`${LIBRARY}/Caches/org.sparkle-project.Sparkle/other-appcast.xml`,
		`${LIBRARY}/Preferences/com.mitchellh.ghostty.plist`,
		`${LIBRARY}/WebKit/com.mitchellh.ghostty/data`,
		`home/${REPORTS}/Ghostty-1.ips`,
		`home/${REPORTS}/yenta-1.ips`,
		"home/.local/state/yen/token-usage.json",
		"home/.zcompdump",
		"home/.zshcache",
		`${REPORTS}/Ghostty_1.diag`,
	];
	const removed = [
		`${DATA}/MovingWallpaper/Photos/a.mov`,
		`${DATA}/sound-packs/pack/a.wav`,
		`${DATA}/sound-packs-install.lock`,
		`${DATA}/sounds/a.wav`,
		`${DATA}/update-seen-version`,
		`${LIBRARY}/Caches/${OWN}/feed`,
		`${LIBRARY}/Containers/${OWN}/data`,
		`${LIBRARY}/HTTPStorages/${OWN}/data`,
		`${LIBRARY}/Preferences/${OWN}.plist`,
		`${LIBRARY}/Saved Application State/${OWN}.savedState/windows`,
		`${LIBRARY}/WebKit/${OWN}/data`,
		`home/${REPORTS}/yen-1.ips`,
		`${REPORTS}/yen_1.diag`,
	];
	let yen: ReturnType<typeof home>;
	let result: { status: number | null; out: string };
	let calls: string[] = [];

	beforeAll(() => {
		yen = home({
			...inData(WRITTEN),
			...Object.fromEntries([...kept, ...removed].map((path) => [path, "x"])),
		});
		result = yen.clear();
		calls = readFileSync(yen.at("calls"), "utf8").trim().split("\n");
	});

	test("keeps every file of another app, of a shell and of a YEN test copy", () => {
		expect(result.status, result.out).toBe(0);
		expect(result.out).not.toContain("command not found");
		expect(kept.filter((path) => !existsSync(yen.at(path)))).toEqual([]);
	});

	test("removes the files that YEN made", () => {
		expect(removed.filter((path) => existsSync(yen.at(path)))).toEqual([]);
	});

	test("stops processes by their exact name only", () => {
		const signals = calls.filter((c) => /^(pgrep|pkill|killall) /.test(c));
		expect(signals).toContain("pkill -x yen");
		expect(
			signals.filter((c) => !/^(pgrep|pkill)( -9)? -x yen$/.test(c)),
		).toEqual([]);
	});

	test("deletes one preference domain and leaves the installed app registered", () => {
		expect(calls.filter((c) => c.startsWith("defaults "))).toEqual([
			`defaults delete ${OWN}`,
		]);
		const registrations = calls.filter((c) => c.startsWith("lsregister "));
		expect(registrations.at(-1)).toBe(
			`lsregister -f ${yen.at("Applications/YEN.app")}`,
		);
		expect(registrations.join("\n")).not.toMatch(/ -(kill|delete|r|R)\b/);
	});

	test("its header lists each step it runs", () => {
		const script = readFileSync(join(repoRoot, SCRIPT), "utf8");
		const listed = [...script.matchAll(/^# {3}(\d+)\. /gm)].map((m) => m[1]);
		const steps = [...result.out.matchAll(/^\[(\d+)\/(\d+)\]/gm)];
		expect(steps.map((m) => m[1])).toEqual(listed);
		expect(new Set(steps.map((m) => m[2]))).toEqual(
			new Set([String(listed.length)]),
		);
	});
});
