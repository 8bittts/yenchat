// The judge step of the upgrade acceptance rows (`63-upgrade-acceptance.ts`):
// each row's verdict from the committed guest upgrade records
// (`lib/guest-upgrade-judge.ts`), written into the row. A pass names the record
// it was observed in and the record's transition method; a pending row keeps
// its reason; a pass or fail without its record stops the generator, so no row
// closes by inference.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isRetiredRow } from "../../lib/rebuild-decisions";
import { FIXTURE_RECORD } from "../62-fixture-home";
import { ALT_TERM } from "./guest-upgrade";
import {
	type Coverage,
	controlResults,
	DISPLAY_OWED,
	judgeRow,
	type Row,
	UPGRADE_DIR,
	UPGRADE_KIND,
	type UpgradeRecord,
	type Verdict,
} from "./guest-upgrade-judge";

/** The main sessions run the offline judge reads; up-u1 is kept as evidence outside the repository. */
export const MAIN_RUN = "up-u1b";
/** The fault run whose controls the offline judge checks; up-u4 stays as evidence. */
export const CONTROL_RUN = "up-u4b";
/** The no-YEN control clones the named macOS causes rest on. */
export const NO_YEN_RUNS = ["up-c0", "up-c1"];
/** The display checklist for the rows whose stored state passed and whose display is owed. */
export const CHECKLIST = "rebuild/upgrade/display-checklist.md";

const SPARKLE =
	"Phase 6 repeats the row with the update delivered through Sparkle.";

/** The committed records by run name. */
export function readUpgradeRecords(
	root: string,
): Record<string, UpgradeRecord> {
	const dir = join(root, UPGRADE_DIR);
	if (!existsSync(dir)) return {};
	const out: Record<string, UpgradeRecord> = {};
	for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
		const r = JSON.parse(readFileSync(join(dir, f), "utf8")) as UpgradeRecord;
		if (r.kind === UPGRADE_KIND) out[r.run] = r;
	}
	return out;
}

/** Every row's verdict with the main run, and the control run's verdicts. */
export function judgeRows(
	root: string,
	rows: Row[],
): { verdicts: Verdict[]; controls: Verdict[] | null } {
	const records = readUpgradeRecords(root);
	const m = JSON.parse(readFileSync(join(root, FIXTURE_RECORD), "utf8")) as {
		coverage: Record<string, Coverage>;
	};
	const base = {
		floorRelease: records["up-u2a"] ?? null,
		floorCandidate: records["up-u2b"] ?? null,
		coverage: m.coverage,
		noYen: NO_YEN_RUNS.flatMap((n) => (records[n] ? [records[n]] : [])),
	};
	const judge = (main: UpgradeRecord | null) =>
		rows.map((r) => judgeRow(r, { ...base, main }, ALT_TERM));
	return {
		verdicts: judge(records[MAIN_RUN] ?? null),
		controls: records[CONTROL_RUN] ? judge(records[CONTROL_RUN]) : null,
	};
}

const recordPath = (run: string) => `${UPGRADE_DIR}/${run}.json`;

/** The verdict's runs, each with its committed record; a missing record stops. */
function runRecords(
	v: Verdict,
	records: Record<string, UpgradeRecord>,
): UpgradeRecord[] {
	if (!v.run) throw new Error(`${v.id}: ${v.outcome} with no run`);
	return v.run.split("+").map((run) => {
		const r = records[run];
		if (!r) throw new Error(`${v.id}: no committed record for ${run}`);
		return r;
	});
}

/** A pass or fail: the record it was observed in, every record it rests on, and the transition method. */
function judgedRow(
	row: Row,
	v: Verdict,
	records: Record<string, UpgradeRecord>,
): Row {
	const runs = runRecords(v, records);
	const candidate = runs[runs.length - 1] as UpgradeRecord;
	const rests = v.cause?.rests_on ?? [];
	for (const run of rests)
		if (!records[run])
			throw new Error(`${v.id}: no committed record for ${run}`);
	const out: Row = {
		...row,
		status: v.outcome,
		evidence: "executed",
		candidate_evidence: recordPath(candidate.run),
		records: [...runs.map((r) => recordPath(r.run)), ...rests.map(recordPath)],
		transition: `transition.method: ${candidate.transition.method.replace}`,
		notes: v.outcome === "pass" ? SPARKLE : `Fail: ${v.reason}. ${SPARKLE}`,
	};
	if (v.cause)
		out.cause = {
			id: v.cause.id,
			rests_on: rests.map(recordPath),
			entries: v.cause.entries,
		};
	return out;
}

/** One row with its verdict written in. */
export function outcomeRow(
	row: Row,
	v: Verdict,
	records: Record<string, UpgradeRecord>,
): Row {
	if (v.outcome !== "pending") return judgedRow(row, v, records);
	if (v.reason === DISPLAY_OWED && v.state) {
		const [r] = runRecords(v, records);
		return {
			...row,
			status: "pending",
			state: v.state,
			candidate_evidence: recordPath((r as UpgradeRecord).run),
			notes: `Pending: ${DISPLAY_OWED}. The stored state is judged ${v.state} in that record; the display waits on ${CHECKLIST}.`,
		};
	}
	return { ...row, status: "pending", notes: `Pending: ${v.reason}.` };
}

/** The rows with the guest judge's outcomes from the committed records. */
export function upgradeOutcomes(
	root: string,
	rows: Record<string, unknown>[],
): Record<string, unknown>[] {
	const judged = rows as Row[];
	const { verdicts } = judgeRows(root, judged);
	const records = readUpgradeRecords(root);
	// A row a product decision retired has no case left to judge.
	return judged.map((row, i) =>
		isRetiredRow(row as never)
			? row
			: outcomeRow(row, verdicts[i] as Verdict, records),
	);
}

/** Why the offline upgrade check fails: a failed row, a control that is missing or not as fixed in advance, or a stale display checklist. */
export function upgradeCheckFindings(
	verdicts: Verdict[],
	controls: Verdict[] | null,
	listText: string,
	committedList: string | null,
): string[] {
	const out = verdicts
		.filter((v) => v.outcome === "fail")
		.map((v) => `${v.id}: fail: ${v.reason}`);
	if (!controls) out.push("no control run record");
	else
		for (const c of controlResults(controls, CONTROL_RUN))
			if (!c.pass)
				out.push(
					`control ${c.fault}: failed ${c.failed.join(",") || "none"}, expected ${c.expected.join(",")}`,
				);
	if (listText !== committedList) out.push(`${CHECKLIST} is stale`);
	return out;
}
