// The baseline judges (`_docs/16-rebuild.md` → Baseline judges): the status of
// each opted-out Ghostty feature-baseline row, each reconciliation parity row
// and three entry rows, from committed records of the signed candidate and of
// 1.313. A row passes only when every clause of its contract holds in those
// records; an uncovered or broken clause keeps it pending, with a note that
// names the clause. `22-baseline-compare.ts` and `71-reconciliation.ts` write
// the outcomes into the sets they own; this generator writes the three entry
// rows into their authored sets, as `104` writes its ECA rows.
//
// The records:
//   - `rebuild/guest/cli/cli-parity.json` and `cli-reverse.json` (`98`): each
//     command's output from the signed candidate and from 1.313, with the
//     agreement rows of `rebuild/rows/guest-cli.jsonl`. A record counts only
//     when `98-guest-cli.ts --check` has no finding, its candidate is the
//     signed archive of `rebuild/build/candidate/signed.json`, and its release
//     is the one `20` captured.
//   - `rebuild/captures/baseline-capture.json` (`20`): 1.313's receipt of each
//     output that `rebuild/rows/baseline-yen.jsonl` was parsed from, and that
//     set's digest. A candidate output byte-equal to a receipt holds every
//     item parsed from it, even where the record omits the text.
//   - The signed bundle's files (`root.json` with the changed files of
//     `signed.json`) and the published release's
//     (`rebuild/captures/reference-artifact-files.jsonl`).
//
// Usage: bun scripts/rebuild/122-baseline-judges.ts [--check]
//   Without --check, writes the entry rows; --check fails when a committed
//   entry row differs from what its judge gives.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { YEN_SET } from "./20-baseline-capture";
import {
	parseHelpActions,
	parseKeybinds,
	parseList,
} from "./21-baseline-parse";
import { THEMES_DIR } from "./lib/bundled-themes";
import type { BundleEntry } from "./lib/candidate-root-build";
import { writeChecked } from "./lib/checked-write";
import {
	bundledThemeNames,
	CLI_RECORD,
	CLI_REVERSE,
	CLI_ROWS,
	checkFindings,
	readCliRecords,
	themeList,
} from "./lib/guest-cli-check";
import { REPO_ROOT } from "./lib/host";
import { type SignedReceipt, signedManifest } from "./lib/signed-candidate";

const CAPTURE = "rebuild/captures/baseline-capture.json";
const SIGNED = "rebuild/build/candidate/signed.json";
const ROOT_RECORD = "rebuild/build/candidate/root.json";
const RELEASE_FILES = "rebuild/captures/reference-artifact-files.jsonl";
const RECORDS = [CLI_RECORD, CLI_REVERSE];
const APPS = ["candidate", "release"] as const;
type App = (typeof APPS)[number];

interface Stream {
	sha256: string;
	size: number;
	text: string | null;
	text_omitted: string | null;
}
interface Side {
	exit: number;
	timed_out: boolean;
	stdout: Stream;
	stderr: Stream;
}
/** What the judges read of one `98` record. */
export interface CommandRecord {
	apps: {
		candidate: { commit: string; tar_sha256: string };
		release: { version: string };
	};
	commands: Record<string, Record<App, Side>>;
}
interface Receipt {
	exit: number;
	sha256?: string;
	stderr_sha256?: string;
}

/** Everything the judges read, so a test can break one fact. */
export interface BaselineEvidence {
	/** The command rows of `rebuild/rows/guest-cli.jsonl`. */
	cliRows: Row[];
	records: Record<string, CommandRecord | null>;
	/** The findings of `98-guest-cli.ts --check`; a record counts only with none. */
	cliFindings: string[];
	/** 1.313's receipts in the baseline capture, by command. */
	receipts: Record<string, Receipt>;
	/** The release the capture ran. */
	capturedRelease: string;
	/** The capture's digest of `baseline-yen.jsonl` is the committed set's. */
	yenSetBound: boolean;
	/** The signed candidate, and whether its manifest is its archive's. */
	signed: { commit: string; tar: string; bound: boolean };
	/** Path to content digest in the signed bundle and in the published release. */
	signedFiles: Map<string, string>;
	releaseFiles: Map<string, string>;
	/** The theme names each app's bundle holds. */
	themes: Record<App, string[]>;
	/** The committed `baseline-yen.jsonl` rows by ID. */
	yen: Map<string, Row>;
}

function readJson<T>(root: string, path: string): T {
	return JSON.parse(readFileSync(join(root, path), "utf8")) as T;
}

function readJsonl(root: string, path: string): Row[] {
	return readFileSync(join(root, path), "utf8")
		.trim()
		.split("\n")
		.filter((l) => l.length > 0)
		.map((l) => JSON.parse(l) as Row);
}

function signedBundle(
	root: string,
): Pick<BaselineEvidence, "signed" | "signedFiles"> {
	const receipt = readJson<SignedReceipt>(root, SIGNED);
	const build = readJson<{ commit: string; bundle_manifest: BundleEntry[] }>(
		root,
		ROOT_RECORD,
	);
	const manifest = signedManifest(build.bundle_manifest, receipt.changed);
	return {
		signed: {
			commit: receipt.source.commit,
			tar: receipt.archive.tar_sha256,
			bound:
				sha256(canonicalJson(manifest)) === receipt.archive.manifest_sha256 &&
				build.commit === receipt.source.commit,
		},
		signedFiles: new Map(
			manifest.flatMap((e) => (e.sha256 ? [[e.path, e.sha256]] : [])),
		),
	};
}

/** The committed evidence under `root`. */
export function readBaselineEvidence(root: string): BaselineEvidence {
	const capture = readJson<{
		yen_release: string;
		sets: Record<string, string>;
		yen: { receipts: Record<string, unknown> };
	}>(root, CAPTURE);
	const receipts = Object.fromEntries(
		Object.entries(capture.yen.receipts).filter(
			(e): e is [string, Receipt] => typeof e[1] === "object",
		),
	);
	const yenText = readFileSync(join(root, YEN_SET), "utf8");
	return {
		cliRows: readJsonl(root, CLI_ROWS).filter((r) => r.kind === "command"),
		records: readCliRecords(root) as unknown as Record<
			string,
			CommandRecord | null
		>,
		cliFindings: checkFindings(root, []).findings,
		receipts,
		capturedRelease: capture.yen_release,
		yenSetBound: capture.sets[YEN_SET] === sha256(yenText),
		...signedBundle(root),
		releaseFiles: new Map(
			readJsonl(root, RELEASE_FILES).flatMap((e) =>
				typeof e.sha256 === "string" ? [[String(e.path), e.sha256]] : [],
			),
		),
		themes: bundledThemeNames(root),
		yen: new Map(readJsonl(root, YEN_SET).map((r) => [String(r.id), r])),
	};
}

const memo = new Map<string, BaselineEvidence>();

/** The committed evidence, read once per tree. */
export function baselineEvidence(root = REPO_ROOT): BaselineEvidence {
	const known = memo.get(root);
	if (known) return known;
	const ev = readBaselineEvidence(root);
	memo.set(root, ev);
	return ev;
}

// ---------------------------------------------------------------- clauses

type Clause = { ok: true; by: string[] } | { ok: false; why: string };
const holds = (...by: string[]): Clause => ({ ok: true, by });
const lacks = (why: string): Clause => ({ ok: false, why });
const short = (digest: string | undefined) => (digest ?? "none").slice(0, 12);

/** Why a record does not count as the signed candidate beside the captured release. */
function recordWhy(ev: BaselineEvidence, path: string): string | null {
	const rec = ev.records[path];
	if (!rec) return `${path} is not committed`;
	if (ev.cliFindings.length > 0)
		return `98-guest-cli.ts --check has ${ev.cliFindings.length} findings`;
	const c = rec.apps.candidate;
	if (!ev.signed.bound || c.commit !== ev.signed.commit)
		return `${path} does not run the signed candidate of ${SIGNED}`;
	if (c.tar_sha256 !== ev.signed.tar)
		return `${path} runs another archive than the signed candidate's`;
	if (rec.apps.release.version !== ev.capturedRelease)
		return `${path} runs release ${rec.apps.release.version}, the capture ${ev.capturedRelease}`;
	return null;
}

function sidesOf(
	ev: BaselineEvidence,
	path: string,
	id: string,
): Record<App, Side> | undefined {
	return ev.records[path]?.commands[id];
}

/** Why the agreement rows of one command in one record do not show equal output; `allowed` is the one cause that may explain a difference. */
function agreementWhy(
	ev: BaselineEvidence,
	path: string,
	id: string,
	allowed: string,
): string | null {
	const rows = ev.cliRows.filter((r) => r.subject === id && r.record === path);
	if (rows.length !== APPS.length)
		return `${path} has ${rows.length} agreement rows for ${id}`;
	const bad = rows.find(
		(r) =>
			!(r.agrees === "yes" && r.cause === "none") &&
			!(allowed !== "" && r.agrees === "no" && r.cause === allowed),
	);
	return bad
		? `${id} in ${path}: agrees ${bad.agrees}, cause ${bad.cause}`
		: null;
}

function outputWhy(
	sides: Record<App, Side>,
	path: string,
	id: string,
	allowed: string,
): string | null {
	const { candidate: c, release: r } = sides;
	if (c.timed_out || r.timed_out) return `${id} in ${path} timed out`;
	if (allowed !== "") return null;
	const same =
		c.exit === r.exit &&
		c.stdout.sha256 === r.stdout.sha256 &&
		c.stderr.sha256 === r.stderr.sha256;
	return same ? null : `${id} in ${path}: the apps' outputs differ`;
}

/** One command of both records: each record counts, and both apps give the same output (or differ by `allowed` alone). */
function command(ev: BaselineEvidence, id: string, allowed = ""): Clause {
	for (const path of RECORDS) {
		const sides = sidesOf(ev, path, id);
		const why =
			recordWhy(ev, path) ??
			(sides ? null : `${path} has no command ${id}`) ??
			agreementWhy(ev, path, id, allowed) ??
			outputWhy(sides as Record<App, Side>, path, id, allowed);
		if (why) return lacks(why);
	}
	return holds(...RECORDS);
}

/** The candidate's output of one command is the one 1.313's capture receipt names. */
function receipt(ev: BaselineEvidence, id: string, key: string): Clause {
	const want = ev.receipts[key];
	if (!want?.sha256) return lacks(`${CAPTURE} has no receipt for ${key}`);
	if (!ev.yenSetBound)
		return lacks(
			`${CAPTURE} does not hold the digest of the committed ${YEN_SET}`,
		);
	for (const path of RECORDS) {
		const c = sidesOf(ev, path, id)?.candidate;
		if (c?.exit !== want.exit || c.stdout.sha256 !== want.sha256)
			return lacks(
				`${id} in ${path} gives ${short(c?.stdout.sha256)}, 1.313's captured ${key} ${short(want.sha256)}`,
			);
	}
	return holds(CAPTURE);
}

/** The candidate refuses one action as 1.313's capture probe did: the same exit status and message. */
function probe(ev: BaselineEvidence, id: string, key: string): Clause {
	const want = ev.receipts[key];
	if (!want?.stderr_sha256)
		return lacks(`${CAPTURE} has no receipt for ${key}`);
	for (const path of RECORDS) {
		const c = sidesOf(ev, path, id)?.candidate;
		if (c?.exit !== want.exit || c.stderr.sha256 !== want.stderr_sha256)
			return lacks(`${id} in ${path} is not refused as 1.313's ${key} was`);
	}
	return holds(CAPTURE);
}

/** The candidate runs one action with its tier variable. */
function allowedRun(ev: BaselineEvidence, id: string): Clause {
	const ran = command(ev, id);
	if (!ran.ok) return ran;
	for (const path of RECORDS)
		if (sidesOf(ev, path, id)?.candidate.exit !== 0)
			return lacks(`${id} in ${path} does not exit 0`);
	return ran;
}

/** Each app's output text of one command in both records, or why one is missing. */
function textsOf(
	ev: BaselineEvidence,
	id: string,
): { path: string; app: App; text: string }[] | string {
	const out: { path: string; app: App; text: string }[] = [];
	for (const path of RECORDS)
		for (const app of APPS) {
			const s = sidesOf(ev, path, id)?.[app].stdout;
			if (typeof s?.text !== "string")
				return `the ${app}'s ${id} text in ${path} is not kept (${s?.text_omitted ?? "no output"})`;
			out.push({ path, app, text: s.text });
		}
	return out;
}

const KEYBINDS = "app-list-keybinds-default";
const KEYBINDS_SOURCE = "+list-keybinds --default --plain";

/** Both apps' default keybind lists bind `trigger` to `action`, or leave it unbound when `action` is null. */
function keybind(
	ev: BaselineEvidence,
	trigger: string,
	action: string | null,
): Clause {
	const texts = textsOf(ev, KEYBINDS);
	if (typeof texts === "string") return lacks(texts);
	for (const { path, app, text } of texts) {
		let got: string | null;
		try {
			got = parseKeybinds(text).get(trigger) ?? null;
		} catch (error) {
			return lacks(`the ${app}'s keybind list in ${path}: ${error}`);
		}
		if (got !== action)
			return lacks(
				`the ${app}'s ${KEYBINDS_SOURCE} in ${path} gives ${trigger} ${got ?? "no binding"}, 1.313's item ${action ?? "no binding"}`,
			);
	}
	return holds(...RECORDS);
}

/** Both apps' output of one command lists `name` (or does not, when `present` is false). */
function listed(
	ev: BaselineEvidence,
	id: string,
	name: string,
	parse: (text: string) => string[],
	present = true,
): Clause {
	const texts = textsOf(ev, id);
	if (typeof texts === "string") return lacks(texts);
	for (const { path, app, text } of texts)
		if (parse(text).includes(name) !== present)
			return lacks(
				`the ${app}'s ${id} in ${path} ${present ? "does not list" : "lists"} ${name}`,
			);
	return holds(...RECORDS);
}

/** The signed bundle holds one file with the published release's bytes. */
function file(ev: BaselineEvidence, path: string): Clause {
	if (!ev.signed.bound)
		return lacks(`${SIGNED} does not give the signed manifest`);
	const s = ev.signedFiles.get(path);
	const r = ev.releaseFiles.get(path);
	if (!s || !r)
		return lacks(
			`${path} is not in ${s ? "the release's files" : "the signed bundle"}`,
		);
	if (s !== r)
		return lacks(
			`the signed bundle's ${path} differs from 1.313's (${short(s)}, ${short(r)}), and no committed record parses the candidate's copy`,
		);
	return holds(SIGNED, ROOT_RECORD, RELEASE_FILES);
}

const nfd = (s: string) => s.normalize("NFD");

/** The candidate's theme list, which `98` shows is its bundle's, holds `name` with 1.313's file. */
function theme(ev: BaselineEvidence, name: string): Clause {
	const ran = command(ev, "app-list-themes", "engine-themes");
	if (!ran.ok) return ran;
	for (const path of RECORDS)
		for (const app of APPS) {
			const got = sidesOf(ev, path, "app-list-themes")?.[app].stdout.sha256;
			if (got !== sha256(themeList(ev.themes[app], false)))
				return lacks(
					`the ${app}'s +list-themes --plain in ${path} is not the list of its bundle's themes`,
				);
		}
	for (const app of APPS)
		if (!ev.themes[app].map(nfd).includes(nfd(name)))
			return lacks(`the ${app}'s theme list lacks ${name}`);
	const same = file(ev, `${THEMES_DIR}/${nfd(name)}`);
	return same.ok ? holds(...ran.by, CLI_ROWS, ...same.by) : same;
}

// ---------------------------------------------------------------- items

const DOCS = "app-show-config-docs";
const DOCS_RECEIPT = "+show-config --default --docs (YEN_CLI_SUPPORT_ACTIONS)";
const docs = (ev: BaselineEvidence) => [
	command(ev, DOCS),
	receipt(ev, DOCS, DOCS_RECEIPT),
];

/** A default keybind of the engine's list, judged by its committed text. */
function keybindItem(
	ev: BaselineEvidence,
	trigger: string,
	action: string | null,
): Clause[] {
	return [
		command(ev, KEYBINDS),
		receipt(ev, KEYBINDS, KEYBINDS_SOURCE),
		keybind(ev, trigger, action),
	];
}

/** The clauses that put one 1.313 item in the candidate, by the source it was captured from. */
const SOURCES: Record<string, (ev: BaselineEvidence, row: Row) => Clause[]> = {
	[KEYBINDS_SOURCE]: (ev, row) =>
		keybindItem(ev, String(row.name), String(row.value)),
	"+list-actions": (ev, row) => [
		command(ev, "app-list-actions"),
		receipt(ev, "app-list-actions", "+list-actions"),
		listed(ev, "app-list-actions", String(row.name), (t) => parseList(t)),
	],
	"+help": (ev, row) => [
		command(ev, "app-help"),
		receipt(ev, "app-help", "+help"),
		listed(ev, "app-help", String(row.name), parseHelpActions),
	],
	// The capture parses config keys and palette entries from the docs dump,
	// whose text the record omits; the receipt ties its bytes to the set.
	"+show-config --default --docs": docs,
	"+show-config --default (command-palette-entry)": docs,
	"+list-themes --plain": (ev, row) => [theme(ev, String(row.name))],
	"Contents/Resources scripting dictionary": (ev) => [
		file(ev, "Contents/Resources/YEN.sdef"),
	],
	"Contents/Resources/Metadata.appintents/extract.actionsdata": (ev) => [
		file(ev, "Contents/Resources/Metadata.appintents/extract.actionsdata"),
	],
	"Contents/Resources/MainMenu.nib": (ev) => [
		file(ev, "Contents/Resources/MainMenu.nib"),
	],
};

/** The action tiers: the refused probe and the run with the variable, by action. */
const TIERS: Record<string, { denied: string; allowed: string | null }> = {
	"+boo": { denied: "app-boo-denied", allowed: null },
	"+crash-report": {
		denied: "app-crash-report-denied",
		allowed: "app-crash-report",
	},
	"+show-config": {
		denied: "app-show-config-denied",
		allowed: "app-show-config",
	},
};
const TIER_SOURCE = /^(\+[a-z-]+) --help without the tier variable$/;

/** A hidden action: absent from +help, refused without its variable as 1.313 refused it, and run with it. */
function tierClauses(ev: BaselineEvidence, action: string): Clause[] {
	const tier = TIERS[action];
	if (!tier) return [lacks(`no command of lib/guest-cli.ts probes ${action}`)];
	return [
		command(ev, "app-help"),
		receipt(ev, "app-help", "+help"),
		listed(ev, "app-help", action, parseHelpActions, false),
		command(ev, tier.denied),
		probe(ev, tier.denied, `probe ${action}`),
		tier.allowed
			? allowedRun(ev, tier.allowed)
			: lacks(
					`${action} with its tier variable: lib/guest-cli.ts runs no such command, so no record shows that it runs`,
				),
	];
}

/** The clauses that put one 1.313 item of `baseline-yen.jsonl` in the signed candidate. */
export function itemClauses(row: Row, ev: BaselineEvidence): Clause[] {
	const source = String(row.source);
	if (row.evidence !== "executed")
		return [lacks(`source-inspected only (${source})`)];
	const tier = TIER_SOURCE.exec(source)?.[1];
	if (tier) return tierClauses(ev, tier);
	const judge = SOURCES[source];
	return judge
		? judge(ev, row)
		: [lacks(`no committed record of the candidate covers ${source}`)];
}

// ---------------------------------------------------------------- outcomes

export interface Outcome {
	status: "pass" | "pending";
	candidate_evidence: string | null;
	notes: string;
}

const unique = (xs: string[]) => [...new Set(xs)];

function listedShort(xs: string[], n = 3): string {
	const head = xs.slice(0, n).join(", ");
	return xs.length > n ? `${head} and ${xs.length - n} more` : head;
}

/** A row's outcome: pass with every clause, else pending with the first broken ones. */
function outcomeOf(clauses: Clause[], what: string): Outcome {
	const whys = unique(clauses.flatMap((c) => (c.ok ? [] : [c.why])));
	if (clauses.length === 0) whys.push("no clause judges this row");
	if (whys.length > 0)
		return {
			status: "pending",
			candidate_evidence: null,
			notes: `Pending: ${whys.slice(0, 3).join("; ")}${whys.length > 3 ? `; and ${whys.length - 3} more` : ""}.`,
		};
	const by = unique(clauses.flatMap((c) => (c.ok ? c.by : []))).sort();
	return {
		status: "pass",
		candidate_evidence: by.join(", "),
		notes: `Judged by ${what} in ${listedShort(by, by.length)}.`,
	};
}

/** An opted-out comparison row: the candidate keeps 1.313's item, or, for an item YEN lacks, lacks it too. */
export function gapOutcome(
	gap: { surface: unknown; decision: unknown },
	y: Row | undefined,
	g: Row | undefined,
	ev: BaselineEvidence,
): Outcome {
	if (y) return outcomeOf(itemClauses(y, ev), `1.313's item ${y.id}`);
	if (g && g.source === KEYBINDS_SOURCE && gap.surface === "default-keybind")
		return outcomeOf(
			keybindItem(ev, String(g.name), null),
			`the absence of ${g.id}`,
		);
	return outcomeOf(
		[
			lacks(
				"no committed record shows that the candidate lacks the Ghostty item",
			),
		],
		"",
	);
}

const tagOf = (row: Row) => `${row.surface}.${row.name}`;

/** A parity row: every member item is in the signed candidate with 1.313's value. */
export function parityOutcome(members: Row[], ev: BaselineEvidence): Outcome {
	if (members.length === 0) return outcomeOf([], "");
	const failed = new Map<string, string[]>();
	const clauses: Clause[] = [];
	for (const m of members) {
		const own = itemClauses(m, ev);
		clauses.push(...own);
		const why = own.find((c) => !c.ok);
		if (why && !why.ok)
			failed.set(why.why, [...(failed.get(why.why) ?? []), tagOf(m)]);
	}
	if (failed.size === 0)
		return outcomeOf(clauses, `each of the ${members.length} items`);
	const n = [...failed.values()].reduce((sum, tags) => sum + tags.length, 0);
	const groups = [...failed]
		.sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1))
		.slice(0, 3)
		.map(([why, tags]) => `${listedShort(tags)}: ${why}`);
	return {
		status: "pending",
		candidate_evidence: null,
		notes: `Pending: ${n} of ${members.length} items are not proven. ${groups.join("; ")}${failed.size > 3 ? `; and ${failed.size - 3} more reasons` : ""}.`,
	};
}

// ---------------------------------------------------------------- entry rows

const WORKSPACE = "rebuild/rows/entry-workspace.jsonl";
const INVENTORY = "rebuild/rows/inventory-acceptance.jsonl";

/** IAC-engine-cli-actions: each listed output and its 1.313 receipt. */
const CLI_OUTPUTS: [string, string][] = [
	["app-version", "+version"],
	["app-help", "+help"],
	["app-list-actions", "+list-actions"],
	[KEYBINDS, KEYBINDS_SOURCE],
	["app-list-themes", "+list-themes --plain"],
	[DOCS, DOCS_RECEIPT],
];
const CLI_PROBES: [string, string][] = [
	["app-boo-denied", "probe +boo"],
	["app-crash-report-denied", "probe +crash-report"],
	["app-show-config-denied", "probe +show-config"],
];

/** The YEN values of `_docs/04-security.md` → Config Default Overrides that an empty config shows. */
const OVERRIDE_DEFAULTS: [string, string][] = [
	["copy-on-select", "both"],
	["window-save-state", "always"],
	["macos-titlebar-style", "tabs"],
];

function configDefault(
	ev: BaselineEvidence,
	key: string,
	want: string,
): Clause[] {
	const y = ev.yen.get(`YNB-config.${key}`);
	if (!y) return [lacks(`${YEN_SET} has no config.${key}`)];
	return [
		...itemClauses(y, ev),
		y.value === want
			? holds()
			: lacks(
					`1.313 gives ${key} = ${y.value}, _docs/04-security.md lists ${want}`,
				),
	];
}

/** Each judged entry row: its set and its clauses. */
export const BASELINE_ENTRY_JUDGES: Record<
	string,
	{ set: string; what: string; clauses: (ev: BaselineEvidence) => Clause[] }
> = {
	"EWS-config-launch-no-write": {
		set: WORKSPACE,
		what: "",
		clauses: () => [
			lacks(
				"the modification time of config.yen after a launch is in no committed record; 98-guest-cli.ts records only its size and SHA-256 (`config_after`), so a record needs the file's modification time before and after each candidate launch",
			),
		],
	},
	"IAC-engine-cli-actions": {
		set: INVENTORY,
		what: "each output's 1.313 receipt and each tier probe",
		clauses: (ev) => [
			...CLI_OUTPUTS.flatMap(([id, key]) => [
				command(ev, id),
				receipt(ev, id, key),
			]),
			...CLI_PROBES.flatMap(([id, key]) => [
				command(ev, id),
				probe(ev, id, key),
			]),
		],
	},
	"IAC-config-default-overrides": {
		set: INVENTORY,
		what: "",
		clauses: (ev) => [
			...OVERRIDE_DEFAULTS.flatMap(([key, want]) =>
				configDefault(ev, key, want),
			),
			...keybindItem(ev, "shift+enter", "text:\\x0d"),
			...keybindItem(ev, "ctrl+backquote", "toggle_quick_terminal"),
			lacks(
				"the Quick Terminal keybind's global flag, which _docs/04-security.md lists: +list-keybinds --plain prints no flags and the record omits the +show-config --default text, so a record needs the keybind lines of that output",
			),
			lacks(
				"the write-screen-file remaps: the Config Default Overrides table of _docs/04-security.md lists no reference default for them",
			),
		],
	},
};

/** The entry rows file at `path` with each judged row's outcome; a judged row it lacks fails. */
export function entryRowsText(
	text: string,
	ev: BaselineEvidence,
	path: string,
): string {
	const rows = text
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as Row);
	const ids = new Set(rows.map((r) => String(r.id)));
	for (const [id, judge] of Object.entries(BASELINE_ENTRY_JUDGES))
		if (judge.set === path && !ids.has(id))
			throw new Error(`${path}: the judged row ${id} is missing`);
	return canonicalJsonl(
		rows.map((row) => {
			const judge = BASELINE_ENTRY_JUDGES[String(row.id)];
			if (!judge || judge.set !== path) return row;
			const out = outcomeOf(judge.clauses(ev), judge.what);
			return {
				...row,
				...out,
				evidence: out.status === "pass" ? "executed" : "source-inspected",
			};
		}),
	);
}

/** Each row whose committed status differs from the generated one, and a stale finding when any byte differs. */
export function statusFindings(
	path: string,
	committed: string,
	generated: string,
): string[] {
	const status = (text: string) =>
		new Map(
			text
				.trim()
				.split("\n")
				.filter((l) => l.length > 0)
				.map((l) => JSON.parse(l) as Row)
				.map((r) => [String(r.id), String(r.status)]),
		);
	const was = status(committed);
	const findings = [...status(generated)]
		.filter(([id, s]) => was.get(id) !== s)
		.map(
			([id, s]) =>
				`${path}: ${id} is ${was.get(id) ?? "absent"}, its judge gives ${s}`,
		);
	if (committed !== generated)
		findings.push(`${path} is stale: run its generator`);
	return findings;
}

function main(): void {
	const check = process.argv.includes("--check");
	const ev = readBaselineEvidence(REPO_ROOT);
	const findings: string[] = [];
	const tally = { pass: 0, pending: 0 };
	for (const path of [WORKSPACE, INVENTORY]) {
		const text = readFileSync(join(REPO_ROOT, path), "utf8");
		const out = entryRowsText(text, ev, path);
		for (const row of out.split("\n").filter((l) => l.length > 0)) {
			const r = JSON.parse(row) as Row;
			if (BASELINE_ENTRY_JUDGES[String(r.id)])
				tally[r.status === "pass" ? "pass" : "pending"] += 1;
		}
		if (check) findings.push(...statusFindings(path, text, out));
		else writeChecked(path, out);
	}
	for (const f of findings) console.error(`FAIL ${f}`);
	const receiptLine = `baseline-judges|rows=${tally.pass + tally.pending} pass=${tally.pass} pending=${tally.pending} record_findings=${ev.cliFindings.length} findings=${findings.length}`;
	if (findings.length > 0) {
		console.error(`FAIL|${receiptLine}`);
		process.exit(1);
	}
	console.log(`RAN|${receiptLine}`);
}

if (import.meta.main) main();
