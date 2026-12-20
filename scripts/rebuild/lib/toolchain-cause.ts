// The build-toolchain cause of the host bundle comparison (`_docs/16-rebuild.md`
// → Tracked host → Bundle → Build toolchain): the reference bundle was built
// with one Xcode and SDK, the host with another, and Xcode writes its own
// version into a fixed set of places. One recorded cause names both
// toolchains and lists each of those places exactly; anything else that
// differs stays a finding.
//
// The snapshot keeps the facts the judge needs (`ToolchainFacts`): for an
// asset catalog its header keys and the digest of its renditions, for an App
// Intents JSON file the toolchain fields and the digest of the rest, and for a
// Mach-O file whose structure differs the library and weakness of each import
// only the host has, read from the built executable, and its deployment target.

import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import { orderFreeJsonDigest } from "./build-compare";

/** The JSON fields of App Intents metadata that carry the toolchain. */
export const TOOLCHAIN_POINTERS = [
	"/generator/version",
	"/platformFamily",
	"/toolsVersion",
] as const;

/** The key that marks the header entry of `assetutil --info`. */
export const CATALOG_HEADER_MARK = "AssetStorageVersion";

/** A value's digest, as the snapshot keeps a property-list key. */
export const valueDigest = (v: unknown): string =>
	`sha256:${sha256(canonicalJson(v))}`;
/** A string's digest, as the snapshot keeps a structure string. */
export const nameDigest = (s: string): string => `sha256:${sha256(s)}`;

/** What the snapshot keeps of one path for this cause. */
export interface PathFacts {
	/** Asset catalog: each header key but Timestamp, as a digest of its value. */
	catalog_header_keys?: Record<string, string> | undefined;
	/** Asset catalog: digest of every entry but the header, under the asset-catalog rule's normalization. */
	catalog_body_sha256?: string | undefined;
	/** App Intents JSON: each toolchain field present, as a digest of its value. */
	json_pointers?: Record<string, string> | undefined;
	/** App Intents JSON: order-free digest without the toolchain fields. */
	json_rest_sha256?: string | undefined;
	/** Mach-O: each import only the host has, by the digest of its name, with its library and weakness (`nm -m`). */
	new_imports?: Record<string, NewImport> | undefined;
	/** Mach-O: the deployment target of LC_BUILD_VERSION. */
	minos?: string | undefined;
	/** The file's SHA-256, which binds another record of the same bytes to these facts. */
	file_sha256?: string | undefined;
	/** Signature record: what it seals (`sealFacts`). */
	seals?: SealFacts | undefined;
}

/** What a `_CodeSignature/CodeResources` seals: one digest per `files` and `files2` entry, and one of the rest. */
export interface SealFacts {
	/** By `files:<path>` and `files2:<path>`, the digest of the entry's value. */
	entries: Record<string, string>;
	/** The record with the bodies of `files` and `files2` removed: the rules and the frame. */
	rest_sha256: string;
}

const SEAL_SECTION =
	/\n\t<key>(files2?)<\/key>\n\t<dict>\n([\s\S]*?\n)?\t<\/dict>(?=\n)/g;
const SEAL_ENTRY = /\t\t<key>([^<]+)<\/key>\n((?:\t\t(?!<key>).*\n)*)/y;

/** The seal facts of a CodeResources as codesign writes it; anything it cannot read throws. */
export function sealFacts(text: string): SealFacts {
	const entries: Record<string, string> = {};
	for (const m of text.matchAll(SEAL_SECTION)) {
		const [, section = "", body = ""] = m;
		SEAL_ENTRY.lastIndex = 0;
		while (SEAL_ENTRY.lastIndex < body.length) {
			const e = SEAL_ENTRY.exec(body);
			if (!e || e[0] === "")
				throw new Error(`CodeResources: cannot read the ${section} entries`);
			entries[`${section}:${e[1]}`] = sha256(e[2] ?? "");
		}
	}
	return {
		entries,
		rest_sha256: sha256(
			text.replace(SEAL_SECTION, "\n\t<key>$1</key>\n\t<dict>\n\t</dict>"),
		),
	};
}

/** The version of the tool that made an `assetutil --info` dump: its header's DumpToolVersion. */
export function catalogReader(info: unknown[]): string {
	const headers = info.filter(
		(e) => !!e && typeof e === "object" && CATALOG_HEADER_MARK in e,
	) as Record<string, unknown>[];
	const v = headers.length === 1 ? headers[0]?.DumpToolVersion : undefined;
	if (typeof v !== "number" && typeof v !== "string")
		throw new Error(
			"an asset catalog dump needs exactly one header with a DumpToolVersion",
		);
	return String(v);
}

export interface NewImport {
	library: string;
	weak: boolean;
}

export interface ToolchainFacts {
	host: Record<string, PathFacts>;
	reference: Record<string, PathFacts>;
}

export interface Toolchain {
	xcode_build: string;
	sdk_build: string;
}

export interface ToolchainCause {
	/** The toolchain of the reference bundle (`rebuild/reference.json`). */
	reference: Toolchain;
	/** The toolchain of the host bundle (the candidate's pin). */
	host: Toolchain;
	/** Per property list, each key that differs with its value in each bundle. */
	plist: Record<string, Record<string, { host: string; reference: string }>>;
	/** Per asset catalog, the header keys that differ; the renditions must be equal. */
	catalog_header: Record<string, string[]>;
	/** Per App Intents JSON file, each toolchain field that differs; null is absent. */
	json: Record<
		string,
		Record<string, { host: string | null; reference: string | null }>
	>;
	/** Per Mach-O file, the imports only the host has, each with its library and weak, and the deployment target. */
	imports: Record<
		string,
		{
			only_host: ({ name: string } & NewImport)[];
			minos: string;
			ls_minimum_system_version: string;
		}
	>;
}

/**
 * The facts of an asset catalog: `info` is `assetutil --info`, `normalized`
 * the same list under the asset-catalog rule (`catalogNormalized` in 57),
 * index for index. Exactly one entry is the header.
 */
export function catalogFacts(
	info: unknown[],
	normalized: unknown[],
): PathFacts {
	const isHeader = (e: unknown) =>
		!!e && typeof e === "object" && CATALOG_HEADER_MARK in e;
	const at = info.findIndex(isHeader);
	if (at < 0 || info.filter(isHeader).length !== 1)
		throw new Error("an asset catalog needs exactly one header entry");
	if (normalized.length !== info.length)
		throw new Error("the normalized catalog is not the catalog");
	const header = info[at] as Record<string, unknown>;
	return {
		catalog_header_keys: Object.fromEntries(
			Object.keys(header)
				.filter((k) => k !== "Timestamp")
				.sort()
				.map((k) => [k, valueDigest(header[k])]),
		),
		catalog_body_sha256: sha256(
			canonicalJson(normalized.filter((_, i) => i !== at)),
		),
	};
}

function pointerParts(pointer: string): string[] {
	return pointer.split("/").slice(1);
}

/** The facts of an App Intents JSON file, or undefined when it is not JSON. */
export function jsonFacts(text: string): PathFacts | undefined {
	let doc: unknown;
	try {
		doc = JSON.parse(text);
	} catch {
		return undefined;
	}
	const pointers: Record<string, string> = {};
	for (const pointer of TOOLCHAIN_POINTERS) {
		const parts = pointerParts(pointer);
		let parent = doc as Record<string, unknown> | undefined;
		for (const p of parts.slice(0, -1)) {
			const next = parent?.[p];
			parent =
				next && typeof next === "object" && !Array.isArray(next)
					? (next as Record<string, unknown>)
					: undefined;
		}
		const last = parts.at(-1) as string;
		if (parent && Object.hasOwn(parent, last)) {
			pointers[pointer] = valueDigest(parent[last]);
			Reflect.deleteProperty(parent, last);
		}
	}
	return {
		json_pointers: pointers,
		json_rest_sha256: orderFreeJsonDigest(JSON.stringify(doc)),
	};
}

/**
 * The facts of a Mach-O file: the library and weakness of each import whose
 * name digest is in `only` (the imports only the host has), from `nm -m`, and
 * the deployment target from `otool -l`.
 */
export function importFacts(
	nmLines: string[],
	otool: string,
	only: Set<string>,
): PathFacts {
	const found: [string, NewImport][] = [];
	for (const line of nmLines) {
		const m = /\(undefined\) (weak )?external (\S+) \(from ([^)]+)\)/.exec(
			line,
		);
		const name = m?.[2];
		if (!m || !name || !only.has(nameDigest(name))) continue;
		found.push([nameDigest(name), { library: m[3] as string, weak: !!m[1] }]);
	}
	const minos = /cmd LC_BUILD_VERSION[\s\S]*?\n\s*minos (\S+)/.exec(otool)?.[1];
	if (!minos) throw new Error("no LC_BUILD_VERSION deployment target");
	return {
		new_imports: Object.fromEntries(found.sort(([a], [b]) => (a < b ? -1 : 1))),
		minos,
	};
}

/** The difference keys the cause covers, one per property-list key and one per content path. */
export function toolchainKeys(c: ToolchainCause): string[] {
	return [
		...Object.entries(c.plist).flatMap(([path, keys]) =>
			Object.keys(keys).map((k) => `plist:${path}#${k}`),
		),
		...Object.keys(c.catalog_header).map((p) => `content:${p}`),
		...Object.keys(c.json).map((p) => `content:${p}`),
	].sort();
}

/** The structure strings the cause names per Mach-O file: its imports only the host has. */
export function toolchainStructures(
	c: ToolchainCause,
): Record<string, Record<string, { only_host: string[] }>> {
	return Object.fromEntries(
		Object.entries(c.imports).map(([p, i]) => [
			p,
			{ imported: { only_host: i.only_host.map((x) => x.name) } },
		]),
	);
}

interface PlistEntry {
	path: string;
	plist_keys?: Record<string, string> | undefined;
}

export interface ToolchainInput {
	key: string;
	cause: ToolchainCause;
	host: PlistEntry[];
	reference: PlistEntry[];
	facts: ToolchainFacts | undefined;
	/** The reference bundle's recorded toolchain. */
	referenceToolchain: Toolchain;
	/** The candidate's toolchain pin. */
	hostToolchain: Toolchain;
}

const sameToolchain = (a: Toolchain, b: Toolchain) =>
	a.xcode_build === b.xcode_build && a.sdk_build === b.sdk_build;

function toolchainBinding(i: ToolchainInput): string[] {
	const out: string[] = [];
	if (!sameToolchain(i.cause.reference, i.referenceToolchain))
		out.push(
			`${i.key}: names the reference toolchain ${i.cause.reference.xcode_build}/${i.cause.reference.sdk_build}; the reference record holds ${i.referenceToolchain.xcode_build}/${i.referenceToolchain.sdk_build}`,
		);
	if (!sameToolchain(i.cause.host, i.hostToolchain))
		out.push(
			`${i.key}: names the host toolchain ${i.cause.host.xcode_build}/${i.cause.host.sdk_build}; the candidate pins ${i.hostToolchain.xcode_build}/${i.hostToolchain.sdk_build}`,
		);
	for (const [path, keys] of Object.entries(i.cause.plist))
		for (const [k, side] of [
			["DTXcodeBuild", "xcode_build"],
			["DTSDKBuild", "sdk_build"],
		] as const) {
			const v = keys[k];
			if (
				v &&
				(v.host !== i.cause.host[side] ||
					v.reference !== i.cause.reference[side])
			)
				out.push(`${i.key}: ${path}#${k} is not the named toolchains' value`);
		}
	return out;
}

function plistValueFindings(i: ToolchainInput): string[] {
	const out: string[] = [];
	const keysOf = (list: PlistEntry[], path: string) =>
		list.find((e) => e.path === path)?.plist_keys ?? {};
	for (const [path, keys] of Object.entries(i.cause.plist))
		for (const [k, v] of Object.entries(keys)) {
			if (keysOf(i.host, path)[k] !== valueDigest(v.host))
				out.push(`${i.key}: ${path}#${k} in the host is not ${v.host}`);
			if (keysOf(i.reference, path)[k] !== valueDigest(v.reference))
				out.push(
					`${i.key}: ${path}#${k} in the reference is not ${v.reference}`,
				);
		}
	return out;
}

function differingKeys(
	a: Record<string, string>,
	b: Record<string, string>,
): string[] {
	return [...new Set([...Object.keys(a), ...Object.keys(b)])]
		.filter((k) => a[k] !== b[k])
		.sort();
}

const sameList = (a: string[], b: string[]) =>
	a.length === b.length && a.every((x, n) => x === b[n]);

function catalogFindings(i: ToolchainInput, facts: ToolchainFacts): string[] {
	const out: string[] = [];
	for (const [path, listed] of Object.entries(i.cause.catalog_header)) {
		const h = facts.host[path];
		const r = facts.reference[path];
		if (!h?.catalog_body_sha256 || !r?.catalog_body_sha256) {
			out.push(`${i.key}: the snapshot holds no catalog facts for ${path}`);
			continue;
		}
		if (h.catalog_body_sha256 !== r.catalog_body_sha256)
			out.push(`${i.key}: ${path}: a rendition differs`);
		const differ = differingKeys(
			h.catalog_header_keys ?? {},
			r.catalog_header_keys ?? {},
		);
		if (!sameList(differ, [...listed].sort()))
			out.push(
				`${i.key}: ${path}: the header keys that differ are ${JSON.stringify(differ)}, not the listed ${JSON.stringify([...listed].sort())}`,
			);
	}
	return out;
}

type JsonListed = ToolchainCause["json"][string];

function jsonPathFindings(
	key: string,
	path: string,
	listed: JsonListed,
	h: PathFacts | undefined,
	r: PathFacts | undefined,
): string[] {
	if (!h?.json_rest_sha256 || !r?.json_rest_sha256)
		return [`${key}: the snapshot holds no JSON facts for ${path}`];
	const out: string[] = [];
	if (h.json_rest_sha256 !== r.json_rest_sha256)
		out.push(`${key}: ${path}: a field other than the toolchain's differs`);
	const hp = h.json_pointers ?? {};
	const rp = r.json_pointers ?? {};
	const differ = differingKeys(hp, rp);
	const names = Object.keys(listed).sort();
	if (!sameList(differ, names))
		out.push(
			`${key}: ${path}: the toolchain fields that differ are ${JSON.stringify(differ)}, not the listed ${JSON.stringify(names)}`,
		);
	const digest = (v: string | null) =>
		v === null ? undefined : valueDigest(v);
	for (const [pointer, v] of Object.entries(listed)) {
		if (hp[pointer] !== digest(v.host))
			out.push(`${key}: ${path}${pointer} in the host is not ${v.host}`);
		if (rp[pointer] !== digest(v.reference))
			out.push(
				`${key}: ${path}${pointer} in the reference is not ${v.reference}`,
			);
	}
	return out;
}

function jsonFindings(i: ToolchainInput, facts: ToolchainFacts): string[] {
	return Object.entries(i.cause.json).flatMap(([path, listed]) =>
		jsonPathFindings(
			i.key,
			path,
			listed,
			facts.host[path],
			facts.reference[path],
		),
	);
}

type ImportListed = ToolchainCause["imports"][string];

/** One listed import against the executable's own facts for it. */
function listedImportFindings(
	at: string,
	listed: NewImport,
	fact: NewImport | undefined,
): string[] {
	if (!listed.weak)
		return [
			`${at} is listed as strong; a strong new import is not a toolchain difference`,
		];
	if (!fact) return [`${at} is not a new import of the host`];
	const out: string[] = [];
	if (!fact.weak) out.push(`${at} is not a weak import`);
	if (fact.library !== listed.library)
		out.push(`${at} is imported from ${fact.library}, not ${listed.library}`);
	return out;
}

function importPathFindings(
	key: string,
	path: string,
	c: ImportListed,
	h: PathFacts | undefined,
	lsMinimum: string | undefined,
): string[] {
	if (!h?.new_imports || !h.minos)
		return [`${key}: the snapshot holds no import facts for ${path}`];
	const facts = h.new_imports;
	const out = c.only_host.flatMap((x) =>
		listedImportFindings(
			`${key}: ${path}: ${x.name}`,
			x,
			facts[nameDigest(x.name)],
		),
	);
	if (h.minos !== c.minos)
		out.push(
			`${key}: ${path}: the deployment target is ${h.minos}, not ${c.minos}`,
		);
	if (lsMinimum !== valueDigest(c.ls_minimum_system_version))
		out.push(
			`${key}: LSMinimumSystemVersion is not ${c.ls_minimum_system_version}`,
		);
	return out;
}

function importFindings(i: ToolchainInput, facts: ToolchainFacts): string[] {
	const lsMinimum = i.host.find((e) => e.path === "Contents/Info.plist")
		?.plist_keys?.LSMinimumSystemVersion;
	return Object.entries(i.cause.imports).flatMap(([path, c]) =>
		importPathFindings(i.key, path, c, facts.host[path], lsMinimum),
	);
}

/** Each way the recorded toolchain cause does not hold for the snapshot. */
export function toolchainFindings(i: ToolchainInput): string[] {
	const out = [...toolchainBinding(i), ...plistValueFindings(i)];
	if (!i.facts)
		return [...out, `${i.key}: the snapshot holds no toolchain facts`];
	return [
		...out,
		...catalogFindings(i, i.facts),
		...jsonFindings(i, i.facts),
		...importFindings(i, i.facts),
	];
}
