import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { privacyRcFragment } from "../scripts/rebuild/lib/guest-privacy";
import { sessionsRcFragment } from "../scripts/rebuild/lib/guest-sessions";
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
	test("sets no trap: the IDE detect step it answered is gone (decision ide-removal)", () => {
		expect(privacyRcFragment()).not.toMatch(/^\s*TRAP[A-Z0-9]+\(\)/m);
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
