import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Glob } from "bun";
import {
	KEY_GROUPS,
	PANES,
	GROUPS as PLAN,
	SIDEBAR_OFF,
} from "../scripts/rebuild/lib/person-checks";
import { zshrc } from "../scripts/rebuild/lib/person-copy";
import { STEPS, writeUsage } from "../scripts/rebuild/lib/person-groups";
import { HOST_STEPS } from "../scripts/rebuild/lib/person-groups-hosts";
import { MACS, tailscaleStatus } from "../scripts/rebuild/lib/person-peer";
import { lintScript } from "../scripts/rebuild/lib/run-guard-script";

// The driver of the person checks acts on the operator's Mac
// (`_docs/16-rebuild.md` → Person checks). These cases hold its sources to the
// few ways it may act, and its words to the app's, with no app and no window.

const ROOT = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const TS = [
	"scripts/rebuild/130-person-checks.ts",
	...["copy", "groups", "groups-hosts", "peer", "run", "checks"].map(
		(n) => `scripts/rebuild/lib/person-${n}.ts`,
	),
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

	test("an event goes to the recorded pid and to nothing else", () => {
		expect(swift.match(/\.post\w*\(/g)).toEqual([".postToPid("]);
		expect(swift).toContain("event.postToPid(pid)");
	});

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
		// The stand-in ends only its own sshd.
		expect(others.match(/process\.kill\(/g)).toHaveLength(1);
		expect(code["scripts/rebuild/lib/person-peer.ts"]).toContain(
			"for (const pid of [sshd, ...links, ...own])",
		);
	});

	test("the operator's ssh files are read for the comparison and never named elsewhere", () => {
		for (const [path, text] of Object.entries(code)) {
			const named = text.match(/\.ssh\/\w+/g) ?? [];
			expect([path, named.length]).toEqual([
				path,
				path.endsWith("person-copy.ts") ? 2 : 0,
			]);
		}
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
	expect([...new Set(names)].filter((n) => !keys.has(n))).toEqual([
		"hasCompletedSetup",
	]);
});

test("each group with an app has its steps, and each step its group", () => {
	const driven = Object.entries(PLAN)
		.filter(([, g]) => g.app !== "none")
		.map(([id]) => id);
	expect(Object.keys({ ...STEPS, ...HOST_STEPS }).sort()).toEqual(
		driven.sort(),
	);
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
		input_tokens + output_tokens + info.total_token_usage.input_tokens,
	).toBe(1500);
	expect(claude.timestamp).toBe("2026-12-22T10:00:00.000Z");
});
