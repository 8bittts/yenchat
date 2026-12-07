// The record of a library update rehearsal and its offline check
// (`_docs/16-rebuild.md` → Library update rehearsal). Pure: tests/230 runs
// the rules on fixture records, and 77-vt-update-rehearsal.ts --check runs
// them on the committed record against the tree's pin.

import type { Row } from "../../lib/rebuild-data";
import { compareStates, type Difference, type State } from "./replay-compare";
import {
	diffHeaders,
	type HeaderDiff,
	type HeaderSide,
} from "./vt-update-headers";
import {
	changedFiles,
	type FileMap,
	type ListedFailure,
	type SuiteRun,
	suiteProblems,
} from "./vt-update-suite";

export const RECORD_FILE = "rebuild/vt-update/rehearsal.json";
export const ROWS_FILE = "rebuild/rows/vt-update.jsonl";
export const INPUTS_PATH = "yen-vt/vt-inputs.json";
const OWNER = "_docs/16-rebuild.md";

export interface Verification {
	release_dir: string;
	sha256sums_sha256: string;
	/** The signed list's digest equals the one yen-vt/vt-inputs.json pins (the pinned side only). */
	sums_digest_pinned: boolean;
	minisign_public_key: string;
	trusted_comment: string;
	xcframework: string;
	xcframework_sha256: string;
	/** The archive's digest equals its line in the signed list. */
	listed_in_sums: boolean;
	header_version: string;
	slice_headers_equal: boolean;
}

export interface Attempt {
	label: string;
	/** Text replacements in the staged copy besides the input file, each a second pin. */
	edits: { path: string; from: string; to: string }[];
	/** Paths whose staged digest differs from the tracked package. */
	changed_files: string[];
	files: FileMap;
	build_exit: number | null;
	suite: SuiteRun | null;
	listed_failures: ListedFailure[];
}

export interface Side {
	version: string;
	verification: Verification;
	headers: HeaderSide;
	attempts: Attempt[];
	replay: {
		build_info: Record<string, unknown>;
		digests: Record<string, Record<string, string | null>>;
		exits: Record<string, Record<string, number>>;
		crashes?: Record<string, Record<string, string>>;
		keys: string[][];
	};
}

export interface VersionDifference {
	stream: string;
	chunking: string;
	kind: string;
	where: string;
}

export interface Rehearsal {
	library: string;
	releases_found: { version: string; how: string }[];
	release_listing: string;
	pair: { from: string; to: string; why: string };
	pinned_side: "from" | "to";
	tracked_package: FileMap;
	declared_tests: string[];
	header_diff: HeaderDiff;
	sides: { from: Side; to: Side };
	replay: {
		driver_sha256: string;
		streams: string[];
		chunkings: string[];
		differences: VersionDifference[];
		/** The whole-write states of each stream whose versions differ, for the offline recount. */
		differing_states: Record<string, { from: State; to: State }>;
		key_cells: number;
		key_differences: string[];
		pinned_matches_committed_candidate: {
			compared: number;
			equal: number;
			unequal: string[];
		};
	};
	known_differences: {
		id: string;
		stream: string;
		versions_equal: boolean;
		pinned_matches_committed: boolean;
		closed_by_pair: boolean;
	}[];
	update_must_edit: string[];
	regenerate: string[];
	evidence: string;
	swift: string;
	timing_claims: string;
}

interface PinInputs {
	version: string;
	sha256sums_sha256: string;
	minisign_public_key: string;
	xcframework: { name: string; sha256: string };
}

/** The final attempt of a side: the one the record's results stand on. */
export function finalAttempt(side: Side): Attempt | undefined {
	return side.attempts[side.attempts.length - 1];
}

function pinProblems(rec: Rehearsal, pin: PinInputs): string[] {
	const side = rec.sides[rec.pinned_side];
	const v = side.verification;
	const pairs: [string, unknown, unknown][] = [
		["version", side.version, pin.version],
		["SHA256SUMS digest", v.sha256sums_sha256, pin.sha256sums_sha256],
		["XCFramework", v.xcframework, pin.xcframework.name],
		["XCFramework digest", v.xcframework_sha256, pin.xcframework.sha256],
		["minisign key", v.minisign_public_key, pin.minisign_public_key],
	];
	return pairs
		.filter(([, got, want]) => got !== want)
		.map(
			([name]) =>
				`the pinned side's ${name} is not the one ${INPUTS_PATH} names; rerun the rehearsal`,
		);
}

function verificationProblems(
	label: string,
	side: Side,
	pin: PinInputs,
	pinned: boolean,
): string[] {
	const v = side.verification;
	const problems: string[] = [];
	if (v.minisign_public_key !== pin.minisign_public_key)
		problems.push(`${label}: SHA256SUMS was not verified with the pinned key`);
	if (!v.trusted_comment.includes("file:SHA256SUMS"))
		problems.push(`${label}: no trusted comment from a verified signature`);
	if (!v.listed_in_sums)
		problems.push(`${label}: the archive is not the one the signed list names`);
	if (v.xcframework !== `ghostty-vt-${side.version}.xcframework.zip`)
		problems.push(`${label}: the archive name does not carry the version`);
	if (v.header_version !== side.version)
		problems.push(`${label}: the headers say ${v.header_version}`);
	if (!v.slice_headers_equal)
		problems.push(`${label}: the slices' headers differ`);
	if (pinned && !v.sums_digest_pinned)
		problems.push(`${label}: the signed list is not the pinned one`);
	return problems;
}

function attemptProblems(
	label: string,
	a: Attempt,
	tracked: FileMap,
	final: boolean,
): string[] {
	const problems: string[] = [];
	const changed = changedFiles(tracked, a.files);
	if (JSON.stringify(changed) !== JSON.stringify(a.changed_files))
		problems.push(
			`${label}: the staged package changed ${changed.join(", ") || "nothing"}, and the record lists ${a.changed_files.join(", ") || "nothing"}`,
		);
	const edited = new Set([INPUTS_PATH, ...a.edits.map((e) => e.path)]);
	for (const p of changed.filter((p) => !edited.has(p)))
		problems.push(`${label}: ${p} changed with no edit that says why`);
	if (final || a.build_exit === 0)
		problems.push(...suiteProblems(label, a.suite, a.listed_failures));
	else if (a.build_exit === null)
		problems.push(`${label}: the build did not run`);
	return problems;
}

function sideProblems(
	name: "from" | "to",
	rec: Rehearsal,
	pin: PinInputs,
): string[] {
	const side = rec.sides[name];
	const label = `${name} ${side.version}`;
	const problems = verificationProblems(
		label,
		side,
		pin,
		rec.pinned_side === name,
	);
	if (side.attempts.length === 0) problems.push(`${label}: no staged build`);
	side.attempts.forEach((a, i) => {
		const final = i === side.attempts.length - 1;
		problems.push(
			...attemptProblems(`${label} ${a.label}`, a, rec.tracked_package, final),
		);
	});
	const final = finalAttempt(side);
	if (final?.suite) {
		const names = Object.keys(final.suite.results).sort();
		if (JSON.stringify(names) !== JSON.stringify(rec.declared_tests))
			problems.push(`${label}: the results do not name every declared test`);
	}
	return problems;
}

function headerProblems(rec: Rehearsal): string[] {
	const recount = diffHeaders(rec.sides.from.headers, rec.sides.to.headers);
	const problems: string[] = [];
	for (const key of Object.keys(recount) as (keyof HeaderDiff)[]) {
		const want = recount[key];
		const got = rec.header_diff[key] ?? [];
		const unlisted = want.filter((x) => !got.includes(x));
		const stale = got.filter((x) => !want.includes(x));
		for (const x of unlisted)
			problems.push(`header change not listed in ${key}: ${x}`);
		for (const x of stale)
			problems.push(
				`header change listed in ${key} but not in the surfaces: ${x}`,
			);
	}
	return problems;
}

function updateProblems(rec: Rehearsal): string[] {
	const a = finalAttempt(rec.sides.from);
	const b = finalAttempt(rec.sides.to);
	if (!a || !b) return [];
	const changed = changedFiles(a.files, b.files);
	if (JSON.stringify(changed) === JSON.stringify(rec.update_must_edit))
		return [];
	return [
		`the update changes ${changed.join(", ") || "nothing"}, and the record lists ${rec.update_must_edit.join(", ") || "nothing"}`,
	];
}

function replayProblems(rec: Rehearsal): string[] {
	return [...digestProblems(rec), ...recountProblems(rec)];
}

/** Each stream and chunking ran in both versions, and the record lists a difference exactly where the digests differ. */
function digestProblems(rec: Rehearsal): string[] {
	const problems: string[] = [];
	const listed = new Set(
		rec.replay.differences.map((d) => `${d.stream}|${d.chunking}`),
	);
	for (const stream of rec.replay.streams)
		for (const c of rec.replay.chunkings) {
			const a = runOutcome(rec.sides.from, stream, c);
			const b = runOutcome(rec.sides.to, stream, c);
			const broken = [a, b].map(outcomeProblem).find((p) => p !== null);
			const at = `${stream}|${c}`;
			if (broken) problems.push(`${at}: ${broken}`);
			else if (!sameOutcome(a, b) && !listed.has(at))
				problems.push(
					`${at}: the versions differ and the record lists no difference`,
				);
			else if (sameOutcome(a, b) && listed.has(at))
				problems.push(
					`${at}: a difference is listed where the versions are equal`,
				);
		}
	return problems;
}

interface RunOutcome {
	exit: number | undefined;
	crash: string | null;
	digest: string | null;
}

/** One release's run of one stream at one chunking: exit, crash and state digest. */
export function runOutcome(
	side: Side,
	stream: string,
	chunking: string,
): RunOutcome {
	return {
		exit: side.replay.exits[stream]?.[chunking],
		crash: side.replay.crashes?.[stream]?.[chunking] ?? null,
		digest: side.replay.digests[stream]?.[chunking] ?? null,
	};
}

/** A run is a result when it printed a state and exited 0, or did not exit 0 and records its crash. */
function outcomeProblem(o: RunOutcome): string | null {
	if (o.exit === undefined) return "a driver run is missing";
	if (o.exit === 0)
		return o.digest ? null : "a driver run that exited 0 has no state";
	return o.crash ? null : "a driver run that did not exit 0 records no crash";
}

/** Two runs end the same way: the same state, or the same exit and crash. */
export function sameOutcome(a: RunOutcome, b: RunOutcome): boolean {
	return a.exit === b.exit && a.crash === b.crash && a.digest === b.digest;
}

/** Each run that crashes the same way in both releases, as stream|chunking|crash. */
export function crashesInBoth(rec: Rehearsal): string[] {
	const out: string[] = [];
	for (const stream of rec.replay.streams)
		for (const c of rec.replay.chunkings) {
			const a = runOutcome(rec.sides.from, stream, c);
			const b = runOutcome(rec.sides.to, stream, c);
			if (a.crash !== null && sameOutcome(a, b))
				out.push(`${stream}|${c}|${a.crash}`);
		}
	return out.sort();
}

/** The whole-write differences recounted from the stored states. */
function recountProblems(rec: Rehearsal): string[] {
	const problems: string[] = [];
	for (const [stream, s] of Object.entries(rec.replay.differing_states)) {
		const recount = versionDifferences(stream, "whole", s.from, s.to);
		const got = rec.replay.differences.filter(
			(d) => d.stream === stream && d.chunking === "whole",
		);
		// The committed record sorts keys, so compare each difference by its fields.
		const key = (d: VersionDifference) =>
			`${d.stream}|${d.chunking}|${d.kind}|${d.where}`;
		if (recount.map(key).join("\n") !== got.map(key).join("\n"))
			problems.push(
				`${stream}|whole: the listed differences are not the recount`,
			);
	}
	return problems;
}

/** The differences between two versions' states, by stream, chunking, kind and position (76's comparison). */
export function versionDifferences(
	stream: string,
	chunking: string,
	from: State,
	to: State,
): VersionDifference[] {
	return compareStates({ exit: 0, state: from }, { exit: 0, state: to }).map(
		(d: Difference) => ({ stream, chunking, kind: d.kind, where: d.where }),
	);
}

/** What an update of the real pin reruns, from the scripts that read yen-vt/vt-inputs.json or the libghostty_vt pin. */
export const REGENERATE: readonly string[] = [
	"02-reference-record.ts (the libghostty_vt pin in rebuild/reference.json)",
	"03-upstream-vt-commits.ts",
	"10-official-artifact.ts",
	"31-vt-release-surface.ts",
	"32-vt-build-info.ts",
	"76-vt-replay.ts --run",
	"93-vt-pane-run.ts",
	"94-vt-effect-decisions.ts --check",
	"95-vt-pane-ledger.ts",
	"96-app-replies.ts --direct",
	"78-direct-app.ts",
	"79-direct-guest.ts",
	"77-vt-update-rehearsal.ts --run",
];

/** The record's rerun list must be the list above, so a script added to it reaches the record and its row. */
function regenerateProblems(rec: Rehearsal): string[] {
	return JSON.stringify(rec.regenerate) === JSON.stringify(REGENERATE)
		? []
		: ["the record's rerun list is not the list of scripts that read the pin"];
}

/**
 * Every rule `77 --check` holds the committed record to: the pinned side is
 * the tree's pin, each archive verified, each version's suite ran with every
 * failure listed, every header change listed, and every changed package file
 * listed.
 */
export function rehearsalProblems(rec: Rehearsal, pin: PinInputs): string[] {
	return [
		...pinProblems(rec, pin),
		...sideProblems("from", rec, pin),
		...sideProblems("to", rec, pin),
		...headerProblems(rec),
		...updateProblems(rec),
		...replayProblems(rec),
		...regenerateProblems(rec),
	];
}

const row = (id: string, topic: string, finding: string, facts: Row): Row => ({
	id: `VUR-${id}`,
	owner: OWNER,
	evidence: "executed",
	topic,
	finding,
	facts,
	source: RECORD_FILE,
});

function suiteFacts(a: Attempt | undefined): Row {
	const results = Object.values(a?.suite?.results ?? {});
	const n = (r: string) => results.filter((x) => x === r).length;
	return {
		attempt: a?.label ?? null,
		build_exit: a?.build_exit ?? null,
		passed: n("passed"),
		failed: n("failed"),
		skipped: n("skipped"),
		not_run: n("not-run"),
		changed_files: a?.changed_files ?? [],
	};
}

function sideRows(name: "from" | "to", rec: Rehearsal): Row[] {
	const side = rec.sides[name];
	const v = side.verification;
	const out = [
		row(
			`verify-${side.version}`,
			"verification",
			`${v.xcframework} matches its line in SHA256SUMS, whose minisign signature verifies with the pinned key${v.sums_digest_pinned ? ", and the list's digest is the pinned one" : ""}; the headers say ${v.header_version}.`,
			{
				sha256sums_sha256: v.sha256sums_sha256,
				xcframework_sha256: v.xcframework_sha256,
				trusted_comment: v.trusted_comment,
				slice_headers_equal: v.slice_headers_equal,
			},
		),
	];
	for (const a of side.attempts) {
		const f = suiteFacts(a);
		const causes = [...new Set(a.listed_failures.map((l) => l.cause))];
		out.push(
			row(
				`suite-${side.version}-${a.label}`,
				"suite",
				`The package staged against ${side.version} (${a.label}) builds with exit ${a.build_exit}; with libdispatch strict ${f.passed} tests pass, ${f.failed} fail, ${f.skipped} skip and ${f.not_run} do not run${causes.length ? `; every failure has a listed cause (${causes.join(", ")})` : ""}.`,
				{ ...f, causes },
			),
		);
	}
	return out;
}

function replayRow(rec: Rehearsal): Row {
	const r = rec.replay;
	const streams = [...new Set(r.differences.map((d) => d.stream))].sort();
	const kinds = [...new Set(r.differences.map((d) => d.kind))].sort();
	const m = r.pinned_matches_committed_candidate;
	const crashes = crashesInBoth(rec);
	const crashed = [
		...new Set(
			crashes.map((x) => {
				const [stream, , ...crash] = x.split("|");
				return `${stream}: ${crash.join("|")}`;
			}),
		),
	];
	return row(
		"replay",
		"replay",
		`${r.streams.length} streams at ${r.chunkings.length} chunkings through each release: ${streams.length === 0 ? "every run ends the same way across the versions" : `${streams.length} streams differ (${streams.join(", ")})`}${crashes.length > 0 ? `; ${crashes.length} runs crash the same way in both releases (${crashed.join("; ")})` : ""}; the key matrix differs in ${r.key_differences.length} of ${r.key_cells} cells; the pinned side equals 76's committed candidate in ${m.equal} of ${m.compared} runs.`,
		{
			differing_streams: streams,
			difference_kinds: kinds,
			differences: r.differences.length,
			crashes_in_both: crashes,
			key_differences: r.key_differences.length,
			pinned_matches_committed: `${m.equal}/${m.compared}`,
		},
	);
}

/** The files an update edits, and why the pin-only staging of the other release failed. */
function packageRow(rec: Rehearsal): Row {
	const other = rec.sides[rec.pinned_side === "to" ? "from" : "to"];
	const causes = other.attempts.flatMap((a) =>
		[...new Set(a.listed_failures.map((l) => l.cause))].map(
			(c) =>
				`${a.label}: ${a.listed_failures.filter((l) => l.cause === c).length} failures from ${c}`,
		),
	);
	const second = other.attempts.flatMap((a) => a.edits.map((e) => e.path));
	return row(
		"package-edits",
		"package",
		`An update between the two releases edits ${rec.update_must_edit.join(" and ")} in the package: the input file, and ${second.length > 0 ? `each second pin that quotes the version (${[...new Set(second)].join(", ")})` : "no second pin"}${causes.length > 0 ? `; staged against ${other.version} with the input file alone, ${causes.join("; ")}` : ""}.`,
		{
			update_must_edit: rec.update_must_edit,
			second_pins: [...new Set(second)].sort(),
			causes,
		},
	);
}

/** One row per finding of the rehearsal. */
export function rehearsalRows(rec: Rehearsal): Row[] {
	const d = rec.header_diff;
	const rows: Row[] = [
		row(
			"releases",
			"releases",
			`The release host publishes ${rec.releases_found.map((r) => r.version).join(", ")}; the rehearsal runs ${rec.pair.from} to ${rec.pair.to}. ${rec.pair.why}`,
			{ found: rec.releases_found, listing: rec.release_listing },
		),
		...sideRows("from", rec),
		...sideRows("to", rec),
		row(
			"headers",
			"headers",
			`From ${rec.pair.from} to ${rec.pair.to} the public headers add ${d.added.length}, remove ${d.removed.length} and change ${d.changed.length} declarations (${d.changed.join(", ") || "none"}); ${d.comment_only_files.length} files change only in comments (${d.comment_only_files.join(", ") || "none"}).`,
			{ ...d },
		),
		replayRow(rec),
		packageRow(rec),
		...rec.known_differences.map((k) =>
			row(
				`known-${k.id}`,
				"known-difference",
				`${k.id} (stream ${k.stream}) is ${k.closed_by_pair ? "closed" : "not closed"} by the pair: the stream ends ${k.versions_equal ? "the same way" : "differently"} in the two releases, and the pinned side ${k.pinned_matches_committed ? "equals" : "differs from"} 76's committed candidate.`,
				{ ...k },
			),
		),
		row(
			"regenerate",
			"regenerate",
			`An update of the real pin then reruns ${rec.regenerate.join(", ")}.`,
			{ regenerate: rec.regenerate },
		),
	];
	return rows.sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
}
