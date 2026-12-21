// The bundled theme set's rows (`_docs/16-rebuild.md` → Session contracts and faults in the guest, the `117-theme-set.ts` paragraph):
// the 1,226 `GFB-theme.*` rows of the adopted set, REC-shared.theme and
// REC-yen-only.theme. Each row has an offline half, read from committed
// records only, and a live half, read from the guest records of
// 117-theme-set.ts.
//
// Offline: the candidate's bundle manifest (`root.json`) holds the theme under
// the row's shipped name, decomposed (NFD) as the bundle stores it, with the
// digest of the upstream file at the engine pin (`upstream-themes.json`,
// written by 116-upstream-themes.ts from the mirror). The one renamed theme is
// shipped under YEN's name (`RENAMED`). The upstream record's engine commit
// and package hash must be the candidate's own (`audit.json`). The REC rows
// compare the candidate's files with 1.313's (`reference-artifact-files.jsonl`).
//
// Live: `theme = <shipped name>` loads the shipped file's colors in
// `th-candidate`, and both records stand. A row passes only when both halves
// hold; any other outcome keeps it pending with the reason in its notes,
// because a fail goes to the lead before it reaches a row.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJsonl } from "../../lib/rebuild-data";
import {
	readUpstreamRecord,
	UPSTREAM_THEMES_RECORD,
	type UpstreamRecord,
} from "../116-upstream-themes";
import {
	type Expected,
	expectedOf,
	judgeThemes,
	nameKey,
	RENAMED,
	TH_RECORDS,
	TH_RUNS,
	type ThemeFact,
	type ThemeRecord,
	themeFindings,
	themeValue,
} from "./guest-themes";
import { REPO_ROOT } from "./host";

export const GFB_FILE = "rebuild/rows/ghostty-baseline.jsonl";
export const REC_FILE = "rebuild/rows/reconciliation.jsonl";
const ROOT_FILE = "rebuild/build/candidate/root.json";
const AUDIT_FILE = "rebuild/build/candidate/audit.json";
const SIGNED_FILE = "rebuild/build/candidate/signed.json";
const REFERENCE_FILE = "rebuild/captures/reference-artifact-files.jsonl";
const YEN_SET = "rebuild/rows/baseline-yen.jsonl";
export const THEME_PATH = "Contents/Resources/yen/themes/";
export const REC_SHARED = "REC-shared.theme";
export const REC_YEN_ONLY = "REC-yen-only.theme";
const AWAITS = "waits for its first guest run of 117-theme-set.ts";

type Row = Record<string, unknown>;

export interface NamedFile {
	name: string;
	sha256: string;
}

export interface ThemeInputs {
	upstream: UpstreamRecord;
	engine: { commit: string; packages: string[] };
	/** The candidate's theme files, by the decomposed name the bundle stores. */
	bundle: NamedFile[];
	/** 1.313's theme files. */
	reference: NamedFile[];
	/** The `GFB-theme.*` rows. */
	gfb: Row[];
	/** The theme names 1.313 lists (`baseline-yen.jsonl`). */
	yenThemes: string[];
	/** REC-shared.theme and REC-yen-only.theme. */
	rec: Row[];
	/** The signed candidate's commit, as the pushed copy carries it. */
	commit: string;
}

const jsonl = (root: string, path: string): Row[] =>
	readFileSync(join(root, path), "utf8")
		.split("\n")
		.filter((l) => l.length > 0)
		.map((l) => JSON.parse(l) as Row);

const themeFiles = (entries: Row[]): NamedFile[] =>
	entries
		.filter(
			(f) =>
				f.type === "file" &&
				typeof f.path === "string" &&
				f.path.startsWith(THEME_PATH),
		)
		.map((f) => ({
			name: String(f.path).slice(THEME_PATH.length),
			sha256: String(f.sha256),
		}));

/** The committed records the theme rows read. */
export function readThemeInputs(root = REPO_ROOT): ThemeInputs {
	const audit = JSON.parse(readFileSync(join(root, AUDIT_FILE), "utf8")) as {
		dependency_map: {
			engine: { commit: string };
			zig_packages_engine: string[];
		};
	};
	const manifest = (
		JSON.parse(readFileSync(join(root, ROOT_FILE), "utf8")) as {
			bundle_manifest: Row[];
		}
	).bundle_manifest;
	const signed = JSON.parse(readFileSync(join(root, SIGNED_FILE), "utf8")) as {
		source: { commit: string };
	};
	return {
		upstream: readUpstreamRecord(root),
		engine: {
			commit: audit.dependency_map.engine.commit,
			packages: audit.dependency_map.zig_packages_engine,
		},
		bundle: themeFiles(manifest),
		reference: themeFiles(jsonl(root, REFERENCE_FILE)),
		gfb: jsonl(root, GFB_FILE).filter((r) =>
			String(r.id).startsWith("GFB-theme."),
		),
		yenThemes: jsonl(root, YEN_SET)
			.filter((r) => r.surface === "theme")
			.map((r) => String(r.name)),
		rec: jsonl(root, REC_FILE).filter((r) =>
			[REC_SHARED, REC_YEN_ONLY].includes(String(r.id)),
		),
		commit: signed.source.commit.slice(0, 7),
	};
}

/** The name a theme ships under, composed (NFC): the engine's name, or YEN's for the renamed one. */
export function shippedName(name: string): string {
	const nfc = name.normalize("NFC");
	return nfc === RENAMED.engine ? RENAMED.shipped : nfc;
}

const byName = (files: NamedFile[]) =>
	new Map(files.map((f) => [f.name.normalize("NFC"), f.sha256]));

export interface HalfFact {
	holds: boolean;
	observed: string;
}

export interface OfflineResult {
	findings: string[];
	/** Each GFB row's offline fact, by row id. */
	gfb: Map<string, HalfFact & { shipped: string }>;
	/** Each REC row's offline fact and the names it covers, by row id. */
	rec: Map<string, HalfFact & { names: string[] }>;
}

function inputFindings(inp: ThemeInputs): string[] {
	const out: string[] = [];
	if (inp.upstream.files.length === 0)
		out.push(`${UPSTREAM_THEMES_RECORD} lists no theme`);
	if (inp.bundle.length === 0) out.push(`${ROOT_FILE} holds no theme`);
	if (inp.gfb.length === 0) out.push(`${GFB_FILE} has no GFB-theme row`);
	if (inp.reference.length === 0) out.push(`${REFERENCE_FILE} holds no theme`);
	if (inp.upstream.engine_commit !== inp.engine.commit)
		out.push(
			`${UPSTREAM_THEMES_RECORD} is at engine ${inp.upstream.engine_commit}, the candidate at ${inp.engine.commit}`,
		);
	if (!inp.engine.packages.includes(inp.upstream.package.hash))
		out.push(
			`the candidate's engine packages do not include the theme package ${inp.upstream.package.hash}`,
		);
	const composed = inp.bundle.filter((f) => f.name !== f.name.normalize("NFD"));
	if (composed.length > 0)
		out.push(
			`the bundle stores ${composed.length} theme names composed, not decomposed`,
		);
	return out;
}

function gfbFact(
	row: Row,
	upstream: Map<string, string>,
	bundle: Map<string, string>,
): HalfFact & { shipped: string } {
	const name = String(row.ghostty).normalize("NFC");
	const shipped = shippedName(name);
	const up = upstream.get(name);
	const got = bundle.get(shipped);
	const as = shipped === name ? "" : ` (shipped as \`${shipped}\`)`;
	if (up === undefined)
		return {
			holds: false,
			shipped,
			observed: `no upstream file is named \`${name}\``,
		};
	if (got === undefined)
		return {
			holds: false,
			shipped,
			observed: `the bundle has no \`${shipped}\``,
		};
	return got === up
		? {
				holds: true,
				shipped,
				observed: `the bundle holds \`${name}\`${as} with the upstream file's digest at the engine pin`,
			}
		: {
				holds: false,
				shipped,
				observed: `the bundle's \`${shipped}\` differs from the upstream file`,
			};
}

function recFact(
	row: Row,
	names: string[],
	bundle: Map<string, string>,
	reference: Map<string, string>,
): HalfFact & { names: string[] } {
	const differ = names.filter(
		(n) => bundle.get(n) === undefined || bundle.get(n) !== reference.get(n),
	);
	if (names.length !== Number(row.items))
		return {
			holds: false,
			names,
			observed: `${names.length} themes, where the row counts ${String(row.items)}`,
		};
	return differ.length === 0
		? {
				holds: true,
				names,
				observed: `the candidate holds each of the ${names.length} themes with 1.313's bytes`,
			}
		: {
				holds: false,
				names,
				observed: `${differ.length} of the ${names.length} themes differ from 1.313 or are missing`,
			};
}

/** The offline half of every theme row, and what makes the inputs unusable. */
export function offlineThemes(inp: ThemeInputs): OfflineResult {
	const findings = inputFindings(inp);
	const upstream = byName(
		inp.upstream.files.map((f) => ({ name: f.name, sha256: f.sha256 })),
	);
	const bundle = byName(inp.bundle);
	const reference = byName(inp.reference);
	const gfb = new Map(
		inp.gfb.map((row) => [String(row.id), gfbFact(row, upstream, bundle)]),
	);
	const gfbNames = new Set(
		inp.gfb.map((r) => String(r.ghostty).normalize("NFC")),
	);
	const yen = inp.yenThemes.map((n) => n.normalize("NFC"));
	const shared = yen.filter((n) => upstream.has(n) && !gfbNames.has(n)).sort();
	const yenOnly = yen.filter((n) => !upstream.has(n)).sort();
	const covered = new Set([
		...[...upstream.keys()].map(shippedName),
		...yenOnly,
	]);
	const strays = [...bundle.keys()].filter((n) => !covered.has(n));
	if (strays.length > 0)
		findings.push(
			`the bundle holds ${strays.length} themes that are neither upstream nor 1.313's own`,
		);
	const untracked = [...upstream.keys()].filter(
		(n) => !gfbNames.has(n) && !shared.includes(n),
	);
	if (untracked.length > 0)
		findings.push(`${untracked.length} upstream themes have no row`);
	const names: Record<string, string[]> = {
		[REC_SHARED]: shared,
		[REC_YEN_ONLY]: yenOnly,
	};
	const rec = new Map(
		inp.rec.map((row) => [
			String(row.id),
			recFact(row, names[String(row.id)] ?? [], bundle, reference),
		]),
	);
	if (rec.size !== 2) findings.push(`${REC_FILE} lacks a theme parity row`);
	return { findings, gfb, rec };
}

/** What the guest records must show for this candidate. */
export function expectedFor(inp: ThemeInputs): Expected {
	return expectedOf(inp.commit, inp.bundle);
}

export interface LiveResult {
	findings: string[];
	/** Each run whose record does not stand, with the reason. */
	notStanding: Map<string, string>;
	/** The contract record's facts, by item key. */
	facts: Map<string, ThemeFact>;
}

/** The committed guest records. */
export function readThemeRecords(root = REPO_ROOT): ThemeRecord[] {
	const dir = join(root, TH_RECORDS);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((n) => n.endsWith(".json"))
		.sort()
		.map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")) as ThemeRecord);
}

/** The live half: each record's findings and the contract's facts. */
export function liveThemes(records: ThemeRecord[], want: Expected): LiveResult {
	const findings: string[] = [];
	const notStanding = new Map<string, string>();
	for (const run of Object.keys(TH_RUNS)) {
		const r = records.find((x) => x.id === run);
		if (!r) {
			notStanding.set(run, `${run} awaits its first record: ${AWAITS}`);
			continue;
		}
		const f = themeFindings(r, want);
		findings.push(...f);
		if (f.length > 0)
			notStanding.set(
				run,
				`${run} has ${f.length} findings in 117-theme-set.ts --check`,
			);
	}
	for (const r of records)
		if (!(r.id in TH_RUNS)) findings.push(`${r.id}: no such run`);
	const contract = records.find((x) => x.id === "th-candidate");
	const facts = new Map(
		(contract ? judgeThemes(contract) : []).map((f) => [f.key, f]),
	);
	return { findings, notStanding, facts };
}

const EVIDENCE = [
	ROOT_FILE,
	UPSTREAM_THEMES_RECORD,
	`${TH_RECORDS}/th-candidate.json`,
	`${TH_RECORDS}/th-control.json`,
].join(", ");

const pending = (notes: string): Row => ({
	status: "pending",
	candidate_evidence: null,
	notes,
});

/** One row's outcome from its offline fact and the live facts of the names it covers. */
function outcome(
	off: HalfFact,
	keys: string[],
	inputs: string[],
	live: LiveResult,
	what: string,
): Row {
	if (inputs.length > 0)
		return pending(
			`Pending: the offline records do not stand: ${inputs.join("; ")}.`,
		);
	if (!off.holds)
		return pending(`Pending: the offline half fails: ${off.observed}.`);
	const stand = [...live.notStanding.values()];
	if (stand.length > 0)
		return pending(
			`Pending: the offline half holds: ${off.observed}; ${stand.join("; ")}.`,
		);
	const failing = keys.filter((k) => live.facts.get(k)?.holds !== true);
	if (failing.length > 0)
		return pending(
			`Pending: the offline half holds: ${off.observed}; in th-candidate ${what} does not load as shipped (${failing.map((k) => live.facts.get(k)?.observed ?? `${k} has no item`).join("; ")}).`,
		);
	return {
		status: "pass",
		evidence: "executed",
		candidate_evidence: EVIDENCE,
		notes: `Judged by 117-theme-set.ts: ${off.observed}; in th-candidate the engine lists exactly the bundled themes (+list-themes --plain), and ${what} loads the shipped file's colors (OSC 10, 11 and 4 for 0 to 15 after yen reload), with th-control failing each control fact for its own reason.`,
	};
}

/** Every theme row with its outcome; other rows stay as they are. */
export function judgedThemeRows(
	rows: Row[],
	off: OfflineResult,
	live: LiveResult,
): Row[] {
	return rows.map((row) => {
		const id = String(row.id);
		const g = off.gfb.get(id);
		if (g)
			return {
				...row,
				...outcome(
					g,
					[nameKey(g.shipped)],
					off.findings,
					live,
					`\`theme = ${themeValue(g.shipped)}\``,
				),
			};
		const r = off.rec.get(id);
		if (r)
			return {
				...row,
				...outcome(
					r,
					r.names.map(nameKey),
					off.findings,
					live,
					"`theme = <name>` for each of them",
				),
			};
		return row;
	});
}

/** The theme rows of `rows` judged from the committed records; a set that holds no GFB theme row reads them from the committed file. */
export function withThemeJudgments(rows: Row[], root = REPO_ROOT): Row[] {
	const read = readThemeInputs(root);
	const gfb = rows.filter((r) => String(r.id).startsWith("GFB-theme."));
	const rec = rows.filter((r) =>
		[REC_SHARED, REC_YEN_ONLY].includes(String(r.id)),
	);
	const inp = {
		...read,
		gfb: gfb.length > 0 ? gfb : read.gfb,
		rec: rec.length > 0 ? rec : read.rec,
	};
	return judgedThemeRows(
		rows,
		offlineThemes(inp),
		liveThemes(readThemeRecords(root), expectedFor(inp)),
	);
}

/** The rows of a committed rows file with each theme row judged from the committed records. */
export function themeRowsText(text: string, root = REPO_ROOT): string {
	const rows = text
		.split("\n")
		.filter((l) => l.length > 0)
		.map((l) => JSON.parse(l) as Row);
	return canonicalJsonl(withThemeJudgments(rows, root));
}
