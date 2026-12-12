// The direct VT pane records (`_docs/16-rebuild.md` → Direct VT pane):
// the committed EFD and VTP sets match their generators, every requirement
// sentence has exactly one row, a proven row needs a check, every effect
// needs a decision, the package keeps no parser or cell grid of its own,
// every library result is checked, the identity answers equal the EID rows,
// and the committed files are private. Offline: no build, no network.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJsonl,
	machinePrivacyContext,
	privacyFindings,
} from "../scripts/lib/rebuild-data";
import {
	effectOutput,
	readEffectInputs,
} from "../scripts/rebuild/94-vt-effect-decisions";
import {
	ARCHIVE_PROBLEM,
	adapterCheckFindings,
	adapterEvidence,
	archiveFindings,
	coverageRecord,
	freshnessFindings,
	ledgerFindings,
	ledgerRows,
	memoryFindings,
	readLedgerInputs,
	sanitizerFindings,
	sourcesDigest,
	strictFindings,
	testBodies,
} from "../scripts/rebuild/95-vt-pane-ledger";
import {
	EFD_ROWS,
	EFFECT_DECISIONS,
	effectFindings,
	sourceDecision,
} from "../scripts/rebuild/lib/vt-pane-effects";
import {
	ADAPTER_COVERAGE,
	type AdapterCoverage,
	controlFindings,
	coverageFindings,
	identityFindings,
	PAN_STATES,
	PLAN_ITEMS,
	panUnexecutedFindings,
	REQUIREMENTS,
	requirementFindings,
	requirementSentences,
	unexecutedFindings,
	VTP_ROWS,
} from "../scripts/rebuild/lib/vt-pane-ledger";
import {
	COVERAGE_FILE,
	declaredTests,
	EVIDENCE_DIR,
	GATED_TESTS,
	inputProblems,
	MEMORY_WORKLOADS,
	memoryRecord,
	ownParserFindings,
	PACKAGE_DIR,
	PACKAGE_LOCAL_ONLY,
	parseMemoryLines,
	parseTestLog,
	REPORT_FILE,
	readInputs,
	readSources,
	runProblems,
	uncheckedResultFindings,
} from "../scripts/rebuild/lib/vt-pane-run";

const ROOT = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const sources = readSources(ROOT, PACKAGE_DIR);
const effectInputs = readEffectInputs(ROOT);
const ledgerInputs = readLedgerInputs(ROOT);

describe("generated sets", () => {
	test("EFD rows match their generator", () => {
		expect(effectOutput(effectInputs)).toBe(read(EFD_ROWS));
	});

	test("VTP rows and adapter coverage match their generator", () => {
		expect(ledgerFindings(ledgerInputs)).toEqual([]);
		expect(canonicalJsonl(ledgerRows(ledgerInputs))).toBe(read(VTP_ROWS));
		expect(coverageRecord(ledgerInputs)).toBe(read(COVERAGE_FILE));
	});
});

describe("requirement sentences", () => {
	const todos = read("_docs/todos.md");
	const sentences = PLAN_ITEMS.flatMap((c) => requirementSentences(todos, c));

	test("each sentence of both plan items has exactly one row", () => {
		// The two items hold 4 and 17 requirement sentences.
		expect(requirementSentences(todos, PLAN_ITEMS[0] as string)).toHaveLength(
			4,
		);
		expect(requirementSentences(todos, PLAN_ITEMS[1] as string)).toHaveLength(
			17,
		);
		expect(coverageFindings(sentences, REQUIREMENTS)).toEqual([]);
	});

	test("an item outside the direct backend entry is not read", () => {
		const item = PLAN_ITEMS[0] as string;
		const outside = `- ${item}\n  Feed the pane.\n\n${todos.replace(`- ${item}`, "- Moved.")}`;
		expect(requirementSentences(outside, item)).toEqual([]);
	});

	test("a missing or doubled row is a finding", () => {
		const doubled = [
			...REQUIREMENTS,
			REQUIREMENTS[3] as (typeof REQUIREMENTS)[0],
		];
		expect(coverageFindings(sentences, doubled)[0]?.problem).toBe(
			"2 rows for this sentence",
		);
		expect(coverageFindings(sentences, REQUIREMENTS.slice(1))[0]?.problem).toBe(
			"0 rows for this sentence",
		);
		const edited = todos.replace(
			"Tick search off the terminal lock",
			"Tick search on the terminal lock",
		);
		const moved = PLAN_ITEMS.flatMap((c) => requirementSentences(edited, c));
		expect(
			coverageFindings(moved, REQUIREMENTS).map((f) => f.problem),
		).toContain("row for a sentence the plan items do not hold");
	});

	test("a proven row without a check fails", () => {
		const known = new Set(["shellOutputIsDrawn"]);
		const base = {
			...(REQUIREMENTS[1] as (typeof REQUIREMENTS)[0]),
			checks: ["shellOutputIsDrawn"],
			negative_controls: [],
		};
		expect(requirementFindings(base, known)).toEqual([]);
		expect(
			requirementFindings({ ...base, checks: [] }, known).map((f) => f.problem),
		).toEqual(["proven without a check"]);
		expect(
			requirementFindings({ ...base, checks: ["noSuchTest"] }, known)[0]
				?.problem,
		).toBe("unknown check noSuchTest");
		expect(
			requirementFindings({ ...base, state: "partial" }, known)[0]?.problem,
		).toBe("partial without a gap and a proving run");
	});

	test("a proven row that still names a gap or a proving run fails", () => {
		const known = new Set(["shellOutputIsDrawn"]);
		const base = {
			...(REQUIREMENTS[1] as (typeof REQUIREMENTS)[0]),
			checks: ["shellOutputIsDrawn"],
			negative_controls: [],
		};
		for (const edit of [{ gap: "open" }, { proving_run: "a later run" }]) {
			expect(
				requirementFindings({ ...base, ...edit }, known).map((f) => f.problem),
			).toEqual(["proven with a gap"]);
		}
	});
});

describe("rows need their tests in the run record", () => {
	const report = JSON.parse(read(`${EVIDENCE_DIR}/report.json`));

	test("every working capability and every proven row's control ran", () => {
		expect(panUnexecutedFindings(PAN_STATES, report.passed_tests)).toEqual([]);
		expect(
			controlFindings(
				REQUIREMENTS,
				report.passed_tests,
				report.negative_controls,
				GATED_TESTS,
			),
		).toEqual([]);
	});

	test("a working capability whose check did not pass fails", () => {
		const cursor = PAN_STATES.find((p) => p.pan === "PAN-cursor");
		expect(cursor?.state).toBe("works");
		const passed = report.passed_tests.filter(
			(t: string) => t !== "blockCursorFillsTheCell",
		);
		expect(panUnexecutedFindings(PAN_STATES, passed)).toEqual([
			{
				where: "PAN-cursor",
				problem: "check blockCursorFillsTheCell did not pass in the report",
			},
		]);
		expect(panUnexecutedFindings(PAN_STATES, null)).toHaveLength(1);
	});

	test("a proven row whose check did not pass in the report fails", () => {
		expect(unexecutedFindings(REQUIREMENTS, report.passed_tests)).toEqual([]);
		const passed = report.passed_tests.filter(
			(t: string) => t !== "negativeControlEndUpdateOnTheQueueIsCaught",
		);
		expect(unexecutedFindings(REQUIREMENTS, passed)).toEqual([]);
		const withoutCheck = report.passed_tests.filter(
			(t: string) => t !== "searchTicksOffTheQueueAndFeedsOnIt",
		);
		expect(
			unexecutedFindings(REQUIREMENTS, withoutCheck).map((f) => f.problem),
		).toEqual([
			"check searchTicksOffTheQueueAndFeedsOnIt did not pass in the report",
		]);
		expect(unexecutedFindings(REQUIREMENTS, null)).toHaveLength(1);
	});

	test("one gated control that was not observed fails by its own name", () => {
		const controls: { test: string; observed: boolean }[] =
			report.negative_controls;
		expect(controls.map((c) => c.test).sort()).toEqual([...GATED_TESTS].sort());
		for (const target of controls) {
			const edited = controls.map((c) =>
				c.test === target.test ? { ...c, observed: false } : c,
			);
			expect(
				controlFindings(
					REQUIREMENTS,
					report.passed_tests,
					edited,
					GATED_TESTS,
				).map((f) => f.problem),
			).toEqual([`negative control ${target.test} is not in the report`]);
		}
	});

	test("a proven row whose negative control is not in the report fails", () => {
		const passed = report.passed_tests.filter(
			(t: string) => t !== "negativeControlEndUpdateOnTheQueueIsCaught",
		);
		expect(
			controlFindings(
				REQUIREMENTS,
				passed,
				report.negative_controls,
				GATED_TESTS,
			).map((f) => f.problem),
		).toEqual([
			"negative control negativeControlEndUpdateOnTheQueueIsCaught is not in the report",
		]);
		// A gated control counts only as an observed control, never as a pass.
		const unobserved = report.negative_controls.map(
			(c: { observed: boolean }) => ({ ...c, observed: false }),
		);
		expect(
			controlFindings(
				REQUIREMENTS,
				report.passed_tests,
				unobserved,
				GATED_TESTS,
			)
				.map((f) => f.problem)
				.sort(),
		).toEqual([
			"negative control negativeControlBypassingTheQueueRaces is not in the report",
			"negative control negativeControlClosingAMonitoredDescriptorTraps is not in the report",
		]);
	});
});

describe("memory workloads", () => {
	const line = (w: string, b: number) =>
		`VTP-MEMORY|workload=${w}|resident_bytes=${b}|image_bytes=0`;
	const log = MEMORY_WORKLOADS.map((w, i) => line(w, 1000 * (i + 1))).join(
		"\n",
	);

	test("the committed record holds every workload from every plain run", () => {
		const report = JSON.parse(read(`${EVIDENCE_DIR}/report.json`));
		expect(memoryFindings(report)).toEqual([]);
		expect(report.memory.comparable).toBe(false);
		expect(report.memory.budget_row).toBe("BUD-memory-after-workload");
	});

	test("memory lines parse, and a run without a workload is refused", () => {
		expect(parseMemoryLines(`noise\n${log}\n`)).toHaveLength(3);
		const record = memoryRecord([parseMemoryLines(log), parseMemoryLines(log)]);
		expect(record.workloads.map((w) => w.resident_bytes)).toEqual([
			[1000, 1000],
			[2000, 2000],
			[3000, 3000],
		]);
		expect(record.comparable).toBe(false);
		expect(record.reason.length).toBeGreaterThan(0);
		expect(() =>
			memoryRecord([parseMemoryLines(log), parseMemoryLines(line("empty", 1))]),
		).toThrow("run 2 reports 0 lines-10000 memory lines");
		expect(() =>
			memoryRecord([parseMemoryLines(`${log}\n${line("empty", 5)}`)]),
		).toThrow("run 1 reports 2 empty memory lines");
	});

	test("a record beside another budget row or of another run count fails", () => {
		const memory = memoryRecord([parseMemoryLines(log)]);
		const run = (label: string) => ({ label, exit: 0, sanitizer_reports: 0 });
		const perWorkload = MEMORY_WORKLOADS.map(
			() => "not one positive resident byte count per plain run",
		);
		expect(
			memoryFindings({
				passed_tests: [],
				runs: [run("run-1")],
				memory: { ...memory, budget_row: "BUD-idle-cpu" },
			}).map((f) => f.problem),
		).toEqual(["not beside the memory budget row"]);
		// One byte count per workload, and two plain runs.
		expect(
			memoryFindings({
				passed_tests: [],
				runs: [run("run-1"), run("run-2"), run("tsan")],
				memory,
			}).map((f) => f.problem),
		).toEqual(perWorkload);
		// The sanitizer run is not a plain run.
		expect(
			memoryFindings({
				passed_tests: [],
				runs: [run("run-1"), run("tsan")],
				memory,
			}),
		).toEqual([]);
		// No plain run at all, and no byte count either.
		const empty = memory.workloads.map((w) => ({ ...w, resident_bytes: [] }));
		expect(
			memoryFindings({
				passed_tests: [],
				runs: [run("tsan")],
				memory: { ...memory, workloads: empty },
			}).map((f) => f.problem),
		).toEqual(perWorkload);
	});

	test("a record with a missing workload, zero bytes or no verdict fails", () => {
		const runs = [{ label: "run-1", exit: 0, sanitizer_reports: 0 }];
		const memory = memoryRecord([parseMemoryLines(log)]);
		const report = (m: typeof memory) => ({
			passed_tests: [],
			runs,
			memory: m,
		});
		expect(memoryFindings(report(memory))).toEqual([]);
		expect(memoryFindings({ passed_tests: [], runs })).toEqual([
			{ where: "memory", problem: "no memory record" },
		]);
		expect(
			memoryFindings(
				report({ ...memory, workloads: memory.workloads.slice(1) }),
			).map((f) => f.problem),
		).toEqual(["workloads lines-10000,print-32mib"]);
		const zero = memory.workloads.map((w) => ({ ...w, resident_bytes: [0] }));
		expect(memoryFindings(report({ ...memory, workloads: zero }))).toHaveLength(
			3,
		);
		expect(
			memoryFindings(report({ ...memory, reason: "" })).map((f) => f.problem),
		).toEqual(["no comparability verdict and reason"]);
	});
});

describe("effect decisions", () => {
	test("all 19 effect options have a decision that the source follows", () => {
		expect(effectInputs.effectOptions).toHaveLength(19);
		expect(effectFindings(effectInputs)).toEqual([]);
	});

	test("an effect without a decision fails", () => {
		const missing = EFFECT_DECISIONS.filter(
			(d) => d.option !== "GHOSTTY_TERMINAL_OPT_BELL",
		);
		expect(effectFindings(effectInputs, missing)).toEqual([
			{ where: "GHOSTTY_TERMINAL_OPT_BELL", problem: "effect has no decision" },
		]);
	});

	test("a decision the source does not follow fails", () => {
		const source = effectInputs.effectsSource.replace(
			/off\(t,\s*GHOSTTY_TERMINAL_OPT_PROGRAM_STATUS/,
			"on(t, GHOSTTY_TERMINAL_OPT_PROGRAM_STATUS",
		);
		expect(sourceDecision(source, "GHOSTTY_TERMINAL_OPT_PROGRAM_STATUS")).toBe(
			"callback",
		);
		expect(
			effectFindings({ ...effectInputs, effectsSource: source }).map(
				(f) => f.problem,
			),
		).toEqual(["decision off, source says callback"]);
	});

	test("the pty write callback must be registered first", () => {
		const source = effectInputs.effectsSource.replace(
			/on\(t,\s*GHOSTTY_TERMINAL_OPT_WRITE_PTY/,
			"on(t, GHOSTTY_TERMINAL_OPT_BELL, x)\n on(t, GHOSTTY_TERMINAL_OPT_WRITE_PTY",
		);
		expect(
			effectFindings({ ...effectInputs, effectsSource: source }).map(
				(f) => f.problem,
			),
		).toContain("the pty write callback is not registered first");
	});
});

describe("source scans", () => {
	test("the package holds no parser or cell grid of its own", () => {
		expect(Object.keys(sources).length).toBeGreaterThan(10);
		expect(ownParserFindings(sources)).toEqual([]);
	});

	test("the scan catches a parser state machine and a cell grid", () => {
		const planted = {
			"yen-vt/Sources/YenVT/Planted.swift":
				"enum ParseState { case ground }\nvar grid: [[CellModel]] = []\nfunc f(b: UInt8) { if b == 0x1b {} }\n",
		};
		expect(ownParserFindings(planted)).toEqual([
			"yen-vt/Sources/YenVT/Planted.swift: an escape-byte comparison",
			"yen-vt/Sources/YenVT/Planted.swift: a parser state enum",
			"yen-vt/Sources/YenVT/Planted.swift: a two-dimensional cell store",
		]);
	});

	test("every library result is checked", () => {
		expect(uncheckedResultFindings(sources)).toEqual([]);
	});

	test("the scan catches a discarded and an unread result", () => {
		const path = "yen-vt/Sources/YenVT/Planted.swift";
		const planted = {
			[path]: [
				"_ = ghostty_terminal_resize(t, 1, 2, 3, 4)",
				"let r = ghostty_terminal_mode_get(t, m, &v)",
				'try vt(ghostty_terminal_reset(t), "reset")',
				"// ghostty_terminal_scroll_viewport(t, x) in a comment",
			].join("\n"),
		};
		expect(uncheckedResultFindings(planted)).toEqual([
			`${path}: discarded result of ghostty_terminal_resize`,
			`${path}: unchecked result of ghostty_terminal_mode_get`,
		]);
	});
});

describe("identity", () => {
	const identity = read("yen-vt/Sources/YenVT/Identity.swift");

	test("the identity answers equal the EID rows", () => {
		expect(identityFindings(identity, ledgerInputs.eid)).toEqual([]);
	});

	test("a changed answer fails", () => {
		const changed = identity.replace(
			"da1Conformance: 62",
			"da1Conformance: 63",
		);
		expect(
			identityFindings(changed, ledgerInputs.eid).map((f) => f.where),
		).toEqual(["EID-da1"]);
		const term = identity.replace(
			'static let term = "xterm-yen"',
			'static let term = "xterm-256color"',
		);
		expect(
			identityFindings(term, ledgerInputs.eid).map((f) => f.where),
		).toEqual(["EID-term"]);
	});
});

describe("run report", () => {
	test("the package input equals the release pin", () => {
		const pin = JSON.parse(read("rebuild/reference.json")).libghostty_vt;
		const inputs = readInputs(ROOT);
		expect(inputProblems(inputs, pin)).toEqual([]);
		expect(
			inputProblems(
				{
					...inputs,
					xcframework: { ...inputs.xcframework, sha256: "0".repeat(64) },
				},
				pin,
			),
		).toEqual(["XCFramework digest differs from the pin"]);
	});

	test("the committed report ran every declared test", () => {
		const report = JSON.parse(read(`${EVIDENCE_DIR}/report.json`));
		const declared = declaredTests(readSources(ROOT, `${PACKAGE_DIR}/Tests`));
		expect(report.declared_tests).toBe(declared.length);
		expect(report.passed_tests.length).toBeGreaterThan(0);
		expect(sanitizerFindings(report)).toEqual([]);
		expect(strictFindings(report)).toEqual([]);
		expect(freshnessFindings(report, sourcesDigest(ROOT))).toEqual([]);
		expect(
			archiveFindings(report, readInputs(ROOT).xcframework.sha256),
		).toEqual([]);
		for (const run of report.runs.filter((r: { label: string }) =>
			r.label.startsWith("run-"),
		)) {
			expect(run.exit).toBe(0);
			expect(run.failed).toBe(0);
			expect(run.passed + run.skipped).toBe(declared.length);
		}
	});

	test("a run with zero tests, a failure or a missing test is not a pass", () => {
		const ok =
			"✔ Test a() passed after 0.1 seconds.\n✔ Test run with 1 test in 1 suite passed after 0.1 seconds.\n";
		expect(runProblems(parseTestLog(ok), ["a"])).toEqual([]);
		expect(runProblems(parseTestLog(""), [])).toEqual([
			"no test summary line",
			"the summary does not say passed",
			"zero tests passed",
		]);
		expect(runProblems(parseTestLog(ok), ["a", "b"])).toEqual(["not run: b"]);
		const failed = `✘ Test b() failed after 0.1 seconds.\n${ok.replace("passed after 0.1 seconds.\n", "passed after 0.1 seconds.\n").replace("1 suite passed", "1 suite failed")}`;
		expect(runProblems(parseTestLog(failed), ["a", "b"])).toEqual([
			"the summary does not say passed",
			"failed: b",
			"not run: b",
		]);
	});

	test("a sanitizer record without a race in its negative control fails", () => {
		const clean = { label: "tsan", exit: 0, sanitizer_reports: 0 };
		const raced = { label: "thread-sanitizer", observed: true };
		const record = (runs: (typeof clean)[], controls: (typeof raced)[]) => ({
			passed_tests: [],
			runs,
			negative_controls: controls,
		});
		expect(sanitizerFindings(record([clean], [raced]))).toEqual([]);
		expect(
			sanitizerFindings(record([clean], [{ ...raced, observed: false }])),
		).toHaveLength(1);
		expect(sanitizerFindings(record([clean], []))).toHaveLength(1);
		expect(
			sanitizerFindings(record([{ ...clean, sanitizer_reports: 1 }], [raced])),
		).toHaveLength(1);
	});

	test("a record without clean strict-libdispatch runs and a trapped control fails", () => {
		const run = {
			label: "run-1",
			exit: 0,
			sanitizer_reports: 0,
			libdispatch_strict: true,
		};
		const trapped = { label: "libdispatch-strict", observed: true };
		const record = (runs: (typeof run)[], controls: (typeof trapped)[]) => ({
			passed_tests: [],
			runs,
			negative_controls: controls,
		});
		expect(strictFindings(record([run], [trapped]))).toEqual([]);
		expect(
			strictFindings(
				record([{ ...run, libdispatch_strict: false }], [trapped]),
			).map((f) => f.problem),
		).toEqual(["no clean run with strict libdispatch"]);
		expect(
			strictFindings(record([{ ...run, exit: 1 }], [trapped])),
		).toHaveLength(1);
		expect(strictFindings(record([], [trapped]))).toHaveLength(1);
		expect(strictFindings(record([run], [])).map((f) => f.problem)).toEqual([
			"the negative control did not trap",
		]);
		expect(strictFindings(null)).toHaveLength(2);
	});

	test("a run record for other package sources is stale", () => {
		const record = { passed_tests: [], runs: [], package_sources_sha256: "a" };
		expect(freshnessFindings(record, "a")).toEqual([]);
		expect(freshnessFindings(record, "b")).toHaveLength(1);
		expect(freshnessFindings({ passed_tests: [], runs: [] }, "a")).toHaveLength(
			1,
		);
		expect(freshnessFindings(null, "a")).toHaveLength(1);
	});

	test("a run record made with another library archive than the pin fails", () => {
		const pinned = readInputs(ROOT).xcframework.sha256;
		expect(ledgerInputs.pinnedArchive).toBe(pinned);
		const record = (sha?: string) => ({
			passed_tests: [],
			runs: [],
			...(sha === undefined ? {} : { artifact: { xcframework_sha256: sha } }),
		});
		const problems = (r: ReturnType<typeof record> | null) =>
			archiveFindings(r, pinned).map((f) => f.problem);
		expect(problems(record(pinned))).toEqual([]);
		expect(problems(record("0".repeat(64)))).toEqual([ARCHIVE_PROBLEM]);
		expect(problems(record())).toEqual([ARCHIVE_PROBLEM]);
		expect(problems(null)).toEqual([ARCHIVE_PROBLEM]);
		// A pin that is no digest never equals a record, even one that names the same text.
		expect(archiveFindings(record(""), "").map((f) => f.problem)).toEqual([
			ARCHIVE_PROBLEM,
		]);
		expect(ARCHIVE_PROBLEM).toBe(
			"the run record was made with another library archive than yen-vt/vt-inputs.json pins; run 93-vt-pane-run.ts again",
		);
	});

	test("the ledger fails when the run record's archive or the pin moves", () => {
		const has = (i: typeof ledgerInputs) =>
			ledgerFindings(i).some((f) => f.problem === ARCHIVE_PROBLEM);
		expect(has(ledgerInputs)).toBe(false);
		expect(has({ ...ledgerInputs, pinnedArchive: "0".repeat(64) })).toBe(true);
		const report = ledgerInputs.report as NonNullable<
			typeof ledgerInputs.report
		>;
		expect(
			has({
				...ledgerInputs,
				report: { ...report, artifact: { xcframework_sha256: "0".repeat(64) } },
			}),
		).toBe(true);
	});
});

describe("adapter operations need their tests in the run record", () => {
	const report = ledgerInputs.report as NonNullable<typeof ledgerInputs.report>;
	const bodies = ledgerInputs.testBodies;
	/** A provided operation that names two tests that call `focus` and assert. */
	const op: AdapterCoverage = {
		adp: "ADP-input.focus",
		coverage: "provided",
		symbols: ["focus"],
		checks: ["focusReportedOnlyInMode1004", "unfocusedCursorIsAHollowBlock"],
		note: "",
	};
	const problems = (
		o: AdapterCoverage,
		r: typeof report | null = report,
		b: Record<string, string> = bodies,
	) => adapterCheckFindings(o, r, b).map((f) => f.problem);

	test("every named test passed, ran in every run and names a symbol", () => {
		expect(
			ADAPTER_COVERAGE.flatMap((a) => adapterCheckFindings(a, report, bodies)),
		).toEqual([]);
		expect(problems(op)).toEqual([]);
		expect(adapterEvidence(op, report, bodies)).toBe("executed");
	});

	test("a named test that did not pass fails", () => {
		const r = {
			...report,
			passed_tests: report.passed_tests.filter(
				(t) => t !== "focusReportedOnlyInMode1004",
			),
		};
		expect(problems(op, r)).toContain(
			`focusReportedOnlyInMode1004 did not pass in ${REPORT_FILE}`,
		);
		expect(adapterEvidence(op, r, bodies)).toBe("source-inspected");
		expect(problems(op, null)).toContain(
			`focusReportedOnlyInMode1004 did not pass in ${REPORT_FILE}`,
		);
	});

	test("a named test that was skipped fails", () => {
		const r = {
			...report,
			skipped_tests: [...(report.skipped_tests ?? []), "mouseSgrPress"],
		};
		const mouse = {
			...op,
			symbols: ["MouseInput"],
			checks: ["mouseSgrPress"],
		};
		expect(problems(mouse, r)).toContain(
			`mouseSgrPress was skipped in ${REPORT_FILE}`,
		);
	});

	test("a run that failed or skipped a test the record does not name fails", () => {
		const runs = report.runs.map((run) =>
			run.label === "run-2"
				? { ...run, failed: 1, passed: (run.passed ?? 0) - 1 }
				: run,
		);
		expect(problems(op, { ...report, runs })).toEqual([
			`run-2 of ${REPORT_FILE} failed or skipped a test outside skipped_tests`,
		]);
		const skipped = report.runs.map((run) =>
			run.label === "tsan" ? { ...run, skipped: (run.skipped ?? 0) + 1 } : run,
		);
		expect(problems(op, { ...report, runs: skipped })).toEqual([
			`tsan of ${REPORT_FILE} failed or skipped a test outside skipped_tests`,
		]);
		expect(problems(op, { ...report, runs: [] })).toEqual([
			`${REPORT_FILE} holds no run`,
		]);
	});

	test.each([
		["a nonzero exit", { exit: 1 }],
		["a failure", { failed: 1 }],
		["one pass fewer", { passed: 103 }],
		["one skip more", { skipped: 3 }],
	])("a run with %s alone fails", (_name, change) => {
		expect(report.runs[0]).toMatchObject({
			exit: 0,
			failed: 0,
			passed: 104,
			skipped: 2,
		});
		const runs = report.runs.map((run) =>
			run.label === "run-1" ? { ...run, ...change } : run,
		);
		expect(problems(op, { ...report, runs })).toEqual([
			`run-1 of ${REPORT_FILE} failed or skipped a test outside skipped_tests`,
		]);
	});

	test("a symbol inside a longer name is not a call", () => {
		const longer = {
			...bodies,
			focusReportedOnlyInMode1004:
				"{\n    #expect(!frame.focused)\n    refocus()\n}",
		};
		expect(
			problems(
				{ ...op, checks: ["focusReportedOnlyInMode1004"] },
				report,
				longer,
			),
		).toEqual(["focusReportedOnlyInMode1004 names none of focus"]);
	});

	test("a name that is not a test function in yen-vt fails", () => {
		expect(problems({ ...op, checks: ["focusIsReported"] })).toEqual([
			"focusIsReported is not a test function in yen-vt/Tests",
			`focusIsReported did not pass in ${REPORT_FILE}`,
		]);
	});

	test("a test whose source names none of the operation's symbols fails", () => {
		expect(problems({ ...op, checks: ["bracketedPaste"] })).toEqual([
			"bracketedPaste names none of focus",
		]);
		// A symbol in a comment is not a call.
		const commented = {
			...bodies,
			fixtureTest: "{\n    // focus is reported\n    #expect(true)\n}",
		};
		expect(
			problems(
				{ ...op, checks: ["fixtureTest"] },
				{
					...report,
					passed_tests: [...report.passed_tests, "fixtureTest"],
					runs: report.runs.map((run) => ({
						...run,
						passed: (run.passed ?? 0) + 1,
					})),
				},
				commented,
			),
		).toEqual(["fixtureTest names none of focus"]);
	});

	test("a symbol only in a block comment is not a call", () => {
		const blocked = {
			...bodies,
			fixtureTest:
				"{\n    /* focus is\n       reported */\n    #expect(true)\n}",
		};
		const withFixture = {
			...report,
			passed_tests: [...report.passed_tests, "fixtureTest"],
			runs: report.runs.map((run) => ({
				...run,
				passed: (run.passed ?? 0) + 1,
			})),
		};
		expect(
			problems({ ...op, checks: ["fixtureTest"] }, withFixture, blocked),
		).toEqual(["fixtureTest names none of focus"]);
	});

	test("a body that runs into the next test is left out", () => {
		// A brace in a string shifts the count, so the body would end at the suite's last brace.
		const found = testBodies({
			"a.swift":
				'@Suite struct S {\n    @Test func first() {\n        let s = "{"\n        #expect(s.count == 1)\n    }\n    @Test func second() { focus() }\n}\n',
		});
		expect(found.first).toBeUndefined();
		expect(found.second).toBe("{ focus() }");
	});

	test("test bodies are the brace-balanced source of each @Test function", () => {
		const found = testBodies({
			"a.swift":
				"@Test func one() throws {\n    let f = { x in x }\n    #expect(f(1) == 1)\n}\n@Test(.enabled(if: true))\nfunc two() { focus() }\nfunc helper() { focus() }\n",
		});
		expect(Object.keys(found).sort()).toEqual(["one", "two"]);
		expect(found.one).toContain("#expect(f(1) == 1)");
		expect(found.two).toBe("{ focus() }");
		expect(testBodies({ "b.swift": "@Test func open() { {" })).toEqual({});
		expect(testBodies({ "c.swift": "@Test func noBody()" })).toEqual({});
	});

	test("only a provided operation with a check that passes every rule is executed", () => {
		expect(adapterEvidence({ ...op, checks: [] }, report, bodies)).toBe(
			"source-inspected",
		);
		expect(
			adapterEvidence({ ...op, coverage: "partial" }, report, bodies),
		).toBe("source-inspected");
		const record = JSON.parse(coverageRecord(ledgerInputs)) as {
			operations: {
				id: string;
				coverage: string;
				evidence: string;
				checks: string[];
			}[];
		};
		const executed = record.operations.filter((o) => o.evidence === "executed");
		expect(
			executed.every((o) => o.coverage === "provided" && o.checks.length > 0),
		).toBe(true);
		expect(
			record.operations
				.filter((o) => o.coverage === "partial")
				.map((o) => o.evidence),
		).not.toContain("executed");
	});

	test("the ledger fails when an operation's named test leaves the run record", () => {
		const r = {
			...report,
			passed_tests: report.passed_tests.filter((t) => t !== "mouseSgrPress"),
		};
		expect(ledgerFindings({ ...ledgerInputs, report: r })).toContainEqual({
			where: "ADP-input.mouse",
			problem: `mouseSgrPress did not pass in ${REPORT_FILE}`,
		});
	});
});

describe("privacy", () => {
	function files(dir: string): string[] {
		const out: string[] = [];
		for (const name of readdirSync(join(ROOT, dir))) {
			if (PACKAGE_LOCAL_ONLY.includes(name)) continue;
			const rel = `${dir}/${name}`;
			if (statSync(join(ROOT, rel)).isDirectory()) out.push(...files(rel));
			else out.push(rel);
		}
		return out;
	}

	test("committed pane files carry no home path, user, host or email", () => {
		const all = [
			...files(PACKAGE_DIR),
			...files(EVIDENCE_DIR),
			EFD_ROWS,
			VTP_ROWS,
		];
		expect(all.length).toBeGreaterThan(20);
		const ctx = machinePrivacyContext();
		const findings = all.flatMap((path) =>
			privacyFindings(readFileSync(join(ROOT, path), "latin1"), path, ctx),
		);
		expect(findings).toEqual([]);
	});

	test("the privacy check catches a planted home path", () => {
		const planted = privacyFindings(
			"cwd=/Users/someone/x",
			"planted",
			machinePrivacyContext(),
		);
		expect(planted.length).toBeGreaterThan(0);
	});
});
