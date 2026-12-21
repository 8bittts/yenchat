// The builds that count as the candidate (`_docs/16-rebuild.md` → Clean-root
// builds and maps → Candidate root → Second build). The candidate archive is
// an input of the guest runs, and a rebuild of its commit does not give the
// same bytes, so a later build is the candidate only when the committed
// records prove it equal to the first build (`sameBuildFindings`).
//
// The receipts must name one commit, one set of host inputs and declared
// inputs, one toolchain and one path set, and each file that differs must be
// of a named kind and proven equal from its recorded digests. A signature
// record is judged by its content, which `49-candidate-parity.ts --build <n>`
// keeps with the facts of the executable that seals it (`sealOf`).
// `admittedBuilds` gives each build's digests together, so a reader can
// require that the digests of one record or archive belong to one build.
// A Mach-O file whose bytes without a signature differ is admitted only as a
// link variant (`lib/link-variant.ts`): both builds' records hold one link
// form for it, and its signature record is proven under the same rule.

import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import type { SnapEntry } from "../57-host-bundle";
import {
	type LinkRecord,
	PARITY_BUNDLE,
	type ParityBundle,
	type ParityReceipt,
	receiptFindings,
} from "./candidate-parity";
import { CANDIDATE_DIR } from "./candidate-root";
import { type BundleEntry, CANDIDATE_RECORD } from "./candidate-root-build";
import type { HostInputs } from "./host-inputs";
import { isThinArm64, linkForm } from "./link-variant";

const APP_EXECUTABLE = "Contents/MacOS/yen";
const SIGNATURE_RECORD = /^(.+)\/_CodeSignature\/CodeResources$/;
const DIGEST = /^[0-9a-f]{64}$/;

/** The builds after the first, by the number in their files' names. */
export const LATER_BUILDS = ["2"];

export interface BuildFiles {
	receipt: string;
	bundle: string;
	/** The signature records that differ from the first build's; the first build has none. */
	seals: string | null;
}

/** The record files of the build `--build <n>` names, or of the first build without it. */
export function buildFiles(build: string | undefined): BuildFiles {
	if (build === undefined)
		return {
			receipt: CANDIDATE_RECORD,
			bundle: PARITY_BUNDLE,
			seals: null,
		};
	if (!LATER_BUILDS.includes(build))
		throw new Error(
			`no build ${build}: --build takes ${LATER_BUILDS.join(", ")}`,
		);
	return {
		receipt: `${CANDIDATE_DIR}/root-${build}.json`,
		bundle: `${CANDIDATE_DIR}/parity-bundle-${build}.json`,
		seals: `${CANDIDATE_DIR}/seals-${build}.json`,
	};
}

/** The record of the archive `86 --pack` made of a build's bundle: its digests and file count. */
export function packFile(build: string | undefined): string {
	buildFiles(build);
	return build === undefined
		? `${CANDIDATE_DIR}/pack.json`
		: `${CANDIDATE_DIR}/pack-${build}.json`;
}

/** The receipt fields the equality rule reads (`86-candidate-root.ts`). */
export interface BuildReceipt extends ParityReceipt {
	declared_inputs_sha256: string;
	toolchain: Record<string, string>;
}

export interface CandidateBuild {
	receipt: BuildReceipt;
	bundle: ParityBundle;
}

/** What a later build's bundle shows about a signature record that differs from the first build's. */
export interface SealRecord {
	/** The record's lines: a property list of bundle paths and digests. */
	content: string[];
	/** The executable of the record's bundle, which holds the record's digest in its signature. */
	executable: string;
	/** How often the executable holds the digest of `content`. */
	slots: number;
	/** The digest of the first build's record, put in that place in memory. */
	placed_sha256: string;
	/** The digest the executable then has. */
	resealed_sha256: string;
	/** The executable's link form then (`linkForm`), when it is a thin arm64 file. */
	resealed_link_sha256?: string | undefined;
}

export interface LaterBuild extends CandidateBuild {
	build: string;
	/** By the signature record's bundle path. */
	seals: Record<string, SealRecord>;
}

/** One admitted build's digests, which only count together. */
export interface AdmittedBuild {
	tar_sha256: string;
	manifest_sha256: string;
	executable_sha256: string;
	commit: string;
	host_inputs: HostInputs;
	/** `YENCommit` of the bundle's Info.plist. */
	info_commit: string;
}

// ------------------------------------------------------------ equality rule

/** Two present, non-empty and equal values; a digest both sides lack proves nothing. */
function proven(a: unknown, b: unknown): boolean {
	if (a === undefined || a === null || b === undefined || b === null)
		return false;
	const text = canonicalJson(a);
	return text === canonicalJson(b) && text !== canonicalJson({});
}

const RECEIPT_FACTS: [string, (r: BuildReceipt) => unknown][] = [
	["commit", (r) => r.commit],
	["set of host inputs", (r) => r.host_inputs],
	["set of declared inputs", (r) => r.declared_inputs_sha256],
	["toolchain", (r) => r.toolchain],
];

/** What the rule compares: both builds' paths, and the files whose raw digests differ. */
interface Comparison {
	first: Map<string, BundleEntry>;
	again: Map<string, BundleEntry>;
	firstSnap: Map<string, SnapEntry>;
	againSnap: Map<string, SnapEntry>;
	seals: Record<string, SealRecord>;
	differing: string[];
	firstLinks: Record<string, LinkRecord>;
	againLinks: Record<string, LinkRecord>;
}

const byPath = <T extends { path: string }>(list: T[]): Map<string, T> =>
	new Map(list.map((e) => [e.path, e]));

function twice(list: BundleEntry[]): string[] {
	const seen = new Set<string>();
	return list.flatMap(({ path }) => {
		if (seen.has(path)) return [`${path}: listed twice in one manifest`];
		seen.add(path);
		return [];
	});
}

/** Why one path is not the same kind of path in both builds; a file's content is judged apart. */
function pathFinding(
	a: BundleEntry | undefined,
	b: BundleEntry | undefined,
): string | null {
	if (!b) return "only in the first build";
	if (!a) return "only in the later build";
	if (a.type !== b.type) return "another type";
	if (a.type === "link" && !proven(a.target, b.target))
		return "another link target";
	if (a.type === "file" && !(a.sha256 && b.sha256))
		return "a file with no digest";
	return null;
}

/** Both builds' link forms of one file without its signature are present and equal. */
const linkVariant = (path: string, c: Comparison): boolean =>
	proven(
		c.firstLinks[path]?.unsigned_sha256,
		c.againLinks[path]?.unsigned_sha256,
	);

function unsignedFinding(path: string, c: Comparison): string | null {
	if (linkVariant(path, c)) return null;
	const a = c.firstLinks[path]?.unsigned_sha256;
	const b = c.againLinks[path]?.unsigned_sha256;
	return a && b
		? "the files differ without their signatures, and their link forms differ"
		: "the files differ without their signatures";
}

function machoFinding(
	path: string,
	a: SnapEntry,
	b: SnapEntry,
	c: Comparison,
): string[] {
	const unsigned = proven(a.unsigned_sha256, b.unsigned_sha256)
		? null
		: unsignedFinding(path, c);
	if (unsigned) return [unsigned];
	// Equal bytes under another signature can still carry other entitlements.
	const explained = c.differing.some(
		(p) => c.seals[p]?.executable === path && sealHolds(p, c),
	);
	return explained
		? []
		: ["no signature record that differs explains its signature"];
}

/** What the first build records of one sealed executable, and the later build's link forms of it. */
export interface FirstSeal {
	/** The first build's signature record digest. */
	record: string | undefined;
	/** The first build's executable digest. */
	executable: string | undefined;
	firstLink: LinkRecord | undefined;
	againLink: LinkRecord | undefined;
}

/**
 * Whether the later executable, holding its own record's digest once, is the
 * first executable with the first record's digest placed there: byte for
 * byte, or as a link variant, whose link forms without signatures are equal
 * and whose resealed link form is the first build's signed link form.
 */
export function resealedIsFirst(s: SealRecord, f: FirstSeal): boolean {
	const variant =
		proven(f.firstLink?.unsigned_sha256, f.againLink?.unsigned_sha256) &&
		proven(s.resealed_link_sha256, f.firstLink?.signed_sha256);
	return (
		s.slots === 1 &&
		proven(s.placed_sha256, f.record) &&
		(proven(s.resealed_sha256, f.executable) || variant)
	);
}

/** Whether the first build's executable is the later one with the first build's record sealed (`resealedIsFirst`), in the record's own bundle. */
function sealHolds(path: string, c: Comparison): boolean {
	const folder = SIGNATURE_RECORD.exec(path)?.[1];
	const s = c.seals[path];
	if (!folder || !s?.executable.startsWith(`${folder}/MacOS/`)) return false;
	return resealedIsFirst(s, {
		record: c.first.get(path)?.sha256,
		executable: c.first.get(s.executable)?.sha256,
		firstLink: c.firstLinks[s.executable],
		againLink: c.againLinks[s.executable],
	});
}

/** What a signature record says of one sealed path: a file's SHA-256, a link's target, or neither for nested code. */
export interface Sealed {
	sha256?: string | undefined;
	target?: string | undefined;
}

const XML_ENTITIES = new Map([
	["amp", "&"],
	["lt", "<"],
	["gt", ">"],
	["quot", '"'],
	["apos", "'"],
]);
const XML_REFERENCE = /&(?:#x([0-9A-Fa-f]+)|#([0-9]+)|([A-Za-z]+));/g;

/** A code point that XML 1.0 allows in a document. */
const xmlChar = (c: number): boolean =>
	c === 0x9 ||
	c === 0xa ||
	c === 0xd ||
	(c >= 0x20 && c <= 0xd7ff) ||
	(c >= 0xe000 && c <= 0xfffd) ||
	(c >= 0x10000 && c <= 0x10ffff);

/** XML text with its five named entities and numeric references decoded, or null for any other `&`. */
function xmlText(raw: string): string | null {
	if (raw.replace(XML_REFERENCE, "").includes("&")) return null;
	let known = true;
	const text = raw.replace(
		XML_REFERENCE,
		(_m, hex?: string, dec?: string, name?: string) => {
			if (name !== undefined) {
				const named = XML_ENTITIES.get(name);
				if (named === undefined) known = false;
				return named ?? "";
			}
			const code = Number.parseInt(hex ?? dec ?? "", hex ? 16 : 10);
			if (!xmlChar(code)) {
				known = false;
				return "";
			}
			return String.fromCodePoint(code);
		},
	);
	return known ? text : null;
}

/**
 * The `files2` list of a signature record by bundle path, or null when a part
 * of it cannot be read. Names and link targets are read as XML text, so a
 * sealed file is named by its real name.
 */
export function sealedFiles(content: string[]): Map<string, Sealed> | null {
	const text = content.join("\n");
	const list =
		/\n\t<key>files2<\/key>\n\t<dict>\n([\s\S]*?\n)\t<\/dict>\n/.exec(
			text,
		)?.[1];
	if (!list) return null;
	const out = new Map<string, Sealed>();
	const entry =
		/\t\t<key>([^<]+)<\/key>\n\t\t<dict>\n([\s\S]*?)\t\t<\/dict>\n/y;
	while (entry.lastIndex < list.length) {
		const m = entry.exec(list);
		if (!m) return null;
		const [, key = "", body = ""] = m;
		const hash = /<key>hash2<\/key>\s*<data>\s*([^<\s]+)\s*<\/data>/.exec(body);
		const link = /<key>symlink<\/key>\s*<string>([^<]+)<\/string>/.exec(body);
		const path = xmlText(key);
		const target = link?.[1] === undefined ? undefined : xmlText(link[1]);
		if (path === null || target === null) return null;
		out.set(path, {
			sha256: hash?.[1]
				? Buffer.from(hash[1], "base64").toString("hex")
				: undefined,
			target,
		});
	}
	return out;
}

/** Why the recorded content is not the record that seals the later build's files. */
function contentFindings(
	path: string,
	folder: string,
	seal: SealRecord,
	c: Comparison,
): string[] {
	if (sha256(seal.content.join("\n")) !== c.again.get(path)?.sha256)
		return ["the recorded content is not the receipt's file"];
	const sealed = sealedFiles(seal.content);
	if (!sealed) return ["the content lists no sealed file"];
	const out: string[] = [];
	for (const [rel, s] of sealed) {
		const e = c.again.get(`${folder}/${rel}`);
		if (!e || (s.sha256 && s.sha256 !== e.sha256) || s.target !== e.target)
			out.push(`it seals another ${rel} than the receipt names`);
	}
	const own = c.differing.filter(
		(p) => p.startsWith(`${folder}/`) && p !== path && p !== seal.executable,
	);
	for (const p of own)
		if (!sealed.get(p.slice(folder.length + 1))?.sha256)
			out.push(`it does not seal ${p}, which differs`);
	if (own.length === 0) out.push("no file it seals differs");
	return out;
}

/**
 * A signature record: the later build's content lists the later build's files
 * by digest, every other differing file of its bundle among them, and the
 * first build's executable seals the first build's record. The first build's
 * record is known by its digest only.
 */
function signatureFindings(path: string, c: Comparison): string[] {
	const folder = SIGNATURE_RECORD.exec(path)?.[1];
	const seal = c.seals[path];
	if (!folder || !seal) return ["its content was not recorded"];
	const out = contentFindings(path, folder, seal, c);
	if (!sealHolds(path, c))
		out.push(
			"the first build's executable is not the later one with the first build's record sealed",
		);
	return out;
}

/** Why a file whose raw bytes differ is not proven equal, by its kind. */
function differenceFindings(path: string, c: Comparison): string[] {
	const a = c.firstSnap.get(path);
	const b = c.againSnap.get(path);
	if (!a || !b || a.type !== b.type)
		return ["the bundle records do not hold it as one type"];
	if (a.type === "macho") return machoFinding(path, a, b, c);
	if (a.type === "signature") return signatureFindings(path, c);
	if (a.catalog_sha256 ?? b.catalog_sha256)
		return proven(a.catalog_sha256, b.catalog_sha256)
			? []
			: ["the catalogs differ"];
	if (a.order_free_sha256 ?? b.order_free_sha256)
		return proven(a.order_free_sha256, b.order_free_sha256)
			? []
			: ["the files differ once keys and lists are sorted"];
	return ["a difference of no admitted kind"];
}

/** Why a later build is not the candidate, or an empty list. */
export function sameBuildFindings(
	first: CandidateBuild,
	again: LaterBuild,
): string[] {
	const out = RECEIPT_FACTS.filter(
		([, of]) => !proven(of(first.receipt), of(again.receipt)),
	).map(([name]) => `the receipts do not name one ${name}`);
	const lists = [first.receipt.bundle_manifest, again.receipt.bundle_manifest];
	out.push(...lists.flatMap(twice));
	const c: Comparison = {
		first: byPath(first.receipt.bundle_manifest),
		again: byPath(again.receipt.bundle_manifest),
		firstSnap: byPath(first.bundle.entries),
		againSnap: byPath(again.bundle.entries),
		seals: again.seals,
		differing: [],
		firstLinks: first.bundle.links ?? {},
		againLinks: again.bundle.links ?? {},
	};
	let files = 0;
	for (const path of [...new Set([...c.first.keys(), ...c.again.keys()])]) {
		const a = c.first.get(path);
		const b = c.again.get(path);
		const finding = pathFinding(a, b);
		if (finding) out.push(`${path}: ${finding}`);
		else if (a?.type === "file") {
			files++;
			if (a.sha256 !== b?.sha256) c.differing.push(path);
		}
	}
	if (files === 0) out.push("no file was compared");
	for (const path of c.differing.sort())
		out.push(...differenceFindings(path, c).map((f) => `${path}: ${f}`));
	return out;
}

// ------------------------------------------------------------ seal facts

/**
 * The facts of one signature record of an unpacked bundle: its content, and
 * its bundle's executable with `placed`, the first build's record digest, in
 * the place of its own. The files are only read.
 */
export function sealOf(app: string, path: string, placed: string): SealRecord {
	const folder = SIGNATURE_RECORD.exec(path)?.[1];
	if (!folder) throw new Error(`${path}: no signature record`);
	if (!DIGEST.test(placed)) throw new Error(`${path}: no digest to place`);
	const name = spawnSync(
		"/usr/bin/plutil",
		[
			"-extract",
			"CFBundleExecutable",
			"raw",
			"-o",
			"-",
			join(app, folder, "Info.plist"),
		],
		{ encoding: "utf8" },
	);
	if (name.status !== 0)
		throw new Error(`${folder}: Info.plist names no executable`);
	const executable = `${folder}/MacOS/${name.stdout.trim()}`;
	const record = readFileSync(join(app, path));
	const bytes = readFileSync(join(app, executable));
	const own = Buffer.from(sha256(record), "hex");
	let slots = 0;
	for (let at = bytes.indexOf(own); at >= 0; at = bytes.indexOf(own, at + 1)) {
		Buffer.from(placed, "hex").copy(bytes, at);
		slots++;
	}
	return {
		content: record.toString("utf8").split("\n"),
		executable,
		placed_sha256: placed,
		resealed_sha256: sha256(bytes),
		resealed_link_sha256: isThinArm64(bytes)
			? linkForm(bytes).sha256
			: undefined,
		slots,
	};
}

function unsignedCopy(full: string, scratch: string): Buffer {
	const dir = mkdtempSync(join(scratch, "link-"));
	try {
		const copy = join(dir, "file");
		copyFileSync(full, copy);
		const r = spawnSync("codesign", ["--remove-signature", copy], {
			encoding: "utf8",
		});
		if (r.status !== 0)
			throw new Error(`codesign --remove-signature failed: ${r.stderr}`);
		return readFileSync(copy);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/**
 * The link forms of each thin arm64 Mach-O file of an unpacked bundle, signed
 * and without its signature (a scratch copy). Other files have none, and a
 * file the rule cannot read throws. The bundle is only read.
 */
export function linksOf(
	app: string,
	entries: { path: string; type: string }[],
	scratch: string,
): Record<string, LinkRecord> {
	const out: Record<string, LinkRecord> = {};
	for (const e of entries) {
		if (e.type !== "macho") continue;
		const full = join(app, e.path);
		const signed = readFileSync(full);
		if (!isThinArm64(signed)) continue;
		const own = linkForm(signed);
		out[e.path] = {
			unsigned_sha256: linkForm(unsignedCopy(full, scratch)).sha256,
			signed_sha256: own.sha256,
			stubs: own.stubs,
		};
	}
	return out;
}

/** The seal facts of every signature record of `app` that differs from the first build's. */
export function sealsOf(
	app: string,
	first: BundleEntry[],
	again: BundleEntry[],
): Record<string, SealRecord> {
	const before = byPath(first);
	return Object.fromEntries(
		again
			.filter(
				(e) =>
					SIGNATURE_RECORD.test(e.path) &&
					e.sha256 !== before.get(e.path)?.sha256,
			)
			.map((e) => [
				e.path,
				sealOf(app, e.path, before.get(e.path)?.sha256 ?? ""),
			]),
	);
}

// ------------------------------------------------------------ committed builds

function readJson<T>(root: string, path: string): T {
	const full = join(root, path);
	if (!existsSync(full)) throw new Error(`${path} is missing`);
	return JSON.parse(readFileSync(full, "utf8")) as T;
}

export function readFirstBuild(root: string): CandidateBuild {
	return {
		receipt: readJson(root, CANDIDATE_RECORD),
		bundle: readJson(root, PARITY_BUNDLE),
	};
}

/** The later builds the tree holds. A build with none of its files is absent; one that lacks some is an error. */
export function readLaterBuilds(root: string): LaterBuild[] {
	return LATER_BUILDS.flatMap((build) => {
		const { receipt, bundle, seals } = buildFiles(build);
		const paths = [receipt, bundle, String(seals)];
		if (!paths.some((p) => existsSync(join(root, p)))) return [];
		return [
			{
				build,
				receipt: readJson<BuildReceipt>(root, receipt),
				bundle: readJson<ParityBundle>(root, bundle),
				seals: readJson<Record<string, SealRecord>>(root, String(seals)),
			},
		];
	});
}

/** A build's digests, from its receipt and bundle record. */
export function identityOf({ receipt, bundle }: CandidateBuild): AdmittedBuild {
	const executable = receipt.bundle_manifest.find(
		(e) => e.path === APP_EXECUTABLE,
	)?.sha256;
	if (!executable) throw new Error("a pinned executable digest is missing");
	return {
		tar_sha256: bundle.tar_sha256,
		manifest_sha256: receipt.bundle.manifest_sha256,
		executable_sha256: executable,
		commit: receipt.commit,
		host_inputs: receipt.host_inputs,
		info_commit: bundle.facts.info_commit,
	};
}

/**
 * The first build and each later build proven equal to it. Throws when a
 * build's receipt and bundle record disagree or a later build is not the
 * candidate, so no reader of the builds goes on with the others.
 */
export function admittedBuilds(root: string): AdmittedBuild[] {
	const first = readFirstBuild(root);
	const refuse = (build: string, findings: string[]) => {
		if (findings.length > 0)
			throw new Error(
				`build ${build} is not the candidate: ${findings.join("; ")}`,
			);
	};
	refuse("1", receiptFindings(first.bundle, first.receipt));
	const later = readLaterBuilds(root);
	for (const b of later)
		refuse(b.build, [
			...receiptFindings(b.bundle, b.receipt),
			...sameBuildFindings(first, b),
		]);
	return [first, ...later].map(identityOf);
}
