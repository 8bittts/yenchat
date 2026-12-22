import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
