// Candidate parity, bundle side (`_docs/16-rebuild.md` → Clean-root builds and
// maps → Candidate root → Candidate parity): the candidate clean root's bundle
// against the checkout-built host bundle of `rebuild/tracked/bundle-snapshot.json`,
// path by path, under the rules of `57-host-bundle.ts`.
//
// `factsOf` reads the unpacked candidate bundle with `codesign -d`, `nm`,
// `assetutil` and `plutil` only; nothing in the bundle is executed. Every path
// whose raw bytes are not compared equal is a difference, and each difference
// needs exactly one cause of `PARITY_CAUSES` whose fact holds.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import {
	compareBundles,
	type Outcome,
	type Rule,
	type SnapEntry,
	type Snapshot,
} from "../57-host-bundle";
import { CANDIDATE_DIR } from "./candidate-root";
import type { BundleEntry } from "./candidate-root-build";
import type { HostInputs } from "./host-inputs";

export const PARITY_BUNDLE = `${CANDIDATE_DIR}/parity-bundle.json`;
export const PARITY_RECORD = `${CANDIDATE_DIR}/parity.json`;
export const PARITY_ROWS = "rebuild/rows/candidate-parity.jsonl";
export const SNAPSHOT_FILE = "rebuild/tracked/bundle-snapshot.json";

/** What the candidate bundle shows about the files whose raw bytes the comparison cannot call equal. */
export interface CandidateFacts {
	/** `codesign -d`'s `Signature=` per Mach-O path and for the bundle (`.`). */
	signatures: Record<string, string>;
	/** Per thin Mach-O executable: its debug map's object entries, how many lie under one common root folder, and how often that folder's path occurs in the file. */
	debug_maps: Record<
		string,
		{ entries: number; under_root: number; root_mentions: number }
	>;
	/** Per asset catalog: `assetutil --info` entries, how many carry a Timestamp, and how many are icon-export renditions. */
	catalogs: Record<
		string,
		{ entries: number; timestamps: number; export_renditions: number }
	>;
	/** The bundle's `YENCommit`. */
	info_commit: string;
}

/** One thin arm64 Mach-O file's link forms (`lib/link-variant.ts` → `linkForm`). */
export interface LinkRecord {
	/** Of the copy without its signature. */
	unsigned_sha256?: string | undefined;
	/** Of the signed file, with the code hashes of the set-aside pages. */
	signed_sha256?: string | undefined;
	/** The stubs whose GOT load is set aside. */
	stubs?: number | undefined;
}

/** The committed candidate side: the tar, its manifest, the receipt's commit and inputs, every path as 57 records it, and the facts. */
export interface ParityBundle {
	tar_sha256: string;
	manifest_sha256: string;
	commit: string;
	host_inputs: HostInputs;
	entries: SnapEntry[];
	facts: CandidateFacts;
	/** Each thin arm64 Mach-O file's link forms, by path; a record made before the rule has none. */
	links?: Record<string, LinkRecord> | undefined;
}

/** The receipt fields parity reads (`rebuild/build/candidate/root.json`). */
export interface ParityReceipt {
	commit: string;
	host_inputs: HostInputs;
	bundle: { manifest_sha256: string; files: number };
	bundle_manifest: BundleEntry[];
	/** The toolchain the root was built with; a cause may hold only for one. */
	toolchain?: Record<string, string> | undefined;
}

/** One path whose raw bytes are not compared equal, with the rule or key that settles or names it. */
export interface Difference {
	path: string;
	kind: SnapEntry["type"];
	/** `rule:<rule>` for a path a 57 rule settles, or 57's difference key. */
	key: string;
}

export interface ParityContext {
	bundle: ParityBundle;
	snapshot: Pick<Snapshot, "host" | "built_at">;
	receipt: Pick<ParityReceipt, "commit" | "toolchain">;
}

export interface ParityCause {
	id: string;
	/** The difference keys it may explain: `rule:<rule>` or a 57 difference key. */
	matches: (d: Difference) => boolean;
	/** When present, the cause is declared only where it holds: elsewhere it explains no difference and is not required to explain one. */
	applies?: (ctx: ParityContext) => boolean;
	explanation: string;
	/** Why the cause's fact does not hold for this difference, or null when it does. */
	refuted: (d: Difference, ctx: ParityContext) => string | null;
}

const keyDigest = (value: unknown): string =>
	`sha256:${sha256(canonicalJson(value))}`;

const ruleKey = (rule: Rule): string => `rule:${rule}`;

function candidateEntry(ctx: ParityContext, path: string): SnapEntry | null {
	return ctx.bundle.entries.find((e) => e.path === path) ?? null;
}

function hostEntry(ctx: ParityContext, path: string): SnapEntry | null {
	return ctx.snapshot.host.find((e) => e.path === path) ?? null;
}

function signatureRefuted(d: Difference, ctx: ParityContext): string | null {
	const s = ctx.bundle.facts.signatures[d.path];
	if (s !== "adhoc") return `the candidate's signature is ${s ?? "unread"}`;
	const c = candidateEntry(ctx, d.path);
	const h = hostEntry(ctx, d.path);
	return c?.unsigned_masked_sha256 &&
		c.unsigned_masked_sha256 === h?.unsigned_masked_sha256
		? null
		: "the digests without signatures differ";
}

function debugMapRefuted(d: Difference, ctx: ParityContext): string | null {
	const m = ctx.bundle.facts.debug_maps[d.path];
	if (!m || m.entries === 0) return "the debug map was not read";
	if (m.under_root !== m.entries || m.root_mentions === 0)
		return "the debug map does not name one root folder";
	const c = candidateEntry(ctx, d.path);
	const h = hostEntry(ctx, d.path);
	return c?.structure_sha256 && c.structure_sha256 === h?.structure_sha256
		? null
		: "the structures differ";
}

function catalogRefuted(d: Difference, ctx: ParityContext): string | null {
	const f = ctx.bundle.facts.catalogs[d.path];
	if (!f || f.timestamps === 0) return "the catalog carries no Timestamp";
	const c = candidateEntry(ctx, d.path);
	const h = hostEntry(ctx, d.path);
	if (!c?.catalog_sha256 || c.catalog_sha256 !== h?.catalog_sha256)
		return "the catalogs differ without their Timestamp and export renditions";
	return c.sha256 !== h.sha256 ? null : "the raw bytes are equal";
}

function intentsRefuted(d: Difference, ctx: ParityContext): string | null {
	const c = candidateEntry(ctx, d.path);
	const h = hostEntry(ctx, d.path);
	if (!c?.order_free_sha256 || c.order_free_sha256 !== h?.order_free_sha256)
		return "the files differ once keys and lists are sorted";
	return c.sha256 !== h.sha256 ? null : "the raw bytes are equal";
}

/**
 * The Xcode build on which two builds of one commit list the App Intents
 * action data in different orders (the pair in `tests/fixtures/candidate-pair`).
 * On 27C47 five builds give one order, so there an order difference is a finding.
 */
const INTENTS_ORDER_XCODE = "27B52";

function commitRefuted(d: Difference, ctx: ParityContext): string | null {
	const commit = ctx.bundle.facts.info_commit;
	if (!ctx.receipt.commit.startsWith(commit) || commit.length < 7)
		return "the candidate's YENCommit is not the commit the root fetched";
	const c = candidateEntry(ctx, d.path)?.plist_keys?.YENCommit;
	const h = hostEntry(ctx, d.path)?.plist_keys?.YENCommit;
	if (c !== keyDigest(commit))
		return "the candidate's key is not its YENCommit";
	if (h !== keyDigest(ctx.snapshot.built_at.host))
		return "the snapshot's key is not the commit it was built at";
	return commit === ctx.snapshot.built_at.host
		? "both bundles name one commit"
		: null;
}

/** The declared causes; each names the fact it is shown by. */
export const PARITY_CAUSES: ParityCause[] = [
	{
		id: "signature-record",
		matches: (d) => d.key === ruleKey("signature"),
		explanation:
			"A _CodeSignature/CodeResources is written by each signing and lists the digests of the files it seals; both bundles hold it, and the snapshot keeps no digest of it, so only its presence is compared (57's signature rule).",
		refuted: (d, ctx) =>
			hostEntry(ctx, d.path)?.type === "signature" &&
			candidateEntry(ctx, d.path)?.type === "signature"
				? null
				: "a bundle lacks the signature record",
	},
	{
		id: "ad-hoc-signature",
		matches: (d) => d.key === ruleKey("macho-signature"),
		explanation:
			"The candidate signs each Mach-O file ad hoc, and the snapshot keeps a Mach-O file only without its signature; the copies without signatures, with __LINKEDIT's vmsize zeroed, are byte-equal (57's macho-signature rule).",
		refuted: signatureRefuted,
	},
	{
		id: "debug-map-root",
		matches: (d) => d.key === ruleKey("macho-structure"),
		explanation:
			"The executable's debug map names the object files of the folder it was linked in, so each root's link holds its own root path, and a second link also renews the UUID and the stub order; section names, literal strings, symbols and linked libraries are equal (57's macho-structure rule).",
		refuted: debugMapRefuted,
	},
	{
		id: "catalog-build-time",
		matches: (d) => d.key === ruleKey("asset-catalog-time"),
		explanation:
			"actool writes the build time into the catalog header, and each Icon Composer export renames and re-encodes the app-icon renditions; `assetutil --info` without the Timestamp and those renditions' names and digests is equal (57's asset-catalog-time rule).",
		refuted: catalogRefuted,
	},
	{
		id: "intents-order",
		matches: (d) => d.key === ruleKey("app-intents-order"),
		applies: (ctx) =>
			ctx.receipt.toolchain?.xcode_build === INTENTS_ORDER_XCODE,
		explanation:
			"On Xcode 27B52 the App Intents action data lists parameters and key-value pairs in build order; with keys and list elements sorted the two files are equal (57's app-intents-order rule). On 27C47 builds of one commit give one order, so the cause holds only for a build whose receipt records 27B52.",
		refuted: intentsRefuted,
	},
	{
		id: "build-commit",
		matches: (d) => d.key === "plist:Contents/Info.plist#YENCommit",
		explanation:
			"The bundle driver writes the commit of the checkout it builds into YENCommit: the candidate names the commit its root fetched and the snapshot's host the commit it was built at; every other key of the six property lists is equal.",
		refuted: commitRefuted,
	},
];

/** Every path whose raw bytes are not compared equal, from 57's comparison of the candidate (as host) with the snapshot's host. */
export function parityDifferences(
	candidate: SnapEntry[],
	host: SnapEntry[],
): { outcomes: Outcome[]; differences: Difference[] } {
	const outcomes = compareBundles(candidate, host);
	const kinds = new Map(
		[...host, ...candidate].map((e) => [e.path, e.type] as const),
	);
	const differences = outcomes.flatMap((o): Difference[] => {
		const kind = kinds.get(o.path) ?? "file";
		if (o.result === "rule" && o.rule)
			return [{ path: o.path, kind, key: ruleKey(o.rule) }];
		return o.keys.map((key) => ({ path: o.path, kind, key }));
	});
	return { outcomes, differences };
}

/** Each difference with its one cause, and why a difference has none, two, or a cause whose fact fails, or a cause explains none. */
export function causeFindings(
	differences: Difference[],
	ctx: ParityContext,
	causes: ParityCause[] = PARITY_CAUSES,
): { assigned: (Difference & { cause: string })[]; findings: string[] } {
	const findings: string[] = [];
	const assigned: (Difference & { cause: string })[] = [];
	const used = new Set<string>();
	const declared = causes.filter((c) => c.applies?.(ctx) ?? true);
	for (const d of differences) {
		const matching = declared.filter((c) => c.matches(d));
		if (matching.length !== 1) {
			findings.push(
				`${d.key} ${d.path}: ${matching.length === 0 ? "a difference with no cause" : "two causes"}`,
			);
			continue;
		}
		const cause = matching[0] as ParityCause;
		used.add(cause.id);
		const why = cause.refuted(d, ctx);
		if (why)
			findings.push(`${d.path}: cause ${cause.id} does not hold: ${why}`);
		else assigned.push({ ...d, cause: cause.id });
	}
	for (const c of declared)
		if (!used.has(c.id)) findings.push(`${c.id}: explains no difference`);
	return { assigned, findings };
}

/**
 * Why the candidate side is not the bundle the receipt names: another
 * manifest, another commit or host inputs than the receipt's, or a path set,
 * type or raw digest that differs from the receipt's manifest.
 */
export function receiptFindings(
	bundle: ParityBundle,
	receipt: ParityReceipt,
): string[] {
	const out: string[] = [];
	if (bundle.manifest_sha256 !== receipt.bundle.manifest_sha256)
		out.push("the parity record is of another manifest than root.json names");
	if (
		sha256(canonicalJson(receipt.bundle_manifest)) !==
		receipt.bundle.manifest_sha256
	)
		out.push("root.json's manifest is not the digest it names");
	if (bundle.commit !== receipt.commit)
		out.push("the parity record names another commit than root.json");
	if (
		bundle.host_inputs.sha256 !== receipt.host_inputs.sha256 ||
		bundle.host_inputs.files !== receipt.host_inputs.files
	)
		out.push("the parity record names other host inputs than root.json");
	if (!/^[0-9a-f]{64}$/.test(bundle.tar_sha256))
		out.push("the parity record names no tar digest");
	out.push(...manifestFindings(bundle.entries, receipt.bundle_manifest));
	return out;
}

/** Why the candidate is not signed ad hoc throughout: the bundle or a Mach-O file whose recorded signature is another kind or unread. */
export function signatureFindings(bundle: ParityBundle): string[] {
	const paths = [
		".",
		...bundle.entries.filter((e) => e.type === "macho").map((e) => e.path),
	];
	return paths
		.filter((p) => bundle.facts.signatures[p] !== "adhoc")
		.map(
			(p) =>
				`${p === "." ? "the bundle" : p}: the candidate's signature is ${bundle.facts.signatures[p] ?? "unread"}, not ad hoc`,
		);
}

function manifestFindings(
	entries: SnapEntry[],
	manifest: BundleEntry[],
): string[] {
	const byPath = new Map(manifest.map((m) => [m.path, m]));
	const out: string[] = [];
	if (entries.length !== manifest.length)
		out.push(
			`the parity record holds ${entries.length} paths, root.json ${manifest.length}`,
		);
	for (const e of entries) {
		const m = byPath.get(e.path);
		if (!m) out.push(`${e.path}: not in root.json's manifest`);
		else if (e.type === "link" ? m.target !== e.target : false)
			out.push(`${e.path}: another link target than root.json's`);
		else if (e.sha256 !== undefined && e.sha256 !== m.sha256)
			out.push(`${e.path}: another digest than root.json's`);
	}
	return out;
}

/** Counts per path kind and result: `equal` (raw bytes or every plist key), a rule, or `difference`. */
export function kindCounts(
	outcomes: Outcome[],
	candidate: SnapEntry[],
): Record<string, Record<string, number>> {
	const kinds = new Map(candidate.map((e) => [e.path, e.type] as const));
	const out: Record<string, Record<string, number>> = {};
	for (const o of outcomes) {
		const kind = kinds.get(o.path) ?? "only-host";
		const result = o.result === "rule" ? (o.rule as string) : o.result;
		const bucket = out[kind] ?? {};
		bucket[result] = (bucket[result] ?? 0) + 1;
		out[kind] = bucket;
	}
	return out;
}

// ------------------------------------------------------------- bundle facts

function tool(
	cmd: string,
	args: string[],
): { status: number; out: string; err: string } {
	const r = spawnSync(cmd, args, {
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
	});
	return { status: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

function signatureOf(full: string): string {
	const r = tool("codesign", ["-dv", full]);
	return /^Signature=(\S+)$/m.exec(r.err)?.[1] ?? "none";
}

/** The longest folder prefix the paths share. */
export function commonFolder(paths: string[]): string {
	if (paths.length === 0) return "";
	let prefix = paths[0] as string;
	for (const p of paths)
		while (!p.startsWith(prefix)) prefix = prefix.slice(0, -1);
	return prefix.slice(0, prefix.lastIndexOf("/"));
}

/**
 * A debug map's object entries (`nm -ap`, `OSO`), and the root folder they
 * share: the folder above the root's 54 work folder `host/`. Only counts leave.
 */
export function debugMapOf(
	nmText: string,
	bytes: Buffer,
): { entries: number; under_root: number; root_mentions: number } {
	const objects = [...nmText.matchAll(/ OSO (\/\S+)$/gm)].map(
		(m) => m[1] as string,
	);
	const folder = commonFolder(objects);
	const at = folder.indexOf("/host/");
	const root = at > 0 ? folder.slice(0, at) : "";
	let mentions = 0;
	if (root)
		for (let i = bytes.indexOf(root); i >= 0; i = bytes.indexOf(root, i + 1))
			mentions++;
	return {
		entries: objects.length,
		under_root: root
			? objects.filter((o) => o.startsWith(`${root}/`)).length
			: 0,
		root_mentions: mentions,
	};
}

const EXPORT_RENDITION =
	/_[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}-\d+-[0-9A-F]{16}\.png$/;

export function catalogOf(info: Record<string, unknown>[]): {
	entries: number;
	timestamps: number;
	export_renditions: number;
} {
	return {
		entries: info.length,
		timestamps: info.filter((e) => "Timestamp" in e).length,
		export_renditions: info.filter((e) =>
			EXPORT_RENDITION.test(String(e.RenditionName ?? "")),
		).length,
	};
}

/** Read the facts of the unpacked candidate bundle for the paths whose raw bytes are not compared equal. */
export function factsOf(
	app: string,
	differences: Difference[],
): CandidateFacts {
	const facts: CandidateFacts = {
		signatures: { ".": signatureOf(app) },
		debug_maps: {},
		catalogs: {},
		info_commit: "",
	};
	for (const d of differences) {
		const full = join(app, d.path);
		if (d.kind === "macho") facts.signatures[d.path] = signatureOf(full);
		if (d.key === ruleKey("macho-structure")) {
			const nm = tool("nm", ["-ap", full]);
			if (nm.status !== 0) throw new Error(`nm -ap ${d.path} failed`);
			facts.debug_maps[d.path] = debugMapOf(nm.out, readFileSync(full));
		}
		if (d.key === ruleKey("asset-catalog-time")) {
			const info = tool("assetutil", ["--info", full]);
			if (info.status !== 0) throw new Error(`assetutil ${d.path} failed`);
			facts.catalogs[d.path] = catalogOf(
				JSON.parse(info.out) as Record<string, unknown>[],
			);
		}
	}
	const commit = tool("plutil", [
		"-extract",
		"YENCommit",
		"raw",
		"-o",
		"-",
		join(app, "Contents/Info.plist"),
	]);
	facts.info_commit = commit.status === 0 ? commit.out.trim() : "";
	return facts;
}
