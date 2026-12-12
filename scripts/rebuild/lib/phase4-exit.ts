// The Phase 4 exit decision as data (`_docs/16-rebuild.md` → Phase 4 exit
// decision): the plan's exit rule, the three questions it asks, one row per
// input that answers a question, and the outcome computed from the rows
// alone. The record states evidence and, beside it, the operator's decision,
// which no row computes.

import { canonicalJson, type Finding } from "../../lib/rebuild-data";
import { directBackendEntry } from "./direct-backend-plan";

export const EXIT_RECORD = "rebuild/exit/phase4.json";
export const ROWS_FILE = "rebuild/rows/phase4-exit.jsonl";
export const SET_NAME = "phase4-exit";
export const ID_PREFIX = "PFE";
export const OWNER = "_docs/16-rebuild.md";
export const PLAN_FILE = "_docs/todos.md";

/** The exit rule in the plan's direct backend entry, sentence by sentence; a sentence the plan no longer holds fails the generator. */
export const RULE = [
	"Compare correctness, maintenance work and the Phase 1 budgets.",
	"Proceed only when every needed capability has an owner and tested implementation.",
	"If coverage or cost fails, keep the extracted host on the pinned engine and record the unresolved decision here.",
	"Align architecture, security and public contracts, then run the declared gates.",
] as const;

/** The lead of Phase 4 in the plan: what holds while the outcome is not proceed. */
export const STOP_RULE =
	"The counter is the stop rule: a host-owned capability ships only with an owner, a comparison against the reference and a met budget, and otherwise the migration stops at the extracted host.";

/** What the operator decided; Phase 4 of the plan states it, and the outcome stays what the rows give. */
export const DECISION =
	"The operator decided that this version ships on the extracted host with the pinned engine, and that the direct `libghostty-vt` backend waits.";

export const QUESTIONS = {
	coverage:
		"Correctness and coverage: every needed capability has an owner and a tested implementation on the direct route.",
	maintenance:
		"Maintenance work: a library update, the zmx dependency and the owned code stay within what the direct route can carry.",
	budgets:
		"Budgets: every Phase 1 budget has a comparable direct-route measurement within its stop threshold, and the Phase 1 decision allows the route.",
} as const;
export type Question = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS).sort() as Question[];

export const STATES = ["met", "not-met", "pending"] as const;
export type State = (typeof STATES)[number];

/** Who can turn a pending row: an agent, the operator, or a person at a screen; a met row needs no one. */
export const WHO = ["agent", "none", "operator", "person"] as const;
export type Who = (typeof WHO)[number];

export const OUTCOMES = [
	"keep-extracted-host",
	"proceed",
	"undecided",
] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const DEFINITIONS: Record<string, string> = {
	met: "The record field the row cites shows, on an executed run, that the input answers its question for the direct route.",
	"not-met":
		"The record field the row cites shows the direct route fails its question: a failed comparison, a finding, a threshold the direct route passes, or a Phase 1 stop.",
	pending:
		"The evidence that would make the row met or not-met does not exist yet, is not an executed run, or cannot be read; needs names the run and who names who can do it.",
	proceed: "Every row of every question is met.",
	"keep-extracted-host":
		"At least one coverage or cost row is not-met: keep the extracted host on the pinned engine and record the unresolved decision in the plan.",
	undecided:
		"No row is not-met and at least one row is pending, or a question has no row; held_by names each such row.",
};

/** One input that answers one question. */
export interface ExitRow {
	id: string;
	owner: string;
	evidence: string;
	question: Question;
	/** The input: a row ID of a registered set, or a record path. */
	input: string;
	/** The committed file that holds the input. */
	record: string;
	/** The field of the input that gives the state. */
	field: string;
	value: string;
	state: State;
	needs: string | null;
	who: Who;
}

export interface HeldBy {
	question: Question;
	state: State;
	who: Who;
	rows: string[];
}

export interface Decision {
	outcome: Outcome;
	held_by: HeldBy[];
	unanswered: Question[];
}

const byId = (a: { id: string }, b: { id: string }) =>
	a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function groups(rows: ExitRow[]): HeldBy[] {
	const out = new Map<string, HeldBy>();
	for (const row of [...rows].sort(byId)) {
		const key = `${row.question}|${row.state}|${row.who}`;
		const group = out.get(key) ?? {
			question: row.question,
			state: row.state,
			who: row.who,
			rows: [],
		};
		group.rows.push(row.id);
		out.set(key, group);
	}
	return [...out.values()].sort((a, b) =>
		`${a.question}|${a.state}|${a.who}` < `${b.question}|${b.state}|${b.who}`
			? -1
			: 1,
	);
}

/** The outcome the rows give, with every row that holds it. */
export function decide(rows: ExitRow[]): Decision {
	const unanswered = QUESTION_NAMES.filter(
		(q) => !rows.some((row) => row.question === q),
	);
	const notMet = rows.filter((row) => row.state === "not-met");
	if (notMet.length > 0)
		return {
			outcome: "keep-extracted-host",
			held_by: groups(notMet),
			unanswered,
		};
	const open = rows.filter((row) => row.state !== "met");
	if (open.length > 0 || unanswered.length > 0)
		return { outcome: "undecided", held_by: groups(open), unanswered };
	return { outcome: "proceed", held_by: [], unanswered };
}

export interface RecordShape {
	outcome?: unknown;
	held_by?: unknown;
}

/**
 * The invariants a record must keep whatever wrote it: never proceed while a
 * row is pending or not-met, and say what the rows give, held by the same rows.
 */
export function decisionFindings(
	record: RecordShape,
	rows: ExitRow[],
	where: string = EXIT_RECORD,
): Finding[] {
	const findings: Finding[] = [];
	const open = rows
		.filter((row) => row.state !== "met")
		.map((row) => `${row.id}=${row.state}`);
	if (record.outcome === "proceed" && open.length > 0)
		findings.push({
			where,
			problem: `proceed while ${open.length} rows are not met: ${open.join(" ")}`,
		});
	const derived = decide(rows);
	if (record.outcome !== derived.outcome)
		findings.push({
			where,
			problem: `outcome ${String(record.outcome)}, but the rows give ${derived.outcome}`,
		});
	else if (
		canonicalJson(record.held_by ?? null) !== canonicalJson(derived.held_by)
	)
		findings.push({
			where,
			problem: "held_by does not name the rows that hold the outcome",
		});
	return findings;
}

/** The stop rule and the decision must stand in Phase 4 of the plan, and each sentence of the exit rule in its direct backend entry. */
export function ruleFindings(plan: string): Finding[] {
	const start = plan.indexOf("#### Phase 4");
	const end = plan.indexOf("#### Phase 5");
	const phase = start >= 0 && end > start ? plan.slice(start, end) : "";
	const entry = directBackendEntry(plan);
	const findings = RULE.filter((sentence) => !entry.includes(sentence)).map(
		(sentence) => ({
			where: PLAN_FILE,
			problem: `the direct backend entry no longer says: ${sentence}`,
		}),
	);
	if (!phase.includes(DECISION))
		findings.push({
			where: PLAN_FILE,
			problem: `Phase 4 no longer states the operator's decision: ${DECISION}`,
		});
	if (!phase.includes(STOP_RULE))
		findings.push({
			where: PLAN_FILE,
			problem: `Phase 4 no longer states its stop rule: ${STOP_RULE}`,
		});
	return findings;
}

/** Counts by question and state, and by who for the rows that are not met. */
export function counts(rows: ExitRow[]): {
	by_question: Record<string, Record<State, number>>;
	by_state: Record<State, number>;
	by_who: Record<string, number>;
	rows: number;
} {
	const zero = (): Record<State, number> => ({
		met: 0,
		"not-met": 0,
		pending: 0,
	});
	const by_state = zero();
	const by_question: Record<string, Record<State, number>> = {};
	const by_who: Record<string, number> = {};
	for (const q of QUESTION_NAMES) by_question[q] = zero();
	for (const row of rows) {
		by_state[row.state] += 1;
		(by_question[row.question] as Record<State, number>)[row.state] += 1;
		if (row.state !== "met") by_who[row.who] = (by_who[row.who] ?? 0) + 1;
	}
	return { by_question, by_state, by_who, rows: rows.length };
}
