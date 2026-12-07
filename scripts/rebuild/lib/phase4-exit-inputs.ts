// Read every committed record the Phase 4 exit rule answers from
// (`_docs/16-rebuild.md` → Phase 4 exit decision), count the YEN-owned source
// the direct route adds, and hold the citation rules: each row's record must
// exist, and each row-backed input must be a row of that file.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Finding, type Row, sha256 } from "../../lib/rebuild-data";
import { buildTradeoff } from "../44-adapter-tradeoff";
import type { ExitRow } from "./phase4-exit";
import {
	ADP_COVERAGE,
	AQR_ROWS,
	BUD_ROWS,
	CAP_ROWS,
	DIRECT_SOURCE_DIRS,
	type ExitInputs,
	type OwnedCode,
	PHASE1_DECISION,
	PIN_FILE,
	PXD_ROWS,
	REHEARSAL,
	type RehearsalFacts,
	VDA_ROWS,
	VRO_ROWS,
	VRP_ROWS,
	VTC_ROWS,
	VTP_ROWS,
	WHO_OVERRIDES,
	ZDP_ROWS,
	ZMX_EXPERIMENT,
	ZMX_OPTIONS,
	ZMX_REPLAY,
	type ZmxFacts,
} from "./phase4-exit-rows";
import { CAUSES, causeSourceProblems } from "./replay-causes";
import { RUN_RECORD, type RunRecord } from "./replay-record";
import { readInputs, readSources } from "./vt-pane-run";
import {
	finalAttempt,
	type Rehearsal,
	rehearsalProblems,
} from "./vt-update-record";

/**
 * Every committed file the rows read, by name, so a change to one makes the
 * record stale. The plan is not one: ruleFindings checks its rule sentences,
 * and another slice's plan edit must not make this record stale.
 */
export const INPUT_FILES: Record<string, string> = {
	adapter_coverage: ADP_COVERAGE,
	app_query_replies: AQR_ROWS,
	budgets: BUD_ROWS,
	capability_assignments: CAP_ROWS,
	pane_budget_comparison: PXD_ROWS,
	phase1_decision: PHASE1_DECISION,
	pin: PIN_FILE,
	rehearsal: REHEARSAL,
	upstream_vt: VTC_ROWS,
	vt_direct_app: VDA_ROWS,
	vt_pane_wiring: VTP_ROWS,
	vt_replay: VRP_ROWS,
	vt_replay_open: VRO_ROWS,
	vt_replay_run: RUN_RECORD,
	zmx_experiment: ZMX_EXPERIMENT,
	zmx_options: ZMX_OPTIONS,
	zmx_options_rows: ZDP_ROWS,
	zmx_replay: ZMX_REPLAY,
};

function readText(root: string, path: string): string | null {
	const full = join(root, path);
	return existsSync(full) ? readFileSync(full, "utf8") : null;
}

function readJson<T>(root: string, path: string): T | null {
	const t = readText(root, path);
	if (t === null) return null;
	try {
		return JSON.parse(t) as T;
	} catch {
		return null;
	}
}

function readRows(root: string, path: string): Row[] {
	const t = readText(root, path);
	if (t === null) return [];
	return t
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as Row);
}

/** The digest of each input file, or `missing`. */
export function inputDigests(root: string): Record<string, string> {
	return Object.fromEntries(
		Object.entries(INPUT_FILES).map(([name, path]) => {
			const t = readText(root, path);
			return [name, t === null ? "missing" : sha256(t)];
		}),
	);
}

function pinVersion(root: string): string | null {
	try {
		return readInputs(root).version;
	} catch {
		return null;
	}
}

/** The listed differences whose run in the new release is not the reference's; with no reference run, every one. */
function offReference(root: string, rec: Rehearsal): number {
	const reference = readJson<RunRecord>(root, RUN_RECORD)?.cores.reference;
	const to = rec.sides.to.replay;
	return rec.replay.differences.filter(({ stream, chunking }) => {
		const want = reference?.[stream];
		return (
			!want ||
			to.exits[stream]?.[chunking] !== want.exits[chunking] ||
			to.digests[stream]?.[chunking] !== want.digests[chunking]
		);
	}).length;
}

/** Each upstream row a replay cause names must not contradict the replay. */
export function causeSourceFindings(root: string): Finding[] {
	return causeSourceProblems(CAUSES, readRows(root, VTC_ROWS)).map(
		(problem) => ({ where: VTC_ROWS, problem }),
	);
}

function rehearsalFacts(root: string): RehearsalFacts | null {
	const rec = readJson<Rehearsal>(root, REHEARSAL);
	if (!rec?.sides) return null;
	let problems: string[];
	try {
		problems = rehearsalProblems(rec, readInputs(root));
	} catch (error) {
		problems = [`77 cannot judge the record: ${String(error)}`];
	}
	const sides = [rec.sides.from, rec.sides.to];
	const suites = sides.map((s) => finalAttempt(s)?.suite?.results ?? null);
	const failed = suites.flatMap((r) =>
		r ? Object.values(r).filter((v) => v === "failed") : [],
	).length;
	const second = sides.flatMap((s) =>
		s.attempts.flatMap((a) => a.edits.map((e) => e.path)),
	);
	return {
		evidence: rec.evidence,
		header_removed: rec.header_diff.removed.length,
		key_differences: rec.replay.key_differences.length,
		problems,
		replay_differences: rec.replay.differences.length,
		replay_off_reference: offReference(root, rec),
		second_pins: [...new Set(second)].sort(),
		suites_failed: failed,
		suites_run: suites.filter((r) => r !== null).length,
		update_must_edit: rec.update_must_edit,
	};
}

interface ZmxRecords {
	options: { recommended?: string; release?: { version?: string } } | null;
	experiment: {
		evidence?: string;
		release?: { version?: string };
		attempts?: { exit: number }[];
		unstable_inputs?: { owner?: string }[];
		output?: { recipe_name_check?: string };
	} | null;
	replay: { streams?: { equal: boolean }[] } | null;
}

function zmxFacts(root: string): ZmxFacts | null {
	const r: ZmxRecords = {
		options: readJson(root, ZMX_OPTIONS),
		experiment: readJson(root, ZMX_EXPERIMENT),
		replay: readJson(root, ZMX_REPLAY),
	};
	if (!r.options || !r.experiment || !r.replay) return null;
	const recommended = r.options.recommended ?? null;
	const zdp = readRows(root, ZDP_ROWS).find((x) => x.option === recommended);
	const streams = r.replay.streams ?? [];
	return {
		evidence: r.experiment.evidence ?? "source-inspected",
		exit_with_patch: r.experiment.attempts?.at(-1)?.exit ?? null,
		recipe_name_check: r.experiment.output?.recipe_name_check ?? null,
		recommended,
		recommended_evidence: zdp ? String(zdp.evidence) : null,
		release_versions: [
			r.options.release?.version ?? "missing",
			r.experiment.release?.version ?? "missing",
		],
		replay_equal: streams.filter((s) => s.equal).length,
		replay_streams: streams.length,
		unstable_without_owner: (r.experiment.unstable_inputs ?? []).filter(
			(u) => !u.owner,
		).length,
	};
}

/** Non-blank lines of one source text. */
export function nonBlankLines(source: string): number {
	return source.split("\n").filter((line) => line.trim().length > 0).length;
}

/**
 * The declared counting rule: non-blank lines of every Swift, C and header
 * file under each folder of DIRECT_SOURCE_DIRS, read as 93-vt-pane-run.ts
 * reads package sources; the extracted host's count is 44-adapter-tradeoff's,
 * computed again from the tree.
 */
export function ownedCode(root: string): OwnedCode {
	const direct_by_dir: Record<string, number> = {};
	for (const dir of DIRECT_SOURCE_DIRS) {
		const files = existsSync(join(root, dir)) ? readSources(root, dir) : {};
		direct_by_dir[dir] = Object.values(files).reduce(
			(n, t) => n + nonBlankLines(t),
			0,
		);
	}
	let extracted: number | null = null;
	let replaces: number | null = null;
	try {
		const t = JSON.parse(buildTradeoff(root)) as {
			extracted_host: { total: number };
			direct_vt_replaces: { macos_estimate_total: number };
		};
		extracted = t.extracted_host.total;
		replaces = t.direct_vt_replaces.macos_estimate_total;
	} catch {
		extracted = null;
	}
	return {
		direct_by_dir,
		direct_total: Object.values(direct_by_dir).reduce((a, b) => a + b, 0),
		direct_vt_replaces_upstream_macos: replaces,
		extracted_host_total: extracted,
	};
}

function adapterOperations(root: string): ExitInputs["adp"] {
	const rec = readJson<{
		operations?: {
			id: string;
			coverage: string;
			note: string | null;
			evidence?: unknown;
		}[];
	}>(root, ADP_COVERAGE);
	return (rec?.operations ?? []).map((op) => ({
		coverage: op.coverage,
		evidence: op.evidence,
		id: op.id,
		note: op.note,
	}));
}

/** The VTC IDs each replay cause names in its source. */
export function causeSources(): Record<string, string[]> {
	return Object.fromEntries(
		CAUSES.map((c) => [c.id, c.source.match(/VTC-[0-9a-f]+/g) ?? []]),
	);
}

export function readExitInputs(root: string): ExitInputs {
	return {
		adp: adapterOperations(root),
		aqr: readRows(root, AQR_ROWS),
		budgets: readRows(root, BUD_ROWS),
		cap: readRows(root, CAP_ROWS),
		owned: ownedCode(root),
		phase1: readJson(root, PHASE1_DECISION),
		pin: pinVersion(root),
		pxd: readRows(root, PXD_ROWS),
		rehearsal: rehearsalFacts(root),
		replayCauseSources: causeSources(),
		vda: readRows(root, VDA_ROWS),
		vro: readRows(root, VRO_ROWS),
		vrp: readRows(root, VRP_ROWS),
		vtc: readRows(root, VTC_ROWS),
		vtp: readRows(root, VTP_ROWS),
		zmx: zmxFacts(root),
	};
}

/** Each input file must exist and hold something. */
export function inputFileFindings(root: string): Finding[] {
	return Object.values(INPUT_FILES)
		.filter((path) => {
			const t = readText(root, path);
			return t === null || t.trim().length === 0;
		})
		.map((path) => ({
			where: path,
			problem: "an input record is missing or empty",
		}));
}

const ROW_ID = /^[A-Z][A-Z0-9]*-/;

/** Each row's record must exist, and a row-backed input must be a row of that file. */
export function citationFindings(root: string, rows: ExitRow[]): Finding[] {
	const findings: Finding[] = [];
	const ids = new Map<string, Set<string>>();
	for (const row of rows) {
		const t = readText(root, row.record);
		if (t === null) {
			findings.push({
				where: row.id,
				problem: `cites ${row.record}, which does not exist`,
			});
			continue;
		}
		if (!ROW_ID.test(row.input) || !row.record.endsWith(".jsonl")) continue;
		if (!ids.has(row.record))
			ids.set(
				row.record,
				new Set(readRows(root, row.record).map((r) => String(r.id))),
			);
		if (!ids.get(row.record)?.has(row.input))
			findings.push({
				where: row.id,
				problem: `cites ${row.input}, which is not a row of ${row.record}`,
			});
	}
	return findings;
}

/** An override must name an input whose row is still not met, so the table cannot go stale. */
export function overrideFindings(rows: ExitRow[]): Finding[] {
	return Object.keys(WHO_OVERRIDES)
		.filter(
			(input) => !rows.some((r) => r.input === input && r.state !== "met"),
		)
		.map((input) => ({
			where: "scripts/rebuild/lib/phase4-exit-rows.ts",
			problem: `WHO_OVERRIDES names ${input}, which has no row that is not met`,
		}));
}
