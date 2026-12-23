import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Glob } from "bun";
import {
	KEY_GROUPS,
	PANES,
	type PersonRun,
	GROUPS as PLAN,
	rowReasons,
	runReasons,
	SIDEBAR_OFF,
} from "../scripts/rebuild/lib/person-checks";
import {
	APP_MENU,
	Copy,
	endOwn,
	stillRuns,
	zshrc,
} from "../scripts/rebuild/lib/person-copy";
import {
	driveCopy,
	STEPS,
	writeUsage,
} from "../scripts/rebuild/lib/person-groups";
import {
	attachIn,
	chooseHost,
	HOST_STEPS,
	onSecondMac,
	sectionLooks,
} from "../scripts/rebuild/lib/person-groups-hosts";
import { OUTSIDE_STEPS } from "../scripts/rebuild/lib/person-groups-outside";
import {
	MACS,
	Peer,
	tailscaleStatus,
} from "../scripts/rebuild/lib/person-peer";
import { Notes } from "../scripts/rebuild/lib/person-run";
import { procInfo, userProcesses } from "../scripts/rebuild/lib/run-guard-proc";
import { lintScript } from "../scripts/rebuild/lib/run-guard-script";
import { readWindowFacts } from "../scripts/rebuild/lib/window-checks";

// The driver of the person checks acts on the operator's Mac
// (`_docs/16-rebuild.md` → Person checks). These cases hold its sources to the
// few ways it may act, and its words to the app's, with no app and no window.

const ROOT = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const TS = [
	"scripts/rebuild/130-person-checks.ts",
	...[
		"copy",
		"groups",
		"groups-hosts",
		"groups-outside",
		"peer",
		"run",
		"checks",
	].map((n) => `scripts/rebuild/lib/person-${n}.ts`),
];
const HELPER = read("scripts/rebuild/lib/person-ax.swift");
const code = Object.fromEntries(
	TS.map((path) => [path, read(path).replace(/^\s*(\/\/|\*|\/\*).*$/gm, "")]),
);
const all = Object.values(code).join("\n");
const scratch = mkdtempSync(join(tmpdir(), "yen-647-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("the driver acts only on the copy", () => {
	const swift = HELPER.replace(/^\s*\/\/.*$/gm, "");

	test("a key goes to the recorded pid and to nothing else", () => {
		expect(swift.match(/\.postToPid\([^)]*\)/g)).toEqual([".postToPid(pid)"]);
	});

	test("a click is the one real event, and only where the copy is on top", () => {
		expect(swift.match(/\.post\(/g)).toHaveLength(1);
		const click = swift.slice(
			swift.indexOf('case "click":'),
			swift.indexOf('case "hear":'),
		);
		const steps = [
			"AXUIElementCopyElementAtPosition(",
			"as? Int == Int(id), owner == pid else {",
			"stop(6,",
			".post(tap: .cghidEventTap)",
			"CGWarpMouseCursorPosition(was)",
		].map((text) => click.lastIndexOf(text));
		expect(steps[0]).toBeGreaterThan(0);
		expect(steps).toEqual(steps.toSorted((a, b) => a - b));
	});

	test("the one other app it touches is macOS's menu bar, to show the hidden items", () => {
		expect(swift.match(/AXUIElementCreateApplication\([^)]*\)/g)).toEqual([
			"AXUIElementCreateApplication(asker)",
			"AXUIElementCreateApplication(pid)",
			"AXUIElementCreateApplication(bar.processIdentifier)",
		]);
		const start = swift.indexOf("func showHiddenItems()");
		const show = swift.slice(start, swift.indexOf("\n}\n", start));
		expect(show).toContain('"com.apple.MenuBarAgent"');
		expect(show).toContain('== "menu-bar-overflow-indicator"');
		expect(show.match(/AXUIElementPerformAction\(/g)).toHaveLength(1);
		// "No item" is said only after the hidden ones were shown.
		const extras = swift.slice(
			swift.indexOf('case "extras", "extra":'),
			swift.indexOf('case "key":'),
		);
		expect(extras).toContain("items.isEmpty, showHiddenItems()");
	});

	test("only a notice that another app crashed is no question of macOS", () => {
		const at = (name: string) => {
			const start = HELPER.indexOf(`func ${name}(`);
			expect(start, name).toBeGreaterThan(0);
			return HELPER.slice(start, HELPER.indexOf("\n}\n", start) + 3);
		};
		const read = at("notices");
		expect(read).not.toMatch(/PerformAction|SetAttributeValue|post/);
		const more = "Click Report to see more detailed information.";
		const cases: [string[][], boolean][] = [
			[[["Superpose quit unexpectedly.", more]], true],
			[[["YENVerify quit unexpectedly.", more]], false],
			[[["YEN quit unexpectedly.", more]], false],
			[[["“Superpose” would like to use the microphone."]], false],
			[
				[
					["Superpose quit unexpectedly.", more],
					["“YENVerify” would like to access files in your Documents folder."],
				],
				false,
			],
			[[["Superpose quit unexpectedly.", more], []], false],
			[[], false],
		];
		const program = join(scratch, "notice");
		writeFileSync(
			`${program}.swift`,
			`${at("crashElsewhere")}\nprint([${cases.map(([windows]) => `crashElsewhere(${JSON.stringify(windows)})`).join(", ")}])\n`,
		);
		const built = spawnSync(
			"/usr/bin/xcrun",
			["swiftc", "-Onone", "-o", program, `${program}.swift`],
			{ encoding: "utf8" },
		);
		expect(built.stderr).toBe("");
		expect(JSON.parse(spawnSync(program, { encoding: "utf8" }).stdout)).toEqual(
			cases.map(([, elsewhere]) => elsewhere),
		);
	}, 30000);

	test("no source names the clipboard but to count its changes, nor System Events or a screen capture without a window", () => {
		const counted = swift.replace("NSPasteboard.general.changeCount", "");
		expect(counted).not.toBe(swift);
		for (const text of [counted, all]) {
			const banned =
				/NSPasteboard|pbcopy|pbpaste|System Events|cliclick|keystroke|CGDisplayCreateImage|CGWindowListCreateImage/g;
			expect(text.match(banned)).toBeNull();
		}
		const shots = all.match(/"\/usr\/sbin\/screencapture"[^)]*/g) ?? [];
		expect(shots).toHaveLength(1);
		expect(shots[0]).toContain('"-l"');
	});

	test("every command of the helper but a picture and the first look passes the guard", () => {
		const checks = [
			"does not run the copy",
			"the screen is locked",
			"a prompt of",
			"the operator is back",
			"no Accessibility permission",
			"the copy does not answer",
		].map((text) => HELPER.indexOf(text));
		for (const at of checks) expect(at).toBeGreaterThan(0);
		expect(Math.max(...checks)).toBeLessThan(
			HELPER.indexOf("switch command {"),
		);
	});

	test("only the driver starts, tells or signals the app", () => {
		const others = Object.entries(code)
			.filter(([path]) => !path.endsWith("person-copy.ts"))
			.map(([, text]) => text)
			.join("\n");
		expect(others).not.toMatch(/osascript|"\/usr\/bin\/open"/);
		// Every other process ends through the driver, which knows it again first.
		expect(others.match(/process\.kill\(/g)).toBeNull();
	});

	test("each line of AppleScript is a command of the app's dictionary", () => {
		const commands = [
			...read("yen-terminal/overlays/macos/YEN.sdef").matchAll(
				/<command name="([^"]+)"/g,
			),
		].map(([, name]) => `${name} `);
		const lines = TS.flatMap((path) => [
			...read(path).matchAll(/\.tell\(\s*[`"]([^`]*?)[`"]\s*[,)]/g),
		]).map(([, line]) => `${line} `);

		expect(commands.length).toBeGreaterThan(15);
		expect(lines.length).toBeGreaterThan(25);
		expect(
			lines.filter(
				(line) => !["get ", ...commands].some((name) => line.startsWith(name)),
			),
		).toEqual([]);
	});

	test("a line of AppleScript is refused while another copy of the same app runs", () => {
		const copy = {
			pid: 7,
			bundle: "/private/tmp/none/YENVerify.app",
			build: { process: "yenverify" },
			target: {},
			status: () => ({}),
			running: () => [7, 8],
		};
		const close = () =>
			Copy.prototype.tell.call(copy, "close window (window 1)");
		expect(close).toThrow("PATH-TELL");
	});

	test("a picture is taken only of a window that the copy has now", () => {
		const copy = {
			status: () => ({ windows: [{ id: 5 }] }),
			// A picture that nothing refused ends here, so no run of this test takes one.
			get work(): string {
				throw new Error("a picture was started");
			},
		};
		const shot = (id: number) => () =>
			Copy.prototype.shot.call(copy, id, "one");
		expect(shot(5)).toThrow("a picture was started");
		for (const id of [0, 6]) expect(shot(id)).toThrow("no window of the copy");
	});

	test("a copy that ended by itself did not quit", async () => {
		const copy = { pid: 7, target: {}, running: () => [] };
		const stopped_by = await Copy.prototype.quit.call(copy);
		const end = { stopped_by, problems: [] };
		const run = { commit: "", end } as unknown as PersonRun;
		expect(runReasons("1", run, readWindowFacts(ROOT))).toContain(
			`the copy ended by ${stopped_by}`,
		);
	});

	test("ssh and scp of the test itself never write to the operator's known hosts", () => {
		const calls = all.match(/\("\/usr\/bin\/(?:ssh|scp)", \[[^\]]*/g) ?? [];
		expect(calls.length).toBeGreaterThan(0);
		for (const call of calls) expect(call).toContain("...QUIET");
		expect(all).toMatch(/QUIET = \[[^\]]*"UpdateHostKeys=no"/);
		// The app of group 7 starts its own ssh, through the client that this names.
		expect(all).toMatch(/exec \/usr\/bin\/ssh \$\{QUIET\.join\(" "\)\} "\$@"/);
		expect(all).toMatch(/YEN_SSH_BIN: client,/);
	});

	test("the operator's ssh files are read for the comparison and never named elsewhere", () => {
		const naming = TS.filter((path) => /\.ssh\/\w+/.test(code[path] ?? ""));
		expect(naming).toEqual(["scripts/rebuild/lib/person-copy.ts"]);
		expect(all.match(/UserKnownHostsFile/g)).toHaveLength(1);
		expect(all).toContain("ListenAddress 127.0.0.1");
		expect(all).not.toMatch(/StrictHostKeyChecking/);
	});
});

test("every line of AppleScript passes the lint of the run guard", () => {
	const target = { pid: 7, bundle: "/private/tmp/w/copy/YENVerify.app" };
	const said = [...all.matchAll(/\.tell\(\s*(["`])((?:(?!\1).)*)\1/gs)].map(
		(m) =>
			(m[2] ?? "")
				.replace(/\$\{quoted\([^}]*\)\}/g, '"text"')
				.replace(/\$\{[^}]*\}/g, "1"),
	);
	expect(said.length).toBeGreaterThan(20);
	for (const statement of said) {
		const script = `tell application "${target.bundle}" to if it is running then ${statement}`;
		expect([statement, lintScript(script, target)]).toEqual([statement, []]);
	}
});

test("each label that a group looks for is a text of the app", async () => {
	const sources: string[] = [];
	const base = join(ROOT, "yen-terminal/overlays/macos/Sources");
	for await (const path of new Glob("**/*.{swift,xib}").scan(base))
		sources.push(readFileSync(join(base, path), "utf8"));
	const app = sources.join("\n");
	const wanted = [
		"Execute a command…",
		"Terminal preview",
		"Font Size",
		"Background Opacity",
		"Cursor Blink",
		"Background Image Fills",
		"Whole Window",
		"Each Pane",
		"Dismiss message",
		"Tab Sidebar",
		"Floating",
		"Docked",
		"Pane Labels",
		"Pane Style",
		"Focus pane: ",
		"Rename Pane: ",
		"Open tabs",
		"Show Token Usage",
		"Token usage today",
		"YEN Token Usage",
		"Moving Wallpaper",
		"Wallpaper per Desktop",
		"Showing",
		"Sound On",
		"Sound Off",
		"Terminal Inspector",
		"Command Palette",
		"Quick Terminal",
		"Quit YEN",
		"Settings…",
		"Split Right",
		"Reconnecting to",
		"Remote session on",
		"Trust the Host Key of",
		"Set Up Key Sign-In for",
		"Could Not List Sessions on",
		"in Tailscale",
		...PANES,
	];
	expect(wanted.filter((text) => !app.includes(text))).toEqual([]);
	expect(app).toContain("is off — enable it in Settings › ");
	expect(SIDEBAR_OFF).toEndWith("is off — enable it in Settings › General");
	// And each of them is in the driver's own text.
	const own = `${all}\n${HELPER}`;
	expect(wanted.filter((t) => t !== "Pane Style" && !own.includes(t))).toEqual(
		[],
	);
});

test("each preference that a group sets or reads is one of the app", () => {
	const names = [...all.matchAll(/\.(?:setPref|pref)\(\s*"([\w.]+)"/g)].map(
		(m) => m[1] as string,
	);
	expect(new Set(names).size).toBeGreaterThan(12);
	const base = "yen-terminal/overlays/macos/Sources";
	const keys = new Set(
		[...new Glob(`${base}/**/*.swift`).scanSync(ROOT)].flatMap((path) =>
			[...read(path).matchAll(/"com\.yenchat\.yen\.([\w.]+)"/g)].map(
				(m) => m[1],
			),
		),
	);
	expect([...new Set(names)].filter((n) => !keys.has(n))).toEqual([]);
});

test("a step finds each menu under the name that the app under test gives it", () => {
	const xib = read("yen-terminal/overlays/macos/Sources/App/MainMenu.xib");
	const copy = read("scripts/manual/18-make-verify-copy.sh").match(
		/Set :CFBundleName (\w+)/,
	)?.[1];
	// macOS titles the first menu with the name of the app, and these are 3 apps.
	const names = ["YEN", copy ?? "", "YEN[DEBUG]"];
	expect(copy).toBe("YENVerify");
	const literal = /(?:\.item\(|"item",)\s*"([^"]+)"/g;
	const used = [APP_MENU, ...[...all.matchAll(literal)].map((m) => m[1] ?? "")];
	expect(used.length).toBeGreaterThan(8);
	const finds = (path: string, title: string) =>
		path.endsWith("*") ? title.startsWith(path.slice(0, -1)) : path === title;
	const others = [
		...xib.matchAll(
			/<menu key="submenu" title="([^"]+)"(?! systemMenu="apple")/g,
		),
	].map((m) => m[1] ?? "");
	const missing = [...new Set(used)].filter(
		(path) =>
			!names.every((name) => finds(path, name)) && !others.includes(path),
	);
	expect(missing).toEqual([]);
});

describe("the front terminal window", () => {
	const pane = (x: number, y: number) => ({ frame: [x, y + 28, 1200, 772] });
	const window = (title: string, x: number, y: number, main = false) => ({
		title,
		main,
		frame: [x, y, 1200, 800],
	});
	const front = (windows: object[], panes: object[]) =>
		Copy.prototype.window.call({
			windows: () => windows,
			terminals: () => panes,
			settingsTitle: () => "General",
		});

	test("is the new one, which lies to the right of its parent", () => {
		const windows = [window("new", 90, 90, true), window("old", 60, 60)];
		const panes = [pane(60, 60), pane(90, 90)];
		expect(front(windows, panes).title).toBe("new");
		// macOS gives the main window, and the order says nothing about it.
		expect(front(windows.toReversed(), panes).title).toBe("new");
	});

	test("is the first behind Settings, which holds no pane", () => {
		const settings = { ...window("General", 0, 0, true) };
		settings.frame = [0, 0, 2000, 1200];
		const windows = [settings, window("new", 90, 90), window("old", 60, 60)];
		expect(front(windows, [pane(60, 60), pane(90, 90)]).title).toBe("new");
		expect(() => front([settings], [])).toThrow("no terminal window");
	});
});

test("each group with an app has its steps, and each step its group", () => {
	const driven = Object.entries(PLAN)
		.filter(([, g]) => g.app !== "none")
		.map(([id]) => id);
	expect(
		Object.keys({ ...STEPS, ...HOST_STEPS, ...OUTSIDE_STEPS }).sort(),
	).toEqual(driven.sort());
	for (const id of KEY_GROUPS) expect(driven).toContain(id);
	// Nothing is judged that no step writes.
	for (const { rows } of Object.values(PLAN))
		for (const fact of Object.values(rows).flat()) {
			const known =
				all.includes(`"${fact.key}"`) ||
				all.includes(`\`${fact.key.split(".")[0]}.\${`);
			expect([fact.key, known]).toEqual([fact.key, true]);
		}
});

test("a selection in the copy is not copied, although YEN copies it by default", () => {
	expect(read("scripts/rebuild/lib/person-copy.ts")).toContain(
		'"copy-on-select = false"',
	);
	expect(
		read(
			"yen-terminal/overlays/macos/Sources/Features/Settings/ManagedConfigSetting.swift",
		),
	).toContain("static let defaultCopyOnSelect = true");
});

test("the stand-in for Tailscale names Macs of a network that never exists", () => {
	for (const [, address] of Object.values(MACS))
		expect(address).toMatch(/^192\.0\.2\.\d+$/);
	const status = tailscaleStatus([MACS.loop, MACS.key]);
	expect(status.BackendState).toBe("Running");
	expect(JSON.stringify(status.Peer).match(/192\.0\.2\.\d+(?="\])/g)).toEqual([
		"192.0.2.10",
		"192.0.2.12",
	]);
});

test("the shell of the copy works in the fixture home", () => {
	const text = zshrc("/tmp/yp1-abcdef");
	expect(text).toContain("export HOME=/tmp/yp1-abcdef");
	expect(text).toContain("unset HISTFILE");
	const checked = Bun.spawnSync(["/bin/zsh", "-n"], {
		stdin: new TextEncoder().encode(text),
	});
	expect(checked.exitCode).toBe(0);
});

test("the usage of today is 1,500 tokens of 2 tools", () => {
	writeUsage(scratch, new Date("2026-12-22T10:00:00Z"));
	const claude = JSON.parse(
		readFileSync(join(scratch, ".claude/projects/-work/one.jsonl"), "utf8"),
	);
	const codex = JSON.parse(
		readFileSync(join(scratch, ".codex/sessions/rollout-one.jsonl"), "utf8"),
	);
	const { input_tokens, output_tokens } = claude.message.usage;
	const { info } = codex.payload;
	expect(
		input_tokens + output_tokens + info.last_token_usage.input_tokens,
	).toBe(1500);
	// YEN counts an event that names both the total and the last use.
	expect(info.total_token_usage).toEqual(info.last_token_usage);
	expect(claude.timestamp).toBe("2026-12-22T10:00:00.000Z");
});

test("a pid that now runs another process is left alone", () => {
	const other = Bun.spawn(["/bin/sleep", "60"]);
	try {
		const now = procInfo(other.pid);
		if (!now) throw new Error("sleep does not run");
		const recorded = [
			{ ...now, start: "1.000000" },
			{ ...now, executable: "/usr/sbin/sshd" },
		];
		for (const old of recorded) {
			expect(stillRuns(old)).toBe(false);
			expect(endOwn([old], 1000)).toEqual([]);
		}
		expect(stillRuns(now)).toBe(true);
		expect(endOwn([now], 5000)).toEqual([]);
		expect(procInfo(other.pid)).toBeNull();
	} finally {
		other.kill();
	}
});

test("a failed call to the second Mac says why without its address", () => {
	const address = "somebody@second-mac";
	const call = () =>
		onSecondMac("/bin/sh", [
			"-c",
			`echo "no route to ${address}" >&2; exit 255`,
		]);
	expect(call).toThrow("exited 255");
	expect(call).not.toThrow(address);
	expect(onSecondMac("/bin/echo", ["done"])).toBe("done");
	// Every call of group 7 goes through it.
	expect(code["scripts/rebuild/lib/person-groups-hosts.ts"]).not.toMatch(
		/mustRun\("\/usr\/bin\/(?:ssh|scp)"/,
	);
});

test("the sshd of the test takes nothing from the account's own ssh folder", async () => {
	const home = mkdtempSync(join(scratch, "peer-"));
	const peer = new Peer({ home, bundle: "" } as unknown as Copy);
	await peer.make("loop");
	// `-T` prints the settings that this sshd would run with, and starts none.
	const { stdout } = Bun.spawnSync([
		"/usr/sbin/sshd",
		"-T",
		"-f",
		join(home, "p/sshd_config"),
	]);
	const setting = (name: string) =>
		new RegExp(`^${name} (.*)$`, "im").exec(stdout.toString())?.[1];
	expect(setting("PermitUserRC")).toBe("no");
	expect(setting("PermitUserEnvironment")).toBe("no");
	expect(setting("AuthorizedKeysFile")).toBe(`${home}/p/authorized_keys`);
	// The other Mac's commands work in the fixture, not in the account's home.
	expect(setting("SetEnv")).toBe(`HOME=${home}/p`);
});

test("the other Mac's CLI sees only the sessions of the fixture, whatever home a login gives", async () => {
	const home = mkdtempSync(join(scratch, "peer-"));
	const bundle = join(home, "YENVerify.app");
	const bin = "Contents/Resources/bin/yen";
	mkdirSync(join(bundle, "Contents/Resources/bin"), { recursive: true });
	writeFileSync(join(bundle, bin), '#!/bin/bash\necho "$HOME $*"\n', {
		mode: 0o755,
	});
	const peer = new Peer({ home, bundle } as unknown as Copy);
	await peer.make("loop");
	const { stdout } = Bun.spawnSync(
		[join(home, "p/Applications/YEN.app", bin), "sessions", "list"],
		{ env: { HOME: join(home, "account") } },
	);
	expect(stdout.toString().trim()).toBe(`${home}/p sessions list`);
});

test("a link that is cut ends the sshd and what it serves, once", async () => {
	const home = mkdtempSync(join(scratch, "peer-"));
	let sshd = 0;
	const keep = (pid: number) => {
		sshd = pid;
	};
	const peer = new Peer({ home, bundle: "", keep } as unknown as Copy);
	await peer.make("loop");
	await peer.up();
	const port = readFileSync(join(home, "p/sshd_config"), "utf8").match(
		/^Port (\d+)$/m,
	)?.[1];
	const link = Bun.spawn(["/usr/bin/nc", "127.0.0.1", port ?? ""], {
		stdin: "pipe",
	});
	const { value } = await link.stdout.getReader().read();
	expect(new TextDecoder().decode(value)).toStartWith("SSH-2.0");
	const serving = userProcesses().filter((p) => p.ppid === sshd);
	expect(serving.length).toBeGreaterThan(0);
	peer.down();
	expect([sshd, ...serving.map((p) => p.pid)].map(procInfo)).toEqual(
		[sshd, ...serving].map(() => null),
	);
	await link.exited;
	// The pid is free now, so a second call may not look at it.
	expect(() => peer.down()).not.toThrow();
}, 30_000);

test("the end of a group stops its sshd, which has another name by then", async () => {
	const home = mkdtempSync(join(scratch, "peer-"));
	const own: unknown[] = [];
	const copy = {
		home,
		bundle: "/private/tmp/none/YENVerify.app",
		own,
		build: { domain: "none" },
		ssh: new Map(),
		user: home,
		guard: null,
		keep: (pid: number) => Copy.prototype.keep.call(copy, pid),
	};
	const peer = new Peer(copy as unknown as Copy);
	await peer.make("loop");
	await peer.up();
	const [{ pid }] = own as [{ pid: number }];
	try {
		expect(procInfo(pid)?.executable).toEndWith("/sshd");
		// Its fixture stays: only the processes of the run are looked at here.
		Copy.prototype.end.call({ ...copy, home: "", bundle: "" });
		expect(procInfo(pid)).toBeNull();
	} finally {
		if (procInfo(pid)) process.kill(pid, "SIGTERM");
	}
}, 30_000);

test("a check that breaks at the end of a group still removes its folders", () => {
	const home = mkdtempSync(join(scratch, "end-"));
	const copies = mkdtempSync(join(scratch, "copy-"));
	const copy = {
		home,
		bundle: join(copies, "YENVerify.app"),
		own: [],
		build: { domain: "none" },
		ssh: new Map(),
		user: home,
		// Not a session, so the guard's look after the run throws.
		guard: { token: "none" },
	};
	expect(() => Copy.prototype.end.call(copy)).toThrow();
	expect([existsSync(home), existsSync(copies)]).toEqual([false, false]);
}, 180_000);

/** 2 displays by the names that the app stores; no real display has them. */
const MAIN = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";

/** The keys that a saved record must hold, from the store of the app. */
const REQUIRED = (() => {
	const store = read(
		"yen-terminal/overlays/macos/Sources/Features/MovingWallpaper/WallpaperPersistenceStore.swift",
	);
	const start = store.indexOf("init?(plistObject");
	const guard = store.slice(start, store.indexOf("else {", start));
	return [...guard.matchAll(/plistObject\["(\w+)"\]/g)].map((m) => m[1] ?? "");
})();

/**
 * The copy as the wallpaper steps see it, with 2 displays and the rules of the
 * app: a record that lacks a required key is not read, and Remove clears the
 * desktop in use of the display that shows Settings.
 */
class WallpaperCopy {
	readonly home = join(scratch, "wallpaper");
	pid = 0;
	private readonly here = 41;
	private readonly prefs = new Map<string, string>();
	private records: { display: string; space: number }[] = [];
	private atEnd = false;

	constructor() {
		mkdirSync(join(this.home, "work"), { recursive: true });
	}
	private get enabled(): boolean {
		return this.prefs.get("movingWallpaper.enabled") === "true";
	}
	setPref(name: string, ...value: string[]): void {
		this.prefs.set(name, value.at(-1) ?? "");
	}
	pref(name: string): string {
		if (name !== "movingWallpaper.desktopFiles") return "nothing";
		// As `defaults read` prints records, the bookmark of one with its braces.
		const dicts = this.records.map(
			({ display, space }) => `        {
        bookmark = {length = 716, bytes = 0x626f6f6b cc020000 00000410 ... 00000000 };
        displayUUID = "${display}";
        path = "${this.home}/work/clip.mov";
        spaceID = ${space};
        spaceIndex = 0;
    }`,
		);
		return `(\n${dicts.join(",\n")}\n)`;
	}
	async launch(): Promise<void> {
		this.pid = 7;
		const stored = this.prefs.get("movingWallpaper.desktopFiles");
		if (!stored) return;
		const plist = Bun.spawnSync(
			["/usr/bin/plutil", "-convert", "json", "-o", "-", "-"],
			{ stdin: new TextEncoder().encode(`<plist>${stored}</plist>`) },
		);
		if (plist.exitCode !== 0) throw new Error("the records are no plist");
		const read = JSON.parse(plist.stdout.toString()) as Record<
			string,
			unknown
		>[];
		this.records = read
			.filter((r) => REQUIRED.every((key) => key in r))
			.map((r) => ({
				display: String(r.displayUUID),
				space: Number(r.spaceID),
			}));
	}
	async close(): Promise<void> {
		this.pid = 0;
	}
	status() {
		const plays = this.records.some(
			(r) => r.display === MAIN && [0, this.here].includes(r.space),
		);
		const clip = { id: 1, on: true, layer: -99, frame: [0, 0, 1440, 900] };
		return {
			display: MAIN,
			desktop_level: -100,
			windows: this.enabled && plays ? [clip] : [],
		};
	}
	config(): string {
		return "";
	}
	async settings(): Promise<string> {
		this.atEnd = false;
		return "";
	}
	async find(): Promise<string> {
		return "";
	}
	async scroll(place: number): Promise<void> {
		this.atEnd = place === 1;
	}
	/** The buttons sit in a lazy grid at the end of the pane, and the clip starts muted. */
	tree(role: string, text: string) {
		const shown = role !== "AXButton" || (this.atEnd && text === "=Sound On");
		return shown ? [{ value: text }] : [];
	}
	shot(_id: number, name: string): string {
		return name;
	}
	image(): { pixels: number } {
		return { pixels: 9 };
	}
	async turn(name: string, to: string): Promise<void> {
		if (name === "Moving Wallpaper")
			this.prefs.set("movingWallpaper.enabled", String(to === "on"));
		// The desktop in use of each display, in no order of the displays.
		else
			this.records = [
				{ display: OTHER, space: 71 },
				{ display: MAIN, space: this.here },
			];
	}
	async press(_role: string, text: string): Promise<void> {
		if (text !== "=Remove") throw new Error(`no button ${text}`);
		this.records = this.records.filter(
			(r) => r.display !== MAIN || r.space !== this.here,
		);
	}
}

test("the wallpaper steps store what the app reads, for the main display, and write no display down", async () => {
	expect(REQUIRED.sort()).toEqual(["displayUUID", "path", "spaceID"]);
	const notes = new Notes();
	driveCopy(new WallpaperCopy() as unknown as Copy);
	await STEPS["4"]?.(notes);
	const run = { values: notes.values, faults: notes.faults } as PersonRun;
	const row = "EWS-wallpaper";
	expect(rowReasons(row, PLAN["4"]?.rows[row] ?? [], run)).toEqual([]);
	expect(JSON.stringify(notes)).not.toMatch(/0{8}-0000-4000/);
}, 30_000);

test("a preference that could not be written is named without its value", () => {
	const copy = Object.assign(Object.create(Copy.prototype), {
		build: { domain: join(scratch, "prefs") },
	}) as Copy;
	const write = () =>
		copy.setPref("movingWallpaper.desktopFiles", `<array><dict>${MAIN}`);
	expect(write).toThrow("movingWallpaper.desktopFiles");
	expect(write).not.toThrow(MAIN);
});

/** The rows of a group that its values leave open. */
const open = (group: string, notes: Notes) =>
	Object.entries(PLAN[group]?.rows ?? {}).flatMap(([row, facts]) =>
		rowReasons(row, facts, notes as unknown as PersonRun).map(
			(why) => `${row}: ${why}`,
		),
	);

/**
 * YEN with a tab sidebar, in virtual time. Every 30 s an expanded Hosts section
 * looks for Macs while its sidebar is on screen; `follows` false is an app whose
 * hidden floating panel goes on, and `keeps` false one whose docked sidebar is a
 * new one after its window was minimized.
 */
class SidebarCopy {
	readonly looks: number[] = [];
	now = 0;
	private due = 0;
	private expanded = false;
	private shown = false;
	private tab = 1;
	private tabs = 1;
	private minimized = false;
	private hidden = false;
	private second: "none" | "open" | "full" = "none";
	private pane = "";

	constructor(
		private readonly floating: boolean,
		private readonly follows = true,
		private readonly keeps = true,
	) {}

	/** Whether the section with the open row is on screen. */
	private get onScreen(): boolean {
		if (this.floating) {
			if (!this.shown || this.hidden) return false;
			const away = this.minimized || this.pane || this.second === "full";
			return !this.follows || !away;
		}
		return this.tab === 1 && !this.minimized && this.second !== "full";
	}
	private change(act: () => void): void {
		const before = this.expanded && this.onScreen;
		act();
		if (before || !(this.expanded && this.onScreen)) return;
		if (this.now - (this.looks.at(-1) ?? -30_000) >= 30_000) this.look();
		this.due = this.now + 30_000;
	}
	private look(): void {
		this.looks.push(this.now);
	}
	readonly wait = async (ms: number): Promise<void> => {
		for (const end = this.now + ms; this.now < end; ) {
			this.now += 100;
			if (!(this.expanded && this.onScreen) || this.now < this.due) continue;
			this.look();
			this.due = this.now + 30_000;
		}
	};
	runs(): number[] {
		return [...this.looks];
	}
	key(code: number, ...modifiers: string[]): void {
		if (code !== 11 || modifiers.join() !== "command,shift")
			throw new Error("not the sidebar's keys");
		if (this.floating)
			this.change(() => {
				this.shown = !this.shown;
			});
	}
	focused(): string {
		return this.second === "none" ? "first" : "second";
	}
	async front(): Promise<void> {
		this.change(() => {
			this.hidden = false;
		});
	}
	async ready(): Promise<void> {
		await this.wait(200);
	}
	status() {
		return { front: !this.hidden };
	}
	window() {
		return { title: this.second === "none" ? "first" : "second" };
	}
	windows() {
		return [
			{ title: "second", main: !this.pane, full: this.second === "full" },
			{ title: this.pane, main: this.pane !== "", full: false },
		];
	}
	/** Settings opens as the key window, so the floating panel goes. */
	async settings(pane = "Appearance"): Promise<void> {
		this.change(() => {
			this.pane = pane;
		});
	}
	settingsTitle(): string {
		return this.pane;
	}
	tree(role: string, text: string) {
		if (role !== "AXButton" || text !== "=Hosts") throw new Error(text);
		if (this.floating && !this.shown) return [];
		const own = this.floating || this.tab === 1;
		return [{ value: own && this.expanded ? "Expanded" : "Collapsed" }];
	}
	async find(role: string, text: string): Promise<void> {
		if (this.tree(role, text).length === 0) throw new Error(`no ${text}`);
	}
	async press(role: string, text: string): Promise<void> {
		await this.find(role, text);
		this.change(() => {
			this.expanded = !this.expanded;
		});
	}
	private minimize(on: boolean): void {
		this.minimized = on;
		if (!this.keeps && !this.floating) this.expanded = false;
	}
	ax(command: string, ...args: string[]): void {
		const on = args.at(-1) === "on";
		this.change(() => {
			if (command === "minimize") this.minimize(on);
			else if (command === "hide") this.hidden = on;
			else if (command === "full") this.second = on ? "full" : "open";
			else if (command === "close" && this.pane && args[0] === this.pane)
				this.pane = "";
			else throw new Error(command);
		});
	}
	tell(statement: string): void {
		this.change(() => {
			if (statement === "new tab in window 1") {
				this.tabs += 1;
				this.tab = this.tabs;
			} else if (statement === "select tab (tab 1 of window 1)") this.tab = 1;
			else if (statement === "new window") this.second = "open";
			else if (statement === 'close terminal id "second"') this.second = "none";
			// Which window is in front once full screen has ended is macOS's choice; here it is the first one.
			else if (statement === "close window (window 1)") this.expanded = false;
			else throw new Error(statement);
		});
	}
}

/** The buttons of a window with the palette open: each entry is what one more look finds. */
class PaletteCopy {
	pressed = "";
	private looks = 0;
	/** `gone` presses meet a row that was drawn again; `closes` is a palette that closes under the press. */
	constructor(
		private readonly shown: { label: string; help?: string }[][],
		private gone = 0,
		private readonly closes = false,
	) {}
	tree(role: string, text: string) {
		if (role === "AXTextField")
			return this.pressed ? [] : [{ title: "", label: text, help: "" }];
		const now = this.shown[Math.min(this.looks, this.shown.length - 1)] ?? [];
		this.looks += 1;
		return now
			.map(({ label, help = "" }) => ({ title: "", label, help }))
			.filter(({ label, help }) =>
				text.startsWith("=")
					? label === text.slice(1)
					: `${label}\n${help}`.includes(text),
			);
	}
	async palette(_query: string, row: string): Promise<void> {
		if (this.tree("AXButton", row).length === 0) throw new Error(`no ${row}`);
	}
	tries(command: string, role: string, text: string): boolean {
		const [found] = this.tree(role, text);
		if (command !== "press" || !found || this.gone-- > 0) return false;
		this.pressed = found.label;
		return !this.closes;
	}
}

test("Settings opens once, and a second look keeps it open", async () => {
	// The menu item closes an open window, as the app's shortcut does.
	expect(
		read("yen-terminal/overlays/macos/Sources/App/AppDelegate+Settings.swift"),
	).toContain("toggleVisibility()");
	let title = "";
	const copy = {
		ax: () => undefined,
		item: () => {
			title = title ? "" : "Shortcuts";
		},
		press: async (_role: string, pane: string) => {
			title = pane.slice(1);
		},
		settingsTitle: Copy.prototype.settingsTitle,
		status: () => ({ visible: [0, 0, 1800, 1130] }),
		windows: () => (title ? [{ title }] : []),
	};
	const settings = (pane: string) =>
		Copy.prototype.settings.call(copy as unknown as Copy, pane);
	await settings("Shortcuts");
	expect(title).toBe("Shortcuts");
	await settings("Appearance");
	expect(title).toBe("Appearance");
});

describe("the choice of a Hosts row in the palette", () => {
	const loading = {
		label: "Hosts: Loop Mac, Loading sessions",
		help: "Listing the sessions on Loop Mac",
	};
	const session = { label: "Hosts: ~/work on Loop Mac, attached" };
	const sidebar = { label: "Remote session on Loop Mac" };
	const choose = (copy: PaletteCopy) =>
		chooseHost(copy as unknown as Copy, "on Loop Mac", 1000);

	test("waits for the session while its Mac is still listed", async () => {
		const copy = new PaletteCopy([[loading], [loading], [loading], [session]]);
		await choose(copy);
		expect(copy.pressed).toBe(session.label);
	});

	test("presses again when the row was drawn again, and takes a closed palette for a press", async () => {
		const runs = [21, 22, 23].map((s) => [
			{
				label: `Hosts: ~/work on Loop Mac, Detached · started ${s} seconds ago`,
			},
		]);
		const again = new PaletteCopy(runs, 1);
		await choose(again);
		expect(again.pressed).toContain("~/work on Loop Mac");

		const closed = new PaletteCopy(runs, 0, true);
		await choose(closed);
		expect(closed.pressed).toContain("~/work on Loop Mac");

		await expect(choose(new PaletteCopy(runs, 9))).rejects.toThrow(
			'did not take the row "on Loop Mac"',
		);
	}, 15_000);

	test("never presses the sidebar's row of the same session", async () => {
		const both = new PaletteCopy([[sidebar, session]]);
		await choose(both);
		expect(both.pressed).toBe(session.label);

		const without = new PaletteCopy([[sidebar, loading]]);
		await expect(choose(without)).rejects.toThrow('no Hosts row "on Loop Mac"');
		expect(without.pressed).toBe("");
	});
});

describe("the Hosts section of each sidebar", () => {
	const looks = async (
		floating: boolean,
		follows = true,
		app = new SidebarCopy(floating, follows),
	) => {
		const notes = new Notes();
		const kind = floating ? "floating" : "section";
		await notes.row("ESS-hosts-sidebar-section", () =>
			sectionLooks(notes, app as unknown as Copy, app, kind, app.wait),
		);
		return notes;
	};

	test("looks only while it is open and on screen", async () => {
		const docked = await looks(false);
		expect(open("5e", docked)).toEqual([]);
		const floating = await looks(true);
		expect(open("5f", floating)).toEqual([]);
		// The data is old by then, so the section looks at once when it is back.
		for (const way of ["background", "minimized", "settings", "space"])
			expect(floating.values[`floating.${way}`]).toBe(
				"0 runs in 35 s, then 1 run",
			);
		for (const way of ["background", "minimized", "space"])
			expect(docked.values[`section.${way}`]).toBe(
				"0 runs in 35 s, then 1 run",
			);
		// The one panel goes with the front tab, so it goes on there.
		expect(floating.values["floating.tab"]).toBe("1 section, 1 run in 35 s");
	});

	test("leaves the row open when a floating panel that is out of sight goes on", async () => {
		const why = open("5f", await looks(true, false));
		expect(why.map((w) => w.match(/floating\.\w+/)?.[0])).toEqual([
			"floating.minimized",
			"floating.settings",
			"floating.space",
		]);
	});

	test("leaves the row open when a docked sidebar forgets its open section", async () => {
		const app = new SidebarCopy(false, true, false);
		const why = open("5e", await looks(false, true, app));
		expect(why.map((w) => w.match(/section\.\w+/)?.[0])).toEqual([
			"section.minimized",
			"section.space",
		]);
	});

	test("is proved by 2 groups, each planned long enough for its looks", async () => {
		for (const [id, floating, follows] of [
			["5e", false, true],
			["5f", true, true],
			["5f", true, false],
		] as const) {
			const app = new SidebarCopy(floating, follows);
			await looks(floating, follows, app);
			const planned = PLAN[id]?.seconds ?? 0;
			// The launch, the windows and the helper's own time come on top.
			expect(app.now / 1000).toBeLessThanOrEqual(planned - 10);
		}
	});
});

describe("the attach command of a remote pane", () => {
	const id = "2E12873B-8390-4C62-ABE2-EE8A6BDF2F86";
	const bin = "/tmp/copy/YENVerify.app/Contents/Resources";
	const shell = `/bin/sh -c "$@"; s=$?; exec /bin/sh sh ${bin}/bin/yen sessions attach --host 192.0.2.10 ${id}`;
	const table = (last: string, parent = 22) =>
		` 9 1 /tmp/copy/YENVerify.app/Contents/MacOS/yenverify\n 22 9 ${shell}\n 23 ${parent} /bin/bash ${last} attach --host 192.0.2.10 ${id}\n`;

	test("is read before and after `yen` becomes its command", () => {
		for (const last of [
			`${bin}/bin/yen sessions`,
			`${bin}/commands/core/sessions`,
		])
			expect(attachIn(table(last), 9)).toBe(
				`yen sessions attach --host 192.0.2.10 ${id}`,
			);
	});

	test("is no command of another app, and not the shell that starts it", () => {
		expect(attachIn(table(`${bin}/commands/core/sessions`, 1), 9)).toBe("none");
	});
});

/** A pane whose cursor is red: a block, or a lock while it waits for a password that the engine sees. */
class PromptCopy {
	readonly home = mkdtempSync(join(scratch, "prompt-"));
	readonly configs: string[][] = [];
	pid = 0;
	private session = false;
	private waits: "" | "plain" | "secret" = "";
	private readonly shots = new Map<string, string>();
	private readonly pane = "PANE";

	/** `marks` false is an engine that draws no lock. */
	constructor(private readonly marks = true) {}

	private get record(): string {
		return join(this.home, ".local/state/yen/zmx", `${this.pane}.tty`);
	}
	private get seen(): boolean {
		return (
			this.waits === "secret" && (!this.session || existsSync(this.record))
		);
	}
	config(...lines: string[]): void {
		this.configs.push(lines);
	}
	setPref(name: string, ...value: string[]): void {
		if (name === "persistentSessions") this.session = value.at(-1) === "true";
	}
	async launch(): Promise<void> {
		this.pid = 7;
		this.waits = "";
		if (!this.session) return;
		mkdirSync(join(this.home, ".local/state/yen/zmx"), { recursive: true });
		writeFileSync(this.record, "/dev/ttys001");
	}
	async close(): Promise<void> {
		this.pid = 0;
	}
	async front(): Promise<void> {
		if (!this.pid) throw new Error("the copy does not run");
	}
	focused(): string {
		return this.pane;
	}
	shell() {
		return { session: this.session ? this.pane : "none" };
	}
	type(_id: string, line: string): void {
		if (this.waits) throw new Error("the pane still waits for a line");
		this.waits = line.endsWith("read -rs secret") ? "secret" : "plain";
	}
	tell(statement: string): void {
		if (statement.startsWith('send key "enter"')) this.waits = "";
	}
	status() {
		return { secure_input: this.seen, visible: [0, 0, 1440, 900], windows: [] };
	}
	window() {
		return { title: "first", frame: [0, 0, 400, 300] };
	}
	windowId(): number {
		return 1;
	}
	terminals() {
		return [{ frame: [0, 28, 400, 272] }];
	}
	shot(_id: number, name: string): string {
		this.shots.set(name, this.seen && this.marks ? "lock" : "block");
		return name;
	}
	/** As the helper reads a picture of 800 x 600 whose cell of 16 x 34 starts at 8, 64. */
	image(_look: string, png: string, ...part: string[]) {
		const [x = 0, y = 0, w = 0, h = 0] = part.map(Number);
		const lock = this.shots.get(png) === "lock";
		const inked = (px: number, py: number) =>
			px >= 8 &&
			px < 24 &&
			py >= 64 &&
			py < 98 &&
			(!lock || (py >= 80 ? px < 21 : py >= 72 && (px < 11 || px >= 18)));
		const at: [number, number][] = [];
		for (let py = Math.trunc(y * 600); py < Math.trunc((y + h) * 600); py += 1)
			for (let px = Math.trunc(x * 800); px < Math.trunc((x + w) * 800); px++)
				if (inked(px, py)) at.push([px, py]);
		const xs = at.map(([px]) => px);
		const ys = at.map(([, py]) => py);
		const from = (all: number[]) => (all.length > 0 ? Math.min(...all) : 0);
		const size = (all: number[]) =>
			all.length > 0 ? Math.max(...all) - Math.min(...all) + 1 : 0;
		return {
			warm: at.length,
			warm_box: [from(xs), from(ys), size(xs), size(ys)],
			width: 800,
			height: 600,
		};
	}
}

describe("the password mark", () => {
	const prompts = async (app: PromptCopy) => {
		driveCopy(app as unknown as Copy);
		const notes = new Notes();
		await STEPS["3c"]?.(notes);
		return open("3c", notes).filter((why) => why.startsWith("ESS-password"));
	};

	test("is seen in both panes, and not in the session without its tty file", async () => {
		const app = new PromptCopy();
		expect(await prompts(app)).toEqual([]);
		// The red block is for this row alone.
		expect(app.configs[0]?.join()).toContain("cursor-color");
		expect(app.configs.at(-1)).toEqual([]);
	}, 60_000);

	test("leaves the row open when the engine turns on secure input but shows nothing", async () => {
		const why = await prompts(new PromptCopy(false));
		expect(why).toHaveLength(2);
		expect(why.join()).toContain("password.ephemeral_mark");
		expect(why.join()).toContain("password.session_mark");
	}, 60_000);
});
