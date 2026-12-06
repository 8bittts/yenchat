// Reconciliation checks for the source and bundle inventories
// (`_docs/16-rebuild.md` -> Source inventory, Bundle inventory). Each check is
// a pure function over rows and source facts, so tests/191 can run it on the
// committed sets and on a deliberately broken copy.

import type { Row } from "../../lib/rebuild-data";

export interface PipelineInputs {
	/** Overlay paths relative to `yen-terminal/overlays`, with their blob SHA-256. */
	overlays: Map<string, string>;
	/** Replacement-pair overlay paths. */
	pairs: string[];
	/** Patch-plan keys. */
	planKeys: string[];
}

export interface Summary {
	unattributed: string[];
	unused: Record<string, string[]>;
	sets: Record<string, string>;
	tree: { listing_sha256: string };
	build_graph: { compiled_mirror_files: number };
}

const ORIGINS = new Set(["inherited", "patched", "removed", "yen-owned"]);

/** A file differs from upstream when its bytes or its path do. */
export function differsFromUpstream(row: Row): boolean {
	return row.origin !== "inherited" || row.upstream_path !== row.path;
}

/**
 * Every row has an origin; every file that differs from upstream, in bytes or
 * in path, names a mechanism. An unchanged file may still name one: an edit a
 * later step undid.
 */
export function originProblems(sources: Row[]): string[] {
	const problems: string[] = [];
	for (const row of sources) {
		if (!ORIGINS.has(String(row.origin)))
			problems.push(`${row.path}: no origin`);
		const mechanisms = row.mechanisms as string[];
		if (differsFromUpstream(row) && mechanisms.length === 0)
			problems.push(`${row.path}: unattributed difference`);
	}
	return problems;
}

/** Every mechanism a source row names is a change-input row. */
export function mechanismProblems(sources: Row[], changes: Row[]): string[] {
	const keys = new Set(changes.map((row) => String(row.key)));
	const problems = new Set<string>();
	for (const row of sources) {
		for (const m of row.mechanisms as string[])
			if (!keys.has(m)) problems.add(`unknown mechanism ${m}`);
	}
	return [...problems].sort();
}

function keyed(changes: Row[], kind: string): Map<string, Row> {
	return new Map(
		changes
			.filter((row) => row.kind === kind)
			.map((row) => [String(row.key), row]),
	);
}

function coverage(
	kind: string,
	expected: string[],
	rows: Map<string, Row>,
): string[] {
	const problems: string[] = [];
	const want = new Set(expected);
	for (const key of want)
		if (!rows.has(key)) problems.push(`${kind} ${key} has no row`);
	for (const key of rows.keys())
		if (!want.has(key)) problems.push(`${kind} row ${key} has no source`);
	return problems;
}

/** Each overlay, pair and plan entry at the reference commit has exactly one row, and no row is invented. */
export function inputCoverageProblems(
	changes: Row[],
	inputs: PipelineInputs,
): string[] {
	const overlays = keyed(changes, "overlay-file");
	const problems = [
		...coverage(
			"overlay",
			[...inputs.overlays.keys()].map((p) => `overlay:${p}`),
			overlays,
		),
		...coverage(
			"pair",
			inputs.pairs.map((p) => `pair:${p}`),
			keyed(changes, "replacement-pair"),
		),
		...coverage(
			"patch",
			inputs.planKeys.map((k) => `patch:${k}`),
			keyed(changes, "patch-plan"),
		),
	];
	for (const [path, sha] of inputs.overlays) {
		const row = overlays.get(`overlay:${path}`);
		if (row && row.sha256 !== sha)
			problems.push(`overlay ${path} changed since generation`);
	}
	return problems;
}

/** A row's use count equals the source rows naming it, and an unused input is reported. */
function countProblems(sources: Row[], changes: Row[]): string[] {
	const counts = new Map<string, number>();
	for (const row of sources) {
		for (const m of row.mechanisms as string[])
			counts.set(m, (counts.get(m) ?? 0) + 1);
	}
	return changes
		.filter(
			(row) =>
				typeof row.files === "number" &&
				row.files !== (counts.get(String(row.key)) ?? 0),
		)
		.map(
			(row) =>
				`${row.key}: files ${row.files}, source rows ${counts.get(String(row.key)) ?? 0}`,
		);
}

const REPORTED_KINDS = new Set([
	"overlay-file",
	"patch-plan",
	"replacement-pair",
]);

function unusedProblems(changes: Row[], summary: Summary): string[] {
	const unused = new Set(Object.values(summary.unused).flat());
	const problems: string[] = [];
	for (const row of changes.filter((r) => REPORTED_KINDS.has(String(r.kind)))) {
		const idle =
			row.kind === "replacement-pair"
				? row.overlay_replaces !== true
				: row.files === 0;
		if (idle !== unused.has(String(row.key))) {
			problems.push(
				`${row.key}: ${idle ? "unused but not reported" : "reported unused but used"}`,
			);
		}
	}
	return problems;
}

function summaryProblems(sources: Row[], summary: Summary): string[] {
	const problems: string[] = [];
	const compiled = sources.filter(
		(r) => r.root === "mirror" && (r.units as string[]).length > 0,
	).length;
	const expected = summary.build_graph.compiled_mirror_files;
	if (compiled !== expected)
		problems.push(`compiled source rows ${compiled}, build graph ${expected}`);
	const unattributed = sources.filter(
		(r) => r.origin !== "inherited" && (r.mechanisms as string[]).length === 0,
	);
	if (unattributed.length !== summary.unattributed.length)
		problems.push("summary unattributed list is stale");
	return problems;
}

/** A row's use count equals the source rows naming it, and an unused input is reported. */
export function usageProblems(
	sources: Row[],
	changes: Row[],
	summary: Summary,
): string[] {
	return [
		...countProblems(sources, changes),
		...unusedProblems(changes, summary),
		...summaryProblems(sources, summary),
	];
}

export interface CapturedPath {
	path: string;
	type: string;
	sha256?: string;
}

/** Every captured bundle path has exactly one row with a producer, and the binary architectures match. */
export function bundleProblems(
	paths: Row[],
	captured: CapturedPath[],
	archs: Map<string, string[]>,
): string[] {
	const problems: string[] = [];
	const rows = new Map(paths.map((row) => [String(row.path), row]));
	for (const file of captured) {
		const row = rows.get(file.path);
		if (!row) problems.push(`${file.path}: no row`);
		else if (!row.producer) problems.push(`${file.path}: no producer`);
		else if ((row.sha256 ?? undefined) !== file.sha256)
			problems.push(`${file.path}: digest differs from capture`);
	}
	if (rows.size !== captured.length)
		problems.push(
			`bundle rows ${rows.size}, captured paths ${captured.length}`,
		);
	for (const [path, want] of archs) {
		const got = rows.get(path)?.archs as string[] | null | undefined;
		if (JSON.stringify(got) !== JSON.stringify(want))
			problems.push(`${path}: archs ${JSON.stringify(got)}`);
	}
	return problems;
}

/** Each plist row's value digest matches the captured value, and every captured key has a row. */
export function keyProblems(
	rows: Row[],
	captured: Record<string, unknown>,
	digest: (v: unknown) => string,
): string[] {
	const problems: string[] = [];
	const byKey = new Map(rows.map((row) => [String(row.key), row]));
	for (const [key, value] of Object.entries(captured)) {
		const row = byKey.get(key);
		if (!row) problems.push(`${key}: no row`);
		else if (row.value_sha256 !== digest(value))
			problems.push(`${key}: value differs from capture`);
		else if (!row.producer) problems.push(`${key}: no producer`);
	}
	for (const row of rows) {
		if (!(String(row.key) in captured) && row.origin !== "removed")
			problems.push(`${row.key}: not captured and not removed`);
	}
	return problems;
}

/** The generated tree still holds what the inventory was generated from: same listing, same digests. */
export function mirrorProblems(
	tree: Map<string, string>,
	listingSha: string,
	expected: string,
	sources: Row[],
): string[] {
	const problems: string[] = [];
	for (const row of sources) {
		if (row.root !== "mirror" || row.origin === "removed") continue;
		const actual = tree.get(String(row.path));
		if (actual !== row.sha256)
			problems.push(
				`${row.path}: ${actual ? "differs" : "missing"} in the generated tree`,
			);
	}
	if (listingSha !== expected)
		problems.push("generated tree listing differs from the inventory");
	return problems;
}
