// The record of a VT core replay run and what the generator derives from it
// (`_docs/16-rebuild.md` → VT core replay): the comparison within each core
// across chunkings, the comparison between the cores, the cause of each
// difference, the key matrix, and the rows. Pure: tests/226 runs it on fixtures.

import type { Row } from "../../lib/rebuild-data";
import { sha256 } from "../../lib/rebuild-data";
import { CAUSES, type Cause, OPEN_COMPARISONS } from "./replay-causes";
import { CHUNKINGS, type CutCounts, cutCounts } from "./replay-chunk";
import {
	compareStates,
	type Difference,
	describe,
	type State,
} from "./replay-compare";
import { CONFIGS, EVENTS, optionFlipChanges } from "./replay-keys";
import { STREAMS, streamDescriptor } from "./replay-streams";

export const RUN_RECORD = "rebuild/replay/run.json";
export const ROWS_FILE = "rebuild/rows/vt-replay.jsonl";
export const OPEN_ROWS_FILE = "rebuild/rows/vt-replay-open.jsonl";
const OWNER = "_docs/16-rebuild.md";

export interface CoreRun {
	/** The state after the whole-write chunking. */
	state: State | null;
	digests: Record<string, string | null>;
	exits: Record<string, number>;
	/** The state of each chunking whose digest differs from the whole write; empty when every chunking agrees. */
	differing: Record<string, State>;
}

export interface StreamRecord {
	name: string;
	covers: string[];
	size: [number, number];
	descriptor_sha256: string;
	cuts: Record<string, CutCounts>;
}

export interface RunRecord {
	chunkings: string[];
	driver_sha256: string;
	reference: Record<string, unknown>;
	candidate: Record<string, unknown>;
	streams: StreamRecord[];
	cores: {
		reference: Record<string, CoreRun>;
		candidate: Record<string, CoreRun>;
	};
	keys: {
		events: string[];
		configs: string[];
		reference: string[][];
		candidate: string[][];
	};
	launch_services_unregistered: number;
}

function chunkingDifferences(
	stream: string,
	core: string,
	c: string,
	r: CoreRun,
): string[] {
	const exit = r.exits[c];
	if (exit === undefined) return [`${core}|${stream}|${c}|missing|run`];
	if (exit !== 0) return [`${core}|${stream}|${c}|exit|${exit}`];
	if (!r.state) return [`${core}|${stream}|whole|missing|state`];
	if (r.digests[c] === r.digests.whole) return [];
	const state = r.differing[c];
	if (!state) return [`${core}|${stream}|${c}|missing|differing state`];
	const diffs = compareStates({ exit: 0, state: r.state }, { exit: 0, state });
	if (diffs.length === 0)
		return [`${core}|${stream}|${c}|digest|state equal but digest differs`];
	return diffs.map((d) => `${core}|${describe(stream, c, d)}`);
}

/** Each difference between a chunking and the whole write inside one core, naming the core, stream, chunking, kind and position. */
export function withinCore(stream: string, core: string, r: CoreRun): string[] {
	return CHUNKINGS.flatMap((c) => chunkingDifferences(stream, core, c.name, r));
}

/** The causes whose stream and kinds match one difference. */
export function causesFor(
	stream: string,
	d: Difference,
	causes: Cause[] = CAUSES,
): Cause[] {
	return causes.filter(
		(c) =>
			c.streams.includes(stream) &&
			c.kinds.includes(d.kind) &&
			(!c.where || c.where.test(d.where)),
	);
}

export interface Analysis {
	problems: string[];
	rows: Row[];
	openRows: Row[];
	summary: {
		streams: number;
		chunkings: number;
		equal: number;
		differing: number;
		differences: number;
		explained: number;
		unexplained: number;
		withinFailures: number;
		keyCells: number;
		keyDifferences: number;
		optionFlipChanged: number;
	};
}

function streamProblems(rec: RunRecord): string[] {
	const problems: string[] = [];
	const recorded = new Map(rec.streams.map((s) => [s.name, s]));
	for (const s of STREAMS) {
		const r = recorded.get(s.name);
		if (!r) {
			problems.push(`${s.name}: not in the record; rerun --run`);
			continue;
		}
		if (r.descriptor_sha256 !== sha256(streamDescriptor(s))) {
			problems.push(`${s.name}: the stream changed since the run; rerun --run`);
			continue;
		}
		const stale = CHUNKINGS.filter(
			(c) => JSON.stringify(r.cuts[c.name]) !== JSON.stringify(cutCounts(s, c)),
		);
		for (const c of stale)
			problems.push(
				`${s.name}|${c.name}: recorded cut counts differ from lib/replay-chunk.ts`,
			);
	}
	const known = new Set(STREAMS.map((s) => s.name));
	for (const r of rec.streams)
		if (!known.has(r.name))
			problems.push(
				`${r.name}: in the record but not in lib/replay-streams.ts`,
			);
	return problems;
}

function recordProblems(rec: RunRecord): string[] {
	const problems: string[] = [];
	if (rec.chunkings.join(",") !== CHUNKINGS.map((c) => c.name).join(","))
		problems.push(
			"the record's chunkings are not lib/replay-chunk.ts's; rerun --run",
		);
	if (rec.streams.length === 0) problems.push("the record holds no stream");
	problems.push(...streamProblems(rec));
	const cuts = rec.streams.flatMap((s) => Object.values(s.cuts));
	if (!cuts.some((c) => c.inside_escape > 0))
		problems.push("no chunking cuts inside an escape sequence");
	if (!cuts.some((c) => c.inside_utf8 > 0))
		problems.push("no chunking cuts inside a UTF-8 sequence");
	const complete = [rec.keys.reference, rec.keys.candidate].every(
		(t) => t.length === CONFIGS.length,
	);
	if (!complete)
		problems.push("the key matrix does not hold every encoder config");
	if (rec.keys.events.join(",") !== EVENTS.map((e) => e.name).join(","))
		problems.push(
			"the key matrix events are not lib/replay-keys.ts's; rerun --run",
		);
	return problems;
}

function streamRow(
	s: StreamRecord,
	rec: RunRecord,
	within: string[],
	diffs: Difference[],
	matched: { d: Difference; causes: Cause[] }[],
): Row {
	const ref = rec.cores.reference[s.name] as CoreRun;
	const cand = rec.cores.candidate[s.name] as CoreRun;
	const cuts = Object.values(s.cuts);
	const unexplained = matched.filter((m) => m.causes.length === 0);
	return {
		id: `VRP-${s.name}`,
		owner: OWNER,
		evidence: "executed",
		stream: s.name,
		covers: s.covers,
		size: `${s.size[0]}x${s.size[1]}`,
		chunkings: CHUNKINGS.length,
		cuts_inside_escape: cuts.reduce((n, c) => n + c.inside_escape, 0),
		cuts_inside_utf8: cuts.reduce((n, c) => n + c.inside_utf8, 0),
		reference_digest: (ref.digests.whole ?? "none").slice(0, 16),
		candidate_digest: (cand.digests.whole ?? "none").slice(0, 16),
		within_core: within.length === 0 ? "equal" : within,
		cross_core: diffs.length === 0 ? "equal" : "differs",
		differences: diffs.map((d) => describe(s.name, "whole", d)),
		causes: [
			...new Set(matched.flatMap((m) => m.causes.map((c) => c.id))),
		].sort(),
		unexplained: unexplained.map((m) => describe(s.name, "whole", m.d)),
	};
}

function keyRow(rec: RunRecord): {
	row: Row;
	differences: number;
	cells: number;
	flip: ReturnType<typeof optionFlipChanges>;
} {
	let differences = 0;
	let cells = 0;
	const where: string[] = [];
	rec.keys.reference.forEach((row, ci) => {
		row.forEach((bytes, ei) => {
			cells++;
			if (rec.keys.candidate[ci]?.[ei] !== bytes) {
				differences++;
				where.push(`${rec.keys.configs[ci]}|${rec.keys.events[ei]}`);
			}
		});
	});
	const flip = optionFlipChanges(rec.keys.reference);
	const flipCandidate = optionFlipChanges(rec.keys.candidate);
	return {
		cells,
		differences,
		flip,
		row: {
			id: "VRO-key-matrix-library",
			owner: OWNER,
			evidence: "executed",
			comparison: "key matrix",
			level: "library",
			fixture: `${EVENTS.length} key events a macOS host hands the encoder, under ${CONFIGS.length} encoder settings (option-as-alt, Kitty flags, cursor-key mode), through each core's key encoder`,
			expected:
				"Both cores write the same bytes for every event and setting, and flipping option-as-alt from false to true changes the legacy bytes of every left Alt key whose text the host left untranslated",
			reference_evidence: RUN_RECORD,
			candidate_evidence: RUN_RECORD,
			check: "automated",
			status:
				differences === 0 &&
				flip.unchanged.length === 0 &&
				flipCandidate.unchanged.length === 0 &&
				flip.changed > 0
					? "pass"
					: "fail",
			result: `${cells} cells, ${differences} differing${where.length ? ` (${where.slice(0, 5).join(", ")})` : ""}; option-as-alt flip changes ${flip.changed} of ${flip.changed + flip.unchanged.length} legacy left Alt cells in the reference and ${flipCandidate.changed} in the candidate`,
			needs:
				"Layout translation, dead keys and IME composition run in the host before the encoder; they need the host key matrix row.",
		},
	};
}

export const SYNC_STREAM = "synchronized-output";
export const HOLD_EVENTS = ["render-hold:on", "render-hold:off"];

/** Both cores report the synchronized-output hold to the host, on and off, at every chunking. */
export function syncRow(rec: RunRecord): Row {
	const states = (["reference", "candidate"] as const).map(
		(core) => rec.cores[core][SYNC_STREAM]?.state ?? null,
	);
	const missing = states.flatMap((s, i) =>
		HOLD_EVENTS.filter((e) => !s?.events.includes(e)).map(
			(e) => `${i === 0 ? "reference" : "candidate"} lacks ${e}`,
		),
	);
	const holds = states.map(
		(s) => s?.events.filter((e) => e.startsWith("render-hold:")).length ?? 0,
	);
	return {
		id: "VRO-synchronized-output-library",
		owner: OWNER,
		evidence: "executed",
		comparison: "synchronized output, library level",
		level: "library",
		fixture: `The ${SYNC_STREAM} stream: mode 2026 set, reset, set again, a resize while held, and RIS while held, with the render-hold callback installed`,
		expected:
			"Each core reports the hold on and off through the render-hold callback, and the two cores report the same sequence",
		reference_evidence: RUN_RECORD,
		candidate_evidence: RUN_RECORD,
		check: "automated",
		status:
			missing.length === 0 &&
			JSON.stringify(states[0]?.events) === JSON.stringify(states[1]?.events)
				? "pass"
				: "fail",
		result:
			missing.length === 0
				? `reference ${holds[0]} and candidate ${holds[1]} render-hold events, in the same order`
				: missing.join("; "),
		needs:
			"The redraw itself needs the candidate renderer: VRO-synchronized-output-redraw.",
	};
}

/** Every driver run of both cores exited 0. */
export function exitRow(rec: RunRecord): Row {
	const runs = (["reference", "candidate"] as const).flatMap((core) =>
		Object.entries(rec.cores[core]).flatMap(([stream, r]) =>
			Object.entries(r.exits).map(([c, e]) => ({ core, stream, c, e })),
		),
	);
	const failed = runs.filter((r) => r.e !== 0);
	return {
		id: "VRO-exit-status-library",
		owner: OWNER,
		evidence: "executed",
		comparison: "exit status, library level",
		level: "library",
		fixture: "Every driver process of both cores, one per stream and chunking",
		expected: "Every process exits 0 after printing its state",
		reference_evidence: RUN_RECORD,
		candidate_evidence: RUN_RECORD,
		check: "automated",
		status: runs.length > 0 && failed.length === 0 ? "pass" : "fail",
		result: `${runs.length - failed.length} of ${runs.length} processes exited 0${
			failed.length
				? `; ${failed
						.slice(0, 5)
						.map((f) => `${f.core}|${f.stream}|${f.c}|${f.e}`)
						.join(", ")}`
				: ""
		}`,
		needs:
			"The exit status of a program in a pane needs the candidate app's process wiring (rebuild/vt-pane covers the yen-vt package).",
	};
}

interface StreamResult {
	row: Row;
	within: string[];
	diffs: number;
	explained: number;
	used: string[];
}

function compareStream(
	s: StreamRecord,
	rec: RunRecord,
	causes: Cause[],
): StreamResult | string {
	const ref = rec.cores.reference[s.name];
	const cand = rec.cores.candidate[s.name];
	if (!ref || !cand) return `${s.name}: a core has no run`;
	const within = [
		...withinCore(s.name, "reference", ref),
		...withinCore(s.name, "candidate", cand),
	];
	const diffs = compareStates(
		{ exit: ref.exits.whole ?? -1, state: ref.state },
		{ exit: cand.exits.whole ?? -1, state: cand.state },
	);
	const matched = diffs.map((d) => ({
		d,
		causes: causesFor(s.name, d, causes),
	}));
	return {
		row: streamRow(s, rec, within, diffs, matched),
		within,
		diffs: diffs.length,
		explained: matched.filter((m) => m.causes.length > 0).length,
		used: matched.flatMap((m) => m.causes.map((c) => c.id)),
	};
}

/** Compare everything again from the record, attach causes, and build the rows. */
export function analyze(rec: RunRecord, causes: Cause[] = CAUSES): Analysis {
	const problems = recordProblems(rec);
	const results: StreamResult[] = [];
	for (const s of rec.streams) {
		const r = compareStream(s, rec, causes);
		if (typeof r === "string") problems.push(r);
		else results.push(r);
	}
	for (const r of results)
		for (const w of r.within) problems.push(`within one core: ${w}`);
	const used = new Set(results.flatMap((r) => r.used));
	for (const c of causes)
		if (!used.has(c.id))
			problems.push(`cause ${c.id} matches no observed difference`);
	const sum = (f: (r: StreamResult) => number) =>
		results.reduce((n, r) => n + f(r), 0);
	const keys = keyRow(rec);
	const equal = results.filter((r) => r.diffs === 0).length;
	return {
		problems,
		rows: results.map((r) => r.row),
		openRows: [keys.row, syncRow(rec), exitRow(rec), ...OPEN_COMPARISONS],
		summary: {
			streams: rec.streams.length,
			chunkings: rec.chunkings.length,
			equal,
			differing: rec.streams.length - equal,
			differences: sum((r) => r.diffs),
			explained: sum((r) => r.explained),
			unexplained: sum((r) => r.diffs - r.explained),
			withinFailures: sum((r) => r.within.length),
			keyCells: keys.cells,
			keyDifferences: keys.differences,
			optionFlipChanged: keys.flip.changed,
		},
	};
}
