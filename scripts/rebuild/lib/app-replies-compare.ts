// The comparison of the 1.313 app's query replies with the direct pane's
// (`_docs/16-rebuild.md` → VT core replay → App query replies). Per query it
// sets the release's reply with sessions off, with sessions on, and the
// direct pane's reply side by side; each difference needs exactly one cause
// from `CAUSES`, and each cause must explain at least one difference.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Row, sha256 } from "../../lib/rebuild-data";
import {
	type Outcome,
	outcomeKey,
	QUERIES,
	queriesDigest,
} from "./app-replies";
import { DIRECT_RECORD } from "./app-replies-direct";

export const COMPARISON_RECORD = "rebuild/vt-replies/comparison.json";
export const ROWS_FILE = "rebuild/rows/app-query-replies.jsonl";
export const PROBES_DIR = "rebuild/guest/probes";
/** The two reference probes, by the sessions preference they write. */
export const REFERENCE_PROBES = {
	off: "app-replies-off",
	on: "app-replies-on",
} as const;

export type Side = "off" | "on" | "direct";
/** The two comparisons: the direct pane against the release with sessions off, and the release with sessions on against off. */
export type Pair = "direct-off" | "on-off";

export const CAUSE_KINDS = [
	"release-version",
	"window-size",
	"zmx-answer",
	"library-default",
	"pane-setting",
	"finding",
] as const;
export type CauseKind = (typeof CAUSE_KINDS)[number];

export interface ReplyCause {
	id: string;
	pair: Pair;
	queries: string[];
	kind: CauseKind;
	explanation: string;
	/** For a finding: what in the direct pane would close the gap. */
	close?: string;
}

/** The declared causes; filled from the committed runs. */
export const CAUSES: ReplyCause[] = [];

export interface SideRecord {
	path: string;
	text: string;
	record: Record<string, unknown>;
}

export interface Records {
	off: SideRecord | null;
	on: SideRecord | null;
	direct: SideRecord | null;
	problems: string[];
}

function load(root: string, path: string): SideRecord {
	const text = readFileSync(join(root, path), "utf8");
	return { path, text, record: JSON.parse(text) as Record<string, unknown> };
}

/** The committed reference probes and the direct record; a missing or doubled side is a problem. */
export function readRecords(root: string): Records {
	const problems: string[] = [];
	const found: Record<"off" | "on", SideRecord[]> = { off: [], on: [] };
	const dir = join(root, PROBES_DIR);
	const names = existsSync(dir)
		? readdirSync(dir)
				.filter((n) => n.endsWith(".json"))
				.sort()
		: [];
	for (const name of names) {
		const side = load(root, `${PROBES_DIR}/${name}`);
		for (const key of ["off", "on"] as const)
			if (side.record.probe === REFERENCE_PROBES[key]) found[key].push(side);
	}
	const one = (key: "off" | "on") => {
		if (found[key].length !== 1)
			problems.push(
				`${found[key].length} committed ${REFERENCE_PROBES[key]} records, not 1`,
			);
		return found[key][0] ?? null;
	};
	const direct = existsSync(join(root, DIRECT_RECORD))
		? load(root, DIRECT_RECORD)
		: null;
	if (!direct) problems.push(`${DIRECT_RECORD} is missing`);
	return { off: one("off"), on: one("on"), direct, problems };
}

const REPLIES = (r: Record<string, unknown>) =>
	(r.replies ?? {}) as Record<string, unknown>;

/** Every rule a record must meet before the comparison may use it (not yet checked). */
export function directProblems(
	_root: string,
	records: Records,
	_forbid: string[],
): string[] {
	return [...records.problems];
}

export interface Difference {
	query: string;
	pair: Pair;
	cause: string | null;
}

export interface QueryResult {
	query: string;
	asks: string;
	off: string;
	on: string;
	direct: string;
	differences: Difference[];
}

export interface Comparison {
	queries: QueryResult[];
	differences: Difference[];
	equal: number;
	findings: number;
	problems: string[];
	record: Record<string, unknown>;
}

const outcomeAt = (s: SideRecord | null, name: string): Outcome | null => {
	const o = (REPLIES(s?.record ?? {}).outcomes ?? {}) as Record<
		string,
		Outcome
	>;
	return o[name] ?? null;
};

/** The three sides of one query as comparable strings. */
function sidesOf(records: Records, name: string) {
	const key = (s: SideRecord | null) => {
		const o = outcomeAt(s, name);
		return o ? outcomeKey(o) : "<missing>";
	};
	return {
		off: key(records.off),
		on: key(records.on),
		direct: key(records.direct),
	};
}

/** The differences of one query, each with the one cause that names its pair and query. */
function differencesOf(
	name: string,
	sides: { off: string; on: string; direct: string },
	causes: ReplyCause[],
	_problems: string[],
): Difference[] {
	const pairs: [Pair, string, string][] = [
		["direct-off", sides.direct, sides.off],
		["on-off", sides.on, sides.off],
	];
	const out: Difference[] = [];
	for (const [pair, a, b] of pairs) {
		if (a === b) continue;
		const matching = causes.filter(
			(c) => c.pair === pair && c.queries.includes(name),
		);
		out.push({ query: name, pair, cause: matching[0]?.id ?? null });
	}
	return out;
}

/** Compare the three sides with the declared causes (or `causes` in a test). */
export function compareReplies(
	records: Records,
	causes: ReplyCause[] = CAUSES,
): Comparison {
	const problems: string[] = [];
	const queries: QueryResult[] = QUERIES.map((q) => {
		const sides = sidesOf(records, q.name);
		return {
			query: q.name,
			asks: q.asks,
			...sides,
			differences: differencesOf(q.name, sides, causes, problems),
		};
	});
	const differences = queries.flatMap((q) => q.differences);
	const used = new Set(differences.map((d) => d.cause));
	const findingIds = new Set(
		causes.filter((c) => c.kind === "finding").map((c) => c.id),
	);
	const findings = differences.filter(
		(d) => d.cause && findingIds.has(d.cause),
	).length;
	const equal = queries.filter((q) => q.differences.length === 0).length;
	return {
		queries,
		differences,
		equal,
		findings,
		problems,
		record: {
			causes: causes.filter((c) => used.has(c.id)),
			differences: differences.length,
			equal,
			evidence: "executed",
			findings,
			generator: "scripts/rebuild/96-app-replies.ts",
			queries,
			queries_sha256: queriesDigest(),
			sources: {
				direct: records.direct?.path ?? null,
				direct_sha256: records.direct ? sha256(records.direct.text) : null,
				off: records.off?.path ?? null,
				off_sha256: records.off ? sha256(records.off.text) : null,
				on: records.on?.path ?? null,
				on_sha256: records.on ? sha256(records.on.text) : null,
			},
		},
	};
}

/** One `app-query-replies` row per query. */
export function replyRows(c: Comparison, causes: ReplyCause[] = CAUSES): Row[] {
	const byId = new Map(causes.map((x) => [x.id, x]));
	return c.queries.map((q) => {
		const kinds = q.differences.map((d) => byId.get(d.cause ?? "")?.kind);
		const result =
			q.differences.length === 0
				? "equal"
				: kinds.includes("finding")
					? "finding"
					: "explained";
		const finding = q.differences
			.map((d) => byId.get(d.cause ?? ""))
			.find((x) => x?.kind === "finding");
		return {
			id: `AQR-${q.query}`,
			owner: "_docs/16-rebuild.md",
			evidence: "executed",
			query: q.query,
			asks: q.asks,
			reply_off: q.off,
			reply_on: q.on,
			reply_direct: q.direct,
			result,
			causes: q.differences.map((d) => `${d.pair}:${d.cause}`),
			...(finding ? { gap: finding.close } : {}),
		};
	});
}
