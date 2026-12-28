import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sha256 } from "../scripts/lib/rebuild-data";
import { APP_PATH, RUN_DIR } from "../scripts/rebuild/lib/guest-run";
import {
	endAppScript,
	FACTS_PL,
	replaceScript,
	restoredOf,
	sampleScript,
	stageCandidateScript,
	survivalRcFragment,
	trapScript,
} from "../scripts/rebuild/lib/guest-survival";

// The guest steps that end, sample and replace an installed app
// (`scripts/rebuild/lib/guest-survival.ts`). Runs that import them trust each
// step to touch only the process it recorded.

const temp = mkdtempSync(join(tmpdir(), "yen-238-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

function put(path: string, text: string, mode = 0o644): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text, { mode });
}

const ZMX = "zmx-0123456789abcdef";
const AT = "Mon Dec  7 10:00:00 2026";
const LATER = "Mon Dec  7 10:00:30 2026";
const T0 = Date.UTC(2026, 11, 7, 10, 0, 0) / 1000;

/** What the facts reader prints for the app PID and session in a process table. */
function facts(name: string, rows: string[], app: string, session: string) {
	const table = join(temp, name);
	writeFileSync(table, `${rows.join("\n")}\n`);
	const r = spawnSync(
		"perl",
		["-e", FACTS_PL, table, app, "700", "0", session, String(T0)],
		{
			encoding: "utf8",
			env: { NODE_ENV: "test", PATH: "/usr/bin:/bin", TZ: "UTC" },
		},
	);
	expect(r.status).toBe(0);
	return Object.fromEntries(
		r.stdout
			.split("\n")
			.filter((l) => l.includes("="))
			.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
	);
}

describe("the guest side prints what the proof needs", () => {
	test("the fragment leaves the nonce's digest, and gives the nonce to no file and no child", () => {
		const dir = join(temp, "fragment");
		put(join(dir, "rc"), survivalRcFragment(dir));
		const r = spawnSync(
			"/bin/zsh",
			[
				"-f",
				"-c",
				'source "$1"; _yen_sv_start; _yen_sv_beat; print -r -- "$_yen_sv_nonce"; /usr/bin/env',
				"zsh",
				join(dir, "rc"),
			],
			{ encoding: "utf8", env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" } },
		);
		const [nonce = "", ...environment] = r.stdout.split("\n");
		expect(nonce).toMatch(/^[0-9a-f]{32}$/);
		expect(readFileSync(join(dir, "set.txt"), "utf8")).toMatch(
			new RegExp(
				`^${sha256(nonce).replace(/^sha256:/, "")} \\d+ none scalar\\n$`,
			),
		);
		expect(readFileSync(join(dir, "counter.txt"), "utf8")).not.toContain(nonce);
		expect(environment.join("\n")).toContain("PATH=");
		expect(environment.join("\n")).not.toContain("_yen_sv");
	});

	test("the facts reader finds the daemon, the shell and only the session's clients", () => {
		const s = facts(
			"ps.txt",
			[
				`  100     1 ${AT} /Applications/YEN.app/Contents/MacOS/yen`,
				`  110   100 ${AT} /usr/bin/login -flp dev /bin/bash --noprofile --norc -c exec -l '/Users/dev/.local/state/yen/zmx/bin/${ZMX}' attach S1 /bin/bash`,
				`  120   110 ${AT} -/Users/dev/.local/state/yen/zmx/bin/${ZMX} attach S1 /bin/bash`,
				`  600     1 ${AT} /Users/dev/.local/state/yen/zmx/bin/${ZMX} attach S1 /bin/bash`,
				`  700   600 ${LATER} -zsh`,
				`  800   110 ${AT} -/Users/dev/.local/state/yen/zmx/bin/${ZMX} attach S2 /bin/bash`,
			],
			"100",
			"S1",
		);
		expect(s).toMatchObject({
			app_alive: "yes",
			client_count: "1",
			client_pid: "120",
			client_same_build: "yes",
			client_under_app: "yes",
			clients_under_app: "1",
			daemon_name: ZMX,
			daemon_pid: "600",
			daemon_start: "0",
			shell_name: "zsh",
			shell_ppid: "600",
			shell_start: "30",
		});
	});

	test("the facts reader says no where the table says no", () => {
		const rows = [
			`  100     1 ${AT} /Applications/YEN.app/Contents/MacOS/yen`,
			`  600     1 ${AT} /Users/dev/.local/state/yen/zmx/bin/${ZMX} attach S1 /bin/bash`,
			`  700   600 ${AT} -zsh`,
			`  900     1 ${AT} /Users/dev/.local/state/yen/zmx/bin/zmx-fedcba9876543210 attach S3 /bin/bash`,
		];
		// A client outside the app's process tree, from another zmx copy.
		expect(facts("ps-no.txt", rows, "100", "S3")).toMatchObject({
			client_pid: "900",
			client_same_build: "no",
			client_under_app: "no",
			clients_under_app: "0",
		});
		// An app PID that is not in the table.
		expect(facts("ps-no.txt", rows, "999", "S1")).toMatchObject({
			app_alive: "no",
			app_name: "none",
			client_count: "0",
			client_pid: "none",
			daemon_alive: "yes",
		});
	});
});

describe("each launch's restore decision comes from AppKit's own log line", () => {
	test("the line of each pid, and no other process", () => {
		const log = [
			"t localhost yen[11]: (AppKit) [com.apple.AppKit:StateRestoration] -[NSApplication _reopenWindowsAsNecessaryIncludingRestorableState:withFullFidelity:completionHandler:] shouldRestoreState=1 hasPersistentStateToRestore=0 shouldS",
			"t localhost yen[22]: (AppKit) [com.apple.AppKit:StateRestoration] -[NSApplication _reopen...] shouldRestoreState=1 hasPersistentStateToRestore=1 shouldS",
			"t localhost other[33]: hasPersistentStateToRestore=1",
		].join("\n");
		expect([...restoredOf(log)]).toEqual([
			[11, false],
			[22, true],
		]);
	});
});

// The scripts run on this Mac against a folder that stands for the guest's: a
// script that still names the real app or the guest's folder is not started.
describe("a guest script signals or replaces only after it proved its target", () => {
	const guest = join(temp, "guest");
	const app = join(guest, "installed/YEN.app");
	const sv = join(guest, "run/sv");
	const alive: Bun.Subprocess[] = [];
	afterAll(() => {
		for (const child of alive) child.kill("SIGKILL");
	});

	beforeAll(() => {
		const tool = (name: string, body: string) =>
			put(join(guest, "bin", name), `#!/bin/sh\n${body}\n`, 0o755);
		tool(
			"ps",
			`case "$*" in *comm=*) echo "$COMM" ;; *) cat "${guest}/table" ;; esac`,
		);
		tool("pgrep", 'exit "$NO_APP"');
		tool("ditto", '[ -z "$NO_COPY" ] || exit 1; exec /bin/cp -R "$@"');
		symlinkSync("/usr/bin/true", join(guest, "bin/sleep"));
		put(join(sv, "facts.pl"), FACTS_PL);
		put(join(sv, "t0.txt"), `${T0}\n`);
	});

	/** Run one script as the guest would; `env` says what the stand-in tools answer. */
	async function run(script: string, env: Record<string, string> = {}) {
		const text = script
			.replaceAll(APP_PATH, app)
			.replaceAll(RUN_DIR, join(guest, "run"));
		expect(text).not.toMatch(/\/(Applications|Users)\//);
		const child = Bun.spawn(["/bin/sh", "-s"], {
			env: {
				COMM: `${app}/Contents/MacOS/yen`,
				NO_APP: "1",
				PATH: `${join(guest, "bin")}:/usr/bin:/bin`,
				TZ: "UTC",
				...env,
			},
			stderr: "pipe",
			stdin: new Blob([text]),
		});
		const out = await new Response(child.stdout).text();
		return { code: await child.exited, out };
	}

	/** A process of this test that a script may end, recorded 5 s after the first launch. */
	function target(args: string): Bun.Subprocess {
		const child = Bun.spawn(["/bin/sleep", "60"]);
		alive.push(child);
		const start = AT.replace("10:00:00", "10:00:05");
		put(join(guest, "table"), `${child.pid} 1 ${start} ${args}\n`);
		put(join(sv, "app-pid.txt"), `${child.pid}\n`);
		put(join(sv, "set.txt"), `digest ${child.pid} S1 scalar\n`);
		return child;
	}

	test("the app ends only while its PID has the recorded start and runs the app's executable", async () => {
		const child = target(`${app}/Contents/MacOS/yen`);
		for (const method of ["quit", "kill"] as const)
			for (const [start, env] of [
				[4, {}],
				[5, { COMM: "/bin/other" }],
			] as const) {
				const r = await run(endAppScript(method, start, "x"), env);
				expect(r).toEqual({ code: 1, out: "" });
			}
		expect(child.exitCode ?? child.signalCode).toBeNull();
		const ended = await run(endAppScript("kill", 5, "x"));
		expect(ended.out).toContain("ended_by=kill\napp_gone=yes\n");
		await child.exited;
		expect(child.signalCode).toBe("SIGKILL");
	});

	test("the trap signal goes only to the recorded shell", async () => {
		const other = target("/bin/bash");
		expect((await run(trapScript("x", 5))).out).toContain(
			"trap_reason=not-the-recorded-shell",
		);
		expect(other.exitCode ?? other.signalCode).toBeNull();
		const shell = target("-zsh");
		expect((await run(trapScript("x", 4))).out).toContain(
			"trap_reason=not-the-recorded-shell",
		);
		expect(shell.exitCode ?? shell.signalCode).toBeNull();
		// The stand-in handles no signal, so the one it gets ends it.
		expect((await run(trapScript("x", 5))).out).toContain(
			"trap_reason=no-answer",
		);
		await shell.exited;
		expect(shell.signalCode).toBe("SIGUSR1");
	});

	// The reaper run stopped in this step three times with exit 1 and no text:
	// a bare test prints nothing, and the guest shell returned no error stream.
	test("the bundle is replaced only while no app runs, and each stop names its reason", async () => {
		const installed = join(app, "Contents/MacOS/yen");
		const staged = join(
			guest,
			"run/stage/candidate/YEN.app/Contents/MacOS/yen",
		);
		const script = replaceScript("candidate");
		put(installed, "old\n");
		expect(await run(script)).toEqual({
			code: 1,
			out: "stopped=the staged app is absent\n",
		});
		put(staged, "new\n");
		expect(await run(script, { NO_APP: "0" })).toEqual({
			code: 1,
			out: "app_running=yes\n",
		});
		expect(readFileSync(installed, "utf8")).toBe("old\n");
		expect((await run(script)).out).toContain("marker=sv-replace-candidate\n");
		expect(readFileSync(installed, "utf8")).toBe("new\n");
		expect(await run(script, { NO_COPY: "1" })).toEqual({
			code: 1,
			out: "stopped=the copy failed\n",
		});
		const absent = await run(script);
		expect(absent.code).toBe(1);
		expect(absent.out).toMatch(
			/No such file or directory\nstopped=the installed app was not removed\n$/,
		);
	});

	test("a script refuses a value that is not a label, a PID, a method, a digest or a folder", () => {
		expect(() => sampleScript("a b")).toThrow("unsafe label");
		expect(() => sampleScript("x", -1)).toThrow("unsafe daemon pid");
		expect(() => endAppScript("stop" as never, 1, "x")).toThrow(
			"unsafe end method",
		);
		expect(() => stageCandidateScript("short")).toThrow(
			"unsafe archive digest",
		);
		expect(() => survivalRcFragment("/tmp/$(id)")).toThrow("unsafe folder");
	});
});
