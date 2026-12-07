// The record of a VT core replay run and what the generator derives from it
// (`_docs/16-rebuild.md` → VT core replay): the comparison within each core
// across chunkings, the comparison between the cores, the cause of each
// difference, the key matrix, and the rows. Pure: tests/226 runs it on fixtures.

import type { Row } from "../../lib/rebuild-data";
import { sha256 } from "../../lib/rebuild-data";
import {
	CAUSES,
	type Cause,
	causeRows,
	OPEN_COMPARISONS,
} from "./replay-causes";
import { CHUNKINGS, type CutCounts, cutCounts } from "./replay-chunk";
import {
	type Cell,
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
	/** The exit status of each chunking's driver process, or 128 plus the signal number when a signal ended it. */
	exits: Record<string, number>;
	/** The state of each chunking whose digest differs from the whole write; empty when every chunking agrees. */
	differing: Record<string, State>;
	/** For each chunking whose driver did not exit 0: the signal or exit status, and the library's panic line (lib/replay-run.ts). */
	crashes?: Record<string, string>;
}

export interface StreamRecord {
	name: string;
	covers: string[];
	size: [number, number];
	descriptor_sha256: string;
	cuts: Record<string, CutCounts>;
}

/** What a record must have been made from to stand for this tree (`lib/replay-bindings.ts`). */
export interface Bindings {
	driver_sha256: string;
	xcframework_sha256: string;
	sha256sums_sha256: string;
	version: string;
	engine_commit: string;
	app_commit: string;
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
	// A crash is a result: every chunking must end the way the whole write does.
	if (exit !== r.exits.whole) return [`${core}|${stream}|${c}|exit|${exit}`];
	if (exit !== 0) {
		const crash = r.crashes?.[c] ?? "no crash recorded";
		return crash === (r.crashes?.whole ?? "no crash recorded")
			? []
			: [`${core}|${stream}|${c}|crash|${crash}`];
	}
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
	if (
		rec.keys.events.join(",") !== EVENTS.map((e) => e.name).join(",") ||
		rec.keys.configs.join(",") !== CONFIGS.map((c) => c.name).join(",")
	)
		problems.push(
			"the key matrix events or settings are not lib/replay-keys.ts's; rerun --run",
		);
	return problems;
}

/** The record is of two different cores: each driver defines one library's functions, and the reference library's inputs are the app engine's files plus build files. */
function provenanceProblems(rec: RunRecord): string[] {
	const problems: string[] = [];
	const defined = (side: Record<string, unknown>) =>
		(side.driver_defined ?? {}) as { ghostty?: number; yen?: number };
	const ref = defined(rec.reference);
	const cand = defined(rec.candidate);
	if (ref.ghostty !== 0 || !((ref.yen ?? 0) > 0))
		problems.push(
			"the reference driver does not define only the reference library's functions",
		);
	if (cand.yen !== 0 || !((cand.ghostty ?? 0) > 0))
		problems.push(
			"the candidate driver does not define only the release library's functions",
		);
	const inApp = Number(rec.reference.inputs_in_app_engine ?? 0);
	const only = (rec.reference.library_only_inputs ?? []) as string[];
	if (inApp <= 0 || inApp + only.length !== Number(rec.reference.inputs))
		problems.push(
			"the reference inputs are not files of the app engine plus library-only files",
		);
	for (const p of only.filter((p) => p.startsWith("src/terminal/")))
		problems.push(`${p}: a terminal source the app engine did not compile`);
	return problems;
}

function bindingProblems(rec: RunRecord, b: Bindings): string[] {
	const pairs: [string, unknown, string][] = [
		["driver source", rec.driver_sha256, b.driver_sha256],
		["release archive", rec.candidate.xcframework_sha256, b.xcframework_sha256],
		[
			"release SHA256SUMS",
			rec.candidate.sha256sums_sha256,
			b.sha256sums_sha256,
		],
		["release version", rec.candidate.header_version, b.version],
		["engine commit", rec.reference.engine_commit, b.engine_commit],
		["app commit", rec.reference.app_commit, b.app_commit],
	];
	return pairs
		.filter(([, got, want]) => got !== want)
		.map(([name]) => `the record's ${name} is not this tree's; rerun --run`);
}

const anyCell = (s: State, f: (c: Cell) => boolean) =>
	s.rows.some((r) => r.c.some(f));

/** Each field of the final state the comparison reads, and whether a state holds a value other than the default for it. */
export const FIELD_PROBES: [string, (s: State) => boolean][] = [
	["cell text", (s) => anyCell(s, (c) => c[1] !== "")],
	["cell width", (s) => anyCell(s, (c) => c[2] !== 0)],
	["cell style", (s) => anyCell(s, (c) => c[3] !== null)],
	["cell link", (s) => anyCell(s, (c) => c[4] !== null)],
	["a protected cell", (s) => anyCell(s, (c) => c[5] !== 0)],
	["cell semantic content", (s) => anyCell(s, (c) => c[6] !== 0)],
	["a cell background", (s) => anyCell(s, (c) => c[7] !== null)],
	["a wrapped row", (s) => s.rows.some((r) => r.f[0] !== 0)],
	["a wrap continuation row", (s) => s.rows.some((r) => r.f[1] !== 0)],
	["a semantic prompt row", (s) => s.rows.some((r) => r.f[2] !== 0)],
	["a pending wrap", (s) => s.cursor[2] !== 0],
	["a hidden cursor", (s) => s.cursor[3] === 0],
	["the alternate screen", (s) => s.screen !== 0],
	["scrollback", (s) => s.scrollback > 0],
	["Kitty keyboard flags", (s) => s.kitty_keyboard !== 0],
	["mouse tracking", (s) => s.mouse_tracking !== 0],
	["the parser outside ground", (s) => s.ground === 0],
	["a title", (s) => s.title !== ""],
	["a working directory", (s) => s.pwd !== ""],
	["a dynamic color", (s) => s.colors.some((c) => c.startsWith("#"))],
	["a palette entry", (s) => Object.keys(s.palette).length > 0],
	[
		"a Kitty image",
		(s) => ((s.kitty as { images?: unknown[] })?.images?.length ?? 0) > 0,
	],
	["a pen", (s) => s.pen !== null],
	["a reply", (s) => s.replies !== ""],
	["an event", (s) => s.events.length > 0],
];

/** Modes that keep one value in every stream, each with the reason no stream can change it. */
export const FIXED_MODES: Record<string, string> = {};

function fixedModes(states: State[]): string[] {
	const seen = new Map<string, Set<string>>();
	for (const s of states)
		for (const [mode, value] of Object.entries(s.modes)) {
			const values = seen.get(mode) ?? new Set<string>();
			values.add(String(value));
			seen.set(mode, values);
		}
	return [...seen].filter(([, v]) => v.size < 2).map(([mode]) => mode);
}

/**
 * The compared fields that no stream of a core leaves away from the default:
 * two cores always agree on such a field, so its comparison proves nothing.
 */
export function vacuousFields(rec: RunRecord): string[] {
	const out: string[] = [];
	for (const core of ["reference", "candidate"] as const) {
		const states = Object.values(rec.cores[core]).flatMap((r) =>
			r.state ? [r.state] : [],
		);
		for (const [name, probe] of FIELD_PROBES)
			if (!states.some(probe)) out.push(`${core}: no stream leaves ${name}`);
		for (const mode of fixedModes(states))
			if (!(mode in FIXED_MODES))
				out.push(`${core}: mode ${mode} has one value in every stream`);
	}
	return out;
}

/** One line per crash message of a core: the message and how many chunkings ended with it. */
export function crashSummary(core: string, r: CoreRun): string[] {
	const counts = new Map<string, number>();
	for (const crash of Object.values(r.crashes ?? {}))
		counts.set(crash, (counts.get(crash) ?? 0) + 1);
	return [...counts]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(
			([crash, n]) =>
				`${core}: ${crash} at ${n} of ${Object.keys(r.exits).length} chunkings`,
		);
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
		crashes: [
			...crashSummary("reference", ref),
			...crashSummary("candidate", cand),
		],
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
				// With no differing cell the two tables are equal, so one flip check covers both.
				flip.unchanged.length === 0 &&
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
	const sameOrder =
		JSON.stringify(states[0]?.events) === JSON.stringify(states[1]?.events);
	const reported = sameOrder
		? `reference ${holds[0]} and candidate ${holds[1]} render-hold events, in the same order`
		: "the two cores report different event sequences";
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
		status: missing.length === 0 && sameOrder ? "pass" : "fail",
		result: missing.length === 0 ? reported : missing.join("; "),
		needs:
			"The redraw itself needs the candidate renderer: VRO-synchronized-output-redraw.",
	};
}

interface DriverRun {
	core: "reference" | "candidate";
	stream: string;
	c: string;
	e: number;
}

/** Every driver process of both cores that did not exit 0, whole write first. */
export function failedRuns(rec: RunRecord): DriverRun[] {
	const runs = (["reference", "candidate"] as const).flatMap((core) =>
		Object.entries(rec.cores[core]).flatMap(([stream, r]) =>
			Object.entries(r.exits).map(([c, e]) => ({ core, stream, c, e })),
		),
	);
	const failed = runs.filter((r) => r.e !== 0);
	return [
		...failed.filter((r) => r.c === "whole"),
		...failed.filter((r) => r.c !== "whole"),
	];
}

const PANE_EXIT =
	"The exit status of a program in a pane needs the candidate app's process wiring (rebuild/vt-pane covers the yen-vt package).";

/** Every driver run of both cores exited 0. */
export function exitRow(rec: RunRecord, causes: Cause[] = CAUSES): Row {
	const runs = (["reference", "candidate"] as const).flatMap((core) =>
		Object.entries(rec.cores[core]).flatMap(([stream, r]) =>
			Object.entries(r.exits).map(([c, e]) => ({ core, stream, c, e })),
		),
	);
	const failed = failedRuns(rec);
	const streams = new Set(failed.map((f) => f.stream));
	const rows = causes
		.filter((c) => c.crash && c.streams.some((s) => streams.has(s)))
		.flatMap(causeRows);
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
		needs: failed.length
			? `The crash of ${rows.join(", ") || "a stream no cause names"}: a release that completes ${[...streams].join(", ")}, or the operator's decision on the release's behavior. ${PANE_EXIT}`
			: PANE_EXIT,
	};
}

/** The crash a cause names is the one the record holds, and the other core exits 0. */
function isCauseCrash(cause: Cause, ref: CoreRun, cand: CoreRun): boolean {
	if (!cause.crash) return false;
	const [crashed, other] =
		cause.crash.core === "candidate" ? [cand, ref] : [ref, cand];
	return (
		other.exits.whole === 0 &&
		crashed.exits.whole === cause.crash.exit &&
		crashed.crashes?.whole === cause.crash.message
	);
}

interface StreamResult {
	row: Row;
	within: string[];
	diffs: number;
	explained: number;
	used: string[];
	/** A cause explains this stream's exit-status difference between the cores. */
	crashJudged: boolean;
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
		causes: causesFor(s.name, d, causes).filter(
			(c) => d.kind !== "exit" || isCauseCrash(c, ref, cand),
		),
	}));
	return {
		row: streamRow(s, rec, within, diffs, matched),
		within,
		diffs: diffs.length,
		explained: matched.filter((m) => m.causes.length > 0).length,
		used: matched.flatMap((m) => m.causes.map((c) => c.id)),
		crashJudged: matched.some(
			(m) => m.d.kind === "exit" && m.causes.length > 0,
		),
	};
}

/**
 * A driver process that did not exit 0 is a judged result only when a cause
 * explains its stream's exit-status difference between the cores; any other
 * crash fails the generator. Chunkings that end otherwise than the whole
 * write already fail within the core.
 */
function crashProblems(rec: RunRecord, results: StreamResult[]): string[] {
	const judged = new Set(
		results.filter((r) => r.crashJudged).map((r) => String(r.row.stream)),
	);
	return failedRuns(rec)
		.filter((r) => !judged.has(r.stream))
		.map(
			(r) =>
				`VRO-exit-status-library: ${r.core}|${r.stream}|${r.c}|${r.e} is not a crash a cause judges`,
		);
}

/** A cause explains the number of differences its table entry says, and at least one. */
function causeProblems(causes: Cause[], used: string[]): string[] {
	const counts = new Map<string, number>();
	for (const id of used) counts.set(id, (counts.get(id) ?? 0) + 1);
	return causes.flatMap((c) => {
		const n = counts.get(c.id) ?? 0;
		if (n === 0) return [`cause ${c.id} matches no observed difference`];
		return n === c.differences
			? []
			: [
					`cause ${c.id} explains ${n} differences, and its entry says ${c.differences}`,
				];
	});
}

/**
 * Compare everything again from the record, attach causes, and build the rows.
 * A problem fails the generator: a stale or foreign record, a difference
 * inside one core, a difference with no cause, a cause that explains nothing
 * or another count, a compared field no stream sets, and a failed library row.
 */
export function analyze(
	rec: RunRecord,
	causes: Cause[] = CAUSES,
	bindings?: Bindings,
): Analysis {
	const problems = [
		...recordProblems(rec),
		...provenanceProblems(rec),
		...vacuousFields(rec),
		...(bindings ? bindingProblems(rec, bindings) : []),
	];
	const results: StreamResult[] = [];
	for (const s of rec.streams) {
		const r = compareStream(s, rec, causes);
		if (typeof r === "string") problems.push(r);
		else results.push(r);
	}
	for (const r of results) {
		for (const w of r.within) problems.push(`within one core: ${w}`);
		for (const u of r.row.unexplained as string[])
			problems.push(`no cause for ${u}`);
	}
	problems.push(
		...causeProblems(
			causes,
			results.flatMap((r) => r.used),
		),
	);
	const sum = (f: (r: StreamResult) => number) =>
		results.reduce((n, r) => n + f(r), 0);
	const keys = keyRow(rec);
	const executed = [keys.row, syncRow(rec), exitRow(rec, causes)];
	// A failed exit row is a result when every crash is judged; crashProblems names the others.
	for (const row of executed.slice(0, 2))
		if (row.status !== "pass") problems.push(`${row.id}: ${row.result}`);
	problems.push(...crashProblems(rec, results));
	const equal = results.filter((r) => r.diffs === 0).length;
	return {
		problems,
		rows: results.map((r) => r.row),
		openRows: [...executed, ...OPEN_COMPARISONS],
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
