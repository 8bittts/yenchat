import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	checkAppProbed,
	installRequestsOf,
	triggersOf,
} from "../scripts/rebuild/28-guest-run";
import { keyValues } from "../scripts/rebuild/lib/guest-remote";
import {
	APP_PROBES,
	appHomeScript,
	appWatchScript,
	PROBES,
	SHIM_NAMES,
	TRIGGERS_PL,
	XCSELECT_PL,
} from "../scripts/rebuild/lib/guest-run";

// On a Mac without the Command Line Tools, /usr/bin/git is a shim that opens
// the system dialog offering to install them. The app probes launch the app
// in the guest and watch for that dialog; these tests check the harness
// logic offline with small fixtures.

const temp = mkdtempSync(join(tmpdir(), "yen-221-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

function triggers(poll: string, t0: number, app: number): Map<string, string> {
	const file = join(temp, `poll-${Math.random().toString(36).slice(2)}.txt`);
	const script = join(temp, "triggers.pl");
	writeFileSync(file, poll);
	writeFileSync(script, TRIGGERS_PL);
	const run = spawnSync("perl", [script, file, String(t0), String(app)], {
		env: {
			NODE_ENV: "test",
			PATH: "/usr/bin:/bin",
			SHIMS: SHIM_NAMES.join(","),
		},
		encoding: "utf8",
	});
	expect(run.status).toBe(0);
	expect(run.stdout.trimEnd().endsWith("END")).toBe(true);
	return keyValues(run.stdout);
}

describe("app probe harness", () => {
	test("the git shim alone is a probe beside the python3 shim", () => {
		expect(PROBES.git).toBe("/usr/bin/git --version");
		expect(SHIM_NAMES).toContain("git");
	});

	test("the trigger parser names a git shim the app started, with its ancestors", () => {
		const poll = [
			"@ 100.00",
			"  1     0 /sbin/launchd",
			"500     1 /Applications/YEN.app/Contents/MacOS/yen",
			"@ 103.50",
			"  1     0 /sbin/launchd",
			"500     1 /Applications/YEN.app/Contents/MacOS/yen",
			"510   500 /usr/bin/git",
			"@ 104.00",
			"600     1 /System/Library/CoreServices/Install Command Line Developer Tools.app/Contents/MacOS/Install Command Line Developer Tools",
			"",
		].join("\n");
		const kv = triggers(poll, 100, 500);
		expect(kv.get("poll_samples")).toBe("3");
		expect(triggersOf(kv)).toEqual([
			"3.5|git|yen|yes",
			"4.0|Install Command Line Developer Tools|none|no",
		]);
	});

	test("a shim under the pane's shell is not counted as the app's own child", () => {
		const poll = [
			"@ 10.0",
			"500     1 /Applications/YEN.app/Contents/MacOS/yen",
			"520   500 /usr/bin/login",
			"530   520 -zsh",
			"540   530 /usr/bin/python3",
			"",
		].join("\n");
		expect(triggersOf(triggers(poll, 10, 500))).toEqual([
			"0.0|python3|zsh<login<yen|yes",
		]);
		// Negative control: a process that is not a shim is never reported.
		const quiet =
			"@ 10.0\n500 1 /Applications/YEN.app/Contents/MacOS/yen\n541 500 /bin/ls\n";
		expect(triggersOf(triggers(quiet, 10, 500))).toEqual([]);
	});

	test("the log parser attributes each install request to the app or to another parent", () => {
		const line = (time: string, name: string, pid: number, parent: number) =>
			`2026-01-02 03:04:${time}-0800  localhost ${name}[${pid}]: (libxcselect.dylib) [com.apple.dt.CommandLineTools.installondemand:trace] Command Line Tools installation request from '<private>' (PID ${pid}), parent process '<private>' (parent PID ${parent})`;
		const log = [
			"Timestamp                       (process)[PID]",
			line("09.500000", "git", 41, 500),
			"2026-01-02 03:04:10.000000-0800  localhost tccd[153]: unrelated",
			line("25.000000", "python3", 42, 530),
			"",
		].join("\n");
		const file = join(temp, "log.txt");
		const script = join(temp, "xcselect.pl");
		writeFileSync(file, log);
		writeFileSync(script, XCSELECT_PL);
		// 03:04:05 at -0800 is 11:04:05 UTC.
		const t0 = Date.UTC(2026, 0, 2, 11, 4, 5) / 1000;
		const run = spawnSync("perl", [script, file, String(t0), "500"], {
			env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" },
			encoding: "utf8",
		});
		expect(run.status).toBe(0);
		const kv = keyValues(run.stdout);
		expect(installRequestsOf(kv)).toEqual([
			"4.5|git|app",
			"20.0|python3|other",
		]);
		expect(kv.get("xcselect_from_app")).toBe("1");
		// Negative control: a log with no request yields none, not a parse failure.
		writeFileSync(
			file,
			"2026-01-02 03:04:10.000000-0800  localhost tccd[153]: unrelated\n",
		);
		const quiet = spawnSync("perl", [script, file, String(t0), "500"], {
			encoding: "utf8",
		});
		expect(installRequestsOf(keyValues(quiet.stdout))).toEqual([]);
		expect(() => installRequestsOf(new Map())).toThrow(
			/no install request count/,
		);
	});

	test("an app probe result is refused when it cannot answer the question", () => {
		const good = new Map([
			["installer_before", "no"],
			["app_executable", "/Applications/YEN.app/Contents/MacOS/yen"],
			["app_alive_at_end", "yes"],
			["poll_samples", "800"],
			["prompt_folders", "repo,"],
			["cli_calls", "1"],
			["installer_seen", "no"],
		]);
		const spec = APP_PROBES["app-repo"];
		if (!spec) throw new Error("app-repo probe missing");
		expect(checkAppProbed(good, spec)).toBe("no");
		const broken: [string, string, RegExp][] = [
			["installer_before", "yes", /before the launch/],
			["app_alive_at_end", "no", /whole watch/],
			["poll_samples", "0", /no sample/],
			["prompt_folders", "home,", /not all in the repo folder/],
			["prompt_folders", "", /not all in the repo folder/],
			["cli_calls", "0", /checkout's CLI/],
			["installer_seen", "", /no installer result/],
			["app_executable", "/tmp/yen", /not the installed app/],
		];
		for (const [key, value, reason] of broken) {
			const kv = new Map(good);
			kv.set(key, value);
			expect(() => checkAppProbed(kv, spec)).toThrow(reason);
		}
	});

	test("the guest scripts parse, and only the sidebar probes write the sidebar preference", () => {
		for (const name of Object.keys(APP_PROBES)) {
			const script = appHomeScript(name);
			expect(spawnSync("/bin/sh", ["-n"], { input: script }).status).toBe(0);
			const persistent = APP_PROBES[name]?.sidebar === "persistent";
			expect(
				script.includes(
					"defaults write com.yenchat.yen com.yenchat.yen.tabSidebarPresentationMode -string persistent",
				),
			).toBe(persistent);
			expect(script.includes("/.git/objects")).toBe(
				APP_PROBES[name]?.folder === "repo",
			);
		}
		expect(
			spawnSync("/bin/sh", ["-n"], { input: appWatchScript() }).status,
		).toBe(0);
		expect(() => appHomeScript("app-nowhere")).toThrow(/unknown app probe/);
		expect(() => appWatchScript(5)).toThrow(/bad app watch/);
	});

	test("the pane's rc fragment is valid zsh and points the first prompt at the wrapper", () => {
		const script = appHomeScript("app-home");
		const rc = script.split("<<'YEN_RC'\n")[1]?.split("\nYEN_RC")[0] ?? "";
		expect(rc).toContain('export YEN_BIN_DIR="/Users/Shared/yen-run/clibin"');
		const zsh = spawnSync("/bin/zsh", ["-n"], { input: rc });
		expect(zsh.status).toBe(0);
	});
});
