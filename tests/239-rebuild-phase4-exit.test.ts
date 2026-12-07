import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARCHIVE_PROBLEM } from "../scripts/rebuild/95-vt-pane-ledger";
import { exitFindings, exitOutput } from "../scripts/rebuild/97-phase4-exit";
import { sourcesFinding } from "../scripts/rebuild/lib/direct-app";
import {
	decide,
	decisionFindings,
	EXIT_RECORD,
	type ExitRow,
	type Question,
	ROWS_FILE,
	RULE,
	ruleFindings,
	STOP_RULE,
	type State,
} from "../scripts/rebuild/lib/phase4-exit";
import { freshnessFindings } from "../scripts/rebuild/lib/phase4-exit-fresh";
import {
	citationFindings,
	inputFileFindings,
	overrideFindings,
	readExitInputs,
} from "../scripts/rebuild/lib/phase4-exit-inputs";
import {
	allExitRows,
	type ExitInputs,
	replayVtcIds,
	stateOf,
	UNTESTED,
	VTC_ROWS,
	ZMX_EXPERIMENT,
} from "../scripts/rebuild/lib/phase4-exit-rows";

// The Phase 4 exit rule as data (_docs/16-rebuild.md → Phase 4 exit
// decision): proceed only when every row is met, keep the extracted host when
// a row is not met, and stay undecided while a row is pending. The generator
// fails closed on a record that says proceed while a row is open, a record
// that differs from the rows, an input of another pin or other sources than
// the tree's, and a citation of a record or row that does not exist.

const root = process.cwd();
const temps: string[] = [];
afterAll(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/** A fixture row: one input of one question in one state. */
function row(id: string, question: Question, state: State): ExitRow {
	return {
		evidence: "executed",
		field: "state",
		id: `PFE-${question}.${id}`,
		input: id,
		needs: state === "met" ? null : "fixture",
		owner: "_docs/16-rebuild.md",
		question,
		record: "rebuild/rows/fixture.jsonl",
		state,
		value: state,
		who: state === "met" ? "none" : "agent",
	};
}

const allMet = (): ExitRow[] => [
	row("A", "coverage", "met"),
	row("B", "maintenance", "met"),
	row("C", "budgets", "met"),
];

/**
 * A copy of the tree at `root` whose entries are symlinks, except the paths
 * in `changes`: a string replaces the file's text and null leaves it out.
 */
function fixture(changes: Record<string, string | null>): string {
	const dir = mkdtempSync(join(tmpdir(), "yen-239-"));
	temps.push(dir);
	fillFixture(dir, "", changes);
	return dir;
}

/** One folder of the fixture: a changed file, a folder that holds one, or a symlink. */
function fillFixture(
	dir: string,
	rel: string,
	changes: Record<string, string | null>,
): void {
	for (const name of readdirSync(join(root, rel))) {
		const child = rel ? `${rel}/${name}` : name;
		const text = changes[child];
		if (child in changes) {
			if (typeof text === "string") writeFileSync(join(dir, child), text);
		} else if (Object.keys(changes).some((p) => p.startsWith(`${child}/`))) {
			mkdirSync(join(dir, child));
			fillFixture(dir, child, changes);
		} else symlinkSync(join(root, child), join(dir, child));
	}
}

const committed = (path: string) => readFileSync(join(root, path), "utf8");
const problems = (findings: { where: string; problem: string }[]) =>
	findings.map((f) => `${f.where}: ${f.problem}`);

describe("the committed decision", () => {
	test("equals a fresh computation from the tree, with no finding", () => {
		const out = exitOutput(root);
		expect(out.rowsText).toBe(committed(ROWS_FILE));
		expect(out.recordText).toBe(committed(EXIT_RECORD));
		expect(problems(exitFindings(root, out, true))).toEqual([]);
	});
});

describe("the owner doc and the plan", () => {
	test("state the outcome and the row counts of the committed record", () => {
		const record = JSON.parse(committed(EXIT_RECORD));
		const c = record.counts;
		expect(record.outcome).toBe("undecided");
		expect(committed("_docs/16-rebuild.md")).toContain(
			`The outcome is \`undecided\`: of ${c.rows} rows, ${c.by_state.met} are met, none is not met, and ${c.by_state.pending} are pending.`,
		);
		expect(committed("_docs/todos.md")).toContain(
			`computes \`undecided\` from ${c.rows} \`PFE\` rows, with ${c.by_state.met} met, ${c.by_state["not-met"]} not met and ${c.by_state.pending} pending`,
		);
	});
});

describe("the outcome", () => {
	test("is proceed only when every row of every question is met", () => {
		expect(decide(allMet())).toEqual({
			outcome: "proceed",
			held_by: [],
			unanswered: [],
		});
	});

	test("is undecided while a row is pending, and names that row", () => {
		const rows = [...allMet(), row("D", "coverage", "pending")];
		const d = decide(rows);
		expect(d.outcome).toBe("undecided");
		expect(d.held_by).toEqual([
			{
				question: "coverage",
				state: "pending",
				who: "agent",
				rows: ["PFE-coverage.D"],
			},
		]);
	});

	test("is keep-extracted-host when a row is not met, held by the not-met rows only", () => {
		const rows = [
			...allMet(),
			row("D", "coverage", "pending"),
			row("E", "budgets", "not-met"),
		];
		const d = decide(rows);
		expect(d.outcome).toBe("keep-extracted-host");
		expect(d.held_by.flatMap((h) => h.rows)).toEqual(["PFE-budgets.E"]);
	});

	test("is undecided when a question has no row", () => {
		const d = decide([row("A", "coverage", "met"), row("C", "budgets", "met")]);
		expect(d.outcome).toBe("undecided");
		expect(d.unanswered).toEqual(["maintenance"]);
	});

	test("reads a value it does not know as pending, never met", () => {
		expect(stateOf("proven", ["proven"])).toBe("met");
		expect(stateOf("fail", ["pass"], ["fail"])).toBe("not-met");
		expect(stateOf("passed", ["pass"], ["fail"])).toBe("pending");
		expect(stateOf(undefined, ["pass"])).toBe("pending");
		expect(stateOf(1, ["1"])).toBe("pending");
	});
});

describe("the record rules", () => {
	const rows = [...allMet(), row("D", "maintenance", "pending")];
	const derived = decide(rows);

	test("a record that says proceed while a row is pending fails", () => {
		const found = problems(
			decisionFindings({ outcome: "proceed", held_by: [] }, rows),
		);
		expect(
			found.some((p) => p.includes("proceed while 1 rows are not met")),
		).toBe(true);
	});

	test("a record that differs from the outcome the rows give fails", () => {
		const found = problems(
			decisionFindings(
				{ outcome: "keep-extracted-host", held_by: derived.held_by },
				rows,
			),
		);
		expect(found).toEqual([
			`${EXIT_RECORD}: outcome keep-extracted-host, but the rows give undecided`,
		]);
	});

	test("a record held by other rows than the rows give fails", () => {
		const found = problems(
			decisionFindings({ outcome: "undecided", held_by: [] }, rows),
		);
		expect(found).toEqual([
			`${EXIT_RECORD}: held_by does not name the rows that hold the outcome`,
		]);
	});

	test("the generator fails on a committed record that says proceed", () => {
		const record = JSON.parse(committed(EXIT_RECORD));
		const fix = fixture({
			[EXIT_RECORD]: JSON.stringify({ ...record, outcome: "proceed" }),
		});
		const found = problems(exitFindings(fix, exitOutput(fix), true));
		expect(found.some((p) => p.includes("proceed while"))).toBe(true);
	});

	test("a plan whose Phase 4 lost its stop rule fails, and the record states the rule", () => {
		const plan = committed("_docs/todos.md");
		const cut = plan.replace(STOP_RULE, "The migration goes on.");
		expect(problems(ruleFindings(cut))).toEqual([
			`_docs/todos.md: Phase 4 no longer states its stop rule: ${STOP_RULE}`,
		]);
		expect(JSON.parse(exitOutput(root).recordText).stop_rule).toBe(STOP_RULE);
	});

	test("a plan whose exit box lost a rule sentence fails", () => {
		const plan = committed("_docs/todos.md");
		expect(ruleFindings(plan)).toEqual([]);
		const cut = plan.replace(RULE[1], "Proceed when it feels right.");
		expect(problems(ruleFindings(cut))).toEqual([
			`_docs/todos.md: the Phase 4 exit box no longer says: ${RULE[1]}`,
		]);
	});
});

describe("the judgments", () => {
	const real = readExitInputs(root);
	const stateOfInput = (inputs: ExitInputs, input: string) =>
		allExitRows(inputs).find((r) => r.input === input)?.state;

	test("a failed host comparison is not met and keeps the extracted host", () => {
		const vro = real.vro.map((r) =>
			r.id === "VRO-captured-frames" ? { ...r, status: "fail" } : r,
		);
		const rows = allExitRows({ ...real, vro });
		expect(stateOfInput({ ...real, vro }, "VRO-captured-frames")).toBe(
			"not-met",
		);
		expect(decide(rows).outcome).toBe("keep-extracted-host");
	});

	test("a reply finding and a failed budget are not met", () => {
		const aqr = real.aqr.map((r, i) =>
			i === 0 ? { ...r, result: "finding" } : r,
		);
		expect(stateOfInput({ ...real, aqr }, String(real.aqr[0]?.id))).toBe(
			"not-met",
		);
		const pxd = real.pxd.map((r) =>
			r.id === "PXD-budget.lines-total" ? { ...r, verdict: "fails" } : r,
		);
		expect(stateOfInput({ ...real, pxd }, "PXD-budget.lines-total")).toBe(
			"not-met",
		);
	});

	test("a Phase 1 continue is met, on the measured pairs its rule needs", () => {
		const path = "rebuild/exit/decision/decision.json";
		const row = (outcome: unknown) =>
			allExitRows({ ...real, phase1: { outcome } }).find(
				(r) => r.input === path,
			);
		expect([row("continue")?.state, row("continue")?.evidence]).toEqual([
			"met",
			"executed",
		]);
		expect(row("stop")?.evidence).toBe("executed");
		expect([row("undecided")?.state, row("undecided")?.evidence]).toEqual([
			"pending",
			"source-inspected",
		]);
		const unreadable = allExitRows({ ...real, phase1: null }).find(
			(r) => r.input === path,
		);
		expect(unreadable?.evidence).toBe("unverified");
	});

	test("a Phase 1 stop is not met, and an unreadable Phase 1 record is pending", () => {
		const path = "rebuild/exit/decision/decision.json";
		expect(stateOfInput({ ...real, phase1: { outcome: "stop" } }, path)).toBe(
			"not-met",
		);
		expect(stateOfInput({ ...real, phase1: null }, path)).toBe("pending");
	});

	test("unreadable zmx records leave the zmx rows pending, never met", () => {
		const inputs = { ...real, zmx: null };
		for (const r of allExitRows(inputs).filter((x) =>
			x.id.startsWith("PFE-maintenance.zmx"),
		))
			expect(r.state).toBe("pending");
	});

	test("every open upstream change is a coverage row, whether or not a replay names it", () => {
		const named = new Set(replayVtcIds(real.vrp, real.replayCauseSources));
		const open = real.vtc
			.filter((r) => r.status !== "not-applicable")
			.map((r) => String(r.id))
			.sort();
		expect(open.length).toBeGreaterThan(named.size);
		const rows = allExitRows(real).filter((r) => r.record === VTC_ROWS);
		expect(rows.map((r) => r.input).sort()).toEqual(open);
		// A difference the replay shows waits for the operator; a change no stream exercises yet waits for an agent's run.
		for (const r of rows) {
			expect(r.state).toBe("pending");
			expect(r.who).toBe(named.has(r.input) ? "operator" : "agent");
		}
		const unnamed = open.find((id) => !named.has(id)) as string;
		const failed = real.vtc.map((r) =>
			r.id === unnamed ? { ...r, status: "fail" } : r,
		);
		expect(stateOfInput({ ...real, vtc: failed }, unnamed)).toBe("not-met");
		// A pass is met only as an executed run; the rows are source reads today.
		const pass = (evidence: string) =>
			real.vtc.map((r) =>
				r.id === unnamed ? { ...r, evidence, status: "pass" } : r,
			);
		expect(stateOfInput({ ...real, vtc: pass("executed") }, unnamed)).toBe(
			"met",
		);
		expect(
			stateOfInput({ ...real, vtc: pass("source-inspected") }, unnamed),
		).toBe("pending");
	});

	test("an upstream row the replay names and the set does not hold is pending as missing", () => {
		const rows = allExitRows({ ...real, vtc: [] }).filter(
			(r) => r.record === VTC_ROWS,
		);
		expect(rows.map((r) => r.input)).toEqual(
			replayVtcIds(real.vrp, real.replayCauseSources),
		);
		for (const r of rows)
			expect([r.value, r.state, r.evidence]).toEqual([
				"missing",
				"pending",
				"unverified",
			]);
	});

	test("a row whose input cannot be read claims no evidence", () => {
		const evidenceOfRow = (inputs: ExitInputs, id: string) =>
			allExitRows(inputs).find((r) => r.id === id)?.evidence;
		expect(
			evidenceOfRow(
				{ ...real, rehearsal: null },
				"PFE-maintenance.library-update",
			),
		).toBe("unverified");
		expect(
			evidenceOfRow({ ...real, zmx: null }, "PFE-maintenance.zmx-dependency"),
		).toBe("unverified");
		expect(
			evidenceOfRow({ ...real, pxd: [] }, "PFE-budgets.BUD-lines-total"),
		).toBe("unverified");
	});

	test("a met row rests on executed evidence, so an operation with a symbol and no test is pending", () => {
		const rows = allExitRows(real);
		const met = rows.filter((r) => r.state === "met");
		expect(met.length).toBeGreaterThan(0);
		expect(
			met.filter((r) => r.evidence !== "executed").map((r) => r.id),
		).toEqual([]);
		const op = rows.find((r) => r.input === "ADP-config.color-scheme");
		expect([op?.value, op?.state, op?.who]).toEqual([
			"provided",
			"pending",
			"agent",
		]);
		expect(op?.needs).toContain(
			"no record ties the operation to a passed test",
		);
		// The same rule for any input: a pass that is a source read is not a tested implementation.
		const passed = real.vro.find((r) => r.status === "pass");
		const vro = real.vro.map((r) =>
			r === passed ? { ...r, evidence: "source-inspected" } : r,
		);
		const read = allExitRows({ ...real, vro }).find(
			(r) => r.input === passed?.id,
		);
		expect([read?.value, read?.state, read?.needs]).toEqual([
			"pass",
			"pending",
			UNTESTED,
		]);
	});

	test("the key event row waits for a person, as its gap says", () => {
		const key = allExitRows(real).find((r) => r.input === "VTP-pan-key-events");
		expect(key?.needs).toContain("a person typing with an input method");
		expect(key?.who).toBe("person");
	});

	test("a WHO override for an input that is met fails", () => {
		const rows = allExitRows(real).map((r) =>
			r.input === "VTP-input-3" ? { ...r, state: "met" as State } : r,
		);
		expect(problems(overrideFindings(rows))).toEqual([
			"scripts/rebuild/lib/phase4-exit-rows.ts: WHO_OVERRIDES names VTP-input-3, which has no row that is not met",
		]);
	});
});

describe("citations", () => {
	test("a row that cites a record or row that does not exist fails", () => {
		const good = allExitRows(readExitInputs(root)).find(
			(r) => r.input === "VRO-captured-frames",
		) as ExitRow;
		expect(citationFindings(root, [good])).toEqual([]);
		const noFile = { ...good, record: "rebuild/rows/no-such-set.jsonl" };
		const noRow = { ...good, input: "VRO-no-such-row" };
		expect(problems(citationFindings(root, [noFile, noRow]))).toEqual([
			`${good.id}: cites rebuild/rows/no-such-set.jsonl, which does not exist`,
			`${good.id}: cites VRO-no-such-row, which is not a row of rebuild/rows/vt-replay-open.jsonl`,
		]);
	});

	test("a missing input record fails and leaves its rows pending", () => {
		const fix = fixture({ [ZMX_EXPERIMENT]: null });
		expect(problems(inputFileFindings(fix))).toEqual([
			`${ZMX_EXPERIMENT}: an input record is missing or empty`,
		]);
		const out = exitOutput(fix);
		const cites = problems(citationFindings(fix, out.rows));
		expect(cites).toEqual([
			`PFE-maintenance.zmx-recipe-name-check: cites ${ZMX_EXPERIMENT}, which does not exist`,
		]);
		expect(
			out.rows.find((r) => r.id === "PFE-maintenance.zmx-dependency")?.state,
		).toBe("pending");
	});
});

describe("freshness", () => {
	const pinPath = "yen-vt/vt-inputs.json";
	const pin = JSON.parse(committed(pinPath));

	test("the tree's inputs pass every input generator's rules", () => {
		expect(problems(freshnessFindings(root))).toEqual([]);
	});

	test("a check that cannot run is a finding, never a pass", () => {
		const found = freshnessFindings(root, [
			{
				script: "fixture.ts",
				problems: () => {
					throw new Error("no record");
				},
			},
		]);
		expect(problems(found)).toEqual([
			"fixture.ts: the check cannot run: Error: no record",
		]);
	});

	test("records of another library archive than the pin fail", () => {
		const fix = fixture({
			[pinPath]: JSON.stringify({
				...pin,
				xcframework: { ...pin.xcframework, sha256: "0".repeat(64) },
			}),
		});
		const found = problems(freshnessFindings(fix));
		expect(found).toContain(
			`95-vt-pane-ledger.ts: rebuild/vt-pane/report.json: ${ARCHIVE_PROBLEM}`,
		);
	});

	test("zmx records of another release than the pin fail", () => {
		const fix = fixture({
			[pinPath]: JSON.stringify({ ...pin, version: "1.0.3" }),
		});
		const found = problems(freshnessFindings(fix));
		expect(found).toContain(
			`66-zmx-options.ts: rebuild/zmx/options.json names release ${pin.version}, and yen-vt/vt-inputs.json pins 1.0.3`,
		);
	});

	test("records of other package sources than the tree's fail", () => {
		const source = "yen-vt/Sources/YenVT/Library.swift";
		const fix = fixture({ [source]: `${committed(source)}// fixture\n` });
		const found = problems(freshnessFindings(fix));
		expect(found).toContain(
			"95-vt-pane-ledger.ts: rebuild/vt-pane/report.json: the run record is for other package sources; run 93-vt-pane-run.ts again",
		);
		expect(found).toContain(`78-direct-app.ts: ${sourcesFinding("yen-vt")}`);
	});
});
