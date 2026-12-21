// The comparison of the 1.313 app's query replies with sessions off and with
// sessions on (`_docs/16-rebuild.md` → VT core replay → App query replies).
// Per query it sets the release's two replies side by side; each difference
// needs exactly one cause from `CAUSES`, and each cause must explain at least
// one difference.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	machinePrivacyContext,
	type Row,
	sha256,
} from "../../lib/rebuild-data";
import { privateTokenFindings } from "../17-guest-evaluation";
import {
	fragmentDigest,
	type Outcome,
	outcomeKey,
	outcomeProblems,
	privacyText,
	QUERIES,
	queriesDigest,
} from "./app-replies";

export const COMPARISON_RECORD = "rebuild/vt-replies/comparison.json";
export const ROWS_FILE = "rebuild/rows/app-query-replies.jsonl";
export const PROBES_DIR = "rebuild/guest/probes";
/** The two reference probes, by the sessions preference they write. */
export const REFERENCE_PROBES = {
	off: "app-replies-off",
	on: "app-replies-on",
} as const;

export type Side = "off" | "on";
/** The one comparison: the release with sessions on against sessions off. */
export type Pair = "on-off";

export const CAUSE_KINDS = ["zmx-answer", "finding"] as const;
export type CauseKind = (typeof CAUSE_KINDS)[number];

export interface ReplyCause {
	id: string;
	pair: Pair;
	queries: string[];
	kind: CauseKind;
	explanation: string;
	/** For a finding: what change would close the gap. */
	close?: string;
}

/** The declared causes; filled from the committed runs. Sessions on changes no reply. */
export const CAUSES: ReplyCause[] = [];

export interface SideRecord {
	path: string;
	text: string;
	record: Record<string, unknown>;
}

export interface Records {
	off: SideRecord | null;
	on: SideRecord | null;
	problems: string[];
}

function load(root: string, path: string): SideRecord {
	const text = readFileSync(join(root, path), "utf8");
	return { path, text, record: JSON.parse(text) as Record<string, unknown> };
}

/** The committed reference probes; a missing or doubled side is a problem. */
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
		// A record that names the candidate it ran is a candidate record (49).
		if ((side.record.built as { candidate?: unknown } | undefined)?.candidate)
			continue;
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
	return { off: one("off"), on: one("on"), problems };
}

const REPLIES = (r: Record<string, unknown>) =>
	(r.replies ?? {}) as Record<string, unknown>;

/** The rules every side's record must meet. */
function sideProblems(
	root: string,
	side: Side,
	s: SideRecord,
	forbid: string[],
): string[] {
	const out: string[] = [];
	const at = `${s.path}`;
	const replies = REPLIES(s.record);
	if (replies.queries_sha256 !== queriesDigest())
		out.push(`${at}: made with another query list`);
	if (replies.fragment_sha256 !== fragmentDigest())
		out.push(`${at}: made with another fragment`);
	const outcomes = (replies.outcomes ?? {}) as Record<string, unknown>;
	for (const q of QUERIES) {
		if (!(q.name in outcomes)) {
			out.push(`${at}: ${q.name} has no line`);
			continue;
		}
		for (const p of outcomeProblems(q, outcomes[q.name]))
			out.push(`${at}: ${p}`);
	}
	for (const name of Object.keys(outcomes))
		if (!QUERIES.some((q) => q.name === name))
			out.push(`${at}: ${name} is not in the query list`);
	const findings = privateTokenFindings(privacyText(s.text, outcomes), {
		privacy: machinePrivacyContext(),
		forbid,
	});
	for (const f of findings) out.push(`${at}: private token (${f.problem})`);
	out.push(...releaseProblems(root, side, s));
	return out;
}

interface ReleasePin {
	version: string;
	sha256: string;
}

function releasePin(root: string): ReleasePin {
	const ref = JSON.parse(
		readFileSync(join(root, "rebuild/reference.json"), "utf8"),
	) as { release: ReleasePin };
	return { version: ref.release.version, sha256: ref.release.sha256 };
}

/** A reference record must be the pinned 1.313 release with the probe's sessions preference. */
function releaseProblems(
	root: string,
	side: "off" | "on",
	s: SideRecord,
): string[] {
	const out: string[] = [];
	const app = (s.record.app ?? {}) as Record<string, unknown>;
	const pin = releasePin(root);
	if (
		app.source !== "release" ||
		app.version !== pin.version ||
		app.sha256 !== pin.sha256
	)
		out.push(`${s.path}: not the pinned release ${pin.version}`);
	const sessions = (s.record.sessions ?? {}) as Record<string, unknown>;
	if (sessions.value !== (side === "on" ? "1" : "0"))
		out.push(`${s.path}: sessions ${String(sessions.value)} is not ${side}`);
	// The preference alone does not show that the pane shell ran in a session:
	// the app's descendants must name the zmx daemon with sessions on, and
	// must not with sessions off.
	const names = typeof app.tree === "string" ? app.tree.split(",") : [];
	if (!names.includes("zsh"))
		out.push(`${s.path}: the app's process tree names no pane shell`);
	const daemon = names.some((n) => /^zmx(?:-|$)/.test(n));
	if (side === "on" && !daemon)
		out.push(`${s.path}: the app's process tree names no session daemon`);
	if (side === "off" && daemon)
		out.push(`${s.path}: the app's process tree names a session daemon`);
	return out;
}

/** Every rule a record must meet before the comparison may use it. */
export function recordProblems(
	root: string,
	records: Records,
	forbid: string[],
): string[] {
	const out = [...records.problems];
	if (records.off) out.push(...sideProblems(root, "off", records.off, forbid));
	if (records.on) out.push(...sideProblems(root, "on", records.on, forbid));
	return out;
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

/** The two sides of one query as comparable strings. */
function sidesOf(records: Records, name: string) {
	const key = (s: SideRecord | null) => {
		const o = outcomeAt(s, name);
		return o ? outcomeKey(o) : "<missing>";
	};
	return { off: key(records.off), on: key(records.on) };
}

/** The differences of one query, each with the one cause that names its pair and query. */
function differencesOf(
	name: string,
	sides: { off: string; on: string },
	causes: ReplyCause[],
	problems: string[],
): Difference[] {
	const pairs: [Pair, string, string][] = [["on-off", sides.on, sides.off]];
	const out: Difference[] = [];
	for (const [pair, a, b] of pairs) {
		if (a === b) continue;
		const matching = causes.filter(
			(c) => c.pair === pair && c.queries.includes(name),
		);
		if (matching.length === 0)
			problems.push(`${name}: the ${pair} difference has no cause`);
		if (matching.length > 1)
			problems.push(`${name}: the ${pair} difference has two causes`);
		out.push({ query: name, pair, cause: matching[0]?.id ?? null });
	}
	return out;
}

/** A cause of an undeclared kind, a finding with no fix, or a cause that explains another count than it names. */
function causeProblems(
	causes: ReplyCause[],
	differences: Difference[],
): string[] {
	const out: string[] = [];
	for (const c of causes) {
		const used = differences.filter((d) => d.cause === c.id).length;
		if (!CAUSE_KINDS.includes(c.kind))
			out.push(`${c.id}: kind ${c.kind} is not declared`);
		if (c.kind === "finding" && !c.close)
			out.push(`${c.id}: a finding names no change that would close it`);
		if (used === 0) out.push(`${c.id}: explains no difference`);
		else if (used !== c.queries.length)
			out.push(
				`${c.id}: explains ${used} differences, not one per query it names`,
			);
	}
	return out;
}

/** Compare the two sides with the declared causes (or `causes` in a test). */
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
	problems.push(...causeProblems(causes, differences));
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
			result,
			causes: q.differences.map((d) => `${d.pair}:${d.cause}`),
			...(finding ? { gap: finding.close } : {}),
		};
	});
}
