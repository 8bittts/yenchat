// The negative test of each moving path gate (`_docs/16-rebuild.md` → Build
// responsibilities → Negative tests of moving gates). A row whose gate must
// move with the tracked host needs one of: an executed run of the gate's own
// lines with the input present and absent (`runUnits`), an authored citation
// of a test the generator finds by file and name, or an authored reason why
// no test can run before the input moves. A test that only names the gate
// file and the path (a name match) proves neither, so it is recorded only
// for a gate that does not move. A run whose
// outcome contradicts the row's behavior is a finding; so is an authored
// entry that matches no row or more than one, or a citation that no longer
// resolves.

import type { Behavior } from "./duty-gate-rules";
import type { TestBlock } from "./duty-gates";
import type { NegativeRule } from "./duty-negative-rules";
import { runUnits, type UnitCase, type UnitRun } from "./duty-proof";
import { enclosingUnit, unitOf } from "./duty-unit";
import { normalize } from "./gate-predicates";

export type Basis = "cited" | "executed" | "name-match" | "reason";

export interface NegativeInput {
	key: string;
	file: string;
	line: number;
	predicate: string;
	behavior: Behavior;
	guard: string | null;
	/** True when the gate must change when its input moves. */
	moving: boolean;
	/** The name-matched test, if any. */
	nameMatch: string | null;
}

export interface NegativeRun {
	present: string;
	absent: string;
	/** `file:line` of the guard the run executed, or null. */
	guard: string | null;
}

export interface Negative {
	negative_test: string | null;
	negative_test_basis: Basis | null;
	negative_run: NegativeRun | null;
	no_test_reason: string | null;
}

interface GuardSite {
	file: string;
	line: number;
}

const NONE: Negative = {
	negative_test: null,
	negative_test_basis: null,
	negative_run: null,
	no_test_reason: null,
};

/** The file and line of a guard: `file: text`, or text in the row's own file. */
export function guardSite(
	input: NegativeInput,
	read: (file: string) => string | null,
): GuardSite | null {
	if (!input.guard) return null;
	const m = /^([\w./-]+\.(?:sh|ts)): (.+)$/.exec(input.guard);
	const file = m ? (m[1] as string) : input.file;
	const text = normalize(m ? (m[2] as string) : input.guard);
	const lines = (read(file) ?? "").split("\n");
	const hits = lines.flatMap((l, i) =>
		normalize(l).includes(text) ? [i] : [],
	);
	if (file !== input.file)
		return hits.length === 1 ? { file, line: hits[0] as number } : null;
	const before = hits.filter((i) => i < input.line - 1);
	const at = before.length > 0 ? before[before.length - 1] : hits[0];
	return at === undefined ? null : { file, line: at };
}

function describe(o: UnitRun["absent"]): string {
	if (!o) return "not run";
	const where = o.branch === null ? "" : ` (branch ${o.branch})`;
	if (o.fails === null) return `branch ${o.branch} not run`;
	return `${o.fails ? "fails" : "passes"}${where}`;
}

type Verdict = "contradicts" | "holds" | "unknown";

function failsVerdict(run: UnitRun): Verdict {
	const { absent: a, present: p } = run;
	if (!a || !p || a.fails === null) return "unknown";
	if (!a.fails || p.fails === true) return "contradicts";
	return p.fails === false || p.branch !== a.branch ? "holds" : "unknown";
}

function absenceVerdict(run: UnitRun): Verdict {
	const { absent: a, present: p } = run;
	if (!a || !p || a.fails === null || p.fails === null) return "unknown";
	return p.fails && !a.fails ? "holds" : "contradicts";
}

function guardedVerdict(run: UnitRun, guard: UnitRun | undefined): Verdict {
	if (run.absent?.fails === true) return "contradicts";
	const g = guard?.absent;
	if (!g || g.fails === null) return "unknown";
	return g.fails ? "holds" : "contradicts";
}

function otherVerdict(run: UnitRun): Verdict {
	const { absent: a, present: p } = run;
	if (!a || !p) return "unknown";
	if (a.fails === true) return "contradicts";
	if (a.branch !== null && a.branch !== p.branch) return "holds";
	return a.fails === false && p.fails !== a.fails ? "holds" : "unknown";
}

/** Whether a run shows the behavior the row records. */
export function verdict(
	behavior: Behavior,
	run: UnitRun,
	guard: UnitRun | undefined,
): Verdict {
	if (behavior === "fails" || behavior === "fails-unless-opt-out")
		return failsVerdict(run);
	if (behavior === "absence-required") return absenceVerdict(run);
	if (behavior === "guarded") return guardedVerdict(run, guard);
	return otherVerdict(run);
}

/** The test a citation names, if it still exists and its file names `names`. */
export function citeFinding(
	cite: string,
	names: string,
	blocks: TestBlock[],
	texts: Map<string, string>,
): string | null {
	const [file = "", name = ""] = cite.split(" :: ");
	if (!blocks.some((b) => b.file === file && b.name === name))
		return `cites ${cite}, which is not a test`;
	return (texts.get(file) ?? "").includes(names)
		? null
		: `cites ${file}, which no longer names ${names}`;
}

export interface NegativeContext {
	read: (file: string) => string | null;
	blocks: TestBlock[];
	texts: Map<string, string>;
	rules: NegativeRule[];
}

function unitCases(
	inputs: NegativeInput[],
	read: (file: string) => string | null,
): { cases: UnitCase[]; guards: Map<string, GuardSite> } {
	const cases: UnitCase[] = [];
	const guards = new Map<string, GuardSite>();
	for (const input of inputs) {
		const lines = (read(input.file) ?? "").split("\n");
		const unit = unitOf(lines, input.line - 1);
		if (unit)
			cases.push({ key: input.key, unit, states: ["present", "absent"] });
		if (input.behavior !== "guarded") continue;
		const site = guardSite(input, read);
		const gunit =
			site && enclosingUnit((read(site.file) ?? "").split("\n"), site.line);
		if (!site || !gunit) continue;
		guards.set(input.key, site);
		cases.push({ key: `${input.key}#guard`, unit: gunit, states: ["absent"] });
	}
	return { cases, guards };
}

function ruleFor(
	input: NegativeInput,
	rules: NegativeRule[],
	used: Map<number, number>,
): NegativeRule | null {
	const hits = rules.flatMap((r, i) =>
		r.file === input.file && normalize(input.predicate).includes(r.match)
			? [i]
			: [],
	);
	for (const i of hits) used.set(i, (used.get(i) ?? 0) + 1);
	return hits.length === 1 ? (rules[hits[0] as number] as NegativeRule) : null;
}

function authored(
	input: NegativeInput,
	rule: NegativeRule,
	ctx: NegativeContext,
	fatal: string[],
): Negative {
	if (rule.reason)
		return {
			...NONE,
			negative_test_basis: "reason",
			no_test_reason: rule.reason,
		};
	const cite = rule.cite as string;
	const names = rule.names ?? input.file.split("/").pop() ?? input.file;
	const f = citeFinding(cite, names, ctx.blocks, ctx.texts);
	if (f) {
		fatal.push(`${input.key}|negative|${f}`);
		return NONE;
	}
	return { ...NONE, negative_test: cite, negative_test_basis: "cited" };
}

/**
 * The negative test of each input. Runs the units of every moving shell
 * row; an authored rule overrides a run that holds. A name match is recorded
 * only for a row that does not move.
 */
export function negatives(
	inputs: NegativeInput[],
	ctx: NegativeContext,
	fatal: string[],
): Map<string, Negative> {
	const out = new Map<string, Negative>();
	const open = inputs.filter((i) => i.moving && i.file.endsWith(".sh"));
	const { cases, guards } = unitCases(open, ctx.read);
	const runs = runUnits(cases);
	const used = new Map<number, number>();
	for (const input of inputs) {
		const found = open.includes(input)
			? judged(input, runs, guards, ctx, used, fatal)
			: NONE;
		const named =
			found.negative_test_basis === null &&
			input.nameMatch !== null &&
			!input.moving;
		out.set(
			input.key,
			named
				? {
						...found,
						negative_test: input.nameMatch,
						negative_test_basis: "name-match",
					}
				: found,
		);
	}
	for (const [i, r] of ctx.rules.entries()) {
		const rows = used.get(i) ?? 0;
		if (rows !== 1)
			fatal.push(
				`negative-rule|${r.file}|matches ${rows === 0 ? "no open row" : `${rows} open rows, and a rule stands for one`}: ${r.match}`,
			);
	}
	return out;
}

function judged(
	input: NegativeInput,
	runs: Map<string, UnitRun>,
	guards: Map<string, GuardSite>,
	ctx: NegativeContext,
	used: Map<number, number>,
	fatal: string[],
): Negative {
	const run = runs.get(input.key) ?? {};
	const guardRun = runs.get(`${input.key}#guard`);
	const v = verdict(input.behavior, run, guardRun);
	const site = guards.get(input.key);
	const recorded: NegativeRun = {
		present: describe(run.present),
		absent: describe(run.absent),
		guard:
			site && guardRun?.absent
				? `${site.file}:${site.line + 1} ${describe(guardRun.absent)}`
				: null,
	};
	if (v === "contradicts")
		fatal.push(
			`${input.key}|negative|recorded as ${input.behavior}, but present ${recorded.present}, absent ${recorded.absent}${recorded.guard ? `, guard ${recorded.guard}` : ""}`,
		);
	const rule = ruleFor(input, ctx.rules, used);
	if (rule)
		return { ...authored(input, rule, ctx, fatal), negative_run: recorded };
	if (v !== "holds") return { ...NONE, negative_run: recorded };
	return {
		negative_test: `executed: present ${recorded.present}, absent ${recorded.absent}${recorded.guard ? `; guard ${recorded.guard}` : ""}`,
		negative_test_basis: "executed",
		negative_run: recorded,
		no_test_reason: null,
	};
}
