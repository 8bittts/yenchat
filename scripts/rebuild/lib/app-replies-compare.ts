// The comparison of the 1.313 app's query replies with the direct pane's
// (`_docs/16-rebuild.md` → VT core replay → App query replies). Per query it
// sets the release's reply with sessions off, with sessions on, and the
// direct pane's reply side by side; each difference needs exactly one cause
// from `CAUSES`, and each cause must explain at least one difference.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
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
import { DIRECT_RECORD, probeTestSource } from "./app-replies-direct";
import { INPUTS_FILE, PACKAGE_DIR, readSources } from "./vt-pane-run";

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
export const CAUSES: ReplyCause[] = [
	{
		id: "da3-library-answers",
		pair: "direct-off",
		queries: ["da3"],
		kind: "library-default",
		explanation:
			"1.313 does not answer DA3: src/termio/stream_handler.zig logs it as unimplemented. The library answers DCS ! | 00000000 ST whenever a device-attributes callback is registered, and the pane needs that callback for DA1 and DA2 (Direct VT pane → Identity, EFD-device-attributes).",
	},
	{
		id: "grapheme-cluster-mode",
		pair: "direct-off",
		queries: ["mode-2027"],
		kind: "finding",
		explanation:
			"1.313 starts every terminal with mode 2027 set, because grapheme-width-method defaults to unicode (src/termio/Termio.zig sets modes.grapheme_cluster); the pane leaves the library's default, reset, so wide grapheme clusters measure differently.",
		close:
			"Set mode 2027 when the pane creates its terminal, as Termio.zig does for grapheme-width-method = unicode, and let the host pass that setting.",
	},
	{
		id: "cursor-blink-default",
		pair: "direct-off",
		queries: ["decrqss-cursor-style"],
		kind: "finding",
		explanation:
			"1.313 starts with a blinking cursor (src/termio/Termio.zig sets modes.cursor_blinking to cursor-style-blink, true when unset), so DECRQSS answers 1 (blinking block); the pane's terminal keeps the library's steady block, 2.",
		close:
			"Set the blinking-cursor mode (DEC mode 12) when the pane creates its terminal, unless the host's cursor-style-blink is false.",
	},
	{
		id: "theme-colors",
		pair: "direct-off",
		queries: [
			"color-foreground",
			"color-background",
			"color-cursor",
			"palette-1",
		],
		kind: "finding",
		explanation:
			"1.313 answers OSC 10, 11, 12 and 4 from its theme. The pane gives the terminal no default foreground, background, cursor color or palette, so the library has no default color to report for OSC 10 to 12 and answers palette entry 1 from its built-in palette.",
		close:
			"Pass the configured theme's foreground, background, cursor color and palette to the terminal when the pane creates it.",
	},
	{
		id: "window-grid",
		pair: "direct-off",
		queries: ["decrqss-margins", "text-area-cells"],
		kind: "window-size",
		explanation:
			"The guest window gives 1.313's pane a 96 by 37 grid; the test pane is 80 by 24. The bottom margin is the last row, so DECSTBM differs with the size.",
	},
	{
		id: "system-appearance",
		pair: "direct-off",
		queries: ["color-scheme"],
		kind: "pane-setting",
		explanation:
			"1.313 reports the window's appearance, and the guest session is light (2); the test pane is created with the dark scheme (1). The host sets the pane's scheme from the system appearance.",
	},
];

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
	const direct = existsSync(join(root, DIRECT_RECORD))
		? load(root, DIRECT_RECORD)
		: null;
	if (!direct) problems.push(`${DIRECT_RECORD} is missing`);
	return { off: one("off"), on: one("on"), direct, problems };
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
	if (side !== "direct") out.push(...releaseProblems(root, side, s));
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

/** The direct record must come from this tree's package sources, its pinned library archive and this probe test. */
function directSourceProblems(root: string, s: SideRecord): string[] {
	const out: string[] = [];
	// The sources digest covers the Swift files only, so the pin needs its own rule.
	const pinned = (
		JSON.parse(readFileSync(join(root, INPUTS_FILE), "utf8")) as {
			xcframework?: { sha256?: unknown };
		}
	).xcframework?.sha256;
	const artifact = (s.record.artifact ?? {}) as Record<string, unknown>;
	if (typeof pinned !== "string" || artifact.xcframework_sha256 !== pinned)
		out.push(
			`${s.path}: made with another library archive than ${INPUTS_FILE} pins`,
		);
	const tree = sha256(canonicalJson(readSources(root, PACKAGE_DIR)));
	if (s.record.package_sources_sha256 !== tree)
		out.push(`${s.path}: made from other package sources than the tree's`);
	if (s.record.probe_test_sha256 !== sha256(probeTestSource()))
		out.push(`${s.path}: made with another probe test`);
	return out;
}

/** Every rule a record must meet before the comparison may use it. */
export function directProblems(
	root: string,
	records: Records,
	forbid: string[],
): string[] {
	const out = [...records.problems];
	if (records.off) out.push(...sideProblems(root, "off", records.off, forbid));
	if (records.on) out.push(...sideProblems(root, "on", records.on, forbid));
	if (records.direct) {
		out.push(...sideProblems(root, "direct", records.direct, forbid));
		out.push(...directSourceProblems(root, records.direct));
	}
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
	problems: string[],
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
