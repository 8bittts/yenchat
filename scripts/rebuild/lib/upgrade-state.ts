// Join the extracted state tokens with the reviewed classification
// (`upgrade-inventory.ts`) into the `upgrade-state` rows (`UPS`), and report
// every token nobody classified, every classification no token supports, and
// every `entry-preferences` defaults key without a row
// (`_docs/16-rebuild.md` → Upgrade from 1.313).

import type { Finding, Row } from "../../lib/rebuild-data";
import { idKey } from "../40-entry-universe";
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

function locationRows(): Row[] {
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
): StateBuild {
	const tokens = new Set(tokenList);
	const eprByKey = new Map<string, string[]>();
	for (const row of eprRows) {
		if (row.kind !== "defaults-key") continue;
		const key = eprKeyName(String(row.name));
		eprByKey.set(key, [...(eprByKey.get(key) ?? []), String(row.id)]);
	}
	const rows = locationRows();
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
