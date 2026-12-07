// The judgment of each Phase 4 exit input (`_docs/16-rebuild.md` → Phase 4
// exit decision): which record field gives a row's state, which values are
// met or not-met, and what a pending row needs and who can do it. Every value
// outside a declared met or not-met value is pending, so a row the generator
// cannot read is never met.

import type { Row } from "../../lib/rebuild-data";
import {
	type ExitRow,
	ID_PREFIX,
	OWNER,
	type Question,
	type State,
	type Who,
} from "./phase4-exit";

export const VTP_ROWS = "rebuild/rows/vt-pane-wiring.jsonl";
export const ADP_COVERAGE = "rebuild/vt-pane/adapter-coverage.json";
export const VRO_ROWS = "rebuild/rows/vt-replay-open.jsonl";
export const VRP_ROWS = "rebuild/rows/vt-replay.jsonl";
export const AQR_ROWS = "rebuild/rows/app-query-replies.jsonl";
export const VDA_ROWS = "rebuild/rows/vt-direct-app.jsonl";
export const CAP_ROWS = "rebuild/rows/capability-assignments.jsonl";
export const VTC_ROWS = "rebuild/rows/upstream-vt.jsonl";
export const BUD_ROWS = "rebuild/rows/budgets.jsonl";
export const PXD_ROWS = "rebuild/rows/pane-budget-comparison.jsonl";
export const PHASE1_DECISION = "rebuild/exit/decision/decision.json";
export const REHEARSAL = "rebuild/vt-update/rehearsal.json";
export const ZMX_OPTIONS = "rebuild/zmx/options.json";
export const ZMX_EXPERIMENT = "rebuild/zmx/experiment.json";
export const ZMX_REPLAY = "rebuild/zmx/replay.json";
export const ZDP_ROWS = "rebuild/rows/zmx-options.jsonl";
export const TRADEOFF = "rebuild/adapter/tradeoff.json";
export const PIN_FILE = "yen-vt/vt-inputs.json";

/** Package folders whose Swift, C and header files the direct route adds as YEN-owned source. */
export const DIRECT_SOURCE_DIRS = [
	"yen-direct/Sources",
	"yen-vt/Sources",
	"yen-vt/Tests",
] as const;

/**
 * The most YEN-owned lines the direct route may add. No owner doc sets one,
 * so the owned-code row stays pending until the operator sets it here.
 */
export const OWNED_CODE_LIMIT: number | null = null;

/**
 * CAP statuses that mean an implementation on the direct route is built and
 * tested. The capability set declares `proposed` only, so none is met yet.
 */
export const CAP_TESTED_STATUSES: readonly string[] = [];

/** Pending rows whose next step is not an agent's: the input ID, who, and why. */
export const WHO_OVERRIDES: Record<string, { who: Who; why: string }> = {
	"CAP-accessibility": {
		who: "person",
		why: "VoiceOver needs a person at a screen.",
	},
	"VDA-guest.active-routing": {
		who: "person",
		why: "The guest session keeps Setup Assistant in front, so the window becomes key only for a person at the guest's screen.",
	},
	"VTP-input-3": { who: "person", why: "Its run needs a person's paste." },
	"VTP-memory-search-2": {
		who: "operator",
		why: "BUD-memory-after-workload is the operator's measurement.",
	},
	"VTP-pan-key-events": {
		who: "person",
		why: "Its gap needs a person typing with an input method in a window.",
	},
	"VTP-pane-1": { who: "person", why: "Its run needs a person typing." },
	"VTP-pane-5": {
		who: "person",
		why: "It stays partial while VTP-input-3 needs a person.",
	},
};

export interface ExitInputs {
	vtp: Row[];
	adp: {
		id: string;
		coverage: string;
		note: string | null;
		/** The coverage record's evidence; absent or unreadable is unverified. */
		evidence?: unknown;
	}[];
	vro: Row[];
	vrp: Row[];
	aqr: Row[];
	vda: Row[];
	cap: Row[];
	vtc: Row[];
	/** The VTC IDs the replay's causes name, by cause ID. */
	replayCauseSources: Record<string, string[]>;
	budgets: Row[];
	pxd: Row[];
	phase1: { outcome?: unknown } | null;
	rehearsal: RehearsalFacts | null;
	zmx: ZmxFacts | null;
	owned: OwnedCode;
	/** The release version `yen-vt/vt-inputs.json` pins. */
	pin: string | null;
}

export interface RehearsalFacts {
	problems: string[];
	evidence: string;
	suites_failed: number;
	suites_run: number;
	replay_differences: number;
	/** The replay differences whose run in the new release is not the reference's. */
	replay_off_reference: number;
	key_differences: number;
	header_removed: number;
	update_must_edit: string[];
	second_pins: string[];
}

export interface ZmxFacts {
	evidence: string;
	recommended: string | null;
	recommended_evidence: string | null;
	release_versions: string[];
	exit_with_patch: number | null;
	replay_equal: number;
	replay_streams: number;
	unstable_without_owner: number;
	recipe_name_check: string | null;
}

export interface OwnedCode {
	direct_by_dir: Record<string, number>;
	direct_total: number;
	extracted_host_total: number | null;
	direct_vt_replaces_upstream_macos: number | null;
}

/** What a row needs when its value reads as met on evidence that is not a run. */
export const UNTESTED =
	"The value reads as met on evidence that is not an executed run: a run that executes it, recorded with its result.";

const EVIDENCE = new Set(["executed", "source-inspected", "unverified"]);
/** The input's own evidence; an input that states none, or cannot be read, is unverified. */
const evidenceOf = (value: unknown): string =>
	typeof value === "string" && EVIDENCE.has(value) ? value : "unverified";

interface Judged {
	question: Question;
	slug: string;
	input: string;
	record: string;
	field: string;
	value: unknown;
	state: State;
	needs: string | null;
	who: Who;
	evidence: unknown;
	/** What the row needs when its value reads as met on evidence that is not a run. */
	untested?: string;
}

/**
 * One row. A met row rests on an executed run: a value that reads as met on a
 * source read or an unverified claim is no tested implementation, so the row
 * stays pending.
 */
function exitRow(j: Judged): ExitRow {
	const evidence = evidenceOf(j.evidence);
	const untested = j.state === "met" && evidence !== "executed";
	const state: State = untested ? "pending" : j.state;
	const needs = untested ? (j.untested ?? UNTESTED) : j.needs;
	const override = state === "met" ? undefined : WHO_OVERRIDES[j.input];
	return {
		evidence,
		field: j.field,
		id: `${ID_PREFIX}-${j.question}.${j.slug}`,
		input: j.input,
		needs: state === "met" ? null : needs,
		owner: OWNER,
		question: j.question,
		record: j.record,
		state,
		value: typeof j.value === "string" ? j.value : JSON.stringify(j.value),
		who: state === "met" ? "none" : (override?.who ?? j.who),
	};
}

/** The state a value gives: met, not-met, or pending for every other value. */
export function stateOf(
	value: unknown,
	met: readonly string[],
	notMet: readonly string[] = [],
): State {
	if (typeof value !== "string") return "pending";
	if (met.includes(value)) return "met";
	return notMet.includes(value) ? "not-met" : "pending";
}

const text = (...parts: unknown[]): string | null => {
	const kept = parts.filter(
		(p): p is string => typeof p === "string" && p.length > 0,
	);
	return kept.length > 0 ? kept.join(" ") : null;
};

// ------------------------------------------------------------- coverage

function ledgerRows(vtp: Row[]): ExitRow[] {
	return vtp.map((row) =>
		exitRow({
			evidence: row.evidence,
			field: "state",
			input: String(row.id),
			slug: String(row.id),
			needs: text(
				row.gap,
				row.proving_run ? `Run: ${String(row.proving_run)}` : null,
			),
			question: "coverage",
			record: VTP_ROWS,
			state: stateOf(row.state, ["proven", "works"]),
			value: row.state,
			who: row.state === "needs-person" ? "person" : "agent",
		}),
	);
}

function adapterRows(adp: ExitInputs["adp"]): ExitRow[] {
	return adp.map((op) =>
		exitRow({
			evidence: op.evidence,
			field: "operations[].coverage",
			input: op.id,
			slug: op.id,
			needs:
				op.coverage === "partial"
					? text(op.note, "Finish it in yen-vt or the host and test it.")
					: "No yen-vt symbol provides it: yen-vt or the host that adopts it implements it with a test.",
			question: "coverage",
			record: ADP_COVERAGE,
			state: stateOf(op.coverage, ["provided"]),
			untested:
				"A public yen-vt symbol provides it, and ADAPTER_COVERAGE names no passed yen-vt test that exercises the operation: a test that calls one of its symbols and asserts on the result, named in its checks and passed in rebuild/vt-pane/report.json.",
			value: op.coverage,
			who: "agent",
		}),
	);
}

function replayOpenRows(vro: Row[]): ExitRow[] {
	return vro.map((row) =>
		exitRow({
			evidence: row.evidence,
			field: "status",
			input: String(row.id),
			slug: String(row.id),
			needs: text(row.needs),
			question: "coverage",
			record: VRO_ROWS,
			state: stateOf(row.status, ["pass"], ["fail"]),
			value: row.status,
			// A failed comparison of the two libraries is the release's behavior.
			who:
				row.level === "library" && row.status === "fail" ? "operator" : "agent",
		}),
	);
}

function replyRows(aqr: Row[]): ExitRow[] {
	return aqr.map((row) =>
		exitRow({
			evidence: row.evidence,
			field: "result",
			input: String(row.id),
			slug: String(row.id),
			needs: text(row.gap) ?? "A reply the comparison cannot judge.",
			question: "coverage",
			record: AQR_ROWS,
			state: stateOf(row.result, ["equal", "explained"], ["finding"]),
			value: row.result,
			who: "agent",
		}),
	);
}

function directAppRows(vda: Row[]): ExitRow[] {
	return vda.map((row) =>
		exitRow({
			evidence: row.evidence,
			field: "state",
			input: String(row.id),
			slug: String(row.id),
			needs: text("A run that observes:", row.claim),
			question: "coverage",
			record: VDA_ROWS,
			state: stateOf(row.state, ["observed"]),
			value: row.state,
			who: row.state === "needs-person" ? "person" : "agent",
		}),
	);
}

function capabilityNeeds(row: Row): string {
	const owner =
		typeof row.owner_role === "string" && row.owner_role.length > 0
			? null
			: "Name an owner.";
	const comparison = Array.isArray(row.comparison)
		? (row.comparison as string[]).join(" ")
		: "";
	return (
		text(
			`Build ${String(row.recommended)} on the direct route and test it against the reference.`,
			comparison ? `Comparison: ${comparison}` : null,
			owner,
		) ?? ""
	);
}

/** A capability is met only with an owner and a status that means built and tested. */
export function capabilityState(
	row: Row,
	tested: readonly string[] = CAP_TESTED_STATUSES,
): State {
	return typeof row.owner_role === "string" && row.owner_role.length > 0
		? stateOf(row.status, tested)
		: "pending";
}

function capabilityRows(cap: Row[]): ExitRow[] {
	return cap.map((row) =>
		exitRow({
			evidence: row.evidence,
			field: "status",
			input: String(row.id),
			slug: String(row.id),
			needs: capabilityNeeds(row),
			question: "coverage",
			record: CAP_ROWS,
			state: capabilityState(row),
			value: row.status,
			who: "agent",
		}),
	);
}

/** The upstream-vt status of a change that cannot run in YEN; such a row is no input. */
export const VTC_NOT_APPLICABLE = "not-applicable";

/** The VTC rows a cause of a differing replay stream names. */
export function replayVtcIds(
	vrp: Row[],
	causeSources: Record<string, string[]>,
): string[] {
	const ids = new Set<string>();
	for (const row of vrp)
		for (const cause of (row.causes as string[] | undefined) ?? [])
			for (const id of causeSources[cause] ?? []) ids.add(id);
	return [...ids].sort();
}

function vtcNeeds(row: Row | undefined, named: boolean): string {
	if (!row)
		return "The replay names this VTC row, and the upstream-vt set has no such row.";
	if (named)
		return "The replay shows the pinned release lacks this upstream change, and the update rehearsal finds no release that carries it: a release that does, or the operator's decision on the release's behavior.";
	if (row.evidence === "executed" && row.candidate_evidence)
		return (
			text(
				"The row's fixture ran on both sides and did not settle the row.",
				row.result ? String(row.result) : null,
			) ?? ""
		);
	return (
		text(
			"The engine pin holds this upstream change, its row is open and no replay cause names it: a run of the row's fixture on both sides.",
			row.fixture ? `Fixture: ${String(row.fixture)}` : null,
			row.expected ? `Expected: ${String(row.expected)}` : null,
		) ?? ""
	);
}

/**
 * Every upstream change that can run in YEN, and every row a replay cause
 * names. A difference the replay shows waits for the operator; a change no
 * replay cause names waits for an agent's run.
 */
function vtcRows(inputs: ExitInputs): ExitRow[] {
	const named = new Set(replayVtcIds(inputs.vrp, inputs.replayCauseSources));
	const open = inputs.vtc
		.filter((r) => r.status !== VTC_NOT_APPLICABLE)
		.map((r) => String(r.id));
	return [...new Set([...open, ...named])].sort().map((id) => {
		const row = inputs.vtc.find((r) => r.id === id);
		return exitRow({
			evidence: row?.evidence,
			field: "status",
			input: id,
			slug: id,
			needs: vtcNeeds(row, named.has(id)),
			question: "coverage",
			record: VTC_ROWS,
			state: stateOf(row?.status, ["pass"], ["fail"]),
			value: row?.status ?? "missing",
			who: named.has(id) ? "operator" : "agent",
		});
	});
}

export function coverageRows(inputs: ExitInputs): ExitRow[] {
	return [
		...ledgerRows(inputs.vtp),
		...adapterRows(inputs.adp),
		...replayOpenRows(inputs.vro),
		...replyRows(inputs.aqr),
		...directAppRows(inputs.vda),
		...capabilityRows(inputs.cap),
		...vtcRows(inputs),
	];
}

// ----------------------------------------------------------- maintenance

/** A release may change behavior toward the reference; a change that ends anywhere else fails the update. */
function libraryUpdateState(r: RehearsalFacts | null): State {
	if (!r || r.problems.length > 0 || r.suites_run === 0) return "pending";
	const clean =
		r.suites_failed === 0 &&
		r.replay_off_reference === 0 &&
		r.key_differences === 0 &&
		r.header_removed === 0;
	return clean ? "met" : "not-met";
}

function libraryUpdateRow(r: RehearsalFacts | null): ExitRow {
	return exitRow({
		evidence: r?.evidence,
		field:
			"sides.*.attempts[last].suite, sides.to.replay, replay.differences, header_diff.removed",
		input: REHEARSAL,
		slug: "library-update",
		needs: r
			? text(
					r.problems.length > 0
						? `77 --check fails: ${r.problems.join("; ")}`
						: null,
					"A rehearsal whose final suites pass and whose replay runs are equal across the two releases or end in the new one as the reference's do.",
				)
			: `${REHEARSAL} cannot be read; run 77-vt-update-rehearsal.ts --run.`,
		question: "maintenance",
		record: REHEARSAL,
		state: libraryUpdateState(r),
		value: r
			? `suites_failed=${r.suites_failed} replay_differences=${r.replay_differences} replay_off_reference=${r.replay_off_reference} key_differences=${r.key_differences} header_removed=${r.header_removed}`
			: "unreadable",
		who: "agent",
	});
}

function updateEditsState(r: RehearsalFacts | null): State {
	if (!r || r.problems.length > 0 || r.update_must_edit.length === 0)
		return "pending";
	const allowed = new Set([PIN_FILE, ...r.second_pins]);
	return r.update_must_edit.every(
		(path) => allowed.has(path) && path.startsWith("yen-vt/"),
	)
		? "met"
		: "not-met";
}

/** The two-pin finding: an update edits the input file and each second pin, and no product feature. */
function updateEditsRow(r: RehearsalFacts | null): ExitRow {
	return exitRow({
		evidence: r?.evidence,
		field: "update_must_edit",
		input: REHEARSAL,
		slug: "update-edits",
		needs:
			"An update must edit only yen-vt/vt-inputs.json and the package files that quote the pinned version; a rehearsal that lists another file shows an update edits a product feature.",
		question: "maintenance",
		record: REHEARSAL,
		state: updateEditsState(r),
		value: r ? r.update_must_edit.join(",") : "unreadable",
		who: "agent",
	});
}

function zmxDependencyState(z: ZmxFacts | null, pin: string | null): State {
	if (!z || z.recommended === null || pin === null) return "pending";
	if (z.release_versions.some((v) => v !== pin)) return "pending";
	if (z.recommended_evidence !== "executed") return "pending";
	const passes =
		z.exit_with_patch === 0 &&
		z.replay_streams > 0 &&
		z.replay_equal === z.replay_streams &&
		z.unstable_without_owner === 0;
	return passes ? "met" : "not-met";
}

function zmxDependencyRow(z: ZmxFacts | null, pin: string | null): ExitRow {
	return exitRow({
		evidence: z?.evidence,
		field:
			"options.recommended, experiment.attempts[last].exit, replay.streams[].equal, experiment.unstable_inputs[].owner",
		input: ZMX_OPTIONS,
		slug: "zmx-dependency",
		needs:
			"The recommended zmx dependency builds from the pinned release, replays equal to the shipped zmx, and names an owner for each unstable input; run 67 and 69 on the pinned release.",
		question: "maintenance",
		record: ZMX_OPTIONS,
		state: zmxDependencyState(z, pin),
		value: z
			? `recommended=${z.recommended} exit_with_patch=${z.exit_with_patch} replay_equal=${z.replay_equal}/${z.replay_streams} unstable_without_owner=${z.unstable_without_owner} releases=${z.release_versions.join(",")}`
			: "unreadable",
		who: "agent",
	});
}

function recipeRow(z: ZmxFacts | null): ExitRow {
	return exitRow({
		evidence: z?.evidence,
		field: "output.recipe_name_check",
		input: ZMX_EXPERIMENT,
		slug: "zmx-recipe-name-check",
		needs:
			"The name check of scripts/48-vendor-zmx.sh rejects a zmx built from the release module, whose strings name libghostty: the operator decides whether a shipped zmx may hold those strings; then the check changes or the strings go, and 67-zmx-experiment.ts runs again.",
		question: "maintenance",
		record: ZMX_EXPERIMENT,
		state: stateOf(z?.recipe_name_check, ["passes"]),
		value: z?.recipe_name_check ?? "unreadable",
		// The check is a release gate on a shipped binary's strings; relaxing it is not an agent's call.
		who: "operator",
	});
}

/** The owned code is judged only against a set limit and a readable extracted-host total. */
export function ownedCodeState(
	o: OwnedCode,
	limit: number | null = OWNED_CODE_LIMIT,
): State {
	if (limit === null || o.extracted_host_total === null) return "pending";
	return o.direct_total <= limit ? "met" : "not-met";
}

function ownedCodeRow(o: OwnedCode): ExitRow {
	return exitRow({
		evidence: "executed",
		field: "owned_code.direct_total",
		input: TRADEOFF,
		slug: "owned-code",
		needs:
			"No owner doc sets a limit on the YEN-owned code the direct route adds; the operator sets OWNED_CODE_LIMIT in scripts/rebuild/lib/phase4-exit-rows.ts, or decides by BUD-lines-total on a direct app that carries every capability.",
		question: "maintenance",
		record: TRADEOFF,
		state: ownedCodeState(o),
		value: `direct_total=${o.direct_total} extracted_host_total=${o.extracted_host_total} direct_vt_replaces_upstream_macos=${o.direct_vt_replaces_upstream_macos}`,
		who: "operator",
	});
}

export function maintenanceRows(inputs: ExitInputs): ExitRow[] {
	return [
		libraryUpdateRow(inputs.rehearsal),
		updateEditsRow(inputs.rehearsal),
		zmxDependencyRow(inputs.zmx, inputs.pin),
		recipeRow(inputs.zmx),
		ownedCodeRow(inputs.owned),
	];
}

// --------------------------------------------------------------- budgets

function budgetNeeds(pxd: Row | undefined): string {
	if (!pxd) return "No pane-budget-comparison row names this budget.";
	if (pxd.verdict === "pending-operator")
		return "The reference budget is pending: the operator runs the command in rebuild/exit/decision/comparison.json.";
	if (pxd.verdict === "inconclusive")
		return `A comparable pair lacks: ${((pxd.missing as string[]) ?? []).join(", ")}.`;
	return text(
		"No direct-route measurement by the budget's method.",
		pxd.reason,
	) as string;
}

function budgetRows(inputs: ExitInputs): ExitRow[] {
	return inputs.budgets.map((bud) => {
		const pxd = inputs.pxd.find(
			(r) => r.subject === "budget" && r.budget === bud.id,
		);
		return exitRow({
			evidence: pxd?.evidence,
			field: "verdict",
			input: pxd ? String(pxd.id) : String(bud.id),
			slug: String(bud.id),
			needs: budgetNeeds(pxd),
			question: "budgets",
			record: pxd ? PXD_ROWS : BUD_ROWS,
			state: stateOf(pxd?.verdict, ["within"], ["fails"]),
			value: pxd?.verdict ?? "missing",
			who: pxd?.verdict === "pending-operator" ? "operator" : "agent",
		});
	});
}

/**
 * The Phase 1 rule gives continue or stop only from comparable measured pairs
 * (75-phase1-decision.ts, whose rules 97 runs against the tree); an undecided
 * record measures nothing.
 */
function phase1Evidence(phase1: ExitInputs["phase1"]): string | undefined {
	if (!phase1) return undefined;
	return phase1.outcome === "continue" || phase1.outcome === "stop"
		? "executed"
		: "source-inspected";
}

function phase1Row(phase1: ExitInputs["phase1"]): ExitRow {
	return exitRow({
		evidence: phase1Evidence(phase1),
		field: "outcome",
		input: PHASE1_DECISION,
		slug: "phase1-decision",
		needs:
			"The Phase 1 rule stays undecided while its undecided_by rows are open; they are the PXD rows behind the budget rows of this set.",
		question: "budgets",
		record: PHASE1_DECISION,
		state: stateOf(phase1?.outcome, ["continue"], ["stop"]),
		value: typeof phase1?.outcome === "string" ? phase1.outcome : "unreadable",
		who: "operator",
	});
}

export function budgetExitRows(inputs: ExitInputs): ExitRow[] {
	return [...budgetRows(inputs), phase1Row(inputs.phase1)];
}

/** Every row, sorted by ID. */
export function allExitRows(inputs: ExitInputs): ExitRow[] {
	return [
		...coverageRows(inputs),
		...maintenanceRows(inputs),
		...budgetExitRows(inputs),
	].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
