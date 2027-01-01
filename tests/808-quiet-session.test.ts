// The session of the measurements costs a person's Mac for two hours, so it
// may never call a step done without its result, lose a finished one, or mix
// results of two builds. The steps here are shell lines; no app starts.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { steps } from "../scripts/rebuild/147-quiet-session";
import {
	type Check,
	runSession,
	type SessionStep,
} from "../scripts/rebuild/lib/quiet-session";
import type { Watch } from "../scripts/rebuild/lib/quiet-watch";

const scratch = mkdtempSync(join(tmpdir(), "quiet-session-"));
afterAll(() => rmSync(scratch, { recursive: true }));

const step = (name: string, script: string, change = {}): SessionStep => ({
	name,
	title: `the ${name}`,
	minutes: 1,
	command: (dir) => ["/bin/sh", "-c", script, "sh", dir],
	receipt: /^RAN\|.*label=measured/m,
	files: ["result.json"],
	keep: /^(VALUE|RAN)\|/,
	...change,
});
const good = (name: string) =>
	step(
		name,
		`echo 'VALUE|${name}|1'; echo {} > "$1/result.json"; echo 'RAN|${name}|label=measured'`,
	);

function session(work = mkdtempSync(join(scratch, "work-"))) {
	const said: string[] = [];
	const asked: (string | undefined)[] = [];
	const quiet: Check = async (display) => {
		asked.push(display);
		return {
			at: "2026-01-01T00:00:00.000Z",
			busy_cores: 0.2,
			cores: 18,
			display: "1800 x 1169 @ 60.00Hz",
			hz: 60,
			load: [1, 1, 1],
		};
	};
	return {
		work,
		said,
		asked,
		run: (
			steps: SessionStep[],
			{
				check = quiet,
				identity = { app: "a" } as Record<string, string>,
				watch = (() => () => undefined) as Watch,
			} = {},
		) =>
			runSession({
				...{ work, steps, identity, check, watch },
				say: (l) => said.push(l),
			}),
	};
}

describe("a whole session", () => {
	test("runs each step in turn and keeps its lines, its files and the state of the Mac", async () => {
		const s = session();
		expect(await s.run([good("one"), good("two")])).toEqual([]);
		const state = JSON.parse(
			readFileSync(join(s.work, "session.json"), "utf8"),
		);
		expect(Object.keys(state.steps)).toEqual(["one", "two"]);
		expect(state.steps.one.before.busy_cores).toBe(0.2);
		const summary = readFileSync(join(s.work, "summary.txt"), "utf8");
		expect(summary).toContain("VALUE|one|1\n");
		expect(summary).toContain("VALUE|two|1\n");
		expect(s.said.at(-1)).toContain("Finished");
		// The display of the first step holds for every later check.
		expect(s.asked[0]).toBeUndefined();
		expect(new Set(s.asked.slice(1))).toEqual(
			new Set(["1800 x 1169 @ 60.00Hz"]),
		);
	});

	test("says once that the person can leave, after the lines that prove the start", async () => {
		const s = session();
		const lines = step(
			"one",
			`echo ROUND; echo ROUND; echo {} > "$1/result.json"; echo 'RAN|one|label=measured'`,
			{ leave: { line: /^ROUND$/, count: 2 } },
		);
		await s.run([
			lines,
			{ ...good("two"), leave: { line: /VALUE/, count: 1 } },
		]);
		expect(s.said.filter((l) => l.includes("You can leave now"))).toHaveLength(
			1,
		);
	});
});

describe("a Mac that is not quiet", () => {
	const loud: Check = async () => {
		throw new Error("2 simulators run (launchd_sim); shut them down");
	};
	test("starts no step, and the reason and the way on are named", async () => {
		const s = session();
		const mark = join(s.work, "started");
		await expect(
			s.run([step("one", `touch '${mark}'`)], { check: loud }),
		).rejects.toThrow("shut them down");
		expect(existsSync(mark)).toBe(false);
	});

	test("voids a step that ended while the Mac had changed", async () => {
		const s = session();
		let calls = 0;
		const quiet: Check = async (display) => {
			calls += 1;
			return calls === 2 ? loud(display) : okay(display);
		};
		const okay: Check = async () => ({
			at: "",
			busy_cores: 0,
			cores: 1,
			display: "d",
			hz: 60,
			load: [0],
		});
		await expect(
			s.run([good("one"), good("two")], { check: quiet }),
		).rejects.toThrow("simulators");
		const state = JSON.parse(
			readFileSync(join(s.work, "session.json"), "utf8"),
		);
		expect(state.steps).toEqual({});
	});
});

describe("a Mac that is disturbed during a step", () => {
	test("ends the step, lets it clean up, and starts no other", async () => {
		const s = session();
		const mark = join(s.work, "started");
		const loop = step(
			"one",
			`trap 'echo cleaned; exit 1' TERM; echo ready; while :; do sleep 0.05; done`,
		);
		const watch: Watch = (_left, stop) => {
			const timer = setTimeout(() => stop("somebody used the Mac"), 600);
			return () => clearTimeout(timer);
		};
		await expect(
			s.run([loop, step("two", `touch '${mark}'`)], { watch }),
		).rejects.toThrow("somebody used the Mac");
		const [dir] = readdirSync(s.work).filter((n) => n.startsWith("one-"));
		expect(readFileSync(join(s.work, dir as string, "log.txt"), "utf8")).toBe(
			"ready\ncleaned\n",
		);
		expect(existsSync(mark)).toBe(false);
	}, 20_000);

	test("starts no step when it happens between two, and the watch ends with the session", async () => {
		const s = session();
		let now: (why: string) => void = () => undefined;
		let ended = 0;
		const watch: Watch = (_left, stop) => {
			now = stop;
			return () => {
				ended += 1;
			};
		};
		let calls = 0;
		const check: Check = async () => {
			calls += 1;
			if (calls === 3) now("the screen was locked");
			return { ...{ at: "", busy_cores: 0, cores: 1 }, ...display };
		};
		const display = { display: "d", hz: 60, load: [0] };
		const mark = join(s.work, "started");
		await expect(
			s.run([good("one"), step("two", `touch '${mark}'`)], { check, watch }),
		).rejects.toThrow("the screen was locked");
		expect(existsSync(mark)).toBe(false);
		expect(ended).toBe(1);
	});

	test("rejects a disturbance in the final check before recording a result", async () => {
		const s = session();
		let disturb: (reason: string) => void = () => undefined;
		const watch: Watch = (_left, stop) => {
			disturb = stop;
			return () => undefined;
		};
		const check: Check = async (display) => {
			if (display) disturb("the screen was locked");
			return {
				at: "",
				busy_cores: 0,
				cores: 1,
				display: "d",
				hz: 60,
				load: [0],
			};
		};
		await expect(s.run([good("one")], { watch, check })).rejects.toThrow(
			"locked",
		);
		expect(
			JSON.parse(readFileSync(join(s.work, "session.json"), "utf8")).steps,
		).toEqual({});
	});

	test("knows when the person was told that they can leave", async () => {
		const s = session();
		let left: () => number | undefined = () => undefined;
		const seen: (number | undefined)[] = [];
		const watch: Watch = (asked) => {
			left = asked;
			return () => undefined;
		};
		const check: Check = async () => {
			seen.push(left());
			return {
				...{ at: "", busy_cores: 0, cores: 1 },
				display: "d",
				hz: 60,
				load: [0],
			};
		};
		const began = Date.now();
		await s.run([good("one")], { check, watch });
		expect(seen[0]).toBeUndefined();
		expect(seen[1]).toBeGreaterThanOrEqual(began);
	});
});

describe("a step without its result", () => {
	const cases: [string, string, string][] = [
		[
			"ended badly",
			"echo 'FAIL|x|the window was covered'; exit 1",
			"the window was covered",
		],
		["gave no receipt", `echo {} > "$1/result.json"`, "no receipt"],
		[
			"is only a smoke run",
			`echo {} > "$1/result.json"; echo 'RAN|x|label=not a measurement'`,
			"no receipt",
		],
		[
			"wrote an empty file",
			`: > "$1/result.json"; echo 'RAN|x|label=measured'`,
			"result.json",
		],
		[
			"wrote a partial file",
			`echo '{' > "$1/result.json"; echo 'RAN|x|label=measured'`,
			"result.json",
		],
		[
			"failed the control",
			`echo '{}' > "$1/result.json"; echo 'CONTROL|not held|one frame'; echo 'RAN|x|label=measured'`,
			"CONTROL|not held",
		],
		["wrote no file", "echo 'RAN|x|label=measured'", "result.json"],
		[
			"lacks a number",
			`echo {} > "$1/result.json"; echo 'ABSENT|yen|key|no permission'; echo 'RAN|x|label=measured'`,
			"ABSENT|yen|key|no permission",
		],
	];
	for (const [what, script, why] of cases)
		test(`${what}: it stays open, and the next step still runs`, async () => {
			const s = session();
			const open = await s.run([step("one", script), good("two")]);
			expect(open).toEqual([expect.stringContaining(why)]);
			const state = JSON.parse(
				readFileSync(join(s.work, "session.json"), "utf8"),
			);
			expect(Object.keys(state.steps)).toEqual(["two"]);
			expect(s.said.join("\n")).not.toContain("Finished");
			expect(s.said.at(-1)).toContain("same command again");
		});
});

describe("the same command again", () => {
	test("keeps what is done and runs an open step anew in a new folder", async () => {
		const s = session();
		const count = join(s.work, "count");
		const one = step(
			"one",
			`echo x >> '${count}'; echo {} > "$1/result.json"; echo 'RAN|one|label=measured'`,
		);
		await s.run([one, step("two", "exit 1")]);
		const again = session(s.work);
		expect(await again.run([one, good("two")])).toEqual([]);
		expect(readFileSync(count, "utf8")).toBe("x\n");
		expect(
			readdirSync(s.work).filter((n) => n.startsWith("two-")),
		).toHaveLength(2);
		expect(readFileSync(join(s.work, "summary.txt"), "utf8")).toContain("two");
	});

	test("is refused for another app, and a finished result that changed is not trusted", async () => {
		const s = session();
		await s.run([good("one")]);
		await expect(
			session(s.work).run([good("one")], { identity: { app: "b" } }),
		).rejects.toThrow("app changed");
		const [dir] = readdirSync(s.work).filter((n) => n.startsWith("one-"));
		writeFileSync(join(s.work, dir as string, "result.json"), "[]");
		await expect(session(s.work).run([good("one")])).rejects.toThrow(
			"result.json",
		);
	});
});

const cli = join(import.meta.dir, "../scripts/rebuild/147-quiet-session.ts");
const command = (...args: string[]) =>
	spawnSync(process.execPath, [cli, ...args], {
		encoding: "utf8",
		env: { ...process.env, NODE_ENV: "production" },
	});

describe("the command", () => {
	function keyStep() {
		const plan = steps(
			{
				app: "a",
				reference: "b",
				release: "vt",
				allocator: "alloc",
				verifyDir: "copy",
				verifyMode: "--may-sign",
				oldEngine: undefined,
			},
			5,
		);
		const keys = plan.find((part) => part.name === "keys");
		if (!keys) throw new Error("no key step");
		return keys;
	}

	test("a request for smoke cannot schedule full measurements", () => {
		for (const flags of [["--dry", "--runs", "5"], []]) {
			const work = mkdtempSync(join(scratch, "smoke-"));
			const trial = command("--smoke", ...flags, "--work", work);
			expect(trial.status).toBe(1);
			expect(trial.stderr).toContain("--dry");
			expect(readdirSync(work)).toEqual([]);
		}
	});

	test("the key result requires the one-frame control to measure slower", () => {
		const keys = keyStep();
		const ran =
			"RAN|key-screen|label=measured runs=5 sides=3 out=<work>/keys.json";
		expect(keys.receipt.test(ran)).toBe(false);
		expect(
			keys.receipt.test(`CONTROL|not held|one frame of 60 Hz {}\n${ran}`),
		).toBe(false);
		expect(
			keys.receipt.test(`CONTROL|held|one frame of 60 Hz {}\n${ran}`),
		).toBe(true);
	});

	test("the recorded comparison and delay control must agree with the measured run", async () => {
		const control = {
			verdict: "slower",
			runsPerSide: 5,
			hz: 60,
			baselineMs: [1, 2],
			delayedMs: [17, 19],
		};
		const runs = Array.from({ length: 5 }, (_, index) => ({
			index,
			reported: true,
			receipt: "seen",
			values: { ms: 1 },
		}));
		const subject = {
			runs,
			summary: { ms: { runs: 5, median: 1, range: [1, 1] } },
		};
		const keys = {
			kind: "keys",
			label: "measured",
			subjects: {
				direct: subject,
				engine: subject,
				stock: subject,
				delayed: subject,
			},
		};
		const receipt = `CONTROL|held|one frame of 60 Hz ${JSON.stringify(control)}\nRAN|key-screen|label=measured runs=5 sides=3 out=<work>/keys.json`;
		const run = (file: object, judgment: object) =>
			session().run([
				{
					...keyStep(),
					command: (dir) => {
						writeFileSync(join(dir, "keys.json"), JSON.stringify(file));
						writeFileSync(join(dir, "control.json"), JSON.stringify(judgment));
						return ["/usr/bin/printf", "%s\n", receipt];
					},
				},
			]);
		expect(await run(keys, control)).toEqual([]);
		for (const bad of [
			{},
			{ ...keys, label: "not a measurement" },
			{ ...keys, kind: "runtime" },
			{ ...keys, subjects: { direct: subject } },
			{
				...keys,
				subjects: {
					...keys.subjects,
					stock: { ...subject, runs: runs.slice(1) },
				},
			},
		])
			expect(await run(bad, control)).toEqual([
				expect.stringContaining("keys.json"),
			]);
		for (const bad of [
			{},
			{ ...control, verdict: "inconclusive" },
			{ ...control, runsPerSide: 4 },
			{ ...control, delayedMs: [1, 2] },
		])
			expect(await run(keys, bad)).toEqual([
				expect.stringContaining("control.json"),
			]);
	});

	test("goes through every step without an app, and never calls that a measurement", () => {
		// The person names a folder that does not exist yet.
		const work = join(scratch, "new", "dry");
		const dry = command("--dry", "--work", work);
		expect(dry.status, dry.stderr).toBe(0);
		expect(dry.stdout).toContain("Dry run");
		const state = JSON.parse(readFileSync(join(work, "session.json"), "utf8"));
		expect(Object.keys(state.steps)).toEqual([
			"runtime",
			"keys",
			"pane",
			"allocator",
		]);
		const summary = readFileSync(join(work, "summary.txt"), "utf8");
		expect(summary).toContain("not a measurement");
		expect(summary).not.toContain("label=measured");
		// The questions of macOS come first, while the person is at the Mac.
		const [runtime, keys] = summary.match(/^DRY\|.*$/gm) ?? [];
		expect(runtime).toContain("83-app-runtime.ts");
		expect(runtime).toContain("--allow");
		expect(keys).not.toContain("--allow");
		for (const step of [runtime, keys]) {
			expect(step).toContain("--verify-dir");
			expect(step).toContain(join(work, "signed"));
			expect(step).toContain("--may-sign");
		}
		expect(dry.stdout).toContain("If macOS asks");
		expect(dry.stdout.trim().split("\n").at(-1)).toContain(
			"set the refresh rate back",
		);
		expect(summary).not.toContain("--engine ");
	}, 60_000);

	test("dry reuse previews both runners without granting signing on a retry", () => {
		const work = mkdtempSync(join(scratch, "reuse-"));
		const folder = mkdtempSync(join(scratch, "copy-"));
		const preview = (...flags: string[]) =>
			command("--dry", "--work", work, ...flags);
		const args = ["--reuse-verify", "--verify-dir", folder];
		const dry = preview(...args);
		expect(dry.status, dry.stderr).toBe(0);
		const summary = readFileSync(join(work, "summary.txt"), "utf8");
		expect(summary).not.toContain("--may-sign");
		const shown = summary.match(/^DRY\|.*--reuse-verify.*$/gm) ?? [];
		expect(shown).toHaveLength(2);
		expect(shown[0]).toContain("83-app-runtime.ts");
		expect(shown[1]).toContain("146-key-screen.ts");
		for (const line of shown) expect(line).toContain(`--verify-dir ${folder}`);
		expect(readdirSync(folder)).toEqual([]);
		expect(preview(...args).status).toBe(0);
		expect(preview("--may-sign", "--verify-dir", folder).status).toBe(1);
		expect(preview("--reuse-verify", "--verify-dir", scratch).status).toBe(1);
	}, 60_000);

	test("reuse rejects missing, invalid and conflicting flags even in a dry run", () => {
		const work = mkdtempSync(join(scratch, "invalid-"));
		const folder = ["--verify-dir", scratch];
		const real = [
			"--app",
			"/a",
			"--reference",
			"/r",
			"--release",
			"/v",
			"--allocator",
			"/m",
		];
		for (const mode of [["--dry"], real]) {
			for (const flags of [
				[],
				["--verify-dir", join(scratch, "absent")],
				["--verify-dir", cli],
				[...folder, ...folder],
				["--may-sign", ...folder],
			]) {
				const trial = command(
					"--work",
					work,
					...mode,
					"--reuse-verify",
					...flags,
				);
				expect(trial.status).toBe(1);
				expect(trial.stderr).toContain("--reuse-verify");
			}
		}
		expect(readdirSync(work)).toEqual([]);
	}, 60_000);

	test("reuse stops before session setup for an incomplete copy", () => {
		const work = mkdtempSync(join(scratch, "incomplete-"));
		const folder = mkdtempSync(join(scratch, "empty-"));
		const app = mkdtempSync(join(scratch, "source-"));
		writeFileSync(join(app, "app"), "original");
		const trial = command(
			"--work",
			work,
			"--app",
			app,
			"--reference",
			app,
			"--release",
			app,
			"--allocator",
			app,
			"--reuse-verify",
			"--verify-dir",
			folder,
		);
		expect(trial.status).toBe(1);
		expect(trial.stderr).toContain("incomplete verify copy");
		expect(readdirSync(folder)).toEqual([]);
		expect(readdirSync(work)).toEqual([]);
	});

	test("resume needs the full set of results even when the saved file list is incomplete", () => {
		const work = join(scratch, "partial");
		const dry = command("--dry", "--work", work);
		expect(dry.status, dry.stderr).toBe(0);
		const path = join(work, "session.json");
		const state = JSON.parse(readFileSync(path, "utf8"));
		const files = state.steps.keys.files;
		const control = Object.keys(files).find((f) => f.endsWith("/control.json"));
		if (!control) throw new Error("missing initial control");
		rmSync(join(work, control));
		delete files[control];
		writeFileSync(path, JSON.stringify(state));
		const again = command("--dry", "--work", work);
		expect(again.status).toBe(1);
		expect(again.stderr).toContain("control.json");
		expect(again.stdout).not.toContain("Finished");
	}, 60_000);

	test("compares with an older engine only when one is given", () => {
		const work = mkdtempSync(join(scratch, "old-"));
		const dry = command("--dry", "--work", work, "--old-engine", "/older");
		expect(dry.status, dry.stderr).toBe(0);
		const state = JSON.parse(readFileSync(join(work, "session.json"), "utf8"));
		expect(Object.keys(state.steps)).toEqual([
			...["runtime", "keys", "pane", "allocator", "old-engine"],
		]);
		const summary = readFileSync(join(work, "summary.txt"), "utf8");
		expect(summary.match(/^DRY\|.*--engine .*$/gm)).toHaveLength(1);
	}, 60_000);

	test("signs nothing without the operator's word, and names a missing input", () => {
		const work = mkdtempSync(join(scratch, "real-"));
		const given = ["--work", work, "--app", "/a", "--reference", "/r"];
		const rest = ["--release", "/v", "--allocator", "/m"];
		const unsigned = command(...given, ...rest);
		expect(unsigned.status).toBe(1);
		expect(unsigned.stderr).toContain("--may-sign");
		const absent = command(...given, ...rest, "--may-sign");
		expect(absent.stderr).toContain("--app names nothing: /a");
		expect(command("--work", work, "--may-sign").stderr).toContain("--app");
		expect(readdirSync(work)).toEqual([]);
	}, 60_000);
});
