// The slice 7 fix round of the runtime capture harness: cleanup on signals,
// the one-copy check, the work folder, and what the row generator does with a
// capture that fails a row (`_docs/16-rebuild.md` → Captures).
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { reconcileRow } from "../scripts/rebuild/13-runtime-capture-rows";
import {
	CLEANUP_ORDER,
	CleanupRegistry,
	removeFixtureHome,
} from "../scripts/rebuild/lib/capture-cleanup";
import {
	captureWorkRefusal,
	domainExportState,
	exportDomainState,
	MadeDirs,
	onlyCopyRefusal,
	procIdentity,
	restoreVerifyDomain,
	sameProcess,
	stopRecorded,
} from "../scripts/rebuild/lib/capture-safety";
import { pidIn } from "./fixtures/pid";

// A loaded Mac takes seconds to start each program.
setDefaultTimeout(120_000);

describe("the generator moves a row the capture no longer satisfies back to pending", () => {
	const RECORD = "rebuild/captures/guest/candidate-runtime.json";
	const row = (over: Record<string, unknown> = {}) => ({
		id: "ECA-reload",
		status: "pass",
		evidence: "executed",
		candidate_evidence: RECORD,
		notes: "old notes",
		check: "signed-app",
		...over,
	});
	const judged = (findings: string[]) => ({
		id: "ECA-reload",
		findings,
		evidencePath: RECORD,
		provisional: false,
	});
	const exited = "yen reload exited 0, not 1";

	test("a pass row with findings returns to pending and lists them", () => {
		const next = reconcileRow(row(), judged([exited]));
		expect(next?.status).toBe("pending");
		expect(String(next?.notes)).toStartWith(
			`Pending: ${RECORD} does not satisfy the row. Not observed: ${exited}.`,
		);
	});

	test("a generated pending row is renewed and a hand-written one is not", () => {
		const next = reconcileRow(row(), judged([exited])) as Record<
			string,
			unknown
		>;
		const stale = {
			...next,
			notes: `Pending: ${RECORD} does not satisfy the row. old`,
		};
		expect(reconcileRow(stale, judged([exited]))?.notes).toBe(next.notes);
		expect(reconcileRow(next, judged([exited]))).toBeNull();
		expect(
			reconcileRow(
				row({ status: "pending", notes: "Waiting for a guest." }),
				judged([exited]),
			),
		).toBeNull();
	});
});

const scratchRoot = mkdtempSync(join(realpathSync(tmpdir()), "t279-"));
afterAll(() => rmSync(scratchRoot, { recursive: true, force: true }));
const scratch = (label: string) => mkdtempSync(join(scratchRoot, `${label}-`));

/** Whether `check` came true within 60 s. */
function waitUntil(check: () => boolean): boolean {
	const end = Date.now() + 60_000;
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

/** The pid that a program writes to `path` once it is ready. */
function pidWhenReady(path: string): number {
	const text = () => (existsSync(path) ? readFileSync(path, "utf8") : "");
	expect(waitUntil(() => /^\s*\d+\s*$/.test(text()))).toBe(true);
	return pidIn(text());
}

const SUPERVISOR = join(
	import.meta.dir,
	"fixtures/capture-cleanup-supervisor.ts",
);
const orderOf = (dir: string) =>
	readFileSync(join(dir, "order"), "utf8").trim().split("\n");

/** Sends the signal to a supervisor whose harness waits 60 s; its exit code, and the harness's pid. */
async function signaled(dir: string, signal: NodeJS.Signals) {
	const sup = spawn("bun", [SUPERVISOR, dir], { stdio: "ignore" });
	const exited = new Promise<number | null>((resolve) =>
		sup.on("exit", (c) => resolve(c)),
	);
	const ready = join(dir, "ready");
	let harness = 0;
	try {
		harness = pidWhenReady(ready);
	} finally {
		sup.kill(signal);
		await exited;
	}
	const itsOwnEnd = statSync(ready).mtimeMs + 60_000;
	expect(Date.now()).toBeLessThan(itsOwnEnd);
	return { harness, code: await exited };
}

describe("a signal runs the same cleanup once, then exits non-zero", () => {
	test.each([
		["SIGTERM", 143],
		["SIGINT", 130],
		["SIGHUP", 129],
	] as const)(
		"%s to the supervisor ends the waiting harness and runs every step in order",
		async (signal, code) => {
			const dir = scratch("sig");
			const ended = await signaled(dir, signal);
			expect(ended.code).toBe(code);
			expect(orderOf(dir)).toEqual([...CLEANUP_ORDER]);
			expect(alive(ended.harness)).toBe(false);
			const plan = JSON.parse(readFileSync(join(dir, "plan.json"), "utf8"));
			for (const step of CLEANUP_ORDER) expect(plan[step].done).toBe(true);
		},
	);

	test("a harness that ran its own cleanup leaves the supervisor nothing to run", () => {
		const dir = scratch("fin");
		expect(spawnSync("bun", [SUPERVISOR, dir, "finish"]).status).toBe(0);
		expect(existsSync(join(dir, "order"))).toBe(false);
		for (const step of CLEANUP_ORDER)
			expect(existsSync(join(dir, `child-${step}`))).toBe(true);
	});
});

describe("a harness that ends without finishing leaves its steps to the supervisor", () => {
	test("a child that exits after registering gets every step run, in order, and its exit code kept", () => {
		const dir = scratch("exit");
		expect(spawnSync("bun", [SUPERVISOR, dir, "exit"]).status).toBe(3);
		expect(orderOf(dir)).toEqual([...CLEANUP_ORDER]);
	});

	test("the normal path refuses steps out of order before running any", () => {
		const dir = scratch("order");
		const ran: string[] = [];
		const registry = new CleanupRegistry(join(dir, "plan.json"), {});
		for (const step of CLEANUP_ORDER) registry.register(step, {});
		expect(() =>
			registry.runEach([
				["restore-domain", () => ran.push("restore")],
				["stop-copy", () => ran.push("stop-copy")],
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
				[
					"stop-copy",
					() => {
						throw new Error("refused");
					},
				],
				["restore-domain", () => ran.push("restore-domain")],
			]),
		).toEqual(["stop-copy: refused"]);
		expect(ran).toEqual(["restore-domain"]);
	});
});

describe("every cleanup step is independent", () => {
	test("a step that throws is recorded and every later step still runs", () => {
		const dir = scratch("reg");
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
	});

	test("after a signal, a throwing step does not stop the later ones and the exit stays non-zero", async () => {
		const dir = scratch("sigfail");
		writeFileSync(join(dir, "fail"), "stop-copy");
		expect((await signaled(dir, "SIGTERM")).code).toBe(143);
		expect(orderOf(dir)).toEqual([...CLEANUP_ORDER]);
		expect(readFileSync(join(dir, "log"), "utf8")).toContain(
			"step=stop-copy by=supervisor error=stop-copy: stop-copy failed on purpose",
		);
	});
});

describe("a path tell needs exactly one yenverify, the recorded one", () => {
	test("none, another, or two yenverify processes refuse", () => {
		expect(onlyCopyRefusal(500, [500])).toBeNull();
		expect(onlyCopyRefusal(500, [])).toContain("PATH-TELL");
		expect(onlyCopyRefusal(500, [501])).toContain("PATH-TELL");
		expect(onlyCopyRefusal(500, [500, 501])).toContain("PATH-TELL");
		expect(onlyCopyRefusal(0, [500])).toContain("PATH-TELL");
	});
});

describe("the work folder and what is unregistered", () => {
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
		const made = new MadeDirs();
		const a = made.fresh(work, "verify");
		const b = made.fresh(work, "runtime-run");
		expect(made.list()).toEqual([a, b]);
	});
});

describe("a recorded process is signaled only while it is still the same one", () => {
	test("the identity is start time and executable, and a later process differs", () => {
		const a = Bun.spawn(["/bin/sleep", "600"]);
		try {
			expect(waitUntil(() => procIdentity(a.pid) !== null)).toBe(true);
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
		expect(waitUntil(() => procIdentity(a.pid) === null)).toBe(true);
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

/** A property list as `plutil -convert xml1` writes it. */
const plist = (entries: string): string =>
	`<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t${entries}\n</dict>\n</plist>\n`;

describe("the domain export decides present, absent or failed on positive evidence", () => {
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

	test("a domain whose only value is an empty dictionary is present", () => {
		expect(domainExportState(0, plist("<key>recent</key>\n\t<dict/>"))).toBe(
			"present",
		);
	});

	test("a domain that does not exist exports as an empty dictionary with exit 0", () => {
		const dir = scratch("dom");
		const file = join(dir, "x.plist");
		const domain = `com.yenchat.t279-missing-${process.pid}-${Date.now()}`;
		const r = spawnSync("defaults", ["export", domain, file], {
			encoding: "utf8",
		});
		const xml = spawnSync("plutil", ["-convert", "xml1", "-o", "-", file], {
			encoding: "utf8",
		}).stdout;
		expect(domainExportState(r.status, xml)).toBe("absent");
	});
});

describe("the preferences after a run", () => {
	const DOMAIN = "com.example.app";
	/** A `defaults` that keeps each domain as a file and refuses an import when `broken` is there. */
	const DEFAULTS = `#!/bin/sh
d="$(dirname "$0")/domains"; f="$d/$2.plist"
case "$1" in
export) if [ -f "$f" ]; then cp "$f" "$3"; else cp "$d/empty" "$3"; fi ;;
import) [ ! -e "$d/broken" ] && cp "$3" "$f" ;;
delete) [ -f "$f" ] && rm "$f" ;;
esac
`;

	function withDefaults(
		run: (paths: { stored: string; backup: string; broken: string }) => void,
	): void {
		const dir = scratch("defaults");
		const path = process.env.PATH;
		try {
			mkdirSync(join(dir, "domains"));
			writeFileSync(join(dir, "defaults"), DEFAULTS, { mode: 0o755 });
			writeFileSync(
				join(dir, "domains/empty"),
				'<plist version="1.0"><dict/></plist>',
			);
			process.env.PATH = `${dir}:${path}`;
			run({
				stored: join(dir, "domains", `${DOMAIN}.plist`),
				backup: join(dir, "backup.plist"),
				broken: join(dir, "domains/broken"),
			});
		} finally {
			process.env.PATH = path;
		}
	}

	const before = plist("<key>recent</key>\n\t<dict/>");
	const after = plist("<key>changed</key>\n\t<true/>");

	test("come back when the only value is an empty dictionary", () => {
		withDefaults(({ stored, backup }) => {
			writeFileSync(stored, before);
			const state = exportDomainState(backup, DOMAIN);
			writeFileSync(stored, after);
			expect(state).not.toBe("failed");
			expect(
				restoreVerifyDomain(backup, state as "present" | "absent", DOMAIN),
			).toBe(true);
			expect(readFileSync(stored, "utf8")).toBe(before);
		});
	});

	test("that cannot be imported are reported as not back, so the caller names the backup", () => {
		withDefaults(({ stored, backup, broken }) => {
			writeFileSync(stored, before);
			expect(exportDomainState(backup, DOMAIN)).toBe("present");
			writeFileSync(broken, "");
			expect(restoreVerifyDomain(backup, "present", DOMAIN)).toBe(false);
			expect(readFileSync(backup, "utf8")).toBe(before);
		});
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
				expect(lines).toContain("shell-integration-features = sudo");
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

describe("the fixture home the cleanup removes", () => {
	test("a folder that is not a fixture home of the capture is refused and stays", () => {
		const other = scratch("not-a-fixture");
		const runDir = scratch("run");
		writeFileSync(join(other, "kept.txt"), "x");
		expect(() =>
			removeFixtureHome({
				home: other,
				out: join(other, "out"),
				runDir,
			}),
		).toThrow("not a fixture home");
		expect(existsSync(join(other, "kept.txt"))).toBe(true);
	});

	test("a fixture home made under /tmp is removed", () => {
		const home = mkdtempSync("/tmp/yp1-");
		const runDir = scratch("run");
		try {
			writeFileSync(join(home, "file.txt"), "x");
			removeFixtureHome({ home, out: join(home, "out"), runDir });
			expect(existsSync(home)).toBe(false);
		} finally {
			rmSync(home, { recursive: true, force: true });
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
		const shellPid = pidWhenReady(join(dir, "shell.pid"));
		expect(waitUntil(() => procIdentity(shellPid) !== null)).toBe(true);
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
			expect(waitUntil(() => procIdentity(copy.pid) === null)).toBe(true);
			expect(procIdentity(shellPid)).toBeNull();
		} finally {
			cleanup(shellPid, shellId);
		}
	});

	test("after the copy ends on its own path, the leftovers are counted, then ended", async () => {
		const { endLeftovers, recordProc } = await import(
			"../scripts/rebuild/lib/capture-cleanup"
		);
		const dir = scratch("leak2");
		const { copy, shellPid, shellId } = startCopy(dir);
		try {
			const tree = [recordProc(shellPid)].filter((e) => e !== null);
			copy.kill("SIGTERM");
			expect(waitUntil(() => procIdentity(copy.pid) === null)).toBe(true);
			const result = endLeftovers(tree, 500, 30_000);
			expect(result.leftAfterGrace).toBe(1);
			expect(result.stillRunning).toEqual([]);
			expect(procIdentity(shellPid)).toBeNull();
		} finally {
			cleanup(shellPid, shellId);
		}
	});
});
