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
import { directBackendEntry } from "../scripts/rebuild/lib/direct-backend-plan";
import {
	DECISION,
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
import {
	FRESHNESS_CHECKS,
	freshnessFindings,
} from "../scripts/rebuild/lib/phase4-exit-fresh";
import {
	citationFindings,
	inputFileFindings,
	overrideFindings,
	readExitInputs,
} from "../scripts/rebuild/lib/phase4-exit-inputs";
import {
	AQR_ROWS,
	allExitRows,
	CAP_ROWS,
	capabilityState,
	type ExitInputs,
	ownedCodeState,
	PHASE1_DECISION,
	PXD_ROWS,
	REHEARSAL,
	type RehearsalFacts,
	replayVtcIds,
	stateOf,
	TRADEOFF,
	UNTESTED,
	VDA_ROWS,
	VRO_ROWS,
	VTC_ROWS,
	VTP_ROWS,
	ZMX_EXPERIMENT,
	ZMX_REPLAY,
	type ZmxFacts,
} from "../scripts/rebuild/lib/phase4-exit-rows";
import {
	type CoreRun,
	RUN_RECORD,
	type RunRecord,
} from "../scripts/rebuild/lib/replay-record";
import {
	type Rehearsal,
	ROWS_FILE as VUR_ROWS,
} from "../scripts/rebuild/lib/vt-update-record";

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
		expect(record.outcome).toBe("keep-extracted-host");
		expect(committed("_docs/16-rebuild.md")).toContain(
			`The outcome is \`keep-extracted-host\`: of ${c.rows} rows, ${c.by_state.met} are met, ${c.by_state["not-met"]} are not met, and ${c.by_state.pending} are pending.`,
		);
		expect(committed("_docs/todos.md")).toContain(
			`computes \`keep-extracted-host\` from ${c.rows} \`PFE\` rows, with ${c.by_state.met} met, ${c.by_state["not-met"]} not met and ${c.by_state.pending} pending`,
		);
	});

	test("name the met adapter operations and the adapter counts of the committed rows", () => {
		const adp = committed(ROWS_FILE)
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as ExitRow)
			.filter((r) => r.input.startsWith("ADP-"));
		const met = adp
			.filter((r) => r.state === "met")
			.map((r) => `\`${r.input}\``);
		const count = (value: string) =>
			adp.filter((r) => r.value === value).length;
		const doc = committed("_docs/16-rebuild.md");
		expect(met.length).toBeGreaterThan(1);
		expect(doc).toContain(
			`the ${met.length} \`provided\` \`ADP\` operations whose named tests passed (${met.slice(0, -1).join(", ")} and ${met.at(-1)})`,
		);
		expect(doc).toContain(
			`| \`ADP\` | ${adp.length - met.length} of ${adp.length} | An agent |`,
		);
		expect(doc).toContain(
			`${count("partial")} are partial and ${count("not-provided")} are not provided`,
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

	test("a plan whose Phase 4 lost the operator's decision fails, and the record states the decision beside the outcome", () => {
		const plan = committed("_docs/todos.md");
		const cut = plan.replace(DECISION, "The phase is open.");
		expect(problems(ruleFindings(cut))).toEqual([
			`_docs/todos.md: Phase 4 no longer states the operator's decision: ${DECISION}`,
		]);
		const record = JSON.parse(exitOutput(root).recordText);
		expect(record.operator_decision).toEqual({
			made_by: "operator",
			source: "_docs/todos.md → Phase 4",
			statement: DECISION,
		});
	});

	test("the direct backend waits with no checkbox, and Phase 4 has no open box", () => {
		const plan = committed("_docs/todos.md");
		const between = (from: string, to: string) =>
			plan.slice(plan.indexOf(from), plan.indexOf(to));
		expect(between("#### Phase 4", "#### Phase 5")).not.toContain("- [ ]");
		expect(directBackendEntry(plan)).not.toMatch(/- \[[ x]\]/);
		expect(directBackendEntry(plan)).toContain(RULE[0]);
	});

	test("a plan whose direct backend entry lost a rule sentence fails", () => {
		const plan = committed("_docs/todos.md");
		expect(ruleFindings(plan)).toEqual([]);
		const cut = plan.replace(RULE[1], "Proceed when it feels right.");
		expect(problems(ruleFindings(cut))).toEqual([
			`_docs/todos.md: the direct backend entry no longer says: ${RULE[1]}`,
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
		// A fail is not met, and only a fail.
		for (const r of rows) {
			const status = real.vtc.find((v) => v.id === r.input)?.status;
			expect(r.state).toBe(status === "fail" ? "not-met" : "pending");
			expect(r.who).toBe(named.has(r.input) ? "operator" : "agent");
		}
		const unnamed = open.find(
			(id) =>
				!named.has(id) &&
				real.vtc.find((v) => v.id === id)?.status === "pending",
		) as string;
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

	test("an open upstream row whose fixture ran says so and quotes its result, not a run to do", () => {
		const id = "VTC-c83edf15b4db";
		const ran = real.vtc.map((r) =>
			r.id === id
				? {
						...r,
						status: "pending",
						evidence: "executed",
						candidate_evidence: "rebuild/replay/run.json (stream s)",
						result: "Both cores ignore it.",
					}
				: r,
		);
		const row = allExitRows({ ...real, vtc: ran }).find((r) => r.input === id);
		expect(row?.state).toBe("pending");
		expect(row?.needs).toBe(
			"The row's fixture ran on both sides and did not settle the row. Both cores ignore it.",
		);
		const unran = real.vtc.map((r) =>
			r.id === id
				? { ...r, evidence: "source-inspected", candidate_evidence: null }
				: r,
		);
		expect(
			allExitRows({ ...real, vtc: unran }).find((r) => r.input === id)?.needs,
		).toMatch(
			/^The engine pin holds this upstream change, its row is open and no replay cause names it: a run of the row's fixture on both sides\./,
		);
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
			"names no passed yen-vt test that exercises the operation",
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

	test("a provided operation with executed evidence is met", () => {
		const adp = real.adp.map((op) =>
			op.id === "ADP-config.color-scheme"
				? { ...op, evidence: "executed" }
				: op,
		);
		const row = allExitRows({ ...real, adp }).find(
			(r) => r.input === "ADP-config.color-scheme",
		);
		expect([row?.state, row?.evidence, row?.who, row?.needs]).toEqual([
			"met",
			"executed",
			"none",
			null,
		]);
		// The committed record: a provided operation whose named tests passed is met.
		const focus = allExitRows(real).find((r) => r.input === "ADP-input.focus");
		expect([focus?.value, focus?.state, focus?.evidence]).toEqual([
			"provided",
			"met",
			"executed",
		]);
	});

	test("a provided operation with an empty check list is pending", () => {
		const scheme = real.adp.find((op) => op.id === "ADP-config.color-scheme");
		expect(scheme?.evidence).toBe("source-inspected");
		const row = allExitRows(real).find(
			(r) => r.input === "ADP-config.color-scheme",
		);
		expect([row?.state, row?.evidence]).toEqual([
			"pending",
			"source-inspected",
		]);
	});

	test("a partial operation is pending whatever its evidence", () => {
		const adp = real.adp.map((op) =>
			op.id === "ADP-input.text" ? { ...op, evidence: "executed" } : op,
		);
		const row = allExitRows({ ...real, adp }).find(
			(r) => r.input === "ADP-input.text",
		);
		expect([row?.value, row?.state]).toEqual(["partial", "pending"]);
		expect(row?.needs).toContain("Finish it in yen-vt or the host");
	});

	test("an operation the record gives no evidence for is unverified", () => {
		const adp = real.adp.map((op) =>
			op.id === "ADP-input.focus" ? { ...op, evidence: null } : op,
		);
		const row = allExitRows({ ...real, adp }).find(
			(r) => r.input === "ADP-input.focus",
		);
		expect([row?.state, row?.evidence]).toEqual(["pending", "unverified"]);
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

/** A fixture tree whose JSON record at `path` is changed. */
function edited<T>(path: string, change: (record: T) => void): string {
	const record = JSON.parse(committed(path)) as T;
	change(record);
	return fixture({ [path]: JSON.stringify(record) });
}

/** A fixture tree whose row file at `path` has its first picked row changed. */
function rowEdited(
	path: string,
	pick: (row: Record<string, unknown>) => boolean,
	change: Record<string, unknown>,
): string {
	let done = false;
	const text = committed(path)
		.split("\n")
		.map((line) => {
			if (done || line.length === 0) return line;
			const row = JSON.parse(line) as Record<string, unknown>;
			if (!pick(row)) return line;
			done = true;
			return JSON.stringify({ ...row, ...change });
		})
		.join("\n");
	if (!done) throw new Error(`no row of ${path} to change`);
	return fixture({ [path]: text });
}

describe("the rule's place in the plan", () => {
	test("a sentence that stands outside its section does not count", () => {
		const plan = committed("_docs/todos.md");
		const moved = (sentence: string) =>
			`${sentence}\n${plan.replace(sentence, "Moved.")}`;
		expect(problems(ruleFindings(moved(RULE[1])))).toEqual([
			`_docs/todos.md: the direct backend entry no longer says: ${RULE[1]}`,
		]);
		expect(problems(ruleFindings(moved(STOP_RULE)))).toEqual([
			`_docs/todos.md: Phase 4 no longer states its stop rule: ${STOP_RULE}`,
		]);
	});
});

describe("a library comparison that fails", () => {
	test("waits for the operator and says what the release must do", () => {
		const row = allExitRows(readExitInputs(root)).find(
			(r) => r.input === "VRO-exit-status-library",
		);
		expect([row?.state, row?.who]).toEqual(["not-met", "operator"]);
		expect(row?.needs).toContain("a release that completes");
		expect(row?.needs).toContain("VTC-9f5ca91112c9");
	});

	test("an open library row and a failed host row wait for an agent", () => {
		const real = readExitInputs(root);
		const who = (id: string, status: string) =>
			allExitRows({
				...real,
				vro: real.vro.map((r) => (r.id === id ? { ...r, status } : r)),
			}).find((r) => r.input === id)?.who;
		expect(who("VRO-exit-status-library", "pending")).toBe("agent");
		expect(who("VRO-captured-frames", "fail")).toBe("agent");
	});

	test("a replay cause whose upstream row passes is a finding", () => {
		const rows = committed(VTC_ROWS)
			.trimEnd()
			.split("\n")
			.map((l) => {
				const r = JSON.parse(l);
				return JSON.stringify(
					r.id === "VTC-9f5ca91112c9" ? { ...r, status: "pass" } : r,
				);
			});
		const fix = fixture({ [VTC_ROWS]: `${rows.join("\n")}\n` });
		expect(
			exitFindings(fix, exitOutput(fix), false).map((f) => f.problem),
		).toContain(
			"cause reflow-moved-row-capacity shows a difference, and VTC-9f5ca91112c9 says pass",
		);
	});
});

describe("the maintenance judgments", () => {
	const real = readExitInputs(root);
	const rehearsal = real.rehearsal as RehearsalFacts;
	const zmx = real.zmx as ZmxFacts;
	const rowOf = (inputs: ExitInputs, slug: string) =>
		allExitRows(inputs).find((r) => r.id === `PFE-maintenance.${slug}`);
	const withRehearsal = (change: Partial<RehearsalFacts>): ExitInputs => ({
		...real,
		rehearsal: { ...rehearsal, ...change },
	});
	const withZmx = (change: Partial<ZmxFacts>): ExitInputs => ({
		...real,
		zmx: { ...zmx, ...change },
	});

	test("the committed update, its edits and the zmx records are met", () => {
		for (const slug of ["library-update", "update-edits", "zmx-dependency"])
			expect([slug, rowOf(real, slug)?.state]).toEqual([slug, "met"]);
	});

	test("a replay difference that ends at the reference's result does not fail the update", () => {
		// 1.0.1 answers kitty-drag-source's OSC 72; 1.0.2 and the reference do not.
		expect(real.rehearsal?.replay_differences).toBeGreaterThan(0);
		expect(real.rehearsal?.replay_off_reference).toBe(0);
	});

	test("a difference counts against the update when the new release's run is not the reference's", () => {
		const off = (change: (rec: RunRecord) => void) => {
			const rec = JSON.parse(committed(RUN_RECORD)) as RunRecord;
			change(rec);
			const fix = fixture({ [RUN_RECORD]: JSON.stringify(rec) });
			return readExitInputs(fix).rehearsal?.replay_off_reference;
		};
		const drag = (rec: RunRecord) =>
			rec.cores.reference["kitty-drag-source"] as CoreRun;
		expect(
			off((rec) => {
				drag(rec).digests.byte = "0".repeat(64);
			}),
		).toBe(1);
		expect(
			off((rec) => {
				drag(rec).exits.byte = 1;
			}),
		).toBe(1);
		const all = real.rehearsal?.replay_differences;
		expect(
			off((rec) => {
				rec.cores.reference = {};
			}),
		).toBe(all);
		expect(
			readExitInputs(fixture({ [RUN_RECORD]: null })).rehearsal
				?.replay_off_reference,
		).toBe(all);
	});

	test("a rehearsal that fails its own rules, ran no suite or lists no file is pending", () => {
		const failing = withRehearsal({ problems: ["fixture"] });
		expect(rowOf(failing, "library-update")?.state).toBe("pending");
		expect(rowOf(failing, "update-edits")?.state).toBe("pending");
		expect(
			rowOf(withRehearsal({ suites_run: 0 }), "library-update")?.state,
		).toBe("pending");
		expect(
			rowOf(withRehearsal({ update_must_edit: [] }), "update-edits")?.state,
		).toBe("pending");
	});

	test("a failed suite, a replay difference off the reference, a key difference or a removed header symbol fails the update", () => {
		const changes: Partial<RehearsalFacts>[] = [
			{ suites_failed: 1 },
			{ replay_off_reference: 1 },
			{ key_differences: 1 },
			{ header_removed: 1 },
		];
		for (const change of changes)
			expect([
				change,
				rowOf(withRehearsal(change), "library-update")?.state,
			]).toEqual([change, "not-met"]);
		expect(
			decide(allExitRows(withRehearsal({ suites_failed: 1 }))).outcome,
		).toBe("keep-extracted-host");
	});

	test("an update that edits a file that is no pin, or a pin outside yen-vt, fails", () => {
		const edits = (
			update_must_edit: string[],
			second_pins = rehearsal.second_pins,
		) =>
			rowOf(withRehearsal({ second_pins, update_must_edit }), "update-edits")
				?.state;
		expect(
			edits([...rehearsal.update_must_edit, "yen-vt/Sources/YenVT/Pane.swift"]),
		).toBe("not-met");
		const outside = "yen-app/Sources/App.swift";
		expect(edits(["yen-vt/vt-inputs.json", outside], [outside])).toBe(
			"not-met",
		);
	});

	test("zmx records of another release, or an option that is not executed, are pending", () => {
		const other = withZmx({
			release_versions: ["1.0.1", zmx.release_versions[1] as string],
		});
		expect(rowOf(other, "zmx-dependency")?.state).toBe("pending");
		expect(
			rowOf(
				withZmx({ recommended_evidence: "source-inspected" }),
				"zmx-dependency",
			)?.state,
		).toBe("pending");
	});

	test("a zmx build that fails, a replay that differs or is empty, or an unstable input with no owner fails", () => {
		const changes: Partial<ZmxFacts>[] = [
			{ exit_with_patch: 1 },
			{ replay_equal: 0, replay_streams: 0 },
			{ replay_equal: zmx.replay_streams - 1 },
			{ unstable_without_owner: 1 },
		];
		for (const change of changes)
			expect([change, rowOf(withZmx(change), "zmx-dependency")?.state]).toEqual(
				[change, "not-met"],
			);
	});

	test("the recipe's name check is met only when it passes, and its failure waits for the operator", () => {
		const check = (recipe_name_check: string) =>
			rowOf(withZmx({ recipe_name_check }), "zmx-recipe-name-check");
		expect(check("passes")?.state).toBe("met");
		expect(check("rejects")?.state).toBe("pending");
		expect([check("fails")?.state, check("fails")?.who]).toEqual([
			"pending",
			"operator",
		]);
	});

	test("the owned code is judged only against a set limit", () => {
		const owned = real.owned;
		expect(ownedCodeState(owned)).toBe("pending");
		expect(ownedCodeState(owned, owned.direct_total)).toBe("met");
		expect(ownedCodeState(owned, owned.direct_total - 1)).toBe("not-met");
		expect(
			ownedCodeState(
				{ ...owned, extracted_host_total: null },
				owned.direct_total,
			),
		).toBe("pending");
	});

	test("a capability is met only with an owner and a tested status", () => {
		const cap = real.cap[0] as (typeof real.cap)[number];
		expect(capabilityState(cap)).toBe("pending");
		expect(capabilityState({ ...cap, status: "tested" }, ["tested"])).toBe(
			"met",
		);
		expect(capabilityState({ ...cap, status: "proposed" }, ["tested"])).toBe(
			"pending",
		);
		expect(
			capabilityState({ ...cap, owner_role: "", status: "tested" }, ["tested"]),
		).toBe("pending");
	});

	test("a ledger row that needs a person waits for a person", () => {
		const first = real.vtp[0] as (typeof real.vtp)[number];
		const vtp = [{ ...first, id: "VTP-fixture", state: "needs-person" }];
		expect(
			allExitRows({ ...real, vtp }).find((r) => r.input === "VTP-fixture")?.who,
		).toBe("person");
	});
});

describe("the record readers", () => {
	const real = readExitInputs(root);
	const pinPath = "yen-vt/vt-inputs.json";

	test("an unequal zmx replay stream fails the dependency and keeps the extracted host", () => {
		const fix = edited<{ streams: { equal: boolean }[] }>(ZMX_REPLAY, (j) => {
			(j.streams[0] as { equal: boolean }).equal = false;
		});
		const inputs = readExitInputs(fix);
		const streams = real.zmx?.replay_streams as number;
		expect([inputs.zmx?.replay_equal, inputs.zmx?.replay_streams]).toEqual([
			streams - 1,
			streams,
		]);
		expect(decide(allExitRows(inputs)).outcome).toBe("keep-extracted-host");
	});

	test("an unstable zmx input with no owner is counted", () => {
		const fix = edited<{ unstable_inputs: { owner?: string }[] }>(
			ZMX_EXPERIMENT,
			(j) => {
				j.unstable_inputs[0] = { ...j.unstable_inputs[0], owner: "" };
			},
		);
		expect(real.zmx?.unstable_without_owner).toBe(0);
		expect(readExitInputs(fix).zmx?.unstable_without_owner).toBe(1);
	});

	test("a failed test of the rehearsal's final attempt is counted", () => {
		const fix = edited<Rehearsal>(REHEARSAL, (j) => {
			const results = j.sides.to.attempts.at(-1)?.suite?.results as Record<
				string,
				string
			>;
			results[Object.keys(results)[0] as string] = "failed";
		});
		expect(real.rehearsal?.suites_failed).toBe(0);
		expect(readExitInputs(fix).rehearsal?.suites_failed).toBe(1);
	});

	test("a rehearsal of another pin fails its own rules and is pending", () => {
		const pin = JSON.parse(committed(pinPath));
		const fix = fixture({
			[pinPath]: JSON.stringify({ ...pin, version: "1.0.3" }),
		});
		const inputs = readExitInputs(fix);
		expect(real.rehearsal?.problems).toEqual([]);
		expect(inputs.rehearsal?.problems.length).toBeGreaterThan(0);
		expect(
			allExitRows(inputs).find((r) => r.id === "PFE-maintenance.library-update")
				?.state,
		).toBe("pending");
	});

	test("an empty input record fails", () => {
		const fix = fixture({ [VTC_ROWS]: "\n" });
		expect(problems(inputFileFindings(fix))).toEqual([
			`${VTC_ROWS}: an input record is missing or empty`,
		]);
	});
});

describe("each input generator's rules", () => {
	const differs = (script: string, path: string) =>
		`${script}: ${path} differs from what the generator writes from the tree`;
	const cases: [string, string, () => string][] = [
		[
			"43-capability-assignments.ts",
			CAP_ROWS,
			() =>
				rowEdited(CAP_ROWS, (r) => r.status === "proposed", {
					status: "tested",
				}),
		],
		[
			"44-adapter-tradeoff.ts",
			TRADEOFF,
			() =>
				edited<{ extracted_host: { total: number } }>(TRADEOFF, (j) => {
					j.extracted_host.total += 1;
				}),
		],
		[
			"74-pane-budget-comparison.ts",
			PXD_ROWS,
			() =>
				rowEdited(PXD_ROWS, (r) => r.subject === "budget", {
					verdict: "within",
				}),
		],
		[
			"75-phase1-decision.ts",
			PHASE1_DECISION,
			() =>
				edited<{ outcome: string }>(PHASE1_DECISION, (j) => {
					j.outcome = "continue";
				}),
		],
		[
			"76-vt-replay.ts",
			VRO_ROWS,
			() =>
				rowEdited(VRO_ROWS, (r) => r.status === "pending", { status: "pass" }),
		],
		[
			"77-vt-update-rehearsal.ts",
			VUR_ROWS,
			() => rowEdited(VUR_ROWS, () => true, { evidence: "unverified" }),
		],
		[
			"79-direct-guest.ts",
			VDA_ROWS,
			() =>
				rowEdited(VDA_ROWS, (r) => r.state === "not-observed", {
					state: "observed",
				}),
		],
		[
			"95-vt-pane-ledger.ts",
			VTP_ROWS,
			() =>
				rowEdited(VTP_ROWS, (r) => r.state === "partial", { state: "proven" }),
		],
		[
			"96-app-replies.ts",
			AQR_ROWS,
			() =>
				rowEdited(AQR_ROWS, (r) => r.result === "equal", { result: "finding" }),
		],
	];

	for (const [script, path, make] of cases)
		test(`${script} fails on a record its generator does not write`, () => {
			const checks = FRESHNESS_CHECKS.filter((c) => c.script === script);
			expect(checks.length).toBe(1);
			expect(problems(freshnessFindings(root, checks))).toEqual([]);
			expect(problems(freshnessFindings(make(), checks))).toContain(
				differs(script, path),
			);
		});

	test("the generator runs the rules of eleven input generators", () => {
		expect(FRESHNESS_CHECKS.map((c) => c.script)).toEqual([
			"43-capability-assignments.ts",
			"44-adapter-tradeoff.ts",
			"66-zmx-options.ts",
			"74-pane-budget-comparison.ts",
			"75-phase1-decision.ts",
			"76-vt-replay.ts",
			"77-vt-update-rehearsal.ts",
			"78-direct-app.ts",
			"79-direct-guest.ts",
			"95-vt-pane-ledger.ts",
			"96-app-replies.ts",
		]);
	});
});

describe("the generator's findings", () => {
	const pinPath = "yen-vt/vt-inputs.json";

	test("hold the plan, the input files, the input generators and the citations", () => {
		const plan = committed("_docs/todos.md");
		const cut = fixture({
			"_docs/todos.md": plan.replace(RULE[1], "Proceed when ready."),
		});
		expect(problems(exitFindings(cut, exitOutput(cut), false))).toContain(
			`_docs/todos.md: the direct backend entry no longer says: ${RULE[1]}`,
		);
		const gone = fixture({ [ZMX_EXPERIMENT]: null });
		const found = problems(exitFindings(gone, exitOutput(gone), false));
		expect(found).toContain(
			`${ZMX_EXPERIMENT}: an input record is missing or empty`,
		);
		expect(found).toContain(
			`PFE-maintenance.zmx-recipe-name-check: cites ${ZMX_EXPERIMENT}, which does not exist`,
		);
		const pin = JSON.parse(committed(pinPath));
		const other = fixture({
			[pinPath]: JSON.stringify({ ...pin, version: "1.0.3" }),
		});
		expect(problems(exitFindings(other, exitOutput(other), false))).toContain(
			`66-zmx-options.ts: rebuild/zmx/options.json names release ${pin.version}, and yen-vt/vt-inputs.json pins 1.0.3`,
		);
	});

	test("hold the overrides and refuse an empty row set", () => {
		const out = exitOutput(root);
		const rows = out.rows.map((r) =>
			r.input === "VTP-input-3" ? { ...r, state: "met" as State } : r,
		);
		expect(problems(exitFindings(root, { ...out, rows }, false))).toContain(
			"scripts/rebuild/lib/phase4-exit-rows.ts: WHO_OVERRIDES names VTP-input-3, which has no row that is not met",
		);
		expect(problems(exitFindings(root, { ...out, rows: [] }, false))).toContain(
			`${ROWS_FILE}: no rows`,
		);
	});
});
