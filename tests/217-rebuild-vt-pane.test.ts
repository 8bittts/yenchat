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
	coverageRecord,
	freshnessFindings,
	ledgerFindings,
	ledgerRows,
	readLedgerInputs,
	sanitizerFindings,
	sourcesDigest,
	strictFindings,
} from "../scripts/rebuild/95-vt-pane-ledger";
import {
	EFD_ROWS,
	EFFECT_DECISIONS,
	effectFindings,
	sourceDecision,
} from "../scripts/rebuild/lib/vt-pane-effects";
import {
	CHECKBOXES,
	coverageFindings,
	identityFindings,
	REQUIREMENTS,
	requirementFindings,
	requirementSentences,
	VTP_ROWS,
} from "../scripts/rebuild/lib/vt-pane-ledger";
import {
	COVERAGE_FILE,
	declaredTests,
	EVIDENCE_DIR,
	inputProblems,
	ownParserFindings,
	PACKAGE_DIR,
	PACKAGE_LOCAL_ONLY,
	parseTestLog,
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
	const sentences = CHECKBOXES.flatMap((c) => requirementSentences(todos, c));

	test("each sentence of both checkboxes has exactly one row", () => {
		// The two checkboxes hold 4 and 17 requirement sentences.
		expect(requirementSentences(todos, CHECKBOXES[0] as string)).toHaveLength(
			4,
		);
		expect(requirementSentences(todos, CHECKBOXES[1] as string)).toHaveLength(
			17,
		);
		expect(coverageFindings(sentences, REQUIREMENTS)).toEqual([]);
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
		const moved = CHECKBOXES.flatMap((c) => requirementSentences(edited, c));
		expect(
			coverageFindings(moved, REQUIREMENTS).map((f) => f.problem),
		).toContain("row for a sentence the checkboxes do not hold");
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
