// Judge the offline rebuild of the reference release against the recorded
// bundles, path by path, under the rules of `57-host-bundle.ts`
// (`_docs/16-rebuild.md` → Rollback archive). A path whose bytes differ passes
// only by one of those rules, and a rule other than the signature ones passes
// only for a path that `root-compare.json` records as differing between the
// two networked roots, so the missing network explains no difference.

import { sha256 } from "../../lib/rebuild-data";
import { compareBundles, type Rule, type SnapEntry } from "../57-host-bundle";
import { ROLLBACK_DIR } from "./rollback-archive";

export const BUNDLE_RECORD = `${ROLLBACK_DIR}/bundles.json`;

/** The bundles the offline one is compared with. */
export const OTHERS = {
	checkout:
		"the reference bundle of rebuild/tracked/bundle-snapshot.json, built in a checkout",
	networked:
		"a root 24-clean-root.ts built with the network at the same root path, with the same Zig folder",
	release: "the app of the published, signed DMG the archive holds",
} as const;

export type OtherName = keyof typeof OTHERS;

export interface ZmxFacts {
	sha256: string;
	embeds_root: boolean;
}

export interface BundleRecord {
	evidence: "executed";
	/** The digest of the offline app executable as built, which binds the bundle to its build record. */
	app_sha256: string;
	offline: SnapEntry[];
	/** The release record the offline bundle holds, as text: it is public, and `compareWith` needs its bytes. */
	release_record: string;
	networked: SnapEntry[];
	release: SnapEntry[];
	zmx: { offline: ZmxFacts; networked: ZmxFacts };
}

export interface Comparison {
	paths: number;
	equal: number;
	/** Paths that pass by each rule, in order. */
	by_rule: Partial<Record<Rule, string[]>>;
	/** Whether the bundled release record differs only by the DMG's digest. */
	release_record: boolean;
	findings: string[];
}

/** The copy of the release record that the bundle carries. */
export const RELEASE_RECORD_PATH = "Contents/Resources/yen/version.json";

/**
 * The release is built before its DMG exists, so its bundled record has an
 * empty digest; the committed record, which a root builds from, has the
 * digest filled in. With that one value emptied the bytes must be the other
 * bundle's.
 */
function recordExplains(
	path: string,
	offline: SnapEntry | undefined,
	other: SnapEntry | undefined,
	text: string,
): boolean {
	const emptied = text.replace(/("sha256": )"[0-9a-f]{64}"/, '$1""');
	return (
		path === RELEASE_RECORD_PATH &&
		offline?.sha256 === sha256(text) &&
		other?.sha256 === sha256(emptied)
	);
}

const SIGNATURE_RULES: readonly Rule[] = ["signature", "macho-signature"];

/** Compare one recorded bundle with the offline one. `known` holds the paths that differ between two networked roots. */
export function compareWith(
	offline: SnapEntry[],
	other: SnapEntry[],
	known: ReadonlySet<string>,
	releaseRecord = "",
): Comparison {
	const out: Comparison = {
		paths: 0,
		equal: 0,
		by_rule: {},
		release_record: false,
		findings: [],
	};
	const at = (list: SnapEntry[], path: string) =>
		list.find((e) => e.path === path);
	if (offline.length === 0 || other.length === 0)
		out.findings.push("a recorded bundle holds no path");
	for (const o of compareBundles(offline, other)) {
		out.paths++;
		if (o.result === "equal") out.equal++;
		else if (
			recordExplains(
				o.path,
				at(offline, o.path),
				at(other, o.path),
				releaseRecord,
			)
		)
			out.release_record = true;
		else if (o.rule === null) out.findings.push(...o.keys);
		else {
			const list = out.by_rule[o.rule] ?? [];
			list.push(o.path);
			out.by_rule[o.rule] = list;
			if (!SIGNATURE_RULES.includes(o.rule) && !known.has(o.path))
				out.findings.push(
					`${o.path} differs, and the two networked roots do not differ there`,
				);
		}
	}
	return out;
}

/** zmx must be byte-equal at the same path; across roots it follows the path of its build. */
export function zmxFindings(zmx: BundleRecord["zmx"]): string[] {
	const digest = /^[0-9a-f]{64}$/;
	if (!digest.test(zmx.offline.sha256) || !digest.test(zmx.networked.sha256))
		return ["zmx: a digest is missing"];
	return zmx.offline.sha256 === zmx.networked.sha256
		? []
		: [
				"zmx: the offline build differs from the networked one at the same path",
			];
}
