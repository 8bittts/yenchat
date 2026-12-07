import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureShell } from "../scripts/rebuild/29-guest-reconcile";
import {
	type CaptureShell,
	captureIdentity,
	NAME_CAUSES,
	readShellProbes,
	type ShellProbe,
	shellBacking,
} from "../scripts/rebuild/lib/guest-backing";
import { keyValues } from "../scripts/rebuild/lib/guest-remote";
import {
	APP_PROBES,
	appHomeScript,
	appWatchScript,
	RUN_DIR,
} from "../scripts/rebuild/lib/guest-run";
import {
	SHELL_CONSTANTS,
	SHELL_PATHS,
	shellFactsOf,
	shellMarkersScript,
	shellRcFragment,
} from "../scripts/rebuild/lib/guest-shell";
import {
	errorClassScript,
	frontAppScript,
	grantProbeScript,
	uiFactsOf,
	windowFactsScript,
} from "../scripts/rebuild/lib/guest-ui";

// The shell probes of the guest harness (`_docs/16-rebuild.md` → Reference
// runs in the guest): the pane shell of the release records the names of its
// environment variables and its terminal identity, and 29-guest-reconcile.ts
// backs the Phase 1 capture's shell facts with them. Values are never
// recorded, except YEN's own terminal constants; a path is a class.

const temp = mkdtempSync(join(tmpdir(), "yen-229-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const ZSH = "/bin/zsh";
const CANARY_VALUE = "/Users/dev/secret-canary-value";

/** Run the rc fragment's first-prompt function in a real zsh with a chosen environment; return the files it wrote. */
function runFragment(env: Record<string, string>): {
	names: string;
	identity: string;
} {
	const dir = mkdtempSync(join(temp, "run-"));
	const rc = join(dir, "rc.zsh");
	writeFileSync(rc, shellRcFragment(dir));
	const run = spawnSync(
		ZSH,
		["-f", "-c", `source ${rc}; for f in $precmd_functions; do $f; done`],
		{ env: { NODE_ENV: "test", PATH: "/usr/bin:/bin", ...env } },
	);
	expect(run.status).toBe(0);
	return {
		names: readFileSync(join(dir, "shell-names.txt"), "utf8"),
		identity: readFileSync(join(dir, "shell-identity.txt"), "utf8"),
	};
}

const goodWatched = () =>
	new Map([
		["shell_recorded", "yes"],
		["shell_env_names", "COLORTERM,HOME,TERM,TERMINFO,TERM_PROGRAM,"],
		["shell_id_COLORTERM", "truecolor"],
		["shell_id_TERM", "xterm-yen"],
		["shell_id_TERM_PROGRAM", "yen"],
		["shell_id_TERM_PROGRAM_VERSION", "1.313"],
		["shell_id_TERMINFO", "<bundle>"],
		["shell_id_login", "1"],
		["shell_id_interactive", "1"],
		["shell_id_yen_precmd", "0"],
	]);

const home = (value: string) =>
	new Map([
		["sessions_type", "boolean"],
		["sessions_value", value],
	]);

const OFF = APP_PROBES["app-shell-off"];
const ON = APP_PROBES["app-shell-on"];

describe("shell probes", () => {
	test("there is one shell probe per sessions setting, in the home folder with the default sidebar", () => {
		expect(OFF).toEqual({
			folder: "home",
			sidebar: "default",
			sessions: false,
			shell: true,
		});
		expect(ON).toEqual({
			folder: "home",
			sidebar: "default",
			sessions: true,
			shell: true,
		});
	});

	test("only the shell probes write the sessions preference and the shell fragment", () => {
		for (const [name, spec] of Object.entries(APP_PROBES)) {
			const script = appHomeScript(name);
			expect(spawnSync("/bin/sh", ["-n"], { input: script }).status).toBe(0);
			expect(script.includes("com.yenchat.yen.persistentSessions")).toBe(
				spec.sessions !== undefined,
			);
			expect(script.includes("_yen_probe_shell")).toBe(spec.shell === true);
		}
		expect(appHomeScript("app-shell-on")).toContain(
			"com.yenchat.yen.persistentSessions -bool true",
		);
		expect(appHomeScript("app-shell-off")).toContain(
			"com.yenchat.yen.persistentSessions -bool false",
		);
		expect(appWatchScript()).toContain(shellMarkersScript(RUN_DIR));
	});

	test("the fragment records names and YEN's constants, never another value", () => {
		const out = runFragment({
			HOME: temp,
			TERM: "xterm-yen",
			TERM_PROGRAM: "yen",
			TERM_PROGRAM_VERSION: "1.313",
			COLORTERM: "truecolor",
			TERMINFO: "/Applications/YEN.app/Contents/Resources/terminfo",
			PROBE_SECRET: CANARY_VALUE,
		});
		const names = out.names.trim().split("\n");
		expect(names).toContain("PROBE_SECRET");
		expect(names).toContain("TERMINFO");
		expect(out.names).not.toContain(CANARY_VALUE);
		expect(out.identity).not.toContain(CANARY_VALUE);
		const id = keyValues(out.identity);
		expect(id.get("TERM")).toBe("xterm-yen");
		expect(id.get("TERMINFO")).toBe("<bundle>");
		expect(id.get("login")).toBe("0");
	});

	test("a constant holding a path, and each path class, are recorded as classes", () => {
		const out = runFragment({
			HOME: temp,
			TERM: CANARY_VALUE,
			TERMINFO: join(temp, "terminfo"),
		});
		const id = keyValues(out.identity);
		expect(id.get("TERM")).toBe("<other>");
		expect(id.get("TERMINFO")).toBe("<home>");
		expect(id.get("TERM_PROGRAM")).toBe("<unset>");
		expect(out.identity).not.toContain(CANARY_VALUE);
		for (const path of [
			"/tmp/x",
			"/private/tmp/x",
			"/var/folders/ab/T/x",
			"/private/var/folders/ab/T/x",
		]) {
			const tmp = keyValues(
				runFragment({ HOME: "/Users/dev", TERMINFO: path }).identity,
			);
			expect(tmp.get("TERMINFO")).toBe("<tmp>");
		}
		const slash = keyValues(
			runFragment({ HOME: temp, TERM: "a/b", TERM_PROGRAM: "a".repeat(33) })
				.identity,
		);
		expect(slash.get("TERM")).toBe("<other>");
		expect(slash.get("TERM_PROGRAM")).toBe("<other>");
		const other = keyValues(
			runFragment({ HOME: temp, TERMINFO: "/opt/terminfo" }).identity,
		);
		expect(other.get("TERMINFO")).toBe("<other>");
	});

	test("the watch prints the fragment's files as markers, and says when there are none", () => {
		const dir = mkdtempSync(join(temp, "markers-"));
		const script = shellMarkersScript(dir);
		const none = spawnSync("/bin/sh", ["-c", script], { encoding: "utf8" });
		expect(keyValues(none.stdout).get("shell_recorded")).toBe("no");
		writeFileSync(join(dir, "shell-names.txt"), "HOME\nTERM\nbad name\n");
		writeFileSync(
			join(dir, "shell-identity.txt"),
			"TERM=xterm-yen\nTERMINFO=<bundle>\n",
		);
		const kv = keyValues(
			spawnSync("/bin/sh", ["-c", script], { encoding: "utf8" }).stdout,
		);
		expect(kv.get("shell_recorded")).toBe("yes");
		expect(kv.get("shell_env_names")).toBe("HOME,TERM,");
		expect(kv.get("shell_id_TERM")).toBe("xterm-yen");
		expect(kv.get("shell_id_TERMINFO")).toBe("<bundle>");
	});

	test("shell facts are read from a complete watch", () => {
		if (!OFF) throw new Error("no off probe");
		const facts = shellFactsOf(goodWatched(), home("0"), OFF);
		expect(facts.sessions).toEqual({ probe: "off", value: "0" });
		expect(facts.shell.environment_names).toEqual([
			"COLORTERM",
			"HOME",
			"TERM",
			"TERMINFO",
			"TERM_PROGRAM",
		]);
		expect(facts.shell.identity).toEqual({
			COLORTERM: "truecolor",
			TERM: "xterm-yen",
			TERMINFO: "<bundle>",
			TERM_PROGRAM: "yen",
			TERM_PROGRAM_VERSION: "1.313",
		});
		expect([
			facts.shell.login,
			facts.shell.interactive,
			facts.shell.yen_precmd_loaded,
		]).toEqual([true, true, false]);
		expect(Object.keys(facts.shell.identity).sort()).toEqual(
			[...SHELL_CONSTANTS, ...SHELL_PATHS].sort(),
		);
	});

	test("a watch that cannot back the shell facts is refused", () => {
		if (!OFF || !ON) throw new Error("no shell probes");
		const broken: [string, string, RegExp][] = [
			["shell_recorded", "no", /recorded no shell facts/],
			["shell_env_names", "", /no environment names/],
			["shell_env_names", "HOME,a b,", /not a variable name/],
			["shell_id_TERM", "", /TERM/],
			["shell_id_TERM", "/Users/dev/terminfo", /TERM/],
			["shell_id_TERM_PROGRAM", "a".repeat(33), /TERM_PROGRAM/],
			["shell_id_TERMINFO", "/Applications/YEN.app/x", /TERMINFO/],
			["shell_id_TERMINFO", "", /TERMINFO/],
			["shell_id_login", "", /login flag/],
			["shell_id_interactive", "yes", /interactive flag/],
		];
		for (const [key, value, reason] of broken) {
			const kv = goodWatched().set(key, value);
			expect(() => shellFactsOf(kv, home("0"), OFF)).toThrow(reason);
		}
		expect(() => shellFactsOf(goodWatched(), home("1"), OFF)).toThrow(
			/sessions preference/,
		);
		expect(() => shellFactsOf(goodWatched(), home("0"), ON)).toThrow(
			/sessions preference/,
		);
		const notBoolean = home("1").set("sessions_type", "string");
		expect(() => shellFactsOf(goodWatched(), notBoolean, ON)).toThrow(
			/sessions preference/,
		);
	});
});

const CAPTURE: CaptureShell = {
	environment_names: ["COLORTERM", "HOME", "P1_OUT", "TERM", "TERMINFO"],
	identity: {
		COLORTERM: "truecolor",
		TERM: "xterm-yen",
		TERMINFO: "<verify-copy>/Contents/Resources/terminfo",
		TERM_PROGRAM: "yen",
		TERM_PROGRAM_VERSION: "1.313",
	},
};

const CAUSES = [
	{
		name: "P1_OUT",
		side: "capture" as const,
		sessions: "both" as const,
		cause: "the capture harness",
	},
	{
		name: "ZMX_SESSION",
		side: "guest" as const,
		sessions: "on" as const,
		cause: "zmx",
	},
];

function probeOf(id: string, sessions: boolean, names: string[]): ShellProbe {
	return {
		id,
		path: `rebuild/guest/probes/${id}.json`,
		probe: sessions ? "app-shell-on" : "app-shell-off",
		source: "release",
		version: "1.313",
		sessions,
		shell: {
			environment_names: names,
			identity: {
				COLORTERM: "truecolor",
				TERM: "xterm-yen",
				TERMINFO: "<bundle>",
				TERM_PROGRAM: "yen",
				TERM_PROGRAM_VERSION: "1.313",
			},
		},
	};
}

const goodProbes = () => [
	probeOf("p-off", false, ["COLORTERM", "HOME", "TERM", "TERMINFO"]),
	probeOf("p-on", true, [
		"COLORTERM",
		"HOME",
		"TERM",
		"TERMINFO",
		"ZMX_SESSION",
	]),
];

describe("shell backing", () => {
	test("both sessions settings with the capture's identity and explained differences back the fact", () => {
		const r = shellBacking(goodProbes(), CAPTURE, CAUSES);
		expect(r.findings).toEqual([]);
		expect(r.fact.backed).toBe(true);
		expect(r.fact.runs).toEqual(["p-off", "p-on"]);
		expect(r.comparison).toHaveLength(2);
	});

	test("one sessions setting alone leaves the fact unbacked", () => {
		const [off] = goodProbes();
		if (!off) throw new Error("no probe");
		const r = shellBacking([off], CAPTURE, CAUSES.slice(0, 1));
		expect(r.fact.backed).toBe(false);
		expect(r.fact.still_needs).toMatch(/sessions on/);
		expect(shellBacking([], CAPTURE, []).fact.backed).toBe(false);
	});

	test("sessions on alone leaves the fact unbacked too", () => {
		const [, on] = goodProbes();
		if (!on) throw new Error("no probe");
		const r = shellBacking([on], CAPTURE, CAUSES);
		expect(r.findings).toEqual([]);
		expect(r.fact.backed).toBe(false);
		expect(r.fact.still_needs).toBe("a shell probe with sessions off");
	});

	test("only a release record of the capture's version backs the fact", () => {
		for (const edit of [{ source: "built" }, { version: "1.312" }]) {
			const probes = goodProbes();
			Object.assign(probes[0] as ShellProbe, edit);
			const r = shellBacking(probes, CAPTURE, CAUSES);
			expect(r.fact.backed).toBe(false);
			expect(r.findings).toEqual(["p-off: not the release the capture ran"]);
		}
	});

	test("a cause for the other side does not explain a difference", () => {
		const wrongSide = CAUSES.map((c) =>
			c.name === "P1_OUT" ? { ...c, side: "guest" as const } : c,
		);
		const findings = shellBacking(goodProbes(), CAPTURE, wrongSide).findings;
		expect(findings).toContain(
			"p-off: P1_OUT is only in the capture and has no cause",
		);
		expect(findings).toContain(
			"cause for P1_OUT (guest, sessions both) explains no difference",
		);
	});

	test("the capture's terminfo path becomes the class the guest records", () => {
		const classOf = (v: string | null) =>
			captureIdentity({
				...CAPTURE,
				identity: { ...CAPTURE.identity, TERMINFO: v },
			}).TERMINFO;
		expect(classOf("<verify-copy>/Contents/Resources/terminfo")).toBe(
			"<bundle>",
		);
		expect(classOf("<fixture-home>/terminfo")).toBe("<home>");
		expect(classOf("/usr/share/terminfo")).toBe("<other>");
		expect(classOf(null)).toBe("<unset>");
		expect(captureIdentity({ ...CAPTURE, identity: {} }).TERM).toBe("<unset>");
	});

	test("a shell probe record without shell facts is a finding", () => {
		const probes = goodProbes();
		(probes[0] as ShellProbe).shell = null;
		const r = shellBacking(probes, CAPTURE, CAUSES);
		expect(r.fact.backed).toBe(false);
		expect(r.findings.join("\n")).toMatch(/p-off.*no shell facts/);
	});

	test("an identity that differs from the capture is a finding", () => {
		for (const [key, value] of [
			["TERM", "xterm-256color"],
			["TERM_PROGRAM_VERSION", "1.312"],
			["TERMINFO", "<home>"],
		] as const) {
			const probes = goodProbes();
			const shell = (probes[1] as ShellProbe).shell;
			if (!shell) throw new Error("no shell");
			shell.identity[key] = value;
			const r = shellBacking(probes, CAPTURE, CAUSES);
			expect(r.fact.backed).toBe(false);
			expect(r.findings.join("\n")).toMatch(new RegExp(`p-on.*${key}`));
		}
	});

	test("a name difference without a cause, and a cause that explains nothing, are findings", () => {
		const extra = goodProbes();
		(extra[0] as ShellProbe).shell?.environment_names.push("SURPRISE");
		const r1 = shellBacking(extra, CAPTURE, CAUSES);
		expect(r1.fact.backed).toBe(false);
		expect(r1.findings.join("\n")).toMatch(/SURPRISE.*no cause/);
		const missing = goodProbes();
		const offShell = (missing[0] as ShellProbe).shell;
		if (!offShell) throw new Error("no shell");
		offShell.environment_names = offShell.environment_names.filter(
			(n) => n !== "HOME",
		);
		expect(shellBacking(missing, CAPTURE, CAUSES).findings.join("\n")).toMatch(
			/HOME.*no cause/,
		);
		const stale = [
			...CAUSES,
			{
				name: "NEVER",
				side: "guest" as const,
				sessions: "both" as const,
				cause: "x",
			},
		];
		expect(
			shellBacking(goodProbes(), CAPTURE, stale).findings.join("\n"),
		).toMatch(/NEVER.*explains no difference/);
	});

	test("a cause for sessions on does not explain the same name with sessions off", () => {
		const probes = goodProbes();
		(probes[0] as ShellProbe).shell?.environment_names.push("ZMX_SESSION");
		const r = shellBacking(probes, CAPTURE, CAUSES);
		expect(r.findings.join("\n")).toMatch(/p-off.*ZMX_SESSION.*no cause/);
	});

	test("every committed cause names a variable and says why", () => {
		for (const c of NAME_CAUSES) {
			expect(c.name).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
			expect(c.cause.length).toBeGreaterThan(10);
		}
	});

	test("a committed shell probe record without shell facts reads as none, and a capture without names is refused", () => {
		const root = mkdtempSync(join(temp, "root-"));
		mkdirSync(join(root, "rebuild/guest/probes"), { recursive: true });
		mkdirSync(join(root, "rebuild/captures"), { recursive: true });
		const write = (name: string, record: unknown) =>
			writeFileSync(
				join(root, "rebuild/guest/probes", name),
				JSON.stringify(record),
			);
		write("a.json", {
			id: "a",
			probe: "app-shell-off",
			app: { source: "release", version: "1.313" },
		});
		write("b.json", { id: "b", probe: "app-home", app: {} });
		write("c.json", {
			id: "c",
			probe: "app-shell-on",
			app: { source: "release", version: "1.313" },
			shell: { identity: {} },
		});
		const probes = readShellProbes(root);
		expect(probes.map((p) => [p.id, p.shell])).toEqual([
			["a", null],
			["c", null],
		]);
		expect(probes.map((p) => [p.id, p.sessions])).toEqual([
			["a", false],
			["c", true],
		]);
		expect(shellBacking(probes, CAPTURE, []).findings.join("\n")).toMatch(
			/a has no shell facts/,
		);
		const capture = join(root, "rebuild/captures/reference-runtime.json");
		writeFileSync(capture, JSON.stringify({ shell: { identity: {} } }));
		expect(() => captureShell(root)).toThrow(/no shell names/);
		for (const shell of [
			{ environment_names: [], identity: {} },
			{ environment_names: ["HOME"] },
		]) {
			writeFileSync(capture, JSON.stringify({ shell }));
			expect(() => captureShell(root)).toThrow(/no shell names or identity/);
		}
		writeFileSync(capture, JSON.stringify({ shell: CAPTURE }));
		expect(captureShell(root)).toEqual(CAPTURE);
	});
});

// The read-only UI samples of the app watch: what the guest shows without a
// person or a privacy grant.
describe("UI samples", () => {
	const good = () =>
		new Map([
			["front_before", "com.apple.finder"],
			["front_after", "none"],
			["front_ws_before", "com.apple.loginwindow"],
			["front_ws_after", "com.yenchat.yen"],
			["front_apps_before", "6"],
			["ax_prompt_windows", "1"],
			["app_window_titles", "0"],
			["screencapture_exit", "1"],
			["screencapture_file", "no"],
			["tcc_user_exit", "1"],
			["tcc_user_error", "unable-to-open"],
			["tcc_system_exit", "1"],
			["tcc_system_error", "denied"],
			["screencapture_error", "no-image"],
		]);

	test("the watch samples the front app around the launch and probes the grants after the app ends", () => {
		const watch = appWatchScript();
		const at = (text: string) => watch.indexOf(text);
		expect(at(frontAppScript("before"))).toBeGreaterThan(0);
		expect(at(frontAppScript("before"))).toBeLessThan(at('open -a "'));
		expect(at(frontAppScript("after"))).toBeLessThan(at('kill -TERM "$pid"'));
		expect(at(grantProbeScript(RUN_DIR))).toBeGreaterThan(
			at('kill -TERM "$pid"'),
		);
		for (const script of [
			frontAppScript("before"),
			windowFactsScript(RUN_DIR),
			grantProbeScript(RUN_DIR),
		])
			expect(spawnSync("/bin/sh", ["-n"], { input: script }).status).toBe(0);
		expect(grantProbeScript(RUN_DIR)).not.toMatch(
			/tccutil|INSERT|UPDATE|DELETE|defaults write/i,
		);
	});

	test("the window facts count the prompt and the app's titled windows only", () => {
		const dir = mkdtempSync(join(temp, "win-"));
		writeFileSync(
			join(dir, "app-windows.txt"),
			[
				'{"owner":"universalAccessAuthWarn","pid":9,"layer":0,"name":"","width":1,"height":1}',
				'{"owner":"YEN","pid":42,"layer":0,"name":"","width":1,"height":1}',
				'{"owner":"YEN","pid":42,"layer":0,"name":"~","width":1,"height":1}',
				'{"owner":"Finder","pid":7,"layer":0,"name":"Desktop","width":1,"height":1}',
			].join("\n"),
		);
		const run = spawnSync(
			"/bin/sh",
			["-c", `pid=42\n${windowFactsScript(dir)}`],
			{
				encoding: "utf8",
			},
		);
		const kv = keyValues(run.stdout);
		expect(kv.get("ax_prompt_windows")).toBe("1");
		expect(kv.get("app_window_titles")).toBe("1");
	});

	test("an error message becomes a class, never text", () => {
		const dir = mkdtempSync(join(temp, "err-"));
		const cases: [string, string][] = [
			[
				"Error: unable to open database file: /Users/dev/TCC.db",
				"unable-to-open",
			],
			["Error: authorization denied", "denied"],
			["could not create image from display", "no-image"],
			["/Users/dev/secret went wrong", "other"],
			["", "none"],
		];
		for (const [text, want] of cases) {
			writeFileSync(join(dir, "e.txt"), text);
			const out = spawnSync(
				"/bin/sh",
				["-c", `echo "k=$(${errorClassScript(join(dir, "e.txt"))})"`],
				{ encoding: "utf8" },
			).stdout;
			expect(keyValues(out).get("k")).toBe(want);
			expect(out).not.toContain("/Users/dev");
		}
	});

	test("UI facts are read from a complete watch, and a missing or malformed sample is refused", () => {
		expect(uiFactsOf(good())).toEqual({
			front_before: "com.apple.finder",
			front_after: "none",
			front_ws_before: "com.apple.loginwindow",
			front_ws_after: "com.yenchat.yen",
			front_apps_before: 6,
			ax_prompt_windows: 1,
			app_window_titles: 0,
			screencapture: { exit: 1, file: false, error: "no-image" },
			privacy_db_read: {
				user_exit: 1,
				user_error: "unable-to-open",
				system_exit: 1,
				system_error: "denied",
			},
		});
		const broken: [string, string, RegExp][] = [
			["front_before", "", /front_before/],
			["front_after", "/Users/dev/App.app", /front_after/],
			["ax_prompt_windows", "", /ax_prompt_windows/],
			["screencapture_exit", "x", /screencapture_exit/],
			["tcc_system_exit", "", /tcc_system_exit/],
			["front_ws_after", "", /front_ws_after/],
			["front_apps_before", "", /front_apps_before/],
			["tcc_user_error", "/Users/dev: no such file", /tcc_user_error/],
			["screencapture_error", "", /screencapture_error/],
		];
		for (const [key, value, reason] of broken)
			expect(() => uiFactsOf(good().set(key, value))).toThrow(reason);
	});
});
