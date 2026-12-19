import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Seen } from "../scripts/rebuild/lib/guest-auto-check";
import { privacyRcFragment } from "../scripts/rebuild/lib/guest-privacy";
import {
	CONTROL_LABEL,
	CONTROL_RC,
	controlAfter,
	controlOpenScript,
	RESTART_STEPS,
} from "../scripts/rebuild/lib/guest-restarts";
import { APP_PATH, RUN_DIR } from "../scripts/rebuild/lib/guest-run";
import {
	SE_DIR,
	sessionsRcFragment,
} from "../scripts/rebuild/lib/guest-sessions";
import { survivalRcFragment } from "../scripts/rebuild/lib/guest-survival";

// The guest pane fragments keep a counter, answer SIGUSR1 with the nonce's
// digest and run SIGUSR2 commands. A trap that writes through stdio or forks
// can wedge the shell when it lands inside another trap's write, so a trap
// counts and wakes the line editor with one byte (`guest-pane-wake.ts`), and
// the work runs from the line editor: from that wake or from the beat that
// `sched` runs once a second. These tests run each fragment in a real
// interactive zsh in a pseudo-terminal, with no app.

setDefaultTimeout(60_000);

const temp = mkdtempSync(join(tmpdir(), "yen-pane-traps-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

let n = 0;
/** A folder with the fragment as the shell's `.zshrc`, and the files the fragments read. */
function pane(fragment: (dir: string) => string): string {
	const dir = join(temp, `pane-${++n}`);
	mkdirSync(join(dir, "zdot"), { recursive: true });
	writeFileSync(
		join(dir, "zdot", ".zshrc"),
		`PS1='YENPANE> '\nunset zle_bracketed_paste\n${fragment(dir)}`,
	);
	writeFileSync(join(dir, "env.pl"), 'print "env=1\\n";\n');
	writeFileSync(join(dir, "fixture.txt"), "fixture\n");
	writeFileSync(join(dir, "label"), "release-sessions\n");
	return dir;
}

type Action = (string | number)[];
function drive(dir: string, actions: Action[]): unknown[] {
	const r = spawnSync(
		"/usr/bin/python3",
		[
			join(import.meta.dir, "fixtures", "pane-pty.py"),
			join(dir, "zdot"),
			dir,
			JSON.stringify(actions),
		],
		{ encoding: "utf8", timeout: 50_000 },
	);
	expect(r.stderr).toBe("");
	return JSON.parse(r.stdout);
}

const answerOf = (line: string) => line.split(" ").slice(0, 2).join(" ");
const setOf = (dir: string, file: string) =>
	readFileSync(join(dir, file), "utf8").split(" ").slice(0, 2).join(" ");

describe("the session fragment", () => {
	test("counts each second, answers a look once, and runs a command, all at the prompt", () => {
		const dir = pane(sessionsRcFragment);
		const [ready, answered, done, answers, counter] = drive(dir, [
			["ready", "{p}/counter.txt", 2],
			["usr1"],
			["write", "{p}/cmd.txt", "5 info\n"],
			["usr2"],
			["ready", "{p}/answers.txt", 1],
			["ready", "{p}/done.txt", 1],
			["sleep", 1.2],
			["lines", "{p}/answers.txt"],
			["lines", "{p}/counter.txt"],
		]) as [boolean, boolean, boolean, string[], string[]];
		expect([ready, answered, done]).toEqual([true, true, true]);
		const shells = readdirSync(join(dir, "p"));
		expect(shells).toHaveLength(1);
		const p = join("p", shells[0] as string);
		expect(answers.map(answerOf)).toEqual([setOf(dir, join(p, "set.txt"))]);
		expect(readFileSync(join(dir, p, "done.txt"), "utf8")).toBe("5 0\n");
		const ns = counter.map((l) => Number(l.split(" ")[0]));
		expect(ns).toEqual(ns.map((_, i) => i + 1));
	});

	test("a look and a command sent during a foreground command are answered once the prompt returns, once each", () => {
		const dir = pane(sessionsRcFragment);
		const [
			ready,
			during,
			doneDuring,
			prompt,
			answered,
			after,
			doneAfter,
			status,
		] = drive(dir, [
			["ready", "{p}/counter.txt", 1],
			["type", "/bin/sleep 3; print FG-OVE''R\r"],
			["sleep", 0.7],
			["usr1"],
			["write", "{p}/cmd.txt", "6 info\n"],
			["usr2"],
			["sleep", 1.2],
			["lines", "{p}/answers.txt"],
			["lines", "{p}/done.txt"],
			["prompt", "FG-OVER"],
			["ready", "{p}/answers.txt", 1],
			["sleep", 1.2],
			["lines", "{p}/answers.txt"],
			["lines", "{p}/done.txt"],
			["write", "{p}/cmd.txt", "7 exit\n"],
			["usr2"],
			["exit"],
		]) as [
			boolean,
			string[] | null,
			string[] | null,
			boolean,
			boolean,
			string[],
			string[],
			number,
		];
		expect([ready, during, doneDuring, prompt, answered]).toEqual([
			true,
			null,
			null,
			true,
			true,
		]);
		expect(after).toHaveLength(1);
		expect(doneAfter).toEqual(["6 0"]);
		// The exit command ends the shell from the beat.
		expect(status).toBe(0);
	});
});

// Every signal restarts the line editor's wait, so a burst of signals faster
// than once a second holds the `sched` beat back; the trap's one-byte wake
// gets the work done anyway. The harness waits 5 s for an answer or a command.
type Burst = { looks: number[]; cmds: [string, number, number | null][] };
const WAIT = 5;
function burstLooks(
	dir: string,
	kind: "winch" | "usr1",
	answers: string,
	done: string,
) {
	const [ready, burst, rows] = drive(dir, [
		["ready", answers.replace("answers", "counter"), 1],
		["burst", 10, kind, done],
		["lines", answers],
	]) as [boolean, Burst, string[] | null];
	expect(ready).toBe(true);
	const times = (rows ?? []).map((l) => Number(l.split(" ")[2]));
	expect(burst.looks.length).toBeGreaterThan(3);
	expect(times).toHaveLength(burst.looks.length);
	burst.looks.forEach((sent, i) => {
		expect([i, (times[i] ?? Infinity) - sent <= WAIT]).toEqual([i, true]);
	});
}

describe("a burst of signals", () => {
	test("the session fragment answers every look sent during a SIGWINCH burst once, in time", () => {
		burstLooks(
			pane(sessionsRcFragment),
			"winch",
			"{p}/answers.txt",
			"{p}/done.txt",
		);
	});

	test("the session fragment answers every look of a burst of looks once, in time", () => {
		burstLooks(
			pane(sessionsRcFragment),
			"usr1",
			"{p}/answers.txt",
			"{p}/done.txt",
		);
	});

	test("the session fragment runs every command sent during a SIGWINCH burst in time", () => {
		const dir = pane(sessionsRcFragment);
		const [ready, burst] = drive(dir, [
			["ready", "{p}/counter.txt", 1],
			["burst", 10, "cmd", "{p}/done.txt"],
		]) as [boolean, Burst];
		expect(ready).toBe(true);
		expect(burst.cmds.length).toBeGreaterThan(2);
		for (const [seq, sent, seen] of burst.cmds)
			expect([seq, seen !== null && seen - sent <= WAIT]).toEqual([seq, true]);
	});

	test("the survival fragment answers every look sent during a SIGWINCH burst once, in time", () => {
		burstLooks(pane(survivalRcFragment), "winch", "answers.txt", "done.txt");
	});

	test("the privacy fragment takes the detect step while a SIGWINCH burst still runs", () => {
		const dir = pane(
			(d) =>
				`_yen_ide_start_detect() { _YEN_IDE_DETECT_FILE="${d}/second"; : > "$_YEN_IDE_DETECT_FILE"; }\n${privacyRcFragment(d)}`,
		);
		const [ready, burst, detect] = drive(dir, [
			["ready", "prompts.txt", 1],
			["burst", 10, "winch", "done.txt", 0],
			["lines", "detect.txt"],
		]) as [boolean, Burst, string[] | null];
		expect(ready).toBe(true);
		expect(burst.looks.length).toBeGreaterThan(1);
		expect(detect).toContain("done=yes");
	});
});

describe("the survival fragment", () => {
	test("counts each second and answers a look with the digest of set.txt", () => {
		const dir = pane(survivalRcFragment);
		const [ready, answered, answers, counter] = drive(dir, [
			["ready", "counter.txt", 2],
			["usr1"],
			["ready", "answers.txt", 1],
			["sleep", 1.2],
			["lines", "answers.txt"],
			["lines", "counter.txt"],
		]) as [boolean, boolean, string[], string[]];
		expect([ready, answered]).toEqual([true, true]);
		expect(answers.map(answerOf)).toEqual([setOf(dir, "set.txt")]);
		const ns = counter.map((l) => Number(l.split(" ")[0]));
		expect(ns).toEqual(ns.map((_, i) => i + 1));
	});
});

describe("the privacy fragment", () => {
	test("takes the detect step on SIGUSR1 from the beat", () => {
		const dir = pane(
			(d) =>
				`_yen_ide_start_detect() { _YEN_IDE_DETECT_FILE="${d}/second"; : > "$_YEN_IDE_DETECT_FILE"; }\n${privacyRcFragment(d)}`,
		);
		const [ready, detected, detect] = drive(dir, [
			["ready", "prompts.txt", 1],
			["usr1"],
			["ready", "detect.txt", 7],
			["lines", "detect.txt"],
		]) as [boolean, boolean, string[]];
		expect([ready, detected]).toEqual([true, true]);
		expect(detect).toContain("second_name=second");
		expect(detect).toContain("done=yes");
	});
});

describe("every pane trap only counts", () => {
	// A trap body that writes, forks or runs a command is what wedged a shell.
	const traps = (text: string) =>
		[...text.matchAll(/^\s*(TRAP[A-Z0-9]+)\(\) \{(.*)$/gm)].map((m) => [
			m[1],
			(m[2] ?? "").trim(),
		]);
	for (const [name, text] of [
		["sessions", sessionsRcFragment()],
		["survival", survivalRcFragment()],
		["privacy", privacyRcFragment()],
	] as const)
		test(`the ${name} fragment`, () => {
			const found = traps(text);
			expect(found.length).toBeGreaterThan(0);
			for (const [, body] of found)
				expect(body).toMatch(
					/^\(\( \+\+_yen_([a-z]{2})_[a-z]+ \)\); _yen_\1_nudge; return 0; \}$/,
				);
			// The nudge writes one byte with one write(2): no stdio, no fork.
			const p = /_yen_([a-z]{2})_/.exec(found[0]?.[1] ?? "")?.[1] ?? "";
			expect(text).toContain(
				`_yen_${p}_nudge() {\n  (( _yen_${p}_pend )) && return 0\n  _yen_${p}_pend=1\n  syswrite -o $_yen_${p}_wake w\n  return 0\n}\n`,
			);
			expect(text).not.toContain("TMOUT");
		});
});

describe("the restart runs' control pane", () => {
	const rcFor = (dir: string) =>
		CONTROL_RC.replaceAll(SE_DIR, dir) +
		"TRAPUSR1() { :; }\nprecmd_functions+=(true)\n";
	const run = (dir: string, folder: string) => {
		const rc = join(dir, "rc.zsh");
		writeFileSync(rc, rcFor(dir));
		return spawnSync(
			"/bin/zsh",
			[
				"-f",
				"-c",
				`cd ${folder} && source ${rc}; print -r -- "traps=$(typeset -f TRAPUSR1 > /dev/null && print 1 || print 0) precmd=\${#precmd_functions}"`,
			],
			{
				encoding: "utf8",
				env: { PATH: "/usr/bin:/bin", HOME: dir, NODE_ENV: "test" },
			},
		);
	};

	test("a shell in work/control writes its line and reads nothing after the block", () => {
		const dir = join(temp, "control-1");
		const folder = join(dir, "work", CONTROL_LABEL);
		mkdirSync(folder, { recursive: true });
		const r = run(dir, folder);
		expect(r.stdout).toBe("traps=0 precmd=0\n");
		expect(readFileSync(join(dir, `${CONTROL_LABEL}.txt`), "utf8")).toMatch(
			/^\d+ none\n$/,
		);
	});

	test("a shell in any other folder reads the rest of the file", () => {
		const dir = join(temp, "control-2");
		const folder = join(dir, "work", "served");
		mkdirSync(folder, { recursive: true });
		expect(run(dir, folder).stdout).toBe("traps=1 precmd=1\n");
		expect(existsSync(join(dir, `${CONTROL_LABEL}.txt`))).toBe(false);
	});

	test("every restart list opens it after the cycles and puts its block first in the .zshrc", () => {
		const at = (name: string) =>
			RESTART_STEPS.findIndex((s) => s.name === name);
		expect(at("au-cycles")).toBeLessThan(at("au-open-control"));
		expect(at("au-open-control")).toBe(at("au-restarts-logs-r0") - 1);
		const hook = RESTART_STEPS[at("au-restarts-hook")]?.script ?? "";
		expect(hook.indexOf(CONTROL_RC.trim())).toBeGreaterThan(0);
		expect(hook.indexOf(CONTROL_RC.trim())).toBeLessThan(
			hook.indexOf('cat "$HOME/.zshrc"; }'),
		);
	});

	// The step that opens the control pane must end on the guest: `open -a` runs
	// under the harness's own alarm form with a 120 s limit, its time and exit
	// status are step values, and a call that reaches the limit leaves a line of
	// its own, so the controller's SSH limit is never the one that ends the step.
	describe("its open step", () => {
		const limited = `perl -e 'alarm shift; exec @ARGV' 120 open -a "${APP_PATH}" "${SE_DIR}/work/${CONTROL_LABEL}"`;
		const step = RESTART_STEPS.find((s) => s.name === "au-open-control");
		const values = (out: string) =>
			Object.fromEntries(
				out
					.split("\n")
					.filter((l) => l.includes("="))
					.map((l) => [
						l.slice(0, l.indexOf("=")),
						l.slice(l.indexOf("=") + 1),
					]),
			);
		// Runs the step in a scratch folder with a stand-in `open` first on PATH:
		// the stand-in writes the control line as the pane shell would, then sleeps.
		const runStep = (name: string, limit: string, sleep: number) => {
			const dir = join(temp, name);
			const bin = join(dir, "bin");
			mkdirSync(join(dir, "se"), { recursive: true });
			mkdirSync(join(dir, "sv"), { recursive: true });
			mkdirSync(bin, { recursive: true });
			writeFileSync(join(dir, "sv", "t0.txt"), "0\n");
			writeFileSync(join(dir, "sv", "facts.pl"), "exit 0;\n");
			writeFileSync(
				join(bin, "open"),
				`#!/bin/sh\necho "$$ none" > "${dir}/se/${CONTROL_LABEL}.txt"\nexec sleep ${sleep}\n`,
				{ mode: 0o755 },
			);
			const script = controlOpenScript()
				.replaceAll(RUN_DIR, dir)
				.replace(
					limited.replaceAll(RUN_DIR, dir),
					limited
						.replaceAll(RUN_DIR, dir)
						.replace(" 120 open", ` ${limit} open`),
				);
			const started = Date.now();
			const r = spawnSync("/bin/sh", ["-c", script], {
				encoding: "utf8",
				env: { PATH: `${bin}:/usr/bin:/bin`, NODE_ENV: "test" },
				timeout: 30_000,
			});
			return {
				r,
				kv: values(r.stdout),
				seconds: (Date.now() - started) / 1000,
			};
		};

		test("limits open -a on the guest to 120 s inside a step whose own limit is longer", () => {
			const script = controlOpenScript();
			expect(script).toContain(limited);
			expect(script).not.toContain("/usr/bin/open");
			expect(step?.script).toContain(limited);
			expect(step?.seconds ?? 0).toBeGreaterThan(120 + 60);
		});

		test("records the call's time and exit status when open answers", () => {
			expect(controlOpenScript()).toContain(limited);
			const { r, kv } = runStep("open-fast", "120", 0);
			expect(r.status).toBe(0);
			expect(kv.control_open_rc).toBe("0");
			expect(kv.control_open_s).toMatch(/^\d+\.\d\d$/);
			expect(Number(kv.control_open_s)).toBeLessThan(5);
			expect(kv.control_open_limit).toBeUndefined();
			expect(kv.control_found).toBe("yes");
			expect(r.stdout.trimEnd().split("\n").at(-1)).toBe(
				"marker=au-open-control",
			);
		});

		test("ends on the guest with its own line when open reaches the limit", () => {
			expect(controlOpenScript()).toContain(limited);
			const { r, kv, seconds } = runStep("open-slow", "1", 20);
			expect(r.status).toBe(0);
			expect(seconds).toBeLessThan(15);
			expect(kv.control_open_rc).toBe("142");
			expect(Number(kv.control_open_s)).toBeGreaterThanOrEqual(0.9);
			expect(Number(kv.control_open_s)).toBeLessThan(5);
			expect(kv.control_open_limit).toBe("reached");
			expect(r.stdout.trimEnd().split("\n").at(-1)).toBe(
				"marker=au-open-control",
			);
		});
	});

	test("a restart kept it only with the same shell and daemon and a client below the new app", () => {
		const open = {
			control_found: "yes",
			"control.shell_start": "12",
			"control.daemon_pid": "300",
			"control.daemon_start": "11",
		};
		const look = {
			"control.shell_alive": "yes",
			"control.shell_start": "12",
			"control.daemon_alive": "yes",
			"control.daemon_pid": "300",
			"control.daemon_start": "11",
			"control.clients_under_app": "1",
		};
		const seen = (sample: Record<string, string>): Seen => ({
			"au-open-control": open,
			"se-sample-r1": sample,
		});
		expect(controlAfter(seen(look), 1)).toBe("kept");
		expect(
			controlAfter(seen({ ...look, "control.daemon_pid": "301" }), 1),
		).toBe("lost");
		expect(
			controlAfter(seen({ ...look, "control.shell_alive": "no" }), 1),
		).toBe("lost");
		expect(
			controlAfter(seen({ ...look, "control.clients_under_app": "0" }), 1),
		).toBe("lost");
		expect(controlAfter({ "se-sample-r1": look }, 1)).toBe("none");
	});
});
