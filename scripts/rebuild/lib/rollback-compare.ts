// Judge the offline rebuild of the reference release against the recorded
// bundles, path by path, under the rules of `57-host-bundle.ts`
// (`_docs/16-rebuild.md` → Rollback archive). A path whose bytes differ passes
// only by one of those rules, and a rule other than the signature ones passes
// only for a path that `root-compare.json` records as differing between the
// two networked roots, so the missing network explains no difference.

import { sha256 } from "../../lib/rebuild-data";
import { compareBundles, type Rule, type SnapEntry } from "../57-host-bundle";
import { ROLLBACK_DIR } from "./rollback-archive";
import { type BinaryFacts, binaryFindings } from "./rollback-executables";

export const BUNDLE_RECORD = `${ROLLBACK_DIR}/bundles.json`;

/** What no record shows, because only a second build at the same root path could. */
export const NOT_PROVEN = [
	"The recorded roots a and b keep no digest per file, so the offline bundle is compared with them by path count and by the UUIDs of their Mach-O files only; its bytes are compared with the checkout build and the release.",
	"The UUIDs of the app and the Dock tile plug-in differ from those of both roots and of the release; that they follow the root's path alone is not proven.",
	"zmx holds the name of one Zig cache folder, which differs in each root; that the name follows the root's path alone is not proven, and the zmx files of roots a and b are not kept.",
] as const;

export interface BundleRecord {
	evidence: "executed";
	/** The digest of the offline app executable as built, which binds the bundle to its build record. */
	app_sha256: string;
	offline: SnapEntry[];
	/** The release record the offline bundle holds, as text: it is public, and `compareWith` needs its bytes. */
	release_record: string;
	/** The app of the published, signed DMG the archive holds. */
	release: SnapEntry[];
	zmx: { offline_sha256: string; pinned_sha256: string };
	/** The executables whose bytes differ, against the release and, for zmx, the pinned vendored file. */
	links: BinaryFacts[];
	not_proven: string[];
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

/**
 * The checkout side of the comparison, as `compareWith` takes it. A catalog
 * digest depends on the reader that made the dump, and the snapshot records
 * its reader while `bundles.json` records none. A reference catalog whose
 * bytes are the release file's is the release file, so the release entry of
 * the same record stands for it and the offline-versus-release result holds.
 * Any other reference catalog keeps its own entry, and when its reader is not
 * the offline entry's its digest is not compared: the bytes differ, so the
 * path is a difference.
 */
export function checkoutSide(
	reference: SnapEntry[],
	offline: SnapEntry[],
	release: SnapEntry[],
): SnapEntry[] {
	const at = (list: SnapEntry[], path: string) =>
		list.find((e) => e.path === path);
	return reference.map((e) => {
		if (e.catalog_sha256 === undefined) return e;
		const shipped = at(release, e.path);
		if (shipped?.sha256 !== undefined && shipped.sha256 === e.sha256)
			return shipped;
		if (e.catalog_reader === at(offline, e.path)?.catalog_reader) return e;
		const { catalog_sha256: _digest, ...rest } = e;
		return rest;
	});
}

/** The name of zmx in the list of compared links. */
export const ZMX_LINK = "zmx";

/** Every executable that passes by structure alone, and zmx, must also be explained byte by byte. */
export function linkFindings(
	links: BinaryFacts[],
	byStructure: string[],
): string[] {
	const compared = new Set(links.map((l) => l.path));
	return [
		...[...byStructure, ZMX_LINK]
			.filter((path) => !compared.has(path))
			.map((path) => `${path}: its differing bytes were not compared`),
		...links.flatMap(binaryFindings),
	];
}

/** The Mach-O facts an audit keeps of a recorded root. */
export interface AuditedMacho {
	path: string;
	uuids: { arch: string; uuid: string }[];
}

/** The Mach-O files whose UUID is not the recorded root's, and why the comparison fails. */
export function compareWithRoot(
	offline: SnapEntry[],
	machos: AuditedMacho[],
	known: ReadonlySet<string>,
): { differing: string[]; findings: string[] } {
	const mine = new Map(
		offline.filter((e) => e.type === "macho").map((e) => [e.path, e.uuids]),
	);
	const findings: string[] = [];
	const differing: string[] = [];
	if (machos.length === 0 || machos.length !== mine.size)
		findings.push(
			`the root has ${machos.length} Mach-O files, the offline bundle ${mine.size}`,
		);
	for (const m of machos) {
		const uuids = m.uuids
			.map((u) => `${u.arch}:${u.uuid}`)
			.sort()
			.join(",");
		if (mine.get(m.path) === uuids) continue;
		differing.push(m.path);
		if (!known.has(m.path))
			findings.push(
				`${m.path} has another UUID, and the two networked roots do not differ there`,
			);
	}
	return { differing, findings };
}
