// The judge of the 1,226 adopted `GFB-theme.*` rows (`_docs/16-rebuild.md` →
// Session contracts and faults in the guest, the `117-theme-set.ts`
// paragraph). 22-baseline-compare.ts gives each adopted theme row the outcome
// of `adoptedThemeOutcome`; the REC theme rows are 122-baseline-judges.ts's.
//
// Offline, from committed records only: the signed candidate's manifest holds
// the theme under its shipped name, decomposed (NFD) as the bundle stores it,
// with the digest of the upstream file at the engine pin
// (`upstream-themes.json`, written by 116-upstream-themes.ts from the mirror).
// The one renamed theme ships under YEN's name (`RENAMED`). The upstream
// record's engine commit and package must be the candidate's own
// (`audit.json`), and `engine-share.json` must declare the same bytes.
//
// Live: `theme = <shipped name>` loads the shipped file's colors in
// `th-candidate`, and both guest records stand. A row passes only when both
// halves hold; any other outcome keeps it pending with the reason in its
// notes, because a fail goes to the lead before it reaches a row.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import {
	readUpstreamRecord,
	UPSTREAM_THEMES_RECORD,
	type UpstreamRecord,
} from "../116-upstream-themes";
import type { Outcome } from "../122-baseline-judges";
import { engineThemes } from "./bundled-themes";
import type { BundleEntry } from "./candidate-root-build";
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
import { type SignedReceipt, signedManifest } from "./signed-candidate";

const ROOT_FILE = "rebuild/build/candidate/root.json";
const AUDIT_FILE = "rebuild/build/candidate/audit.json";
const SIGNED_FILE = "rebuild/build/candidate/signed.json";
const SHARE_FILE = "yen-app/engine-share.json";
const YEN_SET = "rebuild/rows/baseline-yen.jsonl";
export const THEME_PATH = "Contents/Resources/yen/themes/";
const AWAITS = "waits for its first guest run of 117-theme-set.ts";

type Row = Record<string, unknown>;

export interface NamedFile {
	name: string;
	sha256: string;
}

export interface ThemeInputs {
	upstream: UpstreamRecord;
	engine: { commit: string; packages: string[] };
	/** The signed candidate's theme files, by the decomposed name the bundle stores. */
	bundle: NamedFile[];
	/** Whether the signed manifest is the one the signed receipt binds. */
	bound: boolean;
	/** The engine theme files `engine-share.json` declares, by shipped name. */
	share: NamedFile[];
	/** The theme names 1.313 lists (`baseline-yen.jsonl`). */
	yenThemes: string[];
	/** The signed candidate's commit, as the pushed copy carries it. */
	commit: string;
}

const jsonl = (root: string, path: string): Row[] =>
	readFileSync(join(root, path), "utf8")
		.split("\n")
		.filter((l) => l.length > 0)
		.map((l) => JSON.parse(l) as Row);

const readJson = <T>(root: string, path: string): T =>
	JSON.parse(readFileSync(join(root, path), "utf8")) as T;

const themeFiles = (entries: BundleEntry[]): NamedFile[] =>
	entries
		.filter((f) => f.type === "file" && f.path.startsWith(THEME_PATH))
		.map((f) => ({
			name: f.path.slice(THEME_PATH.length),
			sha256: String(f.sha256),
		}));

/** The committed records the theme rows read. */
export function readThemeInputs(root = REPO_ROOT): ThemeInputs {
	const audit = readJson<{
		dependency_map: {
			engine: { commit: string };
			zig_packages_engine: string[];
		};
	}>(root, AUDIT_FILE);
	const build = readJson<{ commit: string; bundle_manifest: BundleEntry[] }>(
		root,
		ROOT_FILE,
	);
	const receipt = readJson<SignedReceipt>(root, SIGNED_FILE);
	const manifest = signedManifest(build.bundle_manifest, receipt.changed);
	return {
		upstream: readUpstreamRecord(root),
		engine: {
			commit: audit.dependency_map.engine.commit,
			packages: audit.dependency_map.zig_packages_engine,
		},
		bundle: themeFiles(manifest),
		bound:
			sha256(canonicalJson(manifest)) === receipt.archive.manifest_sha256 &&
			build.commit === receipt.source.commit,
		share: engineThemes(root).map((t) => ({
			name: t.name,
			sha256: t.sha256,
		})),
		yenThemes: jsonl(root, YEN_SET)
			.filter((r) => r.surface === "theme")
			.map((r) => String(r.name)),
		commit: receipt.source.commit.slice(0, 7),
	};
}

/** The name a theme ships under, composed (NFC): the engine's name, or YEN's for the renamed one. */
export function shippedName(name: string): string {
	const nfc = name.normalize("NFC");
	return nfc === RENAMED.engine ? RENAMED.shipped : nfc;
}

const byName = (files: NamedFile[]) =>
	new Map(files.map((f) => [f.name.normalize("NFC"), f.sha256]));

/** Why the offline records cannot judge any row. */
function inputFindings(inp: ThemeInputs): string[] {
	const out: string[] = [];
	if (inp.upstream.files.length === 0)
		out.push(`${UPSTREAM_THEMES_RECORD} lists no theme`);
	if (inp.bundle.length === 0) out.push(`${ROOT_FILE} holds no theme`);
	if (!inp.bound)
		out.push(`the signed manifest is not the one ${SIGNED_FILE} binds`);
	if (inp.upstream.engine_commit !== inp.engine.commit)
		out.push(
			`${UPSTREAM_THEMES_RECORD} is at engine ${inp.upstream.engine_commit}, the candidate at ${inp.engine.commit}`,
		);
	if (!inp.engine.packages.includes(inp.upstream.package.hash))
		out.push(
			`the candidate's engine packages do not include the theme package ${inp.upstream.package.hash}`,
		);
	const share = byName(inp.share);
	const off = inp.upstream.files.filter(
		(f) => share.get(shippedName(f.name)) !== f.sha256,
	);
	if (off.length > 0 || share.size !== inp.upstream.files.length)
		out.push(
			`${SHARE_FILE} declares other theme files than the upstream package at the pin (${off.length} differ)`,
		);
	const composed = inp.bundle.filter((f) => f.name !== f.name.normalize("NFD"));
	if (composed.length > 0)
		out.push(
			`the bundle stores ${composed.length} theme names composed, not decomposed`,
		);
	return out;
}

export interface HalfFact {
	holds: boolean;
	observed: string;
	shipped: string;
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

/** Everything the theme judge reads, judged once. */
export interface ThemeEvidence {
	inputs: ThemeInputs;
	/** Why the offline records cannot judge any row. */
	findings: string[];
	upstream: Map<string, string>;
	bundle: Map<string, string>;
	live: LiveResult;
}

export function themeEvidenceOf(
	inputs: ThemeInputs,
	records: ThemeRecord[],
): ThemeEvidence {
	return {
		inputs,
		findings: inputFindings(inputs),
		upstream: byName(inputs.upstream.files),
		bundle: byName(inputs.bundle),
		live: liveThemes(records, expectedFor(inputs)),
	};
}

export function readThemeEvidence(root = REPO_ROOT): ThemeEvidence {
	return themeEvidenceOf(readThemeInputs(root), readThemeRecords(root));
}

const memo = new Map<string, ThemeEvidence>();
/** The committed theme evidence under `root`, read once per process. */
export function themeEvidence(root = REPO_ROOT): ThemeEvidence {
	let ev = memo.get(root);
	if (!ev) {
		ev = readThemeEvidence(root);
		memo.set(root, ev);
	}
	return ev;
}

/** The offline half of one engine theme: shipped under its name with the upstream file's bytes. */
export function offlineFact(name: string, ev: ThemeEvidence): HalfFact {
	const nfc = name.normalize("NFC");
	const shipped = shippedName(nfc);
	const up = ev.upstream.get(nfc);
	const got = ev.bundle.get(shipped);
	const as = shipped === nfc ? "" : ` (shipped as \`${shipped}\`)`;
	if (up === undefined)
		return {
			holds: false,
			shipped,
			observed: `no upstream file is named \`${nfc}\``,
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
				observed: `the signed bundle holds \`${nfc}\`${as} with the upstream file's digest at the engine pin`,
			}
		: {
				holds: false,
				shipped,
				observed: `the bundle's \`${shipped}\` differs from the upstream file`,
			};
}

const EVIDENCE = [
	SIGNED_FILE,
	UPSTREAM_THEMES_RECORD,
	`${TH_RECORDS}/th-candidate.json`,
	`${TH_RECORDS}/th-control.json`,
].join(", ");

const pending = (notes: string): Outcome => ({
	status: "pending",
	candidate_evidence: null,
	notes,
});

/** The outcome of an adopted theme row whose Ghostty side is `g`. */
export function adoptedThemeOutcome(
	g: Row | undefined,
	ev: ThemeEvidence = themeEvidence(),
): Outcome {
	if (!g) return pending("Pending: the row has no Ghostty theme to judge.");
	if (ev.findings.length > 0)
		return pending(
			`Pending: the offline records do not stand: ${ev.findings.join("; ")}.`,
		);
	const off = offlineFact(String(g.name), ev);
	if (!off.holds)
		return pending(`Pending: the offline half fails: ${off.observed}.`);
	const stand = [...ev.live.notStanding.values()];
	if (stand.length > 0)
		return pending(
			`Pending: the offline half holds: ${off.observed}; ${stand.join("; ")}.`,
		);
	const what = `\`theme = ${themeValue(off.shipped)}\``;
	const fact = ev.live.facts.get(nameKey(off.shipped));
	if (fact?.holds !== true)
		return pending(
			`Pending: the offline half holds: ${off.observed}; in th-candidate ${what} does not load as shipped (${fact?.observed ?? "no item"}).`,
		);
	return {
		status: "pass",
		candidate_evidence: EVIDENCE,
		notes: `Judged by 117-theme-set.ts: ${off.observed}; in th-candidate the engine lists exactly the bundled themes (+list-themes --plain), and ${what} loads the shipped file's colors (OSC 10, 11 and 4 for 0 to 15 after yen reload), with th-control failing each control fact for its own reason.`,
	};
}

/**
 * What the set of adopted theme rows (`names`, the Ghostty side of each) does
 * not cover: an upstream theme with no row that 1.313 does not already ship,
 * and a bundled theme that is neither upstream nor 1.313's own.
 */
export function setFindings(names: string[], ev: ThemeEvidence): string[] {
	const out: string[] = [];
	const rows = new Set(names.map((n) => n.normalize("NFC")));
	const yen = new Set(ev.inputs.yenThemes.map((n) => n.normalize("NFC")));
	if (rows.size === 0) out.push("no adopted theme row");
	const untracked = [...ev.upstream.keys()].filter(
		(n) => !rows.has(n) && !yen.has(n),
	);
	if (untracked.length > 0)
		out.push(`${untracked.length} upstream themes have no row`);
	const covered = new Set([
		...[...ev.upstream.keys()].map(shippedName),
		...yen,
	]);
	const strays = [...ev.bundle.keys()].filter((n) => !covered.has(n));
	if (strays.length > 0)
		out.push(
			`the bundle holds ${strays.length} themes that are neither upstream nor 1.313's own`,
		);
	return out;
}
