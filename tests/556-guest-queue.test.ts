import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	hostLoad,
	LOAD_LIMIT,
	type QueueRun,
	type QueueStep,
	queueSteps,
	runQueue,
	statusLines,
} from "../scripts/rebuild/123-guest-queue";
import { RECORDS } from "../scripts/rebuild/lib/guest-auto";
import { PC_RUNS } from "../scripts/rebuild/lib/guest-pane-contracts";
import { SD_RUNS } from "../scripts/rebuild/lib/guest-session-dir";
import { SESSION_RUNS } from "../scripts/rebuild/lib/guest-sessions-plan";
import { TW_RUNS } from "../scripts/rebuild/lib/guest-telemetry-watch";
import { GT_RUNS } from "../scripts/rebuild/lib/guest-tests";

// One command runs every guest record of a new signed candidate
// (`_docs/16-rebuild.md` → One command for every guest record). No guest runs
// here: the steps are stand-in scripts, the load readings are given, and the
// ssh on PATH only logs its calls. Every name and address is invented.

const ROOT = join(import.meta.dir, "..");
const SCRIPT = join(ROOT, "scripts/rebuild/123-guest-queue.ts");
const temp = mkdtempSync(join(tmpdir(), "yen-556-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const TAR = "a".repeat(64);
const CANDIDATE = {
	tar_sha256: TAR,
	commit: "1234567".padEnd(40, "0"),
	info_commit: "1234567",
	executable_sha256: "e".repeat(64),
};
const GIVEN = {
	ssh: "guestuser@guest-mac",
	forbid: "guestuser,guest-mac",
	tar: "/nowhere/YEN-signed.tar",
	verify: "/nowhere/YENVerify.app",
	release: "/nowhere/YEN.app",
};

describe("the steps of a candidate", () => {
	const steps = queueSteps(CANDIDATE, GIVEN);
	const runs = steps.filter((s) => s.record);
	const of = (script: string) =>
		runs.filter((s) => s.argv[0] === `scripts/rebuild/${script}`);
	const flag = (s: QueueStep, name: string) => s.argv[s.argv.indexOf(name) + 1];

	test("run the generators in the order of the rebuild guide", () => {
		expect([...new Set(runs.map((s) => s.argv[0]?.slice(16)))]).toEqual([
			"99-guest-sessions.ts",
			"104-guest-pane-contracts.ts",
			"105-guest-telemetry-watch.ts",
			"106-guest-session-dir.ts",
			"13-guest-automation.ts",
			"102-guest-runtime-capture.ts",
			"101-guest-isolation.ts",
			"119-guest-tests.ts",
			"100-offline-matrix.ts",
			"12-guest-privacy.ts",
			"98-guest-config.ts",
			"103-guest-upgrade.ts",
		]);
	});

	test("hold every declared run that starts the candidate, once", () => {
		const named = (script: string) =>
			of(script)
				.map((s) => flag(s, "--run") as string)
				.sort();
		expect(named("99-guest-sessions.ts")).toEqual(
			Object.entries(SESSION_RUNS)
				.filter(([, p]) =>
					[p.start, ...p.relaunches.map((r) => r.to)].includes("candidate"),
				)
				.map(([id]) => id)
				.sort(),
		);
		expect(named("104-guest-pane-contracts.ts")).toEqual(
			Object.keys(PC_RUNS).sort(),
		);
		expect(named("105-guest-telemetry-watch.ts")).toEqual(
			Object.keys(TW_RUNS).sort(),
		);
		expect(named("106-guest-session-dir.ts")).toEqual(
			Object.keys(SD_RUNS).sort(),
		);
		expect(named("119-guest-tests.ts")).toEqual(Object.keys(GT_RUNS).sort());
		expect(
			of("13-guest-automation.ts").map((s) => [
				flag(s, "--run"),
				flag(s, "--repeat"),
			]),
		).toEqual(Object.values(RECORDS).map((r) => [r.run, String(r.repeat)]));
		expect(of("102-guest-runtime-capture.ts").map((s) => s.record)).toEqual([
			"rebuild/captures/guest/candidate-runtime.json",
			"rebuild/captures/guest/candidate-runtime-sessions-on.json",
			"rebuild/captures/guest/candidate-runtime-bash.json",
		]);
		expect(new Set(steps.map((s) => s.id)).size).toBe(steps.length);
		expect(new Set(runs.map((s) => s.record)).size).toBe(runs.length);
	});

	test("judge the records of every generator after the last run", () => {
		const last = steps.findLastIndex((s) => s.record);
		const judged = steps.slice(last + 1).map((s) => s.argv[0]?.slice(16));
		for (const script of new Set(runs.map((s) => s.argv[0]?.slice(16))))
			expect(judged).toContain(script);
		expect(judged).toContain("13-runtime-capture-rows.ts");
		// It reads the status that every other generator wrote.
		expect(judged.at(-1)).toBe("124-row-waits.ts");
	});

	test("a judge waits for every run whose record it reads", () => {
		const reads = (judge: string) =>
			steps.find((s) => s.id === judge)?.reads ?? [];
		const ids = (script: string) => of(script).map((s) => s.id);
		for (const [judge, script] of [
			["judge-99-guest-sessions", "99-guest-sessions.ts"],
			["judge-104-guest-pane-contracts", "104-guest-pane-contracts.ts"],
			["judge-105-guest-telemetry-watch", "105-guest-telemetry-watch.ts"],
			["judge-13-guest-automation", "13-guest-automation.ts"],
			["judge-101-guest-isolation-check", "101-guest-isolation.ts"],
			["judge-119-guest-tests", "119-guest-tests.ts"],
			["judge-103-guest-upgrade-check", "103-guest-upgrade.ts"],
			["judge-12-guest-privacy-check", "12-guest-privacy.ts"],
		] as const)
			expect([judge, reads(judge)]).toEqual([judge, ids(script)]);
		// The session folder's rows also read the CLI session run and its control.
		expect(reads("judge-106-guest-session-dir")).toEqual([
			...ids("106-guest-session-dir.ts"),
			"se-cli-contracts",
			"se-cli-contracts-control",
		]);
		// The mark of a runtime capture comes from the isolation record.
		for (const judge of [
			"judge-102-guest-runtime-capture-mark",
			"judge-102-guest-runtime-capture-check",
			"judge-13-runtime-capture-rows-apply",
			"judge-13-runtime-capture-rows-check",
		])
			expect([judge, reads(judge)]).toEqual([
				judge,
				[...ids("102-guest-runtime-capture.ts"), "isolation"],
			]);
		// The matrix rows read the automation records.
		expect(reads("judge-100-offline-matrix")).toEqual([
			"offline-matrix",
			...ids("13-guest-automation.ts"),
		]);
		const judged = steps.filter((s) => !s.record).flatMap((s) => s.reads ?? []);
		expect([...new Set(judged)].sort()).toEqual(runs.map((s) => s.id).sort());
	});

	test("marks the runtime captures again after the last run", () => {
		const at = (id: string) => steps.findIndex((s) => s.id === id);
		expect(at("judge-102-guest-runtime-capture-mark")).toBeGreaterThan(
			at("isolation"),
		);
		expect(at("judge-102-guest-runtime-capture-check")).toBe(
			at("judge-102-guest-runtime-capture-mark") + 1,
		);
	});

	test("are runs the generators accept: each refuses only the missing app", () => {
		const bin = fakeSsh("accept");
		const seen = new Set<string>();
		for (const s of runs) {
			const script = s.argv[0] as string;
			if (s.where !== "guest" || seen.has(script)) continue;
			seen.add(script);
			const work = join(temp, "accept", s.id);
			mkdirSync(work, { recursive: true });
			// A present file with another digest, so a run that takes the tar gets as far as its digest.
			const tar = join(work, "other.tar");
			writeFileSync(tar, "not the candidate");
			const argv = s.argv.map((a) => (a === GIVEN.tar ? tar : a));
			const r = spawnSync(process.execPath, [...argv, "--work", work], {
				cwd: ROOT,
				encoding: "utf8",
				env: { ...process.env, PATH: `${bin.dir}:${process.env.PATH}` },
			});
			expect([script, r.status]).toEqual([script, 1]);
			expect([script, r.stderr]).toEqual([
				script,
				expect.stringMatching(
					/the tar is not the signed copy|no verify copy at \/nowhere|no app bundle at \/nowhere/,
				),
			]);
		}
		expect(seen.size).toBe(11);
		expect(bin.calls()).toEqual([]);
	}, 60_000);
});

/** An `ssh` that logs its arguments and fails, in a folder to put first on PATH. */
function fakeSsh(name: string): { dir: string; calls: () => string[] } {
	const dir = join(temp, `bin-${name}`);
	const log = join(dir, "calls.txt");
	mkdirSync(dir);
	writeFileSync(
		join(dir, "ssh"),
		`#!/bin/sh\necho "$@" >> "${log}"\nexit 255\n`,
	);
	chmodSync(join(dir, "ssh"), 0o755);
	return {
		dir,
		calls: () =>
			existsSync(log)
				? readFileSync(log, "utf8").split("\n").filter(Boolean)
				: [],
	};
}

/** A stand-in generator: it logs its call, writes its record and prints what `says.json` holds for its name. */
const STAND_IN = `import { appendFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";
const [name] = process.argv.slice(2);
const work = process.argv[process.argv.indexOf("--work") + 1];
appendFileSync("calls.txt", name + (process.argv.includes("--work") && existsSync(work) ? " in-work" : "") + "\\n");
const s = JSON.parse(readFileSync("says.json", "utf8"))[name];
if (s.record !== undefined) writeFileSync(name + ".json", s.record);
if (s.err) console.error(s.err);
if (s.out) console.log(s.out);
process.exit(s.exit ?? 0);
`;

interface Say {
	record?: string;
	out?: string;
	err?: string;
	exit?: number;
}

const good = (name: string): Say => ({
	record: `{"tar":"${TAR}"}`,
	out: `RAN|stand-in|run=${name} findings=0 deleted=true`,
});

/** A checkout with 3 guest runs, a local run and a judge. */
function queue(name: string, says: Record<string, Say> = {}) {
	const root = join(temp, name);
	const work = join(root, "work");
	mkdirSync(work, { recursive: true });
	writeFileSync(join(root, "stand-in.ts"), STAND_IN);
	const all: Record<string, Say> = {
		one: good("one"),
		two: good("two"),
		three: good("three"),
		local: { record: `{"tar":"${TAR}"}`, out: "RAN|stand-in|local findings=0" },
		judge: { out: "RAN|stand-in|records=4 findings=0" },
	};
	const put = (next: Record<string, Say>) =>
		writeFileSync(join(root, "says.json"), JSON.stringify(next));
	put({ ...all, ...says });
	const step = (id: string, where: "guest" | "local"): QueueStep => ({
		id,
		argv: ["stand-in.ts", id],
		where,
		...(id === "judge"
			? { reads: ["one", "two"] }
			: { record: `${id}.json`, names: TAR }),
	});
	const said: string[] = [];
	const naps: number[] = [];
	const loads: (number | null)[] = [];
	const run: QueueRun = {
		root,
		work,
		tar_sha256: TAR,
		steps: [
			step("one", "guest"),
			step("two", "guest"),
			step("three", "guest"),
			step("local", "local"),
			step("judge", "local"),
		],
		keepGoing: false,
		names: ["guestuser", "guest-mac"],
		readLoad: () => (loads.length > 0 ? (loads.shift() as number | null) : 1),
		sleep: (seconds) => {
			naps.push(seconds);
		},
		say: (line) => {
			said.push(line);
		},
	};
	return {
		run,
		said,
		naps,
		loads,
		say: (next: Record<string, Say>) => put({ ...all, ...next }),
		calls: () => {
			const path = join(root, "calls.txt");
			const text = existsSync(path) ? readFileSync(path, "utf8") : "";
			rmSync(path, { force: true });
			return text.split("\n").filter(Boolean);
		},
		status: () => statusLines(run).map((l) => l.replace(/ +/g, " ").trim()),
	};
}

describe("a queue run", () => {
	test("runs every step in order and keeps each step's own receipt", () => {
		const q = queue("whole");
		expect(runQueue(q.run)).toBe(0);
		expect(q.calls()).toEqual([
			"one in-work",
			"two in-work",
			"three in-work",
			"local in-work",
			"judge",
		]);
		expect(q.said.at(-1)).toBe(
			`RAN|guest-queue|steps=5 ran=5 kept=0 tar=${TAR.slice(0, 12)}`,
		);
		expect(q.status()).toEqual([
			"1 one done RAN|stand-in|run=one findings=0 deleted=true",
			"2 two done RAN|stand-in|run=two findings=0 deleted=true",
			"3 three done RAN|stand-in|run=three findings=0 deleted=true",
			"4 local done RAN|stand-in|local findings=0",
			"5 judge done RAN|stand-in|records=4 findings=0",
			"done=5 failed=0 waiting=0 of 5",
		]);
	});

	test("stops at a failing step with its own words, without a guest name", () => {
		const q = queue("stop", {
			two: {
				err: "12 | \tthrow new Error(\nerror: the clone two-1 is up on guest-mac at 192.0.2.7\n      at run (/x.ts:1:2)",
				exit: 1,
			},
		});
		expect(runQueue(q.run)).toBe(1);
		expect(q.calls()).toEqual(["one in-work", "two in-work"]);
		const text = q.said.join("\n");
		expect(text).toContain("STOPPED|guest-queue|step=two exit 1");
		expect(text).toContain(
			"error: the clone two-1 is up on <name> at <address>",
		);
		expect(text).not.toMatch(/guest-mac|192\.0\.2\.7|at run/);
		expect(
			readFileSync(join(q.run.work, "logs/two.1.log"), "utf8"),
		).not.toMatch(/guest-mac|192\.0\.2\.7/);
		expect(q.status()[1]).toBe("2 two failed exit 1");
		expect(q.status().at(-1)).toBe("done=1 failed=1 waiting=3 of 5");
	});

	test("goes on after the last good step, and judges every time", () => {
		const q = queue("resume", { two: { exit: 1, err: "error: busy" } });
		expect(runQueue(q.run)).toBe(1);
		q.calls();
		q.say({});
		expect(runQueue(q.run)).toBe(0);
		expect(q.calls()).toEqual([
			"two in-work",
			"three in-work",
			"local in-work",
			"judge",
		]);
		expect(existsSync(join(q.run.work, "logs/two.1.log"))).toBe(true);
		expect(existsSync(join(q.run.work, "logs/two.2.log"))).toBe(true);
		expect(runQueue(q.run)).toBe(0);
		expect(q.calls()).toEqual(["judge"]);
	});

	test("runs a done step again for another candidate, or when its record is no longer the candidate's", () => {
		const q = queue("again");
		expect(runQueue(q.run)).toBe(0);
		q.calls();
		writeFileSync(join(q.run.root, "two.json"), '{"tar":"older"}');
		expect(runQueue(q.run)).toBe(0);
		expect(q.calls()).toEqual(["two in-work", "judge"]);
		const other = "b".repeat(64);
		const record = `{"tar":"${other}"}`;
		q.say(
			Object.fromEntries(
				["one", "two", "three", "local"].map((id) => [
					id,
					{ ...good(id), record },
				]),
			),
		);
		const steps = q.run.steps.map((s) =>
			s.record ? { ...s, names: other } : s,
		);
		const next = { ...q.run, tar_sha256: other, steps };
		expect(statusLines(next).at(-1)).toBe("done=0 failed=0 waiting=5 of 5");
		expect(runQueue(next)).toBe(0);
		expect(q.calls()).toHaveLength(5);
	});

	const bad: [name: string, say: Say, why: string][] = [
		["prints no receipt", { ...good("two"), out: "all fine" }, "no RAN| line"],
		[
			"left its clone",
			{ ...good("two"), out: "RAN|stand-in|run=two deleted=false" },
			"the clone was not deleted",
		],
		[
			"has findings behind a RAN line",
			{ ...good("two"), out: "RAN|stand-in|findings=2 deleted=true" },
			"its own judge has 2 findings",
		],
		[
			"writes a record of another candidate",
			{ ...good("two"), record: '{"tar":"older"}' },
			"two.json does not name the candidate",
		],
		[
			"writes no record",
			{ out: good("two").out as string },
			"two.json was not written",
		],
	];
	for (const [name, say, why] of bad)
		test(`stops at a step that exits 0 and ${name}`, () => {
			const q = queue(`bad-${name.replaceAll(/\W/g, "-")}`, { two: say });
			// A record an earlier run left is no proof that this one wrote it.
			if (say.record === undefined)
				writeFileSync(join(q.run.root, "two.json"), `{"tar":"${TAR}"}`);
			expect(runQueue(q.run)).toBe(1);
			expect(q.calls()).toEqual(["one in-work", "two in-work"]);
			expect(q.said.join("\n")).toContain(
				`STOPPED|guest-queue|step=two ${why}`,
			);
		});

	test("stops before the next step when the stop file is there", () => {
		const q = queue("stop-file");
		writeFileSync(join(q.run.work, "stop"), "");
		expect(runQueue(q.run)).toBe(1);
		expect(q.calls()).toEqual([]);
		expect(q.said.join("\n")).toContain("the stop file is present");
	});

	test("refuses to start beside a queue that runs", () => {
		const q = queue("two-queues");
		mkdirSync(join(q.run.work, "state"));
		writeFileSync(
			join(q.run.work, "state/running.json"),
			JSON.stringify({ step: "one", pid: process.pid, started: Date.now() }),
		);
		expect(runQueue(q.run)).toBe(1);
		expect(q.calls()).toEqual([]);
		expect(q.said.join("\n")).toContain("another queue runs in this folder");
		expect(q.status()[0]).toMatch(/^1 one running \d+ s$/);
	});
});

describe("a queue run with --keep-going", () => {
	const failedLines = (said: string[]) =>
		said.filter((l) => /^(?:FAILED|SKIPPED|STOPPED)\|/.test(l));

	test("goes on past a failed run, holds back the judge that reads its record, and lists both", () => {
		const q = queue("keep", { two: { exit: 1, err: "error: busy" } });
		q.run.keepGoing = true;
		expect(runQueue(q.run)).toBe(1);
		expect(q.calls()).toEqual([
			"one in-work",
			"two in-work",
			"three in-work",
			"local in-work",
		]);
		expect(q.said).toContain("error: busy");
		expect(q.said.slice(-3)).toEqual([
			"FAILED|guest-queue|step=two exit 1",
			"SKIPPED|guest-queue|step=judge waits for two",
			"FAIL|guest-queue|steps=5 done=3 failed=1 skipped=1",
		]);
		q.say({});
		expect(runQueue(q.run)).toBe(0);
		expect(q.calls()).toEqual(["two in-work", "judge"]);
	});

	test("runs a judge whose records are all there beside a failed run", () => {
		const q = queue("keep-judge", { three: { exit: 1 } });
		q.run.keepGoing = true;
		expect(runQueue(q.run)).toBe(1);
		expect(q.calls()).toContain("judge");
		expect(failedLines(q.said)).toEqual([
			"FAILED|guest-queue|step=three exit 1",
		]);
	});

	test("lists a failed judge", () => {
		const q = queue("keep-bad-judge", { judge: { exit: 1 } });
		q.run.keepGoing = true;
		expect(runQueue(q.run)).toBe(1);
		expect(failedLines(q.said)).toEqual([
			"FAILED|guest-queue|step=judge exit 1",
		]);
	});

	test("goes on to the next run after an hour without a calm host", () => {
		const q = queue("keep-load");
		q.run.keepGoing = true;
		q.loads.push(...Array.from({ length: 61 }, () => LOAD_LIMIT));
		expect(runQueue(q.run)).toBe(1);
		expect(q.calls()).toEqual([
			"two in-work",
			"three in-work",
			"local in-work",
		]);
		expect(failedLines(q.said)[0]).toStartWith(
			"FAILED|guest-queue|step=one the guest host's load",
		);
	});

	test("still ends at the stop file, with the failures before it", () => {
		const q = queue("keep-stop", { one: { exit: 1 } });
		q.run.keepGoing = true;
		q.run.sleep = () => writeFileSync(join(q.run.work, "stop"), "");
		expect(runQueue(q.run)).toBe(1);
		expect(q.calls()).toEqual(["one in-work"]);
		expect(failedLines(q.said)).toEqual([
			"FAILED|guest-queue|step=one exit 1",
			"STOPPED|guest-queue|step=two the stop file is present",
		]);
	});
});

describe("the load gate", () => {
	test("opens on two readings in a row under the limit, before each guest run only", () => {
		const q = queue("gate");
		expect(runQueue(q.run)).toBe(0);
		expect(q.naps).toEqual([60, 60, 60]);
	});

	test("starts the count again after a high or unreadable reading", () => {
		const q = queue("gate-high");
		q.loads.push(1, LOAD_LIMIT, 1, null, 1, 1);
		expect(runQueue(q.run)).toBe(0);
		expect(q.naps).toHaveLength(5 + 1 + 1);
		expect(q.calls()[0]).toBe("one in-work");
	});

	test("stops the queue when the host stays loaded for an hour", () => {
		const q = queue("gate-shut");
		q.run.readLoad = () => LOAD_LIMIT + 4;
		expect(runQueue(q.run)).toBe(1);
		expect(q.calls()).toEqual([]);
		expect(q.naps).toHaveLength(60);
		expect(q.said.join("\n")).toContain(
			`the guest host's load stayed at or above ${LOAD_LIMIT} for 60 minutes; last reading ${LOAD_LIMIT + 4}`,
		);
	});
});

describe("the load reading", () => {
	const read = (name: string, body: string) => {
		const bin = fakeSsh(name);
		writeFileSync(join(bin.dir, "ssh"), `#!/bin/sh\n${body}\n`);
		const code = `const { hostLoad } = await import(${JSON.stringify(SCRIPT)}); console.log(JSON.stringify(hostLoad("guest-mac", 1)));`;
		const r = spawnSync(process.execPath, ["-e", code], {
			encoding: "utf8",
			env: { ...process.env, PATH: `${bin.dir}:${process.env.PATH}` },
		});
		return [r.status, r.stdout.trim()];
	};

	test("is the 1-minute load, and nothing when ssh fails or hangs", () => {
		expect(hostLoad).toBeFunction();
		expect(read("load-ok", "echo '{ 3.21 4.00 5.00 }'")).toEqual([0, "3.21"]);
		expect(read("load-odd", "echo hello")).toEqual([0, "null"]);
		expect(read("load-refused", "exit 1")).toEqual([0, "null"]);
		expect(read("load-hang", "exec sleep 5")).toEqual([0, "null"]);
	}, 30_000);
});

describe("the command", () => {
	const call = (name: string, args: string[]) => {
		const bin = fakeSsh(name);
		const r = spawnSync(process.execPath, [SCRIPT, ...args], {
			cwd: ROOT,
			encoding: "utf8",
			env: { ...process.env, PATH: `${bin.dir}:${process.env.PATH}` },
		});
		return { ...r, ssh: bin.calls() };
	};

	test("refuses a tar with another digest than the committed record, before any ssh", () => {
		const work = join(temp, "cli-work");
		mkdirSync(work);
		const tar = join(work, "YEN-signed.tar");
		writeFileSync(tar, "another candidate");
		const r = call("refuse", [
			"--ssh",
			GIVEN.ssh,
			"--forbid",
			GIVEN.forbid,
			"--work",
			work,
			"--tar",
			tar,
			"--verify",
			GIVEN.verify,
			"--release",
			GIVEN.release,
		]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			"REFUSED|the tar is not the signed copy that rebuild/build/candidate/signed.json names",
		);
		expect(r.stderr).toContain("REFUSED|no verify copy at /nowhere");
		expect(r.stderr).toContain("REFUSED|no release copy at /nowhere");
		expect(`${r.stdout}${r.stderr}`).not.toMatch(/guestuser|guest-mac/);
		expect(r.ssh).toEqual([]);
	});

	test("prints the status of an empty work folder without ssh", () => {
		const work = join(temp, "cli-status");
		mkdirSync(work);
		const r = call("status", ["--status", "--work", work]);
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^ *1 se-\S+ +waiting$/m);
		expect(r.stdout).toMatch(/^done=0 failed=0 waiting=(\d+) of \1$/m);
		expect(r.ssh).toEqual([]);
	});
});
