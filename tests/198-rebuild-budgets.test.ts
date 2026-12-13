import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	canonicalJsonl,
	type Row,
	readRegistry,
	sha256,
	validateRowSetFile,
} from "../scripts/lib/rebuild-data";
import {
	onlyCopyProblem,
	RUNTIME_CONFIG,
	runtimeOpenEnv,
} from "../scripts/rebuild/83-budget-runtime";
import {
	DISK_FLOOR_EXIT,
	DISK_WATCHDOG,
	limiterFrom,
	loadMaxFrom,
	onlyTestWrittenPaths,
	otherCpuMaxFrom,
} from "../scripts/rebuild/lib/budget-host";
import {
	BUDGETS,
	type BudgetRun,
	budgetRow,
	closesBudget,
	coverageFindings,
	measuredRowFindings,
	measurementFor,
	RECORD_PATH,
	type RunFile,
	rowFindings,
	stageOf,
	stopThreshold,
} from "../scripts/rebuild/lib/budget-model";
import {
	applyUserCache,
	codeLines,
	committedFindings,
	declaredHarness,
	deriveBudgets,
	fileDigest,
	gitEarlierVersion,
	HARNESS_FILES,
	ROWS_PATH,
	readRunFiles,
	runFileFindings,
	swiftCompilerField,
} from "../scripts/rebuild/lib/budget-record";
import {
	countsUnderRecount,
	RECOUNT_RULE,
	type Recount,
	recountRunFile,
} from "../scripts/rebuild/lib/budget-recount";
import {
	type UserCacheRecord,
	userCacheSummary,
} from "../scripts/rebuild/lib/budget-user-cache";
import {
	type Fixture,
	makeFixture,
} from "../scripts/rebuild/lib/fixture-shell";
import {
	fixtureEnvironment,
	sharedMacTemplate,
} from "../scripts/rebuild/lib/isolated-launch";

// Phase 1 of the rebuild plan (_docs/todos.md, "Build YEN directly on
// libghostty") sets acceptance budgets before the engine changes: cold and warm
// builds, a one-file UI edit, an upstream bump, patch interventions, app and
// DMG sizes, launch, key latency, scrolling, memory, idle CPU, owned lines of
// non-product code and upstream commits triaged per bump, with bundled tools
// reported apart from the engine and zmx counted in every total. Each budget
// needs a repeatable workload, host load, run count, range, a named limiter and
// a numeric stop threshold on the regress side. _docs/16-rebuild.md →
// Acceptance budgets owns the rules. The record says `harness` before any
// timing row has run, `partial` while some rows are still pending (the runtime
// rows wait for the operator to unlock the screen), and `measured` when none
// is; only `measured` closes the checkbox, and this suite says which it saw.

const repoRoot = process.cwd();
const PLAN_SENTENCE_ITEMS = [
	"cold build",
	"warm build",
	"one-file UI edit",
	"upstream bump",
	"patch interventions",
	"app size",
	"DMG size",
	"launch",
	"key latency",
	"scrolling",
	"memory",
	"idle CPU",
	"owned lines of non-product code",
	"upstream commits triaged per bump",
];

function committedRows(): Row[] {
	return readFileSync(join(repoRoot, ROWS_PATH), "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as Row);
}

function record(): {
	stage: string;
	row_set: { sha256: string; rows: number };
	harness: Record<string, string>;
	runs: Record<string, { sha256: string; path: string }>;
	rollback_window: { status: string; duration: string; signals: unknown[] };
} {
	return JSON.parse(readFileSync(join(repoRoot, RECORD_PATH), "utf8"));
}

/** A measured row edited in a copy, for the negative controls. */
function measured(rows: Row[], patch: Partial<Row>): Row {
	const base = rows.find((r) => r.status === "measured");
	if (!base) throw new Error("no measured row");
	return { ...base, ...patch };
}

function run(index: number, value: number, load = 1): BudgetRun {
	return {
		index,
		reported: true,
		load_before: [load, 1, 1],
		load_after: [load, 1, 1],
		values: { "launch-first-window": value },
		errors: 0,
		receipt: "",
	};
}

function runFile(runs: BudgetRun[], limiter = true): RunFile {
	return {
		family: "runtime",
		label: "measured",
		evidence: "executed",
		harness: { script: "scripts/rebuild/83-budget-runtime.ts", sha256: "x" },
		cores: 18,
		runs,
		limiters: limiter
			? { "launch-first-window": { limiter: "CPU", evidence: "probe" } }
			: {},
		blocked: {},
		notes: [],
	};
}

const launchDef = BUDGETS.find((d) => d.key === "launch-first-window");
if (!launchDef) throw new Error("no launch budget");

describe("rebuild acceptance budgets: committed data", () => {
	test("the set is registered and valid", () => {
		const spec = readRegistry(repoRoot).sets.find((s) => s.name === "budgets");
		expect(spec?.id_prefix).toBe("BUD");
		if (!spec) return;
		expect(validateRowSetFile(repoRoot, spec).findings).toEqual([]);
	});

	test("the rows and record are exactly what the run files derive", () => {
		const derived = deriveBudgets(repoRoot);
		expect(derived.findings).toEqual([]);
		expect(committedFindings(repoRoot, derived)).toEqual([]);
	});

	test("the record holds the digest of the set, each run file and each harness file", () => {
		const rec = record();
		const text = readFileSync(join(repoRoot, ROWS_PATH), "utf8");
		expect(rec.row_set.sha256).toBe(sha256(text));
		expect(rec.row_set.rows).toBe(committedRows().length);
		const digest = fileDigest(repoRoot);
		for (const path of HARNESS_FILES)
			expect(rec.harness[path]).toBe(digest(path));
		for (const { path, sha256: sum } of Object.values(rec.runs))
			expect(sum).toBe(digest(path));
	});

	test("every committed run file is a measured run of its own script, unchanged in code", () => {
		expect(
			runFileFindings(
				readRunFiles(repoRoot),
				fileDigest(repoRoot),
				(p) => readFileSync(join(repoRoot, p), "utf8"),
				gitEarlierVersion(repoRoot),
				declaredHarness(repoRoot),
			),
		).toEqual([]);
		// Without the recount's declaration a code change to 82 fails the file.
		expect(
			runFileFindings(
				readRunFiles(repoRoot),
				fileDigest(repoRoot),
				(p) => readFileSync(join(repoRoot, p), "utf8"),
				gitEarlierVersion(repoRoot),
			).some((f) => f.includes("changed after the runs")),
		).toBe(true);
	});

	test("every budget the plan sentence names has a row, and tools and zmx have their own", () => {
		const rows = committedRows();
		for (const item of PLAN_SENTENCE_ITEMS)
			expect(rows.some((r) => r.plan_item === item)).toBe(true);
		expect(coverageFindings(rows)).toEqual([]);
		for (const family of ["sizes", "build"])
			for (const scope of ["bundled-tools", "zmx"])
				expect(rows.some((r) => r.family === family && r.scope === scope)).toBe(
					true,
				);
	});

	test("the stage is honest about which rows hold results", () => {
		const rows = committedRows();
		const rec = record();
		expect(rec.stage).toBe(stageOf(rows));
		expect(rowFindings(rows, rec.stage)).toEqual([]);
		const count = (status: string) =>
			rows.filter((r) => r.status === status).length;
		const pending = rows.filter((r) => r.status === "pending");
		// partial and harness still have a row with no measurement.
		// incomplete has none pending, and a measured or waived row does not close.
		if (rec.stage === "measured" || rec.stage === "incomplete")
			expect(pending).toEqual([]);
		else {
			expect(pending.length).toBeGreaterThan(0);
			for (const r of pending) expect(String(r.status_reason)).not.toBe("");
		}
		if (rec.stage === "incomplete")
			expect(rows.some((row) => !closesBudget(row))).toBe(true);
		process.stdout.write(
			`RAN|budgets|stage=${rec.stage} rows=${rows.length} measured=${count("measured")} blocked=${count("blocked")} inconclusive=${count("inconclusive")} pending=${pending.length} waived=${count("waived")}${rec.stage === "measured" ? "" : " (measurements incomplete; the Phase 1 checkbox stays open)"}\n`,
		);
	});

	test("the zmx pin bump is waived and the rollback window is closed", () => {
		const row = committedRows().find(
			(r) => r.id === "BUD-bump-zmx-upstream-commits",
		);
		expect(row?.status).toBe("waived");
		expect(row?.status_reason).toBe("operator: no limit");
		expect(row?.stop_threshold).toBeNull();
		expect(row?.runs).toBe(1);
		expect(closesBudget(row as Row)).toBe(true);
		expect(closesBudget({ ...row, status_reason: "invented" } as Row)).toBe(
			false,
		);
		expect(closesBudget({ ...row, stop_threshold: 18 } as Row)).toBe(false);
		const window = record().rollback_window;
		expect(window.status).toBe("decided: no observation window");
		expect(window.duration).toBe(
			"none; update everyone when the release is ready",
		);
		expect(window.signals).toEqual([]);
	});

	test("the stage names what ran: harness, partial, incomplete or measured", () => {
		const rows = committedRows();
		const timing = (status: string) =>
			rows.map((r) =>
				r.family === "build" || r.family === "runtime" ? { ...r, status } : r,
			);
		expect(stageOf(timing("pending"))).toBe("harness");
		const runtimePending = rows.map((r) =>
			r.family === "build"
				? { ...r, status: "measured" }
				: r.family === "runtime"
					? { ...r, status: "pending" }
					: r,
		);
		expect(stageOf(runtimePending)).toBe("partial");
		const none = rows.map((r, index) =>
			index === 0 ? { ...r, status: "blocked", stop_threshold: null } : r,
		);
		// Nothing pending is not enough: a blocked row has no threshold.
		expect(stageOf(none)).toBe("incomplete");
		// The reviewer's forgery: one closed row turned inconclusive with no
		// threshold. It must not read as measured, and claiming so must fail.
		const forged = rows.map((r, index) =>
			index === 0 ? { ...r, status: "inconclusive", stop_threshold: null } : r,
		);
		expect(stageOf(forged)).toBe("incomplete");
		const claimed = rowFindings(forged, "measured");
		expect(claimed.some((f) => f.includes("rows say incomplete"))).toBe(true);
		expect(
			claimed.some((f) =>
				f.includes("without an owner and a numeric stop threshold"),
			),
		).toBe(true);
		// Only every row measured, owned and with a threshold is measured.
		const all = rows.map((r) => ({
			...r,
			status: "measured",
			owner: "o",
			stop_threshold: 1,
		}));
		expect(stageOf(all)).toBe("measured");
		expect(stageOf([...all.slice(1), { ...all[0], owner: "" } as Row])).toBe(
			"incomplete",
		);
		// Pending rows are allowed in partial and refused in measured.
		expect(
			rowFindings(runtimePending, "partial").some((f) =>
				f.includes("pending in the measured stage"),
			),
		).toBe(false);
		expect(
			rowFindings(runtimePending, "measured").some((f) =>
				f.includes("pending in the measured stage"),
			),
		).toBe(true);
	});

	test("every measured row has runs, a range, a load, a limiter and a threshold on the regress side", () => {
		for (const r of committedRows().filter((x) => x.status === "measured"))
			expect(measuredRowFindings(r)).toEqual([]);
	});
});

describe("rebuild acceptance budgets: negative controls", () => {
	const rows = committedRows();

	test("a plan budget without a row fails", () => {
		const without = rows.filter((r) => r.plan_item !== "idle CPU");
		expect(coverageFindings(without)).toContain(
			'no row for the plan budget "idle CPU"',
		);
	});

	test("missing bundled-tools or zmx rows fail", () => {
		expect(
			coverageFindings(rows.filter((r) => r.scope !== "bundled-tools")).some(
				(f) => f.includes("bundled-tools"),
			),
		).toBe(true);
		expect(
			coverageFindings(rows.filter((r) => r.scope !== "zmx")).some((f) =>
				f.includes("zmx"),
			),
		).toBe(true);
	});

	test("a measured row with four runs fails", () => {
		const r = measured(rows, { runs: 4, values: [1, 2, 3, 4] });
		expect(measuredRowFindings(r).some((f) => f.includes("runs below 5"))).toBe(
			true,
		);
	});

	test("a measured row without a range, a load or a limiter fails", () => {
		expect(
			measuredRowFindings(measured(rows, { range: null })).some((f) =>
				f.includes("no range"),
			),
		).toBe(true);
		expect(
			measuredRowFindings(measured(rows, { host_load: null })).some((f) =>
				f.includes("host load"),
			),
		).toBe(true);
		expect(
			measuredRowFindings(measured(rows, { limiter: "" })).some((f) =>
				f.includes("no limiter"),
			),
		).toBe(true);
	});

	test("a stop threshold on the improving side of the median fails", () => {
		const r = measured(rows, {});
		const wrong =
			r.direction === "lower"
				? (r.median as number) - 1
				: (r.median as number) + 1;
		expect(
			measuredRowFindings({ ...r, stop_threshold: wrong }).some((f) =>
				f.includes("regress side"),
			),
		).toBe(true);
	});

	test("a pending row in the measured stage fails, and so does a pending row with a threshold", () => {
		const pending: Row = {
			...measured(rows, {}),
			status: "pending",
			stop_threshold: null,
			evidence: "unverified",
			status_reason: "x",
		};
		expect(
			rowFindings([...rows, pending], "measured").some((f) =>
				f.includes("pending in the measured stage"),
			),
		).toBe(true);
		expect(
			rowFindings([{ ...pending, stop_threshold: 3 }], "harness").some((f) =>
				f.includes("has a stop threshold"),
			),
		).toBe(true);
	});

	test("a hand-edited median makes the committed set differ from the derivation", () => {
		const derived = deriveBudgets(repoRoot);
		const edited = derived.rows.map((r) =>
			r.status === "measured" ? { ...r, median: 1 } : r,
		);
		expect(canonicalJsonl(edited)).not.toBe(derived.rowsText);
	});

	test("a smoke run file, or one whose script changed, is refused", () => {
		const files = readRunFiles(repoRoot);
		const [family, entry] = [...files][0] ?? [];
		if (!family || !entry) throw new Error("no run file committed");
		const smoke = new Map([
			[family, { ...entry, file: { ...entry.file, label: "smoke" as const } }],
		]);
		expect(
			runFileFindings(smoke, fileDigest(repoRoot)).some((f) =>
				f.includes("smoke"),
			),
		).toBe(true);
		expect(
			runFileFindings(files, () => "changed").some((f) =>
				f.includes("measure again"),
			),
		).toBe(true);
	});

	test("fewer than five runs, or no limiter, gives an inconclusive row with no threshold", () => {
		const four = budgetRow(
			launchDef,
			measurementFor(
				launchDef,
				runFile([1, 2, 3, 4].map((v, i) => run(i, v))),
				"f",
			),
		);
		expect(four.status).toBe("inconclusive");
		expect(four.stop_threshold).toBeNull();
		const noLimiter = budgetRow(
			launchDef,
			measurementFor(
				launchDef,
				runFile(
					[1, 2, 3, 4, 5].map((v, i) => run(i, v)),
					false,
				),
				"f",
			),
		);
		expect(noLimiter.status).toBe("inconclusive");
	});

	test("a wide runtime range is waived only for the keys the operator named", () => {
		const keyDef = BUDGETS.find((d) => d.key === "key-latency-send-key");
		if (!keyDef) throw new Error("no key budget");
		const fileFor = (key: string, values: number[]): RunFile => ({
			family: "runtime",
			label: "measured",
			evidence: "executed",
			harness: { script: "scripts/rebuild/83-budget-runtime.ts", sha256: "x" },
			cores: 18,
			runs: values.map((value, index) => run(index, value)),
			limiters: { [key]: { limiter: "CPU", evidence: "probe" } },
			blocked: {},
			notes: [],
		});
		const withKey = (key: string, values: number[]): RunFile => {
			const file = fileFor(key, values);
			file.runs = file.runs.map((sample, index) => ({
				...sample,
				values: { [key]: values[index] ?? 0 },
			}));
			return file;
		};
		const wide = budgetRow(
			keyDef,
			measurementFor(keyDef, withKey(keyDef.key, [6, 6, 6, 10, 10]), "f"),
		);
		expect(wide.status).toBe("waived");
		expect(wide.stop_threshold).toBeNull();
		expect(wide.values).toEqual([6, 6, 6, 10, 10]);
		expect(wide.status_reason).toBe(
			"operator: no stop; the measured range is wider than the tolerated regression",
		);
		expect(closesBudget(wide)).toBe(true);
		const tight = budgetRow(
			keyDef,
			measurementFor(keyDef, withKey(keyDef.key, [9, 9.1, 9.2, 9.2, 9.3]), "f"),
		);
		expect(tight.status).toBe("measured");
		expect(tight.stop_threshold).not.toBeNull();
		const short = budgetRow(
			keyDef,
			measurementFor(keyDef, withKey(keyDef.key, [6, 6, 6, 6]), "f"),
		);
		expect(short.status).toBe("inconclusive");
		const launchWide = budgetRow(
			launchDef,
			measurementFor(
				launchDef,
				runFile([100, 100, 100, 400, 400].map((v, i) => run(i, v))),
				"f",
			),
		);
		expect(launchWide.status).toBe("inconclusive");
	});

	test("five clean runs give the threshold the stated rule computes", () => {
		const r = budgetRow(
			launchDef,
			measurementFor(
				launchDef,
				runFile([300, 310, 320, 330, 360].map((v, i) => run(i, v))),
				"f",
			),
		);
		expect(r.status).toBe("measured");
		expect(r.median).toBe(320);
		expect(r.range).toEqual([300, 360]);
		// launch tolerates 20% or 50 ms, whichever is larger, beyond the worst run.
		expect(r.stop_threshold).toBe(432);
		// A spread of 100 ms is wider than the 80 ms it should catch: no threshold.
		const noisy = budgetRow(
			launchDef,
			measurementFor(
				launchDef,
				runFile([300, 310, 320, 330, 400].map((v, i) => run(i, v))),
				"f",
			),
		);
		expect(noisy.status).toBe("inconclusive");
		expect(noisy.stop_threshold).toBeNull();
		expect(String(noisy.status_reason)).toContain(
			"wider than the tolerated regression",
		);
		expect(stopThreshold("higher", 100, { relative: 0.2, absolute: 1 })).toBe(
			80,
		);
	});

	test("a run with errors is not counted", () => {
		const runs = [1, 2, 3, 4, 5].map((v, i) => run(i, v));
		(runs[0] as BudgetRun).errors = 1;
		expect(measurementFor(launchDef, runFile(runs), "f")?.values.length).toBe(
			4,
		);
	});

	test("a limiter names the step's own process, never another program on the host", () => {
		const summary = {
			samples: 10,
			seconds: 10,
			cpu_percent_mean: 300,
			cpu_percent_peak: 400,
			cores: 18,
			top: [
				{ command: "btop", cpu_percent_mean: 99 },
				{ command: "zig", cpu_percent_mean: 60 },
			],
			disk_mb_per_s_mean: 5,
			disk_mb_per_s_peak: 9,
		};
		const own = limiterFrom(summary, ["zig"]);
		expect(own.limiter).toContain("zig");
		expect(own.limiter).not.toContain("btop");
		expect(own.evidence.startsWith("probe run, not reported")).toBe(true);
		const busy = limiterFrom(
			{ ...summary, top: [{ command: "zig", cpu_percent_mean: 120 }] },
			["zig"],
		);
		expect(busy.limiter.startsWith("CPU in zig")).toBe(true);
		const cores = limiterFrom({ ...summary, cpu_percent_mean: 1500 }, ["zig"]);
		expect(cores.limiter.startsWith("CPU across cores")).toBe(true);
	});

	test("only another session's test writes make a runtime run inconclusive", () => {
		expect(
			onlyTestWrittenPaths([
				".config/yen/ide/evidence",
				".config/yen/ide/evidence/pr-123-20261206T100701Z.md",
				".config/yen/ide/timeline.log",
				".config/yen/ide/profiles/run.log",
			]),
		).toBe(true);
		// Any other changed path, or none, is not this case.
		expect(onlyTestWrittenPaths([])).toBe(false);
		expect(
			onlyTestWrittenPaths([
				".config/yen/ide/timeline.log",
				".config/yen/config.yen",
			]),
		).toBe(false);
		expect(onlyTestWrittenPaths([".config/yen/ide/evidence/pr-124-x.md"])).toBe(
			false,
		);
		expect(onlyTestWrittenPaths([".config/yen/ide/lsp/state.json"])).toBe(
			false,
		);
	});

	test("the disk watchdog stops a step below the floor and passes one above it", () => {
		const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: "/usr/bin:/bin" };
		const watch = (floorKb: number, ...cmd: string[]) =>
			spawnSync(
				"/bin/bash",
				["-c", DISK_WATCHDOG, "watchdog", String(floorKb), ...cmd],
				{ env, encoding: "utf8" },
			);
		const started = Date.now();
		const stopped = watch(Number.MAX_SAFE_INTEGER, "/bin/sleep", "30");
		expect(stopped.status).toBe(DISK_FLOOR_EXIT);
		expect(stopped.stderr).toContain("DISK_FLOOR");
		expect(Date.now() - started).toBeLessThan(10000);
		const passed = watch(1, "/bin/sh", "-c", "exit 3");
		expect(passed.status).toBe(3);
		expect(watch(1, "/usr/bin/true").status).toBe(0);
	});

	test("the watchdog counts other work outside the step's own process tree only", () => {
		const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: "/usr/bin:/bin" };
		// The step itself keeps one core busy for about 4 s: two polls. Its busy
		// child runs yes through a uniquely named link, which ps reports as the
		// command's path, because another test file or session may run
		// /usr/bin/yes at the same time, and that one is other work.
		const own = mkdtempSync(join(tmpdir(), "budget-own-"));
		const yes = join(own, "budget-own-busy");
		symlinkSync("/usr/bin/yes", yes);
		const busy = spawnSync(
			"/bin/bash",
			[
				"-c",
				DISK_WATCHDOG,
				"watchdog",
				"1",
				"/bin/sh",
				"-c",
				`'${yes}' > /dev/null & y=$!; /bin/sleep 4; kill $y`,
			],
			{ env, encoding: "utf8" },
		);
		rmSync(own, { recursive: true, force: true });
		expect(busy.status).toBe(0);
		const load = loadMaxFrom(busy.stderr);
		expect(Number.isFinite(load)).toBe(true);
		expect(load).toBeGreaterThanOrEqual(0);
		const other = otherCpuMaxFrom(busy.stderr);
		expect(Number.isFinite(other)).toBe(true);
		// The step's own busy child never reaches its "other" line.
		const lines = busy.stderr
			.split("\n")
			.filter((l) => l.startsWith("BUDGET_OTHER"));
		expect(lines.length).toBeGreaterThanOrEqual(1);
		for (const line of lines) expect(line).not.toContain("budget-own-busy:");
	});

	test("the watchdog keeps a child the step orphaned as the step's own", () => {
		const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: "/usr/bin:/bin" };
		// The subshell that starts the busy child exits at once, so the child's
		// parent is launchd while it stays in the step's process group. A step
		// that ends leaves such a child for an instant, and a poll that lands
		// then must not report the step's own work as other work.
		const own = mkdtempSync(join(tmpdir(), "budget-orphan-"));
		const yes = join(own, "budget-orphan-busy");
		symlinkSync("/usr/bin/yes", yes);
		const pidFile = join(own, "pid");
		const busy = spawnSync(
			"/bin/bash",
			[
				"-c",
				DISK_WATCHDOG,
				"watchdog",
				"1",
				"/bin/sh",
				"-c",
				`( '${yes}' > /dev/null & echo $! > '${pidFile}' ); /bin/sleep 4; kill "$(/bin/cat '${pidFile}')"`,
			],
			{ env, encoding: "utf8" },
		);
		rmSync(own, { recursive: true, force: true });
		expect(busy.status).toBe(0);
		const lines = busy.stderr
			.split("\n")
			.filter((l) => l.startsWith("BUDGET_OTHER"));
		expect(lines.length).toBeGreaterThanOrEqual(1);
		for (const line of lines) expect(line).not.toContain("budget-orphan-busy:");
	});

	test("the load parsers read the highest sample and report none as NaN", () => {
		const stderr =
			"BUDGET_LOAD 3.1\nnoise\nBUDGET_LOAD 4.25\nBUDGET_OTHER 120 x:90\nBUDGET_OTHER 410\n";
		expect(loadMaxFrom(stderr)).toBe(4.25);
		expect(otherCpuMaxFrom(stderr)).toBe(410);
		expect(loadMaxFrom("")).toBeNaN();
		expect(otherCpuMaxFrom("BUDGET_LOAD 2")).toBeNaN();
	});

	test("a run file survives a comment-only change to its script and fails on a code change", () => {
		const script = "scripts/rebuild/82-budget-build.ts";
		const ran = "// old header\nconst a = 1;\n";
		const ranSha = "sha-of-ran";
		const files = new Map([
			[
				"build" as const,
				{
					file: {
						family: "build",
						label: "measured",
						harness: { script, sha256: ranSha },
						runs: [],
					} as unknown as RunFile,
					path: "rebuild/budget-runs/build.json",
					text: "",
				},
			],
		]);
		const digest = () => "sha-of-now";
		const earlier = (_: string, sha: string) => (sha === ranSha ? ran : null);
		const check = (now: string) =>
			runFileFindings(files, digest, () => now, earlier);
		expect(check("// corrected header\n\nconst a = 1;\n")).toEqual([]);
		expect(check("// old header\nconst a = 2;\n")[0]).toContain(
			"changed after the runs",
		);
		// No committed version with the recorded digest: never accepted.
		expect(
			runFileFindings(
				files,
				digest,
				() => ran,
				() => null,
			)[0],
		).toContain("changed after the runs");
		expect(codeLines("  // c\n\nx;\n")).toBe("x;");
	});

	test("the Swift compiler field reads swift-frontend from the probe evidence", () => {
		const row = (key: string, evidence: string | null) =>
			({ id: `BUD-${key}`, limiter_evidence: evidence }) as Row;
		expect(
			swiftCompilerField(
				row(
					"build-edit-app",
					"top swift-frontend 3813%, 4 other processes 90%",
				),
			),
		).toEqual({
			ran: true,
			cpu_percent_mean: 3813,
			source: "probe-run sampler, mean CPU of swift-frontend during the step",
		});
		expect(swiftCompilerField(row("build-warm-app", "top zig 100%"))?.ran).toBe(
			false,
		);
		expect(
			swiftCompilerField(row("build-cold-app", "swift-frontend 10%")),
		).toBeNull();
		expect(swiftCompilerField(row("build-edit-app", null))).toBeNull();
	});

	test("cold rows need a clean per-user cache scan; other rows do not", () => {
		const row = (key: string) =>
			({ id: `BUD-${key}`, status: "measured", stop_threshold: 10 }) as Row;
		const clean = {
			compiled: { files: 0, folders: [] },
		} as unknown as UserCacheRecord;
		const dirty = {
			compiled: { files: 2, folders: ["org.llvm.clang"] },
		} as unknown as UserCacheRecord;
		const rows = [row("build-cold-app"), row("build-warm-app")];
		expect(applyUserCache(rows, clean, true).map((r) => r.status)).toEqual([
			"measured",
			"measured",
		]);
		const flagged = applyUserCache(rows, dirty, true);
		expect(flagged.map((r) => r.status)).toEqual(["inconclusive", "measured"]);
		expect(flagged[0]?.stop_threshold).toBeNull();
		expect(applyUserCache(rows, null, true)[0]?.status).toBe("inconclusive");
		expect(applyUserCache(rows, null, false)[0]?.status).toBe("measured");
	});

	test("the cache scan names only developer-tool folders and finds compiled files", () => {
		const s = userCacheSummary([
			{ top: "com.apple.DeveloperTools", name: "x.sdkstatcache", bytes: 10 },
			{ top: "org.llvm.clang", name: "Foo-1.pcm", bytes: 5 },
			{ top: "com.example.someapp", name: "a.db", bytes: 7 },
			{ top: "com.example.other", name: "b.o", bytes: 1 },
		]);
		expect(s.tool_folders.map((f) => f.name)).toEqual([
			"com.apple.DeveloperTools",
			"org.llvm.clang",
		]);
		expect(JSON.stringify(s)).not.toContain("example");
		expect(s.other).toEqual({ folders: 2, files: 2, bytes: 8 });
		expect(s.compiled).toEqual({
			files: 2,
			folders: ["org.llvm.clang", "other"],
		});
	});

	test("the recount forgives only the peak-rule drop, and never counts the probe", () => {
		const drop = " dropped=other-work-677pct-above-400pct";
		const r = (index: number, errors: number, receipt: string) => ({
			...run(index, 300),
			reported: false,
			errors,
			receipt,
		});
		expect(countsUnderRecount(r(1, 1, `RAN|x${drop}`))).toBe(true);
		expect(countsUnderRecount(r(1, 0, "RAN|x"))).toBe(true);
		// The probe never counts, whatever its errors.
		expect(countsUnderRecount(r(0, 0, "RAN|x"))).toBe(false);
		// Any other error still does not count: another marker, a second
		// error beside the drop, or the drop marker not at the end.
		expect(
			countsUnderRecount(r(1, 1, "RAN|x dropped=no-other-work-sample")),
		).toBe(false);
		expect(countsUnderRecount(r(1, 2, `RAN|x${drop}`))).toBe(false);
		expect(countsUnderRecount(r(1, 1, `RAN|x${drop} failed=step`))).toBe(false);
	});

	test("a recounted row whose range exceeds its tolerance is inconclusive with no threshold", () => {
		const drop = " dropped=other-work-900pct-above-400pct";
		// Run 0 is the probe; runs 1 to 6 carry values 300..400 (spread 100 ms,
		// wider than the tolerated 20% of 400 = 80 ms).
		const runs = [0, 300, 310, 320, 330, 350, 400].map((v, i) => ({
			...run(i, v),
			reported: false,
			errors: 1,
			receipt: `RAN|x${drop}`,
		}));
		const recount = {
			rule: RECOUNT_RULE,
			runs: runs.map((x) => ({
				index: x.index,
				other_cpu_start: 200,
				other_cpu_mean: 300,
				other_cpu_peak: 900,
				polls: 10,
			})),
			limiters: {
				"launch-first-window": { limiter: "CPU", evidence: "probe" },
			},
		} as unknown as Recount;
		const view = recountRunFile(runFile(runs), recount);
		expect(view.runs.map((x) => x.reported)).toEqual([
			false,
			true,
			true,
			true,
			true,
			true,
			true,
		]);
		const row = budgetRow(launchDef, measurementFor(launchDef, view, "f"));
		expect(row.runs).toBe(6);
		expect(row.status).toBe("inconclusive");
		expect(row.stop_threshold).toBeNull();
		expect(String(row.status_reason)).toContain(
			"wider than the tolerated regression",
		);
		expect(
			(row.host_load as Record<string, unknown>)
				.other_work_cpu_percent_mean_range,
		).toEqual([300, 300]);
	});
});

describe("rebuild acceptance budgets: runtime launch isolation", () => {
	const template = sharedMacTemplate(join(import.meta.dir, ".."));
	const extras = {
		BUD_OUT: "",
		BUD_KEYS: "40",
		YEN_P1_RUN: "token",
	};

	function withFixture(body: (fixture: Fixture) => void): void {
		const fixture = makeFixture();
		try {
			const config = fixtureEnvironment(template, fixture.home)
				.YEN_CONFIG_PATH as string;
			writeFileSync(config, RUNTIME_CONFIG);
			body(fixture);
		} finally {
			rmSync(fixture.home, { recursive: true, force: true });
		}
	}

	function envOf(args: string[]): Record<string, string> {
		const env: Record<string, string> = {};
		for (let i = 0; i < args.length; i += 2) {
			expect(args[i]).toBe("--env");
			const pair = args[i + 1] as string;
			const at = pair.indexOf("=");
			env[pair.slice(0, at)] = pair.slice(at + 1);
		}
		return env;
	}

	test("the committed isolation list names the fourteen shared-Mac variables", () => {
		expect(Object.keys(template).sort()).toEqual([
			"CFFIXED_USER_HOME",
			"HOME",
			"XDG_CACHE_HOME",
			"XDG_CONFIG_HOME",
			"XDG_STATE_HOME",
			"YEN_AGENTS_STATE_DIR",
			"YEN_CLAUDE_BIN",
			"YEN_CONFIG_PATH",
			"YEN_IDE_LSP_SOCKET_DIR",
			"YEN_IDE_STATE_DIR",
			"YEN_SESSIONS_DIR",
			"YEN_TOKEN_USAGE_REPORT",
			"YEN_UPDATE_STATE_FILE",
			"ZDOTDIR",
		]);
	});

	test("a launch carries every listed variable inside the fixture home", () => {
		withFixture((fixture) => {
			const env = envOf(
				runtimeOpenEnv(template, fixture, { ...extras, BUD_OUT: fixture.out }),
			);
			for (const name of Object.keys(template)) {
				const value = env[name] as string;
				expect(
					value === fixture.home || value.startsWith(`${fixture.home}/`),
				).toBe(true);
			}
			expect(env.ZDOTDIR).toBe(fixture.zdotdir);
			expect(env.YEN_P1_RUN).toBe("token");
		});
	});

	test("negative control: a home outside the fixture folder is refused", () => {
		withFixture((fixture) => {
			const outside = { ...fixture, home: "/Users/dev" };
			expect(() => runtimeOpenEnv(template, outside, extras)).toThrow(
				"is not a fixture home",
			);
		});
	});

	test("negative control: one variable overridden to a path outside is refused", () => {
		withFixture((fixture) => {
			expect(() =>
				runtimeOpenEnv(template, fixture, {
					...extras,
					XDG_CACHE_HOME: "/Users/dev/Library/Caches",
				}),
			).toThrow("XDG_CACHE_HOME points outside the fixture home");
		});
	});

	test("negative control: a missing config file is refused", () => {
		withFixture((fixture) => {
			rmSync(
				fixtureEnvironment(template, fixture.home).YEN_CONFIG_PATH as string,
			);
			expect(() => runtimeOpenEnv(template, fixture, extras)).toThrow(
				"YEN_CONFIG_PATH names no file",
			);
		});
	});

	test("negative control: a config without auto-update = off is refused", () => {
		withFixture((fixture) => {
			writeFileSync(
				fixtureEnvironment(template, fixture.home).YEN_CONFIG_PATH as string,
				"window-save-state = never\n",
			);
			expect(() => runtimeOpenEnv(template, fixture, extras)).toThrow(
				"auto-update = off",
			);
		});
	});

	test("the key step refuses when another yenverify process runs", () => {
		expect(onlyCopyProblem(4242, [4242])).toBe("");
		expect(onlyCopyProblem(4242, [4242, 5151])).toContain("5151");
		expect(onlyCopyProblem(4242, [])).toContain("none");
	});
});
