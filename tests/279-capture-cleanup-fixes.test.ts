// The slice 7 fix round of the runtime capture harness: cleanup on signals,
// owned hand-offs, guarded path tells, the work folder, and judges that fail
// on absent evidence (`_docs/16-rebuild.md` → Captures).
import { describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
	CLEANUP_ORDER,
	CleanupRegistry,
	removeFixtureHome,
} from "../scripts/rebuild/lib/capture-cleanup";
import {
	captureWorkRefusal,
	domainExportState,
	MadeDirs,
	onlyCopyRefusal,
	ownedByEnvironment,
	procIdentity,
	readEnvironment,
	sameProcess,
	stopRecorded,
} from "../scripts/rebuild/lib/capture-safety";
import {
	classifyHolders,
	endHandoffs,
	type Proc,
} from "../scripts/rebuild/lib/handoff-processes";
import {
	RUNTIME_CAPTURE_JUDGES,
	type RuntimeCapture,
	webContractFindings,
} from "../scripts/rebuild/lib/runtime-capture-judges";
import { isYenExecutable } from "../scripts/rebuild/lib/web-target";
import { pidIn } from "./fixtures/pid";

const root = join(import.meta.dir, "..");
const RECORD = JSON.parse(
	readFileSync(join(root, "rebuild/captures/candidate-runtime.json"), "utf8"),
) as RuntimeCapture;
const COPY = "<verify-copy>/Contents/MacOS/yenverify";

function clone(): RuntimeCapture & { shell: Record<string, unknown> } {
	return JSON.parse(JSON.stringify(RECORD));
}

describe("fix 11: another YEN is told by its executable, whatever the bundle's name", () => {
	test("renamed and duplicated installs count", () => {
		for (const path of [
			"/Applications/YEN 2.app/Contents/MacOS/yen",
			"/Applications/YEN-1.313.app/Contents/MacOS/yen",
			"/Users/dev/Downloads/YEN copy.app/Contents/MacOS/yen",
			"/Applications/YEN.app/Contents/MacOS/yen",
			"/Users/dev/zig-out/YEN.app/Contents/MacOS/YEN",
			"/Users/dev/w/Any Name.app/Contents/MacOS/yenverify",
		])
			expect(isYenExecutable(path)).toBe(true);
		for (const path of [
			"/bin/zsh",
			"/Applications/Other.app/Contents/MacOS/yen-helper",
			"/usr/local/bin/yen",
		])
			expect(isYenExecutable(path)).toBe(false);
	});
});

describe("judges that fail on absent evidence", () => {
	const links = RUNTIME_CAPTURE_JUDGES["ECA-terminal-links"] as (
		r: RuntimeCapture,
	) => string[];

	test("terminal links need an observed delivery for https and for mailto", () => {
		const delivered = clone();
		Object.assign(delivered.shell, {
			yen_terminal_link_https_handoff: "started the default handler",
			yen_terminal_link_mailto_handoff: "started the default handler",
		});
		expect(links(delivered)).toEqual([]);
		for (const value of [
			"not observed",
			"not clicked",
			"started no process",
			undefined,
		]) {
			for (const key of [
				"yen_terminal_link_https_handoff",
				"yen_terminal_link_mailto_handoff",
			]) {
				const r = clone();
				Object.assign(r.shell, {
					yen_terminal_link_https_handoff: "started the default handler",
					yen_terminal_link_mailto_handoff: "started the default handler",
				});
				if (value === undefined) delete r.shell[key];
				else r.shell[key] = value;
				expect(links(r).length).toBeGreaterThan(0);
			}
		}
	});

	test("terminal links need the hand-off record, no stuck process and no unowned holder", () => {
		const base = (): RuntimeCapture & { shell: Record<string, unknown> } => {
			const r = clone();
			Object.assign(r.shell, {
				yen_terminal_link_https_handoff: "started the default handler",
				yen_terminal_link_mailto_handoff: "started the default handler",
			});
			return r;
		};
		const cases: [string, unknown][] = [
			["yen_terminal_link_handoff_recorded", false],
			["yen_terminal_link_handoff_recorded", undefined],
			["yen_terminal_link_handoff_stuck", 1],
			["yen_terminal_link_handoff_stuck", -1],
			["yen_terminal_link_handoff_stuck", undefined],
			["yen_terminal_link_handoff_foreign_holders", 2],
			["yen_terminal_link_handoff_foreign_holders", undefined],
		];
		for (const [key, value] of cases) {
			const r = base();
			if (value === undefined) delete r.shell[key];
			else r.shell[key] = value;
			expect(links(r).length).toBeGreaterThan(0);
		}
	});

	test("the committed record, which observed neither delivery, does not pass", () => {
		expect(links(RECORD).length).toBeGreaterThan(0);
	});

	test("a refusal counts as failing closed only with the documented exit 2", () => {
		for (const exit of [97, 126, 127, 3, 1, -1]) {
			const r = clone();
			r.shell.yen_web_back_window_closed_exit = exit;
			expect(
				webContractFindings(r.shell as RuntimeCapture["shell"], COPY).stateful
					.length,
			).toBeGreaterThan(0);
		}
		expect(webContractFindings(RECORD.shell, COPY).stateful).toEqual([]);
	});

	test("the acknowledged executable is the copy's own executable, never a bare placeholder", () => {
		const bare = clone();
		bare.launch.copy_executable = "<verify-copy>";
		(
			bare.shell.yen_web_status as Record<string, string>
		).acknowledged_executable = "<verify-copy>";
		(
			bare.shell.yen_web_status_after_split as Record<string, string>
		).acknowledged_executable = "<verify-copy>";
		const found = webContractFindings(
			bare.shell as RuntimeCapture["shell"],
			bare.launch.copy_executable,
		);
		expect(found.status.length).toBeGreaterThan(0);
		expect(found.split.length).toBeGreaterThan(0);
		const other = "<verify-copy>/Contents/MacOS/yen";
		expect(
			webContractFindings(
				{
					...RECORD.shell,
					yen_web_status: {
						...RECORD.shell.yen_web_status,
						acknowledged_executable: other,
					},
				},
				other,
			).status.length,
		).toBeGreaterThan(0);
		expect(webContractFindings(RECORD.shell, "").status.length).toBeGreaterThan(
			0,
		);
		expect(webContractFindings(RECORD.shell, COPY).status).toEqual([]);
	});
});

describe("the generator moves a row the capture no longer satisfies back to pending", () => {
	const passing = (): Record<string, unknown> => ({
		id: "ECA-terminal-links",
		status: "pass",
		evidence: "executed",
		candidate_evidence: "rebuild/captures/candidate-runtime.json",
		reference_evidence: "rebuild/captures/reference-runtime.json",
		notes: "old notes",
		check: "signed-app",
	});

	test("a pass row with findings returns to pending, says what was observed and cites no record without link facts", async () => {
		const { reconcileRow } = await import(
			"../scripts/rebuild/13-runtime-capture-rows"
		);
		const next = reconcileRow(passing(), {
			id: "ECA-terminal-links",
			findings: [
				"the https click's delivery to its default handler (recorded: not observed)",
			],
			evidencePath: "rebuild/captures/candidate-runtime.json",
		});
		expect(next?.status).toBe("pending");
		expect(next?.reference_evidence).toBeNull();
		expect(String(next?.notes)).toContain(
			"Not observed: the https click's delivery",
		);
	});

	test("a pending row the capture satisfies passes, and the links row cites no reference record", async () => {
		const { reconcileRow } = await import(
			"../scripts/rebuild/13-runtime-capture-rows"
		);
		const pending = {
			...passing(),
			status: "pending",
			reference_evidence: null,
		};
		const next = reconcileRow(pending, {
			id: "ECA-terminal-links",
			findings: [],
			evidencePath: "rebuild/captures/candidate-runtime.json",
		});
		expect(next?.status).toBe("pass");
		expect(next?.reference_evidence).toBeNull();
		const other = reconcileRow(
			{ ...pending, id: "ECA-web-open" },
			{
				id: "ECA-web-open",
				findings: [],
				evidencePath: "rebuild/captures/candidate-runtime.json",
			},
		);
		expect(other?.reference_evidence).toBe(
			"rebuild/captures/reference-runtime.json",
		);
	});

	test("the notes say what the capture observed, and a generated pending row is renewed but a hand-written one is not", async () => {
		const { reconcileRow } = await import(
			"../scripts/rebuild/13-runtime-capture-rows"
		);
		const judged = {
			id: "ECA-terminal-links",
			findings: [
				"the mailto click's delivery to its default handler (recorded: started no process)",
			],
			evidencePath: "rebuild/captures/candidate-runtime.json",
			observed: "The capture observed the in-YEN half.",
		};
		const next = reconcileRow(passing(), judged);
		expect(String(next?.notes)).toStartWith(
			"Pending: rebuild/captures/candidate-runtime.json does not satisfy the row. The capture observed the in-YEN half. Not observed: the mailto click's",
		);
		const stale = {
			...(next as Record<string, unknown>),
			notes:
				"Pending: rebuild/captures/candidate-runtime.json does not satisfy the row. old",
		};
		expect(reconcileRow(stale, judged)?.notes).toBe(next?.notes);
		expect(reconcileRow(next as Record<string, unknown>, judged)).toBeNull();
		const own = {
			...passing(),
			status: "pending",
			reference_evidence: null,
			notes: "Waiting for a guest.",
		};
		expect(reconcileRow(own, judged)).toBeNull();
	});

	test("an unchanged row is left alone", async () => {
		const { reconcileRow } = await import(
			"../scripts/rebuild/13-runtime-capture-rows"
		);
		const pending = {
			...passing(),
			status: "pending",
			reference_evidence: null,
		};
		expect(
			reconcileRow(pending, {
				id: "ECA-terminal-links",
				findings: ["x"],
				evidencePath: "rebuild/captures/candidate-runtime.json",
			}),
		).toBeNull();
	});
});

const scratch = (label: string) =>
	mkdtempSync(join(tmpdir(), `t279-${label}-`));

function waitUntil(check: () => boolean, ms: number): boolean {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (check()) return true;
		Bun.sleepSync(50);
	}
	return check();
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** A process this test owns: bun waiting, with the given environment. */
function spawnBun(env: Record<string, string>, ignoreTerm = false) {
	const code = ignoreTerm
		? 'process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'
		: "setInterval(()=>{},1000)";
	return Bun.spawn(["bun", "-e", code], {
		env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env },
		stdio: ["ignore", "ignore", "ignore"],
	});
}

describe("fix 1: a signal runs the same cleanup once, then exits non-zero", () => {
	for (const [signal, code] of [
		["SIGTERM", 143],
		["SIGINT", 130],
		["SIGHUP", 129],
	] as const) {
		test(`${signal} to the supervisor ends the waiting harness and runs every step in order`, async () => {
			const dir = scratch("sig");
			try {
				const sup = spawn(
					"bun",
					[
						join(import.meta.dir, "fixtures/capture-cleanup-supervisor.ts"),
						dir,
					],
					{ stdio: "ignore" },
				);
				const exited = new Promise<number | null>((resolve) =>
					sup.on("exit", (c) => resolve(c)),
				);
				expect(waitUntil(() => existsSync(join(dir, "ready")), 20000)).toBe(
					true,
				);
				const childPid = Number(readFileSync(join(dir, "ready"), "utf8"));
				sup.kill(signal);
				expect(await exited).toBe(code);
				expect(
					readFileSync(join(dir, "order"), "utf8").trim().split("\n"),
				).toEqual([...CLEANUP_ORDER]);
				expect(alive(childPid)).toBe(false);
				const plan = JSON.parse(readFileSync(join(dir, "plan.json"), "utf8"));
				for (const step of CLEANUP_ORDER) expect(plan[step].done).toBe(true);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		}, 40000);
	}

	test("a harness that ran its own cleanup leaves the supervisor nothing to run", async () => {
		const dir = scratch("fin");
		try {
			const r = spawnSync(
				"bun",
				[
					join(import.meta.dir, "fixtures/capture-cleanup-supervisor.ts"),
					dir,
					"finish",
				],
				{ encoding: "utf8", timeout: 30000 },
			);
			expect(r.status).toBe(0);
			expect(existsSync(join(dir, "order"))).toBe(false);
			for (const step of CLEANUP_ORDER)
				expect(existsSync(join(dir, `child-${step}`))).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 40000);
});

describe("fix 1: a harness that ends without finishing leaves its steps to the supervisor", () => {
	test("a child that exits after registering gets every step run, in order, and its exit code kept", () => {
		const dir = scratch("exit");
		try {
			const r = spawnSync(
				"bun",
				[
					join(import.meta.dir, "fixtures/capture-cleanup-supervisor.ts"),
					dir,
					"exit",
				],
				{ encoding: "utf8", timeout: 30000 },
			);
			expect(r.status).toBe(3);
			expect(
				readFileSync(join(dir, "order"), "utf8").trim().split("\n"),
			).toEqual([...CLEANUP_ORDER]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 40000);

	test("the normal path refuses steps out of order before running any", () => {
		const dir = scratch("order");
		try {
			const ran: string[] = [];
			const registry = new CleanupRegistry(join(dir, "plan.json"), {});
			for (const step of CLEANUP_ORDER) registry.register(step, {});
			expect(() =>
				registry.runEach([
					["stop-copy", () => ran.push("stop-copy")],
					["end-handoffs", () => ran.push("end-handoffs")],
				]),
			).toThrow("out of order");
			expect(() =>
				registry.runEach([
					["remove-fixture-home", () => ran.push("remove")],
					["restore-domain", () => ran.push("restore")],
				]),
			).toThrow("out of order");
			expect(ran).toEqual([]);
			expect(
				registry.runEach([
					["end-handoffs", () => ran.push("end-handoffs")],
					[
						"stop-copy",
						() => {
							throw new Error("refused");
						},
					],
					["end-sampler", () => ran.push("end-sampler")],
				]),
			).toEqual(["stop-copy: refused"]);
			expect(ran).toEqual(["end-handoffs", "end-sampler"]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("fix 9: every cleanup step is independent", () => {
	test("a step that throws is recorded and every later step still runs", () => {
		const dir = scratch("reg");
		try {
			const ran: string[] = [];
			const registry = new CleanupRegistry(join(dir, "plan.json"), {});
			for (const step of CLEANUP_ORDER) registry.register(step, {});
			const errors = CLEANUP_ORDER.map((step) =>
				registry.run(step, () => {
					ran.push(step);
					if (step === "stop-copy") throw new Error("ESRCH");
				}),
			);
			expect(ran).toEqual([...CLEANUP_ORDER]);
			expect(errors.filter(Boolean)).toEqual(["stop-copy: ESRCH"]);
			expect(registry.firstError()).toBe("stop-copy: ESRCH");
			expect(registry.run("stop-copy", () => ran.push("again"))).toBeNull();
			expect(ran).not.toContain("again");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("after a signal, a throwing step does not stop the later ones and the exit stays non-zero", async () => {
		const dir = scratch("sigfail");
		try {
			writeFileSync(join(dir, "fail"), "stop-copy");
			const sup = spawn(
				"bun",
				[join(import.meta.dir, "fixtures/capture-cleanup-supervisor.ts"), dir],
				{ stdio: "ignore" },
			);
			const exited = new Promise<number | null>((resolve) =>
				sup.on("exit", (c) => resolve(c)),
			);
			expect(waitUntil(() => existsSync(join(dir, "ready")), 20000)).toBe(true);
			sup.kill("SIGTERM");
			expect(await exited).toBe(143);
			expect(
				readFileSync(join(dir, "order"), "utf8").trim().split("\n"),
			).toEqual([...CLEANUP_ORDER]);
			expect(readFileSync(join(dir, "log"), "utf8")).toContain(
				"step=stop-copy by=supervisor error=stop-copy: stop-copy failed on purpose",
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 40000);
});

describe("fix 2 and 3: an owned hand-off still running after the bound fails the run", () => {
	const table: Proc[] = [
		{ pid: 30, ppid: 1, comm: "/A.app/Contents/MacOS/a" },
		{ pid: 31, ppid: 30, comm: "/A.app/Contents/XPCServices/h" },
		{ pid: 40, ppid: 1, comm: "/usr/libexec/other" },
	];

	test("a found pid that still runs is stuck, signaled or not", () => {
		const r = endHandoffs(
			[30],
			table,
			{
				alive: () => true,
				same: () => true,
				term: () => undefined,
				sleep: () => undefined,
				now: (() => {
					let t = 0;
					return () => (t += 1000);
				})(),
			},
			3000,
		);
		expect(r.stuck).toEqual([30]);
		expect(r.ended).toEqual([]);
	});

	test("ESRCH for one pid reads as ended and the others are still signaled and waited for", () => {
		const gone = new Set<number>();
		const signaled: number[] = [];
		let waited = 0;
		const r = endHandoffs(
			[30, 31, 40],
			table,
			{
				alive: (pid) => !gone.has(pid),
				same: () => true,
				term: (pid) => {
					if (pid === 31) {
						gone.add(31);
						throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
					}
					if (pid === 40)
						throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
					signaled.push(pid);
				},
				sleep: () => {
					waited++;
					gone.add(30);
				},
				now: (() => {
					let t = 0;
					return () => (t += 100);
				})(),
			},
			1000,
		);
		expect(signaled).toEqual([30]);
		expect(r.ended.sort()).toEqual([30, 31]);
		expect(r.stuck).toEqual([40]);
		expect(waited).toBeGreaterThan(0);
	});

	test("a pid that is no longer the found process is never signaled and counts as ended", () => {
		const signaled: number[] = [];
		const r = endHandoffs(
			[30],
			table,
			{
				alive: () => true,
				same: () => false,
				term: (pid) => signaled.push(pid),
				sleep: () => undefined,
				now: () => 0,
			},
			0,
		);
		expect(signaled).toEqual([]);
		expect(r).toEqual({ ended: [30], stuck: [] });
	});

	test("a real owned process that ignores SIGTERM is stuck after the bound", () => {
		const child = spawnBun({}, true);
		const pid = child.pid;
		try {
			expect(waitUntil(() => procIdentity(pid) !== null, 5000)).toBe(true);
			Bun.sleepSync(500);
			const id = procIdentity(pid);
			const r = endHandoffs(
				[pid],
				[{ pid, ppid: 1, comm: "bun" }],
				{
					alive,
					same: (p) => sameProcess(id, procIdentity(p)),
					term: (p) => process.kill(p, "SIGTERM"),
					sleep: (ms) => Bun.sleepSync(ms),
					now: () => Date.now(),
				},
				1000,
			);
			expect(r.stuck).toEqual([pid]);
		} finally {
			process.kill(pid, "SIGKILL");
		}
	});
});

describe("fix 4: a hand-off is the run's only on positive proof", () => {
	test("the environment is read by pid: a process with this run's fixture home is owned, one without is not", () => {
		const home = "/tmp/yp1-t279owned";
		const withHome = spawnBun({ CFFIXED_USER_HOME: home });
		const without = spawnBun({ CFFIXED_USER_HOME: "/tmp/yp1-other" });
		try {
			expect(
				waitUntil(
					() => ownedByEnvironment(readEnvironment(withHome.pid), [home]),
					5000,
				),
			).toBe(true);
			expect(readEnvironment(withHome.pid)).toContain(
				`CFFIXED_USER_HOME=${home}`,
			);
			expect(ownedByEnvironment(readEnvironment(without.pid), [home])).toBe(
				false,
			);
		} finally {
			withHome.kill("SIGKILL");
			without.kill("SIGKILL");
		}
	});

	test("an environment that cannot be read is not owned", () => {
		// macOS hides the environment of a platform binary such as /bin/sleep.
		const home = "/tmp/yp1-t279sleep";
		const sleeper = Bun.spawn(["/bin/sleep", "30"], {
			env: { CFFIXED_USER_HOME: home },
			stdio: ["ignore", "ignore", "ignore"],
		});
		try {
			expect(waitUntil(() => procIdentity(sleeper.pid) !== null, 5000)).toBe(
				true,
			);
			expect(ownedByEnvironment(readEnvironment(sleeper.pid), [home])).toBe(
				false,
			);
			expect(ownedByEnvironment(null, [home])).toBe(false);
			expect(readEnvironment(999999)).toBeNull();
			expect(ownedByEnvironment(`x CFFIXED_USER_HOME=${home}2`, [home])).toBe(
				false,
			);
			expect(
				ownedByEnvironment(`x CFFIXED_USER_HOME=${home} Y=1`, [home]),
			).toBe(true);
		} finally {
			sleeper.kill("SIGKILL");
		}
	});

	test("a new holder without the proof is unowned; old pids, the copy's tree and its bundle are neither", () => {
		const table: Proc[] = [
			{ pid: 10, ppid: 1, comm: "/w/YENVerify.app/Contents/MacOS/yenverify" },
			{ pid: 11, ppid: 10, comm: "/usr/bin/login" },
			{ pid: 20, ppid: 1, comm: "/Applications/Old.app/Contents/MacOS/o" },
			{ pid: 50, ppid: 1, comm: "/w/YENVerify.app/Contents/MacOS/zmx" },
			{ pid: 60, ppid: 20, comm: "/bin/zsh" },
			{ pid: 61, ppid: 1, comm: "/Applications/New.app/Contents/MacOS/n" },
			{ pid: 62, ppid: 1, comm: "/usr/bin/find" },
		];
		const r = classifyHolders({
			table,
			before: new Set([10, 11, 20]),
			copyPid: 10,
			copyPaths: ["/w/YENVerify.app/"],
			holds: () => true,
			owned: (pid) => pid === 61,
		});
		expect(r).toEqual({ owned: [61], unowned: [60, 62] });
	});
});

describe("fix 5: a path tell needs exactly one yenverify, the recorded one", () => {
	test("none, another, or two yenverify processes refuse", () => {
		expect(onlyCopyRefusal(500, [500])).toBeNull();
		expect(onlyCopyRefusal(500, [])).toContain("PATH-TELL");
		expect(onlyCopyRefusal(500, [501])).toContain("PATH-TELL");
		expect(onlyCopyRefusal(500, [500, 501])).toContain("PATH-TELL");
		expect(onlyCopyRefusal(0, [500])).toContain("PATH-TELL");
	});
});

describe("fix 6: the work folder and what is unregistered", () => {
	test("operator folders and a folder with other content are refused", () => {
		const home = homedir();
		for (const work of [
			"/",
			"/Applications",
			home,
			"/tmp",
			"/private/tmp",
			realpathSync(tmpdir()),
		])
			expect(captureWorkRefusal(work, home, [])).toContain("WORK-REFUSAL");
		expect(
			captureWorkRefusal("/Users/dev/scratch/s7", home, ["old-run"]),
		).toContain("WORK-REFUSAL");
		expect(captureWorkRefusal("/Users/dev/scratch/s7", home, [])).toBeNull();
	});

	test("only folders this run made are unregistered", () => {
		const work = scratch("made");
		try {
			mkdirSync(join(work, "not-ours"));
			const made = new MadeDirs();
			const a = made.fresh(work, "verify");
			const b = made.fresh(work, "runtime-run");
			expect(made.list()).toEqual([a, b]);
			expect(made.list()).not.toContain(work);
			expect(made.list()).not.toContain(join(work, "not-ours"));
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	});
});

describe("fix 7: a recorded process is signaled only while it is still the same one", () => {
	test("the identity is start time and executable, and a later process differs", () => {
		const a = spawnBun({});
		try {
			expect(waitUntil(() => procIdentity(a.pid) !== null, 5000)).toBe(true);
			const first = procIdentity(a.pid);
			expect(sameProcess(first, procIdentity(a.pid))).toBe(true);
			expect(
				sameProcess(first, { start: "other", comm: first?.comm ?? "" }),
			).toBe(false);
			expect(sameProcess(first, null)).toBe(false);
			expect(sameProcess(null, first)).toBe(false);
		} finally {
			a.kill("SIGKILL");
		}
		expect(waitUntil(() => procIdentity(a.pid) === null, 5000)).toBe(true);
	});

	test("exited and changed entries are left out", () => {
		const signaled: number[] = [];
		const ids = new Map([
			[1, { start: "s1", comm: "/bin/zsh" }],
			[2, { start: "s2", comm: "/x/zmx" }],
			[3, { start: "s3", comm: "/x/zmx" }],
		]);
		stopRecorded(
			[
				{ pid: 1, start: "s1", comm: "/bin/zsh" },
				{ pid: 2, start: "old", comm: "/x/zmx" },
				{ pid: 4, start: "s4", comm: "/bin/sleep" },
				{ pid: 3, start: "s3", comm: "/x/zmx" },
			],
			{
				identity: (pid) => ids.get(pid) ?? null,
				term: (pid) => signaled.push(pid),
			},
		);
		expect(signaled).toEqual([1, 3]);
	});
});

describe("fix 8: the domain export decides present, absent or failed on positive evidence", () => {
	test("exit and contents decide", () => {
		expect(
			domainExportState(0, '<plist version="1.0">\n<dict/>\n</plist>'),
		).toBe("absent");
		expect(
			domainExportState(0, "<plist><dict><key>a</key><true/></dict></plist>"),
		).toBe("present");
		expect(domainExportState(1, "")).toBe("failed");
		expect(
			domainExportState(1, '<plist version="1.0">\n<dict/>\n</plist>'),
		).toBe("failed");
		expect(
			domainExportState(1, "<plist><dict><key>a</key><true/></dict></plist>"),
		).toBe("failed");
		expect(domainExportState(null, "<dict/>")).toBe("failed");
		expect(domainExportState(0, "")).toBe("failed");
	});

	test("a domain that does not exist exports as an empty dictionary with exit 0", () => {
		const dir = scratch("dom");
		try {
			const file = join(dir, "x.plist");
			const domain = `com.yenchat.t279-missing-${process.pid}-${Date.now()}`;
			const r = spawnSync("defaults", ["export", domain, file], {
				encoding: "utf8",
			});
			const xml = spawnSync("plutil", ["-convert", "xml1", "-o", "-", file], {
				encoding: "utf8",
			}).stdout;
			expect(domainExportState(r.status, xml)).toBe("absent");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("record text going forward", () => {
	test("fixture.config is the written config file, every setting line in order", async () => {
		const { FIXTURE_CONFIG, fixtureConfigLines, makeFixture } = await import(
			"../scripts/rebuild/lib/fixture-shell"
		);
		for (const entryShell of ["zsh", "bash"] as const) {
			const fixture = makeFixture({ entryShell });
			try {
				const text = readFileSync(join(fixture.home, FIXTURE_CONFIG), "utf8");
				const lines = fixtureConfigLines(text, (v) =>
					v.split(fixture.home).join("<fixture-home>"),
				);
				expect(lines).toContain("macos-applescript = true");
				expect(lines).toContain(
					"shell-integration-features = cursor:blink,path,title,sudo",
				);
				expect(lines.some((l) => l.startsWith("#") || l === "")).toBe(false);
				expect(lines.join("\n")).not.toContain(fixture.home);
				if (entryShell === "bash")
					expect(lines).toContain(
						"command = direct:/bin/bash --rcfile <fixture-home>/.bashrc",
					);
			} finally {
				rmSync(fixture.home, { recursive: true, force: true });
			}
		}
		expect(
			fixtureConfigLines("# c\n\na = 1\nauto-update = off\n", (v) => v),
		).toEqual(["a = 1", "auto-update = off"]);
	});
});

describe("fix 5 wiring: every Apple Event script to the copy goes through the one-copy check", () => {
	// A wiring guard over the harness text: the check itself is proven above.
	const harness = readFileSync(
		join(import.meta.dir, "../scripts/rebuild/04-capture-runtime.ts"),
		"utf8",
	);
	test("each script builder's call is an argument of pathTell, and osascript runs only there or for the handler lookup", () => {
		const builders =
			/(appCommandScript|appWindowCountScript|appTerminalFocusScript|jxaQuitScript)\(/g;
		const lines = harness.split("\n");
		lines.forEach((line, i) => {
			if (!builders.test(line)) return;
			builders.lastIndex = 0;
			const context = lines.slice(Math.max(0, i - 2), i + 1).join("\n");
			expect(context).toMatch(/pathTell\(/);
		});
		const linkClicks = harness.indexOf("appTerminalLinkClickScripts(");
		expect(harness.slice(linkClicks, linkClicks + 200)).toContain(
			"pathTell(target, script, { must: true })",
		);
		const osascript = lines.filter((l) => l.includes('"osascript"'));
		expect(osascript.length).toBe(3);
		expect(
			osascript.filter(
				(l) =>
					l.includes('mustRun("osascript", args)') ||
					l.includes('run("osascript", args)'),
			).length,
		).toBe(2);
	});
});

describe("the fixture home the cleanup removes", () => {
	test("a folder that is not a fixture home of the capture is refused and stays", () => {
		const other = mkdtempSync(join(realpathSync(tmpdir()), "not-a-fixture-"));
		const runDir = mkdtempSync(join(realpathSync(tmpdir()), "run-"));
		try {
			writeFileSync(join(other, "kept.txt"), "x");
			expect(() =>
				removeFixtureHome({
					home: other,
					out: join(other, "out"),
					runDir,
					keep: false,
				}),
			).toThrow("not a fixture home");
			expect(existsSync(join(other, "kept.txt"))).toBe(true);
		} finally {
			rmSync(other, { recursive: true, force: true });
			rmSync(runDir, { recursive: true, force: true });
		}
	});

	test("a fixture home made under /tmp is removed", () => {
		const home = mkdtempSync("/tmp/yp1-");
		const runDir = mkdtempSync(join(realpathSync(tmpdir()), "run-"));
		try {
			writeFileSync(join(home, "file.txt"), "x");
			removeFixtureHome({ home, out: join(home, "out"), runDir, keep: false });
			expect(existsSync(home)).toBe(false);
		} finally {
			rmSync(home, { recursive: true, force: true });
			rmSync(runDir, { recursive: true, force: true });
		}
	});
});

describe("leak check: a probe shell waiting for probe-go ends with the run", () => {
	/** The stand-in copy and its waiting shell, both started by this test. */
	function startCopy(dir: string) {
		const copy = Bun.spawn(
			["bun", join(import.meta.dir, "fixtures/capture-copy-standin.ts"), dir],
			{ stdio: ["ignore", "ignore", "ignore"] },
		);
		const pidFile = join(dir, "shell.pid");
		const pidText = () =>
			existsSync(pidFile) ? readFileSync(pidFile, "utf8") : "";
		expect(waitUntil(() => /^\s*\d+\s*$/.test(pidText()), 15000)).toBe(true);
		const shellPid = pidIn(pidText());
		expect(waitUntil(() => procIdentity(shellPid) !== null, 5000)).toBe(true);
		return { copy, shellPid, shellId: procIdentity(shellPid) };
	}

	function cleanup(shellPid: number, shellId: ReturnType<typeof procIdentity>) {
		if (sameProcess(shellId, procIdentity(shellPid)))
			process.kill(shellPid, "SIGKILL");
	}

	test("the supervisor's stop-copy ends the copy's waiting shell, recorded or not", async () => {
		const { captureExecutors, recordProc } = await import(
			"../scripts/rebuild/lib/capture-cleanup"
		);
		const dir = scratch("leak");
		const { copy, shellPid, shellId } = startCopy(dir);
		try {
			const stop = captureExecutors()["stop-copy"];
			// Interrupted before probe-go: only the copy is in the plan.
			stop?.({ copy: recordProc(copy.pid), trees: [] });
			expect(waitUntil(() => procIdentity(copy.pid) === null, 5000)).toBe(true);
			expect(procIdentity(shellPid)).toBeNull();
		} finally {
			cleanup(shellPid, shellId);
			rmSync(dir, { recursive: true, force: true });
		}
	}, 60000);

	test("after the copy ends on its own path, the leftovers are counted, then ended", async () => {
		const { endLeftovers, recordProc } = await import(
			"../scripts/rebuild/lib/capture-cleanup"
		);
		const dir = scratch("leak2");
		const { copy, shellPid, shellId } = startCopy(dir);
		try {
			const tree = [recordProc(shellPid)].filter((e) => e !== null);
			copy.kill("SIGTERM");
			expect(waitUntil(() => procIdentity(copy.pid) === null, 5000)).toBe(true);
			const result = endLeftovers(tree, 500, 5000);
			expect(result.leftAfterGrace).toBe(1);
			expect(result.stillRunning).toEqual([]);
			expect(procIdentity(shellPid)).toBeNull();
		} finally {
			cleanup(shellPid, shellId);
			rmSync(dir, { recursive: true, force: true });
		}
	}, 60000);
});
