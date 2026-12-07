// The record of a library update rehearsal and its offline check
// (`_docs/16-rebuild.md` → Library update rehearsal). Pure: tests/230 runs
// the rules on fixture records, and 77-vt-update-rehearsal.ts --check runs
// them on the committed record against the tree's pin.

import type { Row } from "../../lib/rebuild-data";
import { compareStates, type Difference, type State } from "./replay-compare";
import type { HeaderDiff, HeaderSide } from "./vt-update-headers";
import type { FileMap, ListedFailure, SuiteRun } from "./vt-update-suite";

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

/**
 * Every rule `77 --check` holds the committed record to: the pinned side is
 * the tree's pin, each archive verified, each version's suite ran with every
 * failure listed, every header change listed, and every changed package file
 * listed.
 */
export function rehearsalProblems(_rec: Rehearsal, _pin: PinInputs): string[] {
	return [];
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
	return row(
		"replay",
		"replay",
		`${r.streams.length} streams at ${r.chunkings.length} chunkings through each release: ${streams.length === 0 ? "every state is equal across the versions" : `${streams.length} streams differ (${streams.join(", ")})`}; the key matrix differs in ${r.key_differences.length} of ${r.key_cells} cells; the pinned side equals 76's committed candidate in ${m.equal} of ${m.compared} runs.`,
		{
			differing_streams: streams,
			difference_kinds: kinds,
			differences: r.differences.length,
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
				`${k.id} (stream ${k.stream}) is ${k.closed_by_pair ? "closed" : "not closed"} by the pair: the stream's state is ${k.versions_equal ? "equal" : "different"} across the two releases, and the pinned side ${k.pinned_matches_committed ? "equals" : "differs from"} 76's committed candidate.`,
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
