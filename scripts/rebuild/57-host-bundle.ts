// Compare the tracked host's ReleaseLocal bundle with the reference bundle
// path by path (`_docs/16-rebuild.md` → Tracked host → Bundle).
//
// Usage: bun scripts/rebuild/57-host-bundle.ts [--snapshot --work <54 work folder>] [--check]
//
// --snapshot records both bundles into rebuild/tracked/bundle-snapshot.json:
// the host bundle that `54-tracked-build.ts --work <folder> --config
// ReleaseLocal` left, and the reference bundle in the generated tree
// (yen-terminal/ghostty/zig-out/YEN.app), which it only reads. It also runs
// the release gate's required-resource list on the host bundle, and on a
// copy with one class removed, which must fail. Without --snapshot the script
// reads committed data only, so --check runs offline: it compares the two
// recorded bundles under the rules below, joins each path with its BND row
// and the host mechanism that produces it, and fails on a difference that
// rebuild/tracked/bundle-differences.json does not give a cause for, or on a
// recorded difference that no longer occurs.

import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { unregisterUnder } from "./lib/app-registration";
import { type BundleEntry, bundleManifest } from "./lib/build-compare";
import {
	addedThemes,
	type EngineTheme,
	THEMES_PHASE,
} from "./lib/bundled-themes";
import { CANDIDATE_TOOLCHAIN } from "./lib/candidate-root-build";
import { writeChecked } from "./lib/checked-write";
import { requireGeneratedPath } from "./lib/generated-tree";
import { argValue, REPO_ROOT } from "./lib/host";
import { type HostInputs, workInputs } from "./lib/host-inputs";
import {
	catalogFacts,
	catalogReader,
	importFacts,
	jsonFacts,
	type PathFacts,
	sealFacts,
	type Toolchain,
	type ToolchainCause,
	type ToolchainFacts,
	toolchainFindings,
	toolchainKeys,
	toolchainStructures,
} from "./lib/toolchain-cause";
import { REF_TREE } from "./lib/tracked-host";
import { rowId } from "./lib/tree";

export const SNAPSHOT_FILE = "rebuild/tracked/bundle-snapshot.json";
export const DIFFERENCES_FILE = "rebuild/tracked/bundle-differences.json";
export const RECORD_FILE = "rebuild/tracked/host-bundle.json";
export const ROWS_FILE = "rebuild/rows/host-bundle.jsonl";
const BND_FILE = "rebuild/rows/bundle-paths.jsonl";
const OWNER = "_docs/16-rebuild.md";
const REFERENCE_BUNDLE = `${REF_TREE}/zig-out/YEN.app`;
/** A bundle's signature record, whose seals the toolchain facts keep. */
const SEAL_RECORD = "/_CodeSignature/CodeResources";
const HOST_PRODUCT = "dd/Build/Products/ReleaseLocal/YEN.app";
const REQUIRED_GATE = "scripts/lib/bundle-required-resources.sh";
/** The class the negative control removes from a copy of the host bundle. */
const REMOVED_CLASS = { name: "terminfo", path: "Contents/Resources/terminfo" };

/** One recorded bundle path. Property lists keep one digest per top-level key, so no value is committed. */
export interface SnapEntry {
	path: string;
	type: BundleEntry["type"];
	target?: string | undefined;
	sha256?: string | undefined;
	/** Mach-O: digest of a copy with its signature removed. */
	unsigned_sha256?: string | undefined;
	/** Mach-O: the same, with each slice's __LINKEDIT vmsize zeroed (`linkeditMasked`). */
	unsigned_masked_sha256?: string | undefined;
	uuids?: string | undefined;
	/** Thin Mach-O: digest of the parts a relink or another build folder leaves alone (`machoStructure`). */
	structure_sha256?: string | undefined;
	/** Asset catalog: digest of `assetutil --info` without its build-time line. */
	catalog_sha256?: string | undefined;
	/** Asset catalog: the version of the tool that made the dump (`catalogReader`); a digest compares only with one the same reader made. */
	catalog_reader?: string | undefined;
	/** App Intents metadata: digest with keys and array elements sorted. */
	order_free_sha256?: string | undefined;
	plist_keys?: Record<string, string> | undefined;
}

export interface GateRun {
	status: number;
	/** The gate's own summary or error lines, with the bundle and repository paths replaced. */
	lines: string[];
}

export interface Snapshot {
	/** The short commit each bundle's Info.plist names (`YENCommit`): the checkout it was built in. */
	built_at: { host: string; reference: string };
	/** Each thin Mach-O file whose structure differs between the bundles, with what differs (`structureDelta`). */
	structure_deltas?: Record<string, StructureDelta> | undefined;
	/** The host inputs the host bundle was built from (54's stamp); 58 compares them with the tree. */
	host_inputs?: HostInputs | undefined;
	/** What the build-toolchain cause judges (`lib/toolchain-cause.ts`). */
	toolchain_facts?: ToolchainFacts | undefined;
	host: SnapEntry[];
	reference: SnapEntry[];
	required_resources: { host: GateRun; removed_class: string; copy: GateRun };
}

export interface Recorded {
	key: string;
	cause: string;
	/**
	 * The cause of every engine theme only the host bundles (`engineThemes`),
	 * in place of one entry for each; `key` then names the folder.
	 */
	every?: "engine-theme" | undefined;
	/**
	 * The build-toolchain cause (`lib/toolchain-cause.ts`): it stands for each
	 * key it lists, in place of one entry for each; `key` then names the pair
	 * of toolchains.
	 */
	toolchain?: ToolchainCause | undefined;
	/**
	 * For a Mach-O file whose structure differs: per structure part, the
	 * strings only one bundle holds. The check accepts the cause only when
	 * they are exactly the difference the snapshot holds.
	 */
	structure?:
		| Record<string, { only_host?: string[]; only_reference?: string[] }>
		| undefined;
}

/** One structure part's strings that the other bundle lacks, each as a `sha256:` digest. */
export interface PartDelta {
	only_host: string[];
	only_reference: string[];
}

/** The structure difference of one Mach-O file, by part; a part with no difference is absent. */
export type StructureDelta = Record<string, PartDelta>;

/** The rule that settles a path whose bytes differ, or null when none applies. */
export type Rule =
	| "signature"
	| "macho-signature"
	| "macho-structure"
	| "asset-catalog-time"
	| "app-intents-order";

export const RULES: Record<Rule, string> = {
	signature:
		"A code signature's CodeResources differs with every signing; both bundles must hold it, and only its presence is compared.",
	"macho-signature":
		"A Mach-O file is compared by the digest of a copy with its signature removed (`codesign --remove-signature`) and each slice's __LINKEDIT vmsize zeroed, because the removal keeps the size the removed signature needed.",
	"macho-structure":
		"A thin Mach-O file whose bytes still differ is compared by structure: its section names, the strings of its literal sections (C strings, Objective-C class, method and type names, Swift reflection names), its exported and imported symbol names and its linked libraries. Code bytes, layout, the UUID and the debug map, which holds the paths of the checkout and the build folder, are not compared, because a second link of the same objects changes them.",
	"asset-catalog-time":
		"An asset catalog is compared by `assetutil --info` without its Timestamp, which records the build time, and without the name and digest of each app-icon rendition, which every icon export renews.",
	"app-intents-order":
		"App Intents metadata is compared as JSON with object keys and array elements sorted, because its lists follow build order.",
};

export interface Outcome {
	path: string;
	result: "equal" | "rule" | "difference";
	rule: Rule | null;
	/** Difference keys: `only-host:`, `only-reference:`, `type:`, `link:`, `content:` or `plist:<path>#<key>`. */
	keys: string[];
}

function isAppIntents(path: string): boolean {
	return path.includes("/Metadata.appintents/");
}

/** Icon Composer's export names each app-icon rendition with a new identifier: `<name>_<UUID>-<pid>-<hex>.png`. */
const EXPORT_RENDITION =
	/_[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}-\d+-[0-9A-F]{16}\.png$/;

/**
 * The asset-catalog rule: `assetutil --info` as JSON without the header's
 * Timestamp, and without the name and digest of each rendition the icon
 * export writes, because a second export of the same icon renames and
 * re-encodes them (measured: 7 renditions, every name and digest).
 */
export function catalogNormalized(info: unknown[]): unknown[] {
	return info.map((entry) => {
		const e = entry as Record<string, unknown>;
		const exported = EXPORT_RENDITION.test(String(e.RenditionName ?? ""));
		const dropped = new Set(
			exported ? ["Timestamp", "RenditionName", "SHA1Digest"] : ["Timestamp"],
		);
		return Object.fromEntries(
			Object.entries(e).filter(([k]) => !dropped.has(k)),
		);
	});
}

function catalogInfo(full: string): unknown[] {
	const r = spawnSync("assetutil", ["--info", full], { encoding: "utf8" });
	if (r.status !== 0) throw new Error(`assetutil --info failed: ${r.stderr}`);
	return JSON.parse(r.stdout) as unknown[];
}

const LC_SEGMENT_64 = 0x19;

function maskSlice(buf: Buffer, at: number): void {
	if (buf.readUInt32LE(at) !== 0xfeedfacf)
		throw new Error(`not a 64-bit Mach-O slice at ${at}`);
	const ncmds = buf.readUInt32LE(at + 16);
	let off = at + 32;
	for (let i = 0; i < ncmds; i++) {
		const cmd = buf.readUInt32LE(off);
		const size = buf.readUInt32LE(off + 4);
		const name = buf.subarray(off + 8, off + 24).toString("latin1");
		if (cmd === LC_SEGMENT_64 && name.startsWith("__LINKEDIT\0"))
			buf.fill(0, off + 32, off + 40);
		off += size;
	}
}

/**
 * A copy of a Mach-O file with the vmsize of each slice's __LINKEDIT segment
 * zeroed. A thin 64-bit file has one slice; a universal file lists its slices
 * in a big-endian header.
 */
export function linkeditMasked(data: Buffer): Buffer {
	const buf = Buffer.from(data);
	if (buf.readUInt32BE(0) === 0xcafebabe) {
		const n = buf.readUInt32BE(4);
		for (let i = 0; i < n; i++)
			maskSlice(buf, buf.readUInt32BE(8 + i * 20 + 8));
	} else maskSlice(buf, 0);
	return buf;
}

export function unsignedMaskedDigest(full: string, scratch: string): string {
	const dir = mkdtempSync(join(scratch, "mask-"));
	try {
		const copy = join(dir, "file");
		copyFileSync(full, copy);
		const r = spawnSync("codesign", ["--remove-signature", copy], {
			encoding: "utf8",
		});
		if (r.status !== 0)
			throw new Error(`codesign --remove-signature failed: ${r.stderr}`);
		return sha256(linkeditMasked(readFileSync(copy)));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const MH_MAGIC_64 = 0xfeedfacf;
/** The __TEXT sections that hold NUL-separated text the source wrote: literals and names. */
export const LITERAL_SECTIONS = [
	"__cstring",
	"__objc_classname",
	"__objc_methname",
	"__objc_methtype",
	"__swift5_reflstr",
];

function fixedName(buf: Buffer, at: number): string {
	return buf
		.subarray(at, at + 16)
		.toString("latin1")
		.replace(/\0.*$/s, "");
}

/**
 * The section names of a thin 64-bit Mach-O file, and each literal section's
 * strings, both sorted: the order of sections and of strings follows the
 * link, the sets follow the source. Padding leaves empty strings; they are
 * dropped. Null for any other file.
 */
export function machoLiterals(
	data: Buffer,
): { sections: string[]; literals: Record<string, string[]> } | null {
	if (data.length < 32 || data.readUInt32LE(0) !== MH_MAGIC_64) return null;
	const sections: string[] = [];
	const literals: Record<string, string[]> = {};
	let off = 32;
	for (let i = 0; i < data.readUInt32LE(16); i++) {
		const size = data.readUInt32LE(off + 4);
		if (data.readUInt32LE(off) === LC_SEGMENT_64) {
			const segment = fixedName(data, off + 8);
			for (let s = 0; s < data.readUInt32LE(off + 64); s++) {
				const at = off + 72 + s * 80;
				const name = fixedName(data, at);
				sections.push(`${segment},${name}`);
				if (segment !== "__TEXT" || !LITERAL_SECTIONS.includes(name)) continue;
				const start = data.readUInt32LE(at + 48);
				const length = Number(data.readBigUInt64LE(at + 40));
				literals[name] = data
					.subarray(start, start + length)
					.toString("latin1")
					.split("\0")
					.filter(Boolean)
					.sort();
			}
		}
		off += size;
	}
	return { sections: sections.sort(), literals };
}

function toolLines(tool: string, args: string[]): string[] {
	const r = spawnSync(tool, args, {
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
	});
	if (r.status !== 0)
		throw new Error(`${tool} ${args.join(" ")} failed: ${r.stderr}`);
	return r.stdout.split("\n").filter(Boolean);
}

/**
 * The structure of a Mach-O file as the `macho-structure` rule compares it,
 * or null for a universal file. `lines` runs a tool; a test replaces it.
 */
export function machoStructure(
	full: string,
	lines: (tool: string, args: string[]) => string[] = toolLines,
): Record<string, unknown> | null {
	const parsed = machoLiterals(readFileSync(full));
	if (!parsed) return null;
	return {
		...parsed,
		exported: lines("nm", ["-gjU", full]).sort(),
		imported: lines("nm", ["-ju", full]).sort(),
		// The first line names the file; each later line is one library.
		libraries: lines("otool", ["-L", full])
			.slice(1)
			.map((l) => l.trim().replace(/ \(compatibility version.*$/, ""))
			.sort(),
	};
}

/** A structure as flat string lists: its symbols, libraries and section names, and each literal section's strings as `literals.<section>`. */
export function structureParts(
	structure: Record<string, unknown>,
): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	for (const [key, value] of Object.entries(structure)) {
		if (Array.isArray(value)) out[key] = value as string[];
		else
			for (const [name, list] of Object.entries(
				value as Record<string, string[]>,
			))
				out[`${key}.${name}`] = list;
	}
	return out;
}

const stringDigest = (s: string): string => `sha256:${sha256(s)}`;

/**
 * What differs between two structures: per part, the strings only one side
 * holds. Each string is recorded as a digest, because a snapshot is written
 * by a tool and no person reads a binary's strings before they are committed.
 */
export function structureDelta(
	host: Record<string, unknown>,
	reference: Record<string, unknown>,
): StructureDelta {
	const h = structureParts(host);
	const r = structureParts(reference);
	const out: StructureDelta = {};
	for (const part of [...new Set([...Object.keys(h), ...Object.keys(r)])]) {
		const a = new Set(h[part] ?? []);
		const b = new Set(r[part] ?? []);
		const only = (x: Set<string>, y: Set<string>) =>
			[...x]
				.filter((s) => !y.has(s))
				.map(stringDigest)
				.sort();
		const delta = { only_host: only(a, b), only_reference: only(b, a) };
		if (delta.only_host.length + delta.only_reference.length > 0)
			out[part] = delta;
	}
	return out;
}

/** The paths no rule settles although both bundles hold a thin Mach-O file there: their structures differ. */
export function structurePaths(
	host: SnapEntry[],
	reference: SnapEntry[],
): string[] {
	const byRef = new Map(reference.map((e) => [e.path, e]));
	return host
		.filter((h) => {
			const r = byRef.get(h.path);
			return (
				r !== undefined &&
				h.type === "macho" &&
				r.type === "macho" &&
				h.structure_sha256 !== undefined &&
				r.structure_sha256 !== undefined &&
				ruleFor(h, r) === null
			);
		})
		.map((h) => h.path)
		.sort();
}

function sameList(a: string[], b: string[]): boolean {
	return a.length === b.length && a.every((x, i) => x === b[i]);
}

function namedDelta(
	structure: NonNullable<Recorded["structure"]>,
): StructureDelta {
	const digests = (list: string[] | undefined) =>
		(list ?? []).map(stringDigest).sort();
	return Object.fromEntries(
		Object.entries(structure).map(([part, d]) => [
			part,
			{
				only_host: digests(d.only_host),
				only_reference: digests(d.only_reference),
			},
		]),
	);
}

function partFindings(
	key: string,
	delta: StructureDelta,
	named: StructureDelta,
): string[] {
	const out: string[] = [];
	for (const part of [
		...new Set([...Object.keys(delta), ...Object.keys(named)]),
	].sort()) {
		const have = delta[part] ?? { only_host: [], only_reference: [] };
		const want = named[part] ?? { only_host: [], only_reference: [] };
		if (
			!sameList(have.only_host, want.only_host) ||
			!sameList(have.only_reference, want.only_reference)
		)
			out.push(
				`recorded difference ${key}: the ${part} strings it names are not the snapshot's (${have.only_host.length} only in the host, ${have.only_reference.length} only in the reference)`,
			);
	}
	return out;
}

/**
 * A recorded cause covers a Mach-O structure difference only when it names
 * that difference string by string. A cause with no strings, with other
 * strings, or for a file whose structures are equal fails, and so does a
 * snapshot that holds no difference for a file whose structures differ.
 */
export function structureFindings(
	snap: Pick<Snapshot, "host" | "reference" | "structure_deltas">,
	recorded: Recorded[],
	listed: Recorded[] = [],
): string[] {
	const deltas = snap.structure_deltas ?? {};
	const paths = structurePaths(snap.host, snap.reference);
	const byKey = new Map(recorded.map((r) => [r.key, r]));
	const extra = toolchainImports(listed);
	const out = paths.flatMap((path) =>
		pathFindings(`content:${path}`, deltas[path], byKey, extra[path]),
	);
	const machos = new Set(
		[...snap.host, ...snap.reference]
			.filter((e) => e.type === "macho")
			.map((e) => e.path),
	);
	for (const r of recorded) {
		const path = r.key.replace(/^content:/, "");
		if (paths.includes(path)) continue;
		if (r.structure)
			out.push(
				`recorded difference ${r.key} names a structure difference the snapshot does not hold`,
			);
		else if (machos.has(path))
			out.push(
				`recorded difference ${r.key} stands for a Mach-O file with no structure to compare; a cause must name what differs`,
			);
	}
	for (const path of Object.keys(deltas))
		if (!paths.includes(path))
			out.push(
				`content:${path}: the snapshot holds a structure difference for a file the comparison settles`,
			);
	return out;
}

type NamedStructure = NonNullable<Recorded["structure"]>;

/** The strings two causes name for one file, part by part. */
function mergedStructure(a: NamedStructure, b: NamedStructure): NamedStructure {
	const out: NamedStructure = {};
	for (const part of new Set([...Object.keys(a), ...Object.keys(b)]))
		out[part] = {
			only_host: [...(a[part]?.only_host ?? []), ...(b[part]?.only_host ?? [])],
			only_reference: [
				...(a[part]?.only_reference ?? []),
				...(b[part]?.only_reference ?? []),
			],
		};
	return out;
}

/** The imports the toolchain causes name, per Mach-O path. */
function toolchainImports(listed: Recorded[]): Record<string, NamedStructure> {
	const out: Record<string, NamedStructure> = {};
	for (const r of listed)
		if (r.toolchain)
			for (const [path, s] of Object.entries(toolchainStructures(r.toolchain)))
				out[path] = mergedStructure(out[path] ?? {}, s);
	return out;
}

/** The findings of one file whose structures differ, against the snapshot's difference and the recorded cause. */
function pathFindings(
	key: string,
	delta: StructureDelta | undefined,
	byKey: Map<string, Recorded>,
	extra: NonNullable<Recorded["structure"]> = {},
): string[] {
	if (!delta)
		return [
			`${key}: the snapshot holds no structure difference; record it again with --snapshot`,
		];
	if (Object.keys(delta).length === 0)
		return [
			`${key}: the structures differ only in order or count, which no cause can name`,
		];
	// A difference with no cause at all is `differenceFindings`' finding.
	const cause = byKey.get(key);
	return cause
		? partFindings(
				key,
				delta,
				namedDelta(mergedStructure(cause.structure ?? {}, extra)),
			)
		: [];
}

function structureDigest(full: string): string | undefined {
	const structure = machoStructure(full);
	return structure ? sha256(canonicalJson(structure)) : undefined;
}

/**
 * One digest per top-level key. The `sha256:` prefix keeps a digest beside a
 * key name such as SUPublicEDKey from reading as a credential to secret scans.
 */
function plistKeys(plist: Record<string, unknown>): Record<string, string> {
	return Object.fromEntries(
		Object.keys(plist)
			.sort()
			.map((k) => [k, `sha256:${sha256(canonicalJson(plist[k]))}`]),
	);
}

/** Record a bundle: every path, with the digests the comparison rules need. */
export function snapBundle(
	bundle: string,
	root: string,
	scratch: string,
): SnapEntry[] {
	return bundleManifest(bundle, root, scratch).map((e): SnapEntry => {
		const base: SnapEntry = { path: e.path, type: e.type };
		if (e.type === "link") return { ...base, target: e.target };
		if (e.type === "dir" || e.type === "signature") return base;
		if (e.type === "macho")
			return {
				...base,
				unsigned_sha256: e.sha256,
				unsigned_masked_sha256: unsignedMaskedDigest(
					join(bundle, e.path),
					scratch,
				),
				uuids: e.uuids,
				structure_sha256: structureDigest(join(bundle, e.path)),
			};
		const out: SnapEntry = {
			...base,
			sha256: e.type === "plist" ? undefined : e.sha256,
		};
		if (e.plist) out.plist_keys = plistKeys(e.plist);
		if (e.path.endsWith("/Assets.car")) {
			const info = catalogInfo(join(bundle, e.path));
			out.catalog_sha256 = sha256(canonicalJson(catalogNormalized(info)));
			out.catalog_reader = catalogReader(info);
		}
		if (isAppIntents(e.path)) out.order_free_sha256 = e.json_order_free_sha256;
		return out;
	});
}

function plistDifference(h: SnapEntry, r: SnapEntry): string[] {
	const a = h.plist_keys ?? {};
	const b = r.plist_keys ?? {};
	return [...new Set([...Object.keys(a), ...Object.keys(b)])]
		.filter((k) => a[k] !== b[k])
		.sort()
		.map((k) => `plist:${h.path}#${k}`);
}

const same = (a: string | undefined, b: string | undefined): boolean =>
	a !== undefined && a === b;

function machoRule(h: SnapEntry, r: SnapEntry): Rule | null {
	if (same(h.unsigned_masked_sha256, r.unsigned_masked_sha256))
		return "macho-signature";
	return same(h.structure_sha256, r.structure_sha256)
		? "macho-structure"
		: null;
}

/** The rule under which two recorded files of one path are equal, or null. */
export function ruleFor(h: SnapEntry, r: SnapEntry): Rule | null {
	if (h.type === "signature") return "signature";
	if (h.type === "macho") return machoRule(h, r);
	if (h.catalog_sha256 !== undefined && h.catalog_sha256 === r.catalog_sha256)
		return "asset-catalog-time";
	if (isAppIntents(h.path) && same(h.order_free_sha256, r.order_free_sha256))
		return "app-intents-order";
	return null;
}

function pairOutcome(h: SnapEntry, r: SnapEntry): Outcome {
	const path = h.path;
	const out = (
		result: Outcome["result"],
		rule: Rule | null,
		keys: string[],
	): Outcome => ({ path, result, rule, keys });
	if (h.type !== r.type) return out("difference", null, [`type:${path}`]);
	if (h.type === "dir") return out("equal", null, []);
	if (h.type === "link")
		return h.target === r.target
			? out("equal", null, [])
			: out("difference", null, [`link:${path}`]);
	if (h.type === "plist") {
		const keys = plistDifference(h, r);
		return out(keys.length ? "difference" : "equal", null, keys);
	}
	if (h.type !== "signature" && h.sha256 !== undefined && h.sha256 === r.sha256)
		return out("equal", null, []);
	const rule = ruleFor(h, r);
	return rule
		? out("rule", rule, [])
		: out("difference", null, [`content:${path}`]);
}

/** Compare two recorded bundles path by path. */
export function compareBundles(
	host: SnapEntry[],
	reference: SnapEntry[],
): Outcome[] {
	const byRef = new Map(reference.map((e) => [e.path, e]));
	const byHost = new Map(host.map((e) => [e.path, e]));
	const paths = [...new Set([...byHost.keys(), ...byRef.keys()])].sort();
	return paths.map((path): Outcome => {
		const h = byHost.get(path);
		const r = byRef.get(path);
		if (!h)
			return {
				path,
				result: "difference",
				rule: null,
				keys: [`only-reference:${path}`],
			};
		if (!r)
			return {
				path,
				result: "difference",
				rule: null,
				keys: [`only-host:${path}`],
			};
		return pairOutcome(h, r);
	});
}

/** A difference with no recorded cause, a recorded difference with no cause, and a recorded difference that no longer occurs. */
export function differenceFindings(
	outcomes: Outcome[],
	recorded: Recorded[],
): string[] {
	const keys = outcomes.flatMap((o) => o.keys);
	const causes = new Map(recorded.map((r) => [r.key, r.cause.trim()]));
	const out: string[] = [];
	for (const k of keys)
		if (!causes.has(k)) out.push(`unrecorded difference ${k}`);
		else if (!causes.get(k)) out.push(`recorded difference ${k} has no cause`);
	for (const r of recorded)
		if (!keys.includes(r.key)) out.push(`stale recorded difference ${r.key}`);
	return out;
}

/** The recorded differences with the toolchain cause written out, one for each key it lists. */
export function toolchainWrittenOut(recorded: Recorded[]): Recorded[] {
	return recorded.flatMap((r) =>
		r.toolchain
			? toolchainKeys(r.toolchain).map((key) => ({ key, cause: r.cause }))
			: [r],
	);
}

/** The recorded differences with the entry for every engine theme and the toolchain cause written out. */
export function writtenOut(
	recorded: Recorded[],
	themes: EngineTheme[],
): Recorded[] {
	return toolchainWrittenOut(recorded).flatMap((r) =>
		r.every === "engine-theme"
			? themes.map((t) => ({ key: `only-host:${t.path}`, cause: r.cause }))
			: [r],
	);
}

/** An engine theme the host bundles with other bytes than the engine declares. */
export function themeFindings(
	themes: EngineTheme[],
	host: SnapEntry[],
): string[] {
	const declared = new Map(themes.map((t) => [t.path, t.sha256]));
	return host
		.filter((e) => declared.has(e.path) && e.sha256 !== declared.get(e.path))
		.map((e) => `${e.path}: not the theme file the engine declares`);
}

/** What the host does for each reference producer of a BND row: exactly one mechanism per producer. */
export function hostMechanism(producer: string): string | null {
	const xcode: Record<string, string> = {
		"xcode:YEN:CpResource": "xcode:Resources phase",
		"xcode:YEN:LinkAssetCatalog": "xcode:Resources phase (actool)",
		"xcode:YEN:CompileXIB": "xcode:Sources (synchronized group, ibtool)",
		"xcode:YEN:Copy": "xcode:Embed Frameworks and Copy DockTilePlugin phases",
		"xcode:YEN:ExtractAppIntentsMetadata": "xcode:App Intents metadata",
		"xcode:YEN:ProcessInfoPlistFile": "xcode:Info.plist processing",
		"xcode:YEN:CodeSign": "xcode:CodeSign (ad-hoc)",
		"xcode:bundle-structure": "xcode:product structure",
	};
	if (xcode[producer]) return xcode[producer] as string;
	const phase =
		/^bundle-phase:(scripts\/lib\/bundle-resource-phases\/.+)$/.exec(producer);
	if (phase) return `script:Bundle YEN resources (${phase[1]})`;
	if (producer === "sign:scripts/lib/finalize-build-phases/03-sign.sh")
		return "xcode:CodeSign (ad-hoc); Developer ID signing stays release-only";
	return null;
}

export interface BndRow {
	id: string;
	path: string;
	producer: string;
	type: string;
	sha256: string | null;
}

function readJsonl<T>(root: string, path: string): T[] {
	return readFileSync(join(root, path), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as T);
}

function snapType(t: SnapEntry["type"]): string {
	if (t === "link") return "symlink";
	return t === "dir" ? "dir" : "file";
}

function bndRowFindings(
	r: BndRow,
	h: SnapEntry | undefined,
	result: Outcome["result"] | undefined,
): string[] {
	const out: string[] = [];
	if (!hostMechanism(r.producer))
		out.push(`${r.id}: producer ${r.producer} has no host mechanism`);
	if (!h)
		return result === "difference"
			? out
			: [...out, `${r.id}: ${r.path} missing from the host bundle`];
	if (snapType(h.type) !== r.type)
		out.push(`${r.id}: ${r.path} is ${snapType(h.type)}, BND says ${r.type}`);
	const deterministic =
		result === "equal" && h.sha256 !== undefined && r.sha256 !== null;
	if (deterministic && h.sha256 !== r.sha256)
		out.push(`${r.id}: ${r.path} differs from its BND digest`);
	return out;
}

/** A BND row the host bundle lacks, holds as another type, or holds with other bytes where the content is deterministic, and a path with no row that is not one of the `added` paths. */
export function bndFindings(
	rows: BndRow[],
	host: SnapEntry[],
	outcomes: Outcome[],
	added: Set<string> = new Set(),
): string[] {
	const byHost = new Map(host.map((e) => [e.path, e]));
	const settled = new Map(outcomes.map((o) => [o.path, o.result]));
	const out = rows.flatMap((r) =>
		bndRowFindings(r, byHost.get(r.path), settled.get(r.path)),
	);
	const bndPaths = new Set(rows.map((r) => r.path));
	for (const o of outcomes)
		if (!bndPaths.has(o.path) && !added.has(o.path))
			out.push(`${o.path}: in a bundle but in no BND row`);
	return out;
}

/** Required-resource gate runs: the host bundle must pass, the copy without one class must fail on that class. */
export function gateFindings(s: Snapshot["required_resources"]): string[] {
	const out: string[] = [];
	if (s.host.status !== 0 || !s.host.lines.some((l) => /\d/.test(l)))
		out.push(
			`required resources: the host bundle did not pass (${s.host.lines.join(" | ")})`,
		);
	if (
		s.copy.status === 0 ||
		!s.copy.lines.some((l) => l.includes(`[${s.removed_class}]`))
	)
		out.push(
			`required resources: the copy without ${s.removed_class} did not fail on it`,
		);
	return out;
}

function runGate(app: string, root: string): GateRun {
	const r = spawnSync(
		"/bin/bash",
		[
			"-c",
			'source "$1"; verify_bundle_required_resources "$2"',
			"gate",
			join(root, REQUIRED_GATE),
			app,
		],
		{
			encoding: "utf8",
			env: { NODE_ENV: "production", PATH: "/usr/bin:/bin" },
		},
	);
	return {
		status: r.status ?? -1,
		lines: `${r.stdout}${r.stderr}`
			.split("\n")
			.filter(Boolean)
			.map((l) => l.split(app).join("<app>").split(root).join("<repo>")),
	};
}

/** Run the gate on the host bundle and on an APFS clone without one class; unregister and remove the clone. */
function requiredResources(
	app: string,
	root: string,
	scratch: string,
): Snapshot["required_resources"] {
	const host = runGate(app, root);
	const dir = mkdtempSync(join(scratch, "gate-copy-"));
	try {
		const copy = join(dir, "YEN.app");
		const cp = spawnSync("cp", ["-cR", app, copy], { encoding: "utf8" });
		if (cp.status !== 0) throw new Error(`cp -cR failed: ${cp.stderr}`);
		rmSync(join(copy, REMOVED_CLASS.path), { recursive: true, force: true });
		return {
			host,
			removed_class: REMOVED_CLASS.name,
			copy: runGate(copy, root),
		};
	} finally {
		unregisterUnder(dir);
		rmSync(dir, { recursive: true, force: true });
	}
}

/** The short commit a bundle's Info.plist names; the bundle driver writes it from the checkout it runs in. */
function builtAt(app: string): string {
	const [commit] = toolLines("plutil", [
		"-extract",
		"YENCommit",
		"raw",
		"-o",
		"-",
		join(app, "Contents/Info.plist"),
	]);
	if (!commit || !/^[0-9a-f]{7,40}$/.test(commit))
		throw new Error(`${app}: Info.plist names no commit`);
	return commit;
}

/**
 * Print a structure difference in clear text, so the person who records its
 * cause can name each string. The text goes to the terminal only.
 */
function printDelta(
	path: string,
	host: Record<string, unknown>,
	reference: Record<string, unknown>,
): void {
	const h = structureParts(host);
	const r = structureParts(reference);
	for (const part of Object.keys(structureDelta(host, reference)).sort()) {
		const a = new Set(h[part] ?? []);
		const b = new Set(r[part] ?? []);
		for (const s of [...a].filter((x) => !b.has(x)).sort())
			console.log(
				`NOTE|host-bundle|structure ${path} ${part} only-host ${JSON.stringify(s)}`,
			);
		for (const s of [...b].filter((x) => !a.has(x)).sort())
			console.log(
				`NOTE|host-bundle|structure ${path} ${part} only-reference ${JSON.stringify(s)}`,
			);
	}
}

export function snapshot(root: string, work: string): Snapshot {
	const ref = join(root, REFERENCE_BUNDLE);
	if (
		!requireGeneratedPath(
			ref,
			"57-host-bundle --snapshot",
			"build the reference bundle with /update-yen",
		)
	)
		throw new Error("--snapshot needs the reference bundle");
	const app = join(work, HOST_PRODUCT);
	if (!existsSync(app))
		throw new Error(
			`${app}: no host bundle; run 54-tracked-build.ts --config ReleaseLocal first`,
		);
	const hostInputs = workInputs(root, work, "ReleaseLocal");
	const scratch = join(work, "bundle-compare");
	mkdirSync(scratch, { recursive: true });
	try {
		const host = snapBundle(app, root, scratch);
		const reference = snapBundle(ref, root, scratch);
		const deltas: Record<string, StructureDelta> = {};
		for (const path of structurePaths(host, reference)) {
			const [h, r] = [
				machoStructure(join(app, path)),
				machoStructure(join(ref, path)),
			];
			if (!h || !r) throw new Error(`${path}: no structure to compare`);
			deltas[path] = structureDelta(h, r);
			printDelta(path, h, r);
		}
		return {
			built_at: { host: builtAt(app), reference: builtAt(ref) },
			host_inputs: hostInputs,
			structure_deltas: deltas,
			toolchain_facts: {
				host: bundleFacts(app, host, structurePaths(host, reference), deltas),
				reference: bundleFacts(ref, reference, []),
			},
			host,
			reference,
			required_resources: requiredResources(app, root, scratch),
		};
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

/** The toolchain facts of one bundle path, or undefined when the cause reads none of it. */
function pathFacts(e: SnapEntry, full: string): PathFacts | undefined {
	if (e.path.endsWith("/Assets.car")) {
		const info = catalogInfo(full);
		return {
			...catalogFacts(info, catalogNormalized(info)),
			file_sha256: sha256(readFileSync(full)),
		};
	}
	if (e.type === "file" && isAppIntents(e.path)) {
		const facts = jsonFacts(readFileSync(full, "utf8"));
		return facts && { ...facts, file_sha256: sha256(readFileSync(full)) };
	}
	if (e.type === "plist") return { file_sha256: sha256(readFileSync(full)) };
	if (e.type === "signature" && e.path.endsWith(SEAL_RECORD)) {
		const bytes = readFileSync(full);
		return {
			file_sha256: sha256(bytes),
			seals: sealFacts(bytes.toString("utf8")),
		};
	}
	return undefined;
}

/**
 * The facts the toolchain cause judges: each asset catalog, each App Intents
 * JSON file, the new imports and deployment target of each Mach-O file named,
 * and the bytes of each property list and the seals of each signature record,
 * which bind another record of the same files to these facts.
 */
function bundleFacts(
	bundle: string,
	entries: SnapEntry[],
	machos: string[],
	deltas: Record<string, StructureDelta> = {},
): Record<string, PathFacts> {
	const out: Record<string, PathFacts> = {};
	for (const e of entries) {
		const facts = pathFacts(e, join(bundle, e.path));
		if (facts) out[e.path] = facts;
	}
	for (const path of machos)
		out[path] = importFacts(
			toolLines("nm", ["-m", join(bundle, path)]),
			toolLines("otool", ["-l", join(bundle, path)]).join("\n"),
			new Set(deltas[path]?.imported?.only_host ?? []),
		);
	return out;
}

/** The reference bundle's toolchain as `rebuild/reference.json` records it. */
function referenceToolchain(root: string): Toolchain {
	const t = (
		JSON.parse(readFileSync(join(root, "rebuild/reference.json"), "utf8")) as {
			toolchain: { xcode: { build: string }; sdk: { build: string } };
		}
	).toolchain;
	return { xcode_build: t.xcode.build, sdk_build: t.sdk.build };
}

/** Each way a recorded toolchain cause does not hold for the snapshot. */
export function toolchainCauseFindings(
	root: string,
	snap: Snapshot,
	listed: Recorded[],
): string[] {
	return listed.flatMap((r) =>
		r.toolchain
			? toolchainFindings({
					key: r.key,
					cause: r.toolchain,
					host: snap.host,
					reference: snap.reference,
					facts: snap.toolchain_facts,
					referenceToolchain: referenceToolchain(root),
					hostToolchain: {
						xcode_build: CANDIDATE_TOOLCHAIN.xcode_build,
						sdk_build: CANDIDATE_TOOLCHAIN.sdk_build,
					},
				})
			: [],
	);
}

function hbnRows(
	outcomes: Outcome[],
	bnd: BndRow[],
	recorded: Recorded[],
	themes: Set<string>,
): Row[] {
	const producerOf = (path: string, row: BndRow | undefined) =>
		row?.producer ?? (themes.has(path) ? `bundle-phase:${THEMES_PHASE}` : null);
	const byPath = new Map(bnd.map((r) => [r.path, r]));
	const causes = new Map(recorded.map((r) => [r.key, r.cause]));
	return outcomes
		.map((o) => {
			const b = byPath.get(o.path);
			const producer = producerOf(o.path, b);
			return {
				bnd: b?.id ?? null,
				causes: o.keys.map((k) => `${k}: ${causes.get(k) ?? "unrecorded"}`),
				evidence: "executed",
				host_mechanism: producer ? hostMechanism(producer) : null,
				id: rowId("HBN", o.path),
				owner: OWNER,
				path: o.path,
				producer,
				result: o.result,
				rule: o.rule,
			};
		})
		.sort((a, b) => a.id.localeCompare(b.id));
}

function counts(values: string[]): Record<string, number> {
	const out: Record<string, number> = {};
	for (const v of values) out[v] = (out[v] ?? 0) + 1;
	return out;
}

export interface Result {
	rows: Row[];
	record: Record<string, unknown>;
	findings: string[];
}

/** The offline comparison of the committed snapshot; `recordedOverride` lets a test replace the recorded causes. */
export function evaluate(root: string, recordedOverride?: Recorded[]): Result {
	const snap = JSON.parse(
		readFileSync(join(root, SNAPSHOT_FILE), "utf8"),
	) as Snapshot;
	const listed =
		recordedOverride ??
		(
			JSON.parse(readFileSync(join(root, DIFFERENCES_FILE), "utf8")) as {
				differences: Recorded[];
			}
		).differences;
	const themes = addedThemes(
		root,
		snap.reference.map((e) => e.path),
	);
	const recorded = writtenOut(listed, themes);
	const added = new Set(themes.map((t) => t.path));
	const bnd = readJsonl<BndRow>(root, BND_FILE);
	const outcomes = compareBundles(snap.host, snap.reference);
	const findings = [
		...differenceFindings(outcomes, recorded),
		...structureFindings(snap, recorded, listed),
		...toolchainCauseFindings(root, snap, listed),
		...themeFindings(themes, snap.host),
		...bndFindings(bnd, snap.host, outcomes, added),
		...gateFindings(snap.required_resources),
	];
	const rows = hbnRows(outcomes, bnd, recorded, added);
	const record = {
		built_at: snap.built_at,
		by_result: counts(outcomes.map((o) => o.result)),
		by_rule: counts(outcomes.flatMap((o) => (o.rule ? [o.rule] : []))),
		differences: outcomes.flatMap((o) => o.keys).length,
		host_inputs: snap.host_inputs?.sha256 ?? null,
		host_paths: snap.host.length,
		reference_paths: snap.reference.length,
		required_resources: {
			copy_status: snap.required_resources.copy.status,
			host_status: snap.required_resources.host.status,
			removed_class: snap.required_resources.removed_class,
		},
		rows: rows.length,
		rows_sha256: sha256(canonicalJsonl(rows)),
		rules: RULES,
		structure_differences: Object.fromEntries(
			Object.entries(snap.structure_deltas ?? {}).map(([path, delta]) => [
				path,
				Object.fromEntries(
					Object.entries(delta).map(([part, d]) => [
						part,
						{
							only_host: d.only_host.length,
							only_reference: d.only_reference.length,
						},
					]),
				),
			]),
		),
	};
	return { rows, record, findings };
}

function checkOutputs(
	outputs: [string, string][],
	summary: string,
	findings: string[],
): never {
	const stale = outputs.filter(
		([p, text]) =>
			!existsSync(join(REPO_ROOT, p)) ||
			readFileSync(join(REPO_ROOT, p), "utf8") !== text,
	);
	for (const [p] of stale) console.log(`FAIL|host-bundle|${p}|stale`);
	const ok = stale.length === 0 && findings.length === 0;
	console.log(
		`${ok ? "RAN" : "FAIL"}|host-bundle|check ${summary} stale=${stale.length}`,
	);
	process.exit(ok ? 0 : 1);
}

function main(): void {
	if (process.argv.includes("--snapshot")) {
		const work = argValue("--work");
		if (!work) throw new Error("--snapshot needs --work <54 work folder>");
		writeChecked(SNAPSHOT_FILE, canonicalJson(snapshot(REPO_ROOT, work)));
		console.log(`RAN|host-bundle|snapshot ${SNAPSHOT_FILE}`);
	}
	const { rows, record, findings } = evaluate(REPO_ROOT);
	const outputs: [string, string][] = [
		[ROWS_FILE, canonicalJsonl(rows)],
		[RECORD_FILE, canonicalJson(record)],
	];
	for (const f of findings) console.log(`FAIL|host-bundle|${f}`);
	const r = record.by_result as Record<string, number>;
	const summary = `paths=${rows.length} equal=${r.equal ?? 0} rule=${r.rule ?? 0} difference=${r.difference ?? 0} differences=${record.differences} findings=${findings.length}`;
	if (process.argv.includes("--check"))
		checkOutputs(outputs, summary, findings);
	for (const [p, text] of outputs) writeChecked(p, text);
	console.log(
		`${findings.length === 0 ? "RAN" : "FAIL"}|host-bundle|${summary}`,
	);
	if (findings.length > 0) process.exit(1);
}

if (import.meta.main) main();
