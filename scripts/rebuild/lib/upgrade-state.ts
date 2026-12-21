// Join the extracted state tokens with the reviewed classification
// (`upgrade-inventory.ts`) into the `upgrade-state` rows (`UPS`), and report
// every token nobody classified, every classification no token supports, and
// every `entry-preferences` defaults key without a row
// (`_docs/16-rebuild.md` → Upgrade from 1.313).

import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Finding, Row } from "../../lib/rebuild-data";
import { idKey } from "../40-entry-universe";
import { gitCommitTracked } from "./upgrade-corpus";
import {
	EXCLUSIONS,
	LOCATIONS,
	PREFERENCES,
	PREFERENCES_IDENTITY,
	PREFERENCES_PATH,
	type PrefDecision,
} from "./upgrade-inventory";

/** Token → the files that read and write it, as `state-tokens.json` stores it. */
export type Roles = Record<string, { read: string[]; write: string[] }>;

/** The ID suffix of a preference key; `*` (a key built per stream) becomes `.any`. */
export function prefIdKey(key: string): string {
	return idKey(key.replace(/\*/g, ".any"));
}

/** An `entry-preferences` defaults name with `<service>` written as `*`. */
export function eprKeyName(name: string): string {
	return name.replace(/<[^>]*>/g, "*");
}

function prefCovers(key: string, tokens: Set<string>): string[] {
	const covers = [`pref:${key}`];
	if (tokens.has(`name:${key}`)) covers.push(`name:${key}`);
	return covers;
}

function preferenceRow(
	key: string,
	decision: PrefDecision,
	roles: Roles,
	cites: string[],
	tokens: Set<string>,
): Row {
	const role = roles[`pref:${key}`] ?? { read: [], write: [] };
	return {
		carry: decision.carry,
		cites,
		covers: prefCovers(key, tokens),
		evidence: decision.evidence ?? "source-inspected",
		format: decision.format,
		id: `UPS-pref.${prefIdKey(key)}`,
		identity: PREFERENCES_IDENTITY,
		// A key an entry-preferences row already names is cited, not repeated.
		key: cites.length > 0 ? null : key,
		kind: "preference",
		notes: decision.notes ?? "",
		owner: decision.owner,
		path: PREFERENCES_PATH,
		provenance: "extracted",
		readers: [...role.read].sort(),
		version_marker: null,
		writers: [...role.write].sort(),
	};
}

/** Reads a tracked file of the tree, or null when it is not there. */
export type ReadTree = (path: string) => string | null;

const CLI = "yen-cli/";
const CLI_LIB = "yen-cli/lib/";

/**
 * The files a CLI file runs by the CLI's own lines: a path under `$YEN_LIB`
 * (`source`, `.` or a `bash` call), `yen_require <lib>`, the IDE router's
 * `ide_require_module` names, a helper an IDE module prints beside itself
 * (`printf "%s/<name>.py"`), and a command under `$YEN_CMD_DIR/core`. A name
 * built from a variable, such as the dispatch of `bin/yen`, is not followed.
 */
const RUN_LINES: [RegExp, (m: RegExpMatchArray, from: string) => string[]][] = [
	[/\$\{?YEN_LIB(?:_DIR)?\}?\/([\w./-]+)/g, (m) => [join(CLI_LIB, m[1] ?? "")]],
	[/\byen_require\s+([\w-]+)/g, (m) => [`${CLI_LIB}${m[1]}.sh`]],
	[
		/\bide_require_module(?:_list)?\s+([^;\n]+)/g,
		(m) =>
			[...(m[1] ?? "").matchAll(/"?([a-z0-9][\w-]*)"?/g)].map(
				(name) => `${CLI_LIB}ide/${name[1]}.sh`,
			),
	],
	[
		/printf\s+"%s\/([\w-]+\.py)\\n"/g,
		(m, from) => [join(dirname(from), m[1] ?? "")],
	],
	[
		/\$\{?YEN_CMD_DIR\}?\/core\/([\w-]+)/g,
		(m) => [`${CLI}commands/core/${m[1]}`],
	],
];

/** The files one CLI file's own lines name. */
const namedBy = (text: string, from: string): string[] =>
	RUN_LINES.flatMap(([line, files]) =>
		[...text.matchAll(line)].flatMap((m) => files(m, from)),
	);

export function cliRuns(read: ReadTree, entries: string[]): string[] {
	const seen = new Set<string>();
	const todo = entries.filter((p) => p.startsWith(CLI));
	while (todo.length > 0) {
		const path = todo.pop() as string;
		if (seen.has(path)) continue;
		seen.add(path);
		const text = read(path);
		if (text === null) continue;
		for (const f of namedBy(text, path))
			if (!seen.has(f) && read(f) !== null) todo.push(f);
	}
	return [...seen].filter((p) => !entries.includes(p)).sort();
}

const readRepo =
	(root: string): ReadTree =>
	(path) =>
		statSync(join(root, path), { throwIfNoEntry: false })?.isFile()
			? readFileSync(join(root, path), "utf8")
			: null;

/** The tracked CLI files of the reference release, which a later commit may have deleted. */
function readReference(root: string): ReadTree {
	const reference = JSON.parse(
		readFileSync(join(root, "rebuild/reference.json"), "utf8"),
	) as { app: { commit: string } };
	const tracked = gitCommitTracked(root, reference.app.commit);
	const files = new Set(tracked.list());
	return (path) => (files.has(path) ? tracked.read(path) : null);
}

/**
 * `runs` only on a row whose CLI files run others, so no other row changes.
 * It is what the CLI runs at app.commit or in the checkout, so a commit that
 * changes or deletes a file the reference ran still reaches the row.
 */
function runsOf(
	reads: ReadTree[],
	readers: string[],
	writers: string[],
): { runs?: string[] } {
	const runs = [
		...new Set(
			reads.flatMap((read) => cliRuns(read, [...readers, ...writers])),
		),
	].sort();
	return runs.length > 0 ? { runs } : {};
}

function locationRows(reads: ReadTree[]): Row[] {
	return LOCATIONS.map((location) => ({
		carry: location.carry,
		cites: [],
		covers: [...location.covers].sort(),
		evidence: location.evidence,
		format: location.format,
		id: `UPS-${location.key}`,
		identity: location.identity,
		key: null,
		kind: location.kind,
		notes: location.notes,
		owner: location.owner,
		path: location.path,
		provenance: location.covers.length > 0 ? "extracted" : "authored",
		readers: [...location.readers].sort(),
		...runsOf(reads, location.readers, location.writers),
		version_marker: location.version_marker,
		writers: [...location.writers].sort(),
	}));
}

/** Who accounts for each token: a row ID or `exclusion`. */
function claims(rows: Row[]): Map<string, string[]> {
	const out = new Map<string, string[]>();
	const claim = (token: string, by: string) =>
		out.set(token, [...(out.get(token) ?? []), by]);
	for (const row of rows) {
		for (const token of row.covers as string[]) claim(token, String(row.id));
	}
	for (const token of Object.keys(EXCLUSIONS)) claim(token, "exclusion");
	return out;
}

function coverageFindings(
	tokens: Set<string>,
	claimed: Map<string, string[]>,
): Finding[] {
	const findings: Finding[] = [];
	for (const token of [...tokens].sort()) {
		const by = claimed.get(token) ?? [];
		if (by.length === 0) {
			findings.push({ where: token, problem: "state token without a row" });
		} else if (by.length > 1) {
			findings.push({ where: token, problem: `claimed by ${by.join(", ")}` });
		}
	}
	for (const token of [...claimed.keys()].sort()) {
		if (!tokens.has(token)) {
			findings.push({
				where: token,
				problem: "classified token the sources no longer name",
			});
		}
	}
	return findings;
}

export interface StateBuild {
	rows: Row[];
	findings: Finding[];
}

/**
 * The UPS rows for a token set. `eprRows` is the committed
 * `entry-preferences` set; each defaults key in it must map to a row.
 */
export function buildStateRows(
	tokenList: string[],
	roles: Roles,
	eprRows: Row[],
	root = join(import.meta.dir, "../../.."),
): StateBuild {
	const tokens = new Set(tokenList);
	const eprByKey = new Map<string, string[]>();
	for (const row of eprRows) {
		if (row.kind !== "defaults-key") continue;
		const key = eprKeyName(String(row.name));
		eprByKey.set(key, [...(eprByKey.get(key) ?? []), String(row.id)]);
	}
	const rows = locationRows([readRepo(root), readReference(root)]);
	for (const key of Object.keys(PREFERENCES).sort()) {
		const decision = PREFERENCES[key] as PrefDecision;
		const cites = [...(eprByKey.get(key) ?? [])].sort();
		rows.push(preferenceRow(key, decision, roles, cites, tokens));
	}
	const findings = coverageFindings(tokens, claims(rows));
	const cited = new Set(rows.flatMap((row) => row.cites as string[]));
	for (const ids of eprByKey.values()) {
		for (const id of ids) {
			if (!cited.has(id)) {
				findings.push({ where: id, problem: "defaults key without a UPS row" });
			}
		}
	}
	const ids = new Set<string>();
	for (const row of rows) {
		if (ids.has(String(row.id))) {
			findings.push({ where: String(row.id), problem: "duplicate row ID" });
		}
		ids.add(String(row.id));
	}
	rows.sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
	return { rows, findings };
}
