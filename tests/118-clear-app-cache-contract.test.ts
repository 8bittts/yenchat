import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const repoRoot = process.cwd();
const clearAppCachePath = join(
	repoRoot,
	"yen-terminal/customizations/clear-app-cache.sh",
);
describe("clear-app-cache contract", () => {
	test("backs up config.yen before the wipe and restores it by default", () => {
		const script = readFileSync(clearAppCachePath, "utf8");

		// The backup must run AFTER step 1 terminates the app: YEN flushes its
		// debounced config writes on quit, so an earlier copy loses the last edit.
		const backupIndex = script.indexOf("[1b/12] Backing up user config...");
		const killIndex = script.indexOf("[1/12] Detecting and terminating");
		const wipeIndex = script.indexOf(
			"rm -rf ~/Library/Application\\ Support/${bundle}",
		);
		expect(backupIndex).toBeGreaterThan(killIndex);
		expect(wipeIndex).toBeGreaterThan(backupIndex);

		expect(script).toContain(
			'CONFIG_BACKUP_DIR="$HOME/Library/Application Support/yen-config-backups"',
		);
		expect(script).toContain(
			'CONFIG_BACKUP_PATH="$CONFIG_BACKUP_DIR/$(date +%Y%m%d-%H%M%S)"',
		);

		// A failed backup must abort rather than proceed into a destructive wipe.
		expect(script).toContain(
			"Backup FAILED — aborting so settings are not lost",
		);

		// The restore runs after the wipe and is opt-out via --fresh.
		const restoreIndex = script.indexOf("[restore] User config...");
		expect(restoreIndex).toBeGreaterThan(wipeIndex);
		expect(script).toContain("RESTORE_CONFIG=1");
		expect(script).toContain("--fresh)");
		expect(script).toContain(
			'cp "$CONFIG_BACKUP_PATH/config.yen" "$USER_CONFIG_PATH"',
		);

		// The old advice pointed at a path nothing ever created.
		expect(script).not.toContain("cp ~/backup/config.yen");
	});

	test("backgrounds travel with the config so no restored path dangles", () => {
		const script = readFileSync(clearAppCachePath, "utf8");

		// TerminalBackgroundImageStore copies the chosen image into backgrounds/ and
		// writes that path into config.yen. Restoring one without the other yields a
		// config pointing at a file the wipe deleted.
		expect(script).toContain(
			'USER_BACKGROUNDS_DIR="$HOME/Library/Application Support/com.yenchat.yen/backgrounds"',
		);
		expect(script).toContain(
			'cp -R "$USER_BACKGROUNDS_DIR/." "$CONFIG_BACKUP_PATH/backgrounds/"',
		);
		expect(script).toContain(
			'cp -R "$CONFIG_BACKUP_PATH/backgrounds/." "$USER_BACKGROUNDS_DIR/"',
		);

		// `cp -R src dst` nests when dst exists, so both copies must move CONTENTS
		// into a pre-made directory rather than the directory itself.
		expect(script).not.toContain(
			'cp -R "$USER_BACKGROUNDS_DIR" "$CONFIG_BACKUP_PATH/backgrounds"',
		);
		expect(script).not.toContain(
			'cp -R "$CONFIG_BACKUP_PATH/backgrounds" "$USER_BACKGROUNDS_DIR"',
		);

		// A failed image backup aborts: a restored config would dangle otherwise.
		expect(script).toContain("Background image backup FAILED — aborting");

		// Images must be on disk before the config that names them.
		const bgRestore = script.indexOf('  ✓ Restored background images"');
		const configRestore = script.indexOf(
			'  ✓ Restored config.yen (settings preserved)"',
		);
		expect(bgRestore).toBeGreaterThan(-1);
		expect(configRestore).toBeGreaterThan(bgRestore);
	});

	test("prunes old backups without touching the one just written", () => {
		const script = readFileSync(clearAppCachePath, "utf8");

		expect(script).toContain("CONFIG_BACKUP_KEEP=10");
		// Reverse sort puts newest first, so tail skips exactly the newest N.
		expect(script).toContain("sort -r | tail -n +$((CONFIG_BACKUP_KEEP + 1))");

		// Pruning must run after the restore, never before it.
		const restoreIndex = script.indexOf("[restore] User config...");
		const pruneIndex = script.indexOf("# Prune old backups");
		expect(pruneIndex).toBeGreaterThan(restoreIndex);
	});
});

/**
 * Runs the script in a temporary home. PATH holds only stubs and the file
 * tools named below, so a command without a stub is not found and cannot
 * reach this Mac; the paths outside the home point into the folder too.
 */
describe("clear-app-cache removes only what is YEN's", () => {
	let dir = "";
	const at = (path: string) => join(dir, path);
	const put = (path: string, text = "x", mode = 0o644) => {
		mkdirSync(dirname(at(path)), { recursive: true });
		writeFileSync(at(path), text, { mode });
	};
	const OWN = "com.yenchat.yen";
	const LIBRARY = "home/Library";
	const REPORTS = "Library/Logs/DiagnosticReports";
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
		`${LIBRARY}/Application Support/${OWN}/scratchpad.txt`,
		`${LIBRARY}/Caches/${OWN}/feed`,
		`${LIBRARY}/Containers/${OWN}/data`,
		`${LIBRARY}/HTTPStorages/${OWN}/data`,
		`${LIBRARY}/Preferences/${OWN}.plist`,
		`${LIBRARY}/Saved Application State/${OWN}.savedState/windows`,
		`${LIBRARY}/WebKit/${OWN}/data`,
		`home/${REPORTS}/yen-1.ips`,
		`${REPORTS}/yen_1.diag`,
	];
	const settings = {
		[`${LIBRARY}/Application Support/${OWN}/config.yen`]: "theme = mine\n",
		[`${LIBRARY}/Application Support/${OWN}/backgrounds/a.png`]: "image",
	};
	let result: { status: number | null; out: string };
	let calls: string[] = [];

	beforeAll(() => {
		dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-cache-clear-")));
		const install = (path: string, edit = (text: string) => text) => {
			const text = edit(readFileSync(join(repoRoot, path), "utf8"));
			const foreign = text
				.replaceAll(dir, "sandbox")
				.replace(/^\s*#.*$/gm, "")
				.match(/(?<=[\s"'=])\/(?!dev\/null)[A-Za-z][\w.-]*\/[\w./-]+/g);
			put(`repo/${path}`, text);
			return foreign ?? [];
		};
		const foreign = install(
			"yen-terminal/customizations/clear-app-cache.sh",
			(text) =>
				text
					.replaceAll('"/Applications/', `"${dir}/Applications/`)
					.replaceAll(" /Library/Logs/", ` ${dir}/Library/Logs/`)
					.replace(/LSREGISTER="[^"]*"/, 'LSREGISTER="lsregister"'),
		);
		// A path that still names this Mac stops the test before the run.
		expect(foreign).toEqual([]);
		install("scripts/lib/yen-cli-resolve.sh");
		install("scripts/lib/host-app.sh");

		for (const tool of [
			..."/bin/cp /bin/date /bin/ls /bin/mkdir /bin/rm /bin/rmdir".split(" "),
			..."awk basename cksum dirname find grep head sort tail touch tr wc xargs"
				.split(" ")
				.map((name) => `/usr/bin/${name}`),
		]) {
			mkdirSync(at("bin"), { recursive: true });
			symlinkSync(tool, at(`bin/${basename(tool)}`));
		}
		for (const name of "defaults killall lsregister osascript pgrep pkill sleep xattr".split(
			" ",
		))
			put(
				`bin/${name}`,
				`#!/bin/bash\nprintf '%s\\n' "${name} $*" >> "${at("calls")}"\n`,
				0o755,
			);
		put("Applications/YEN.app/Contents/Info.plist");
		for (const path of [...kept, ...removed]) put(path);
		for (const [path, text] of Object.entries(settings)) put(path, text);

		const run = spawnSync(
			"/bin/bash",
			[at("repo/yen-terminal/customizations/clear-app-cache.sh")],
			{
				cwd: dir,
				encoding: "utf8",
				env: {
					HOME: at("home"),
					NODE_ENV: "test",
					PATH: at("bin"),
					SHELL: "/bin/zsh",
				},
			},
		);
		result = { status: run.status, out: `${run.stdout}${run.stderr}` };
		calls = readFileSync(at("calls"), "utf8").trim().split("\n");
	});
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	test("keeps every file of another app, of a shell and of a YEN test copy", () => {
		expect(result.status, result.out).toBe(0);
		expect(result.out).not.toContain("command not found");
		expect(kept.filter((path) => !existsSync(at(path)))).toEqual([]);
	});

	test("removes YEN's own files and brings the settings back", () => {
		expect(removed.filter((path) => existsSync(at(path)))).toEqual([]);
		for (const [path, text] of Object.entries(settings))
			expect(readFileSync(at(path), "utf8")).toBe(text);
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
			`lsregister -f ${at("Applications/YEN.app")}`,
		);
		expect(registrations.join("\n")).not.toMatch(/ -(kill|delete|r|R)\b/);
	});

	test("its header lists each step it runs", () => {
		const script = readFileSync(clearAppCachePath, "utf8");
		const listed = [...script.matchAll(/^# {3}(\d+)\. /gm)].map((m) => m[1]);
		const steps = [...result.out.matchAll(/^\[(\d+)\/(\d+)\]/gm)];
		expect(steps.map((m) => m[1])).toEqual(listed);
		expect(new Set(steps.map((m) => m[2]))).toEqual(
			new Set([String(listed.length)]),
		);
	});
});
