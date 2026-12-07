// Write the admission ledger of the tracked host (`_docs/16-rebuild.md` →
// Tracked host) and compare the host's full build with the reference build.
//
// Usage: bun scripts/rebuild/56-tracked-ledger.ts [--check] [--snapshot]
//
// --snapshot reads the reference build in the generated tree (its compiled
// Swift lists and bundle facts) into rebuild/tracked/reference-build.json.
// Without it, and with --check, the script reads committed data only, so the
// check runs offline: the THA rows, the ledger record and the comparison of
// rebuild/tracked/host-build.json with the reference snapshot. A difference
// fails unless project-model.json lists it with its cause.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { type Loaded, loadPlan } from "./53-tracked-host";
import {
	type FullBuild,
	HOST_BUILD_FILE,
	RECEIPTS_FILE,
	type Receipt,
} from "./54-tracked-build";
import { writeChecked } from "./lib/checked-write";
import { requireGeneratedPath } from "./lib/generated-tree";
import { REPO_ROOT } from "./lib/host";
import { REF_TREE } from "./lib/tracked-host";
import {
	BUNDLES,
	type BundleFacts,
	bundleFacts,
	swiftList,
	treePath,
} from "./lib/tracked-products";

export const ROWS_FILE = "rebuild/rows/tracked-host.jsonl";
export const LEDGER_FILE = "rebuild/tracked/ledger.json";
export const REFERENCE_FILE = "rebuild/tracked/reference-build.json";
const OWNER = "_docs/16-rebuild.md";
/** The reference pipeline builds the app and plug-in in ReleaseLocal only. */
const REFERENCE_CONFIG = "ReleaseLocal";
const REFERENCE_TARGETS = ["YEN", "DockTilePlugin"];

export interface Reference {
	configuration: string;
	compiled: Record<string, string[]>;
	bundles: Record<string, BundleFacts>;
}

/** A difference the host build may keep, with its cause (project-model.json `comparison_exceptions`). */
export interface Exception {
	key: string;
	cause: string;
}

/** A difference with no exception or no cause, and an exception that matches no difference. */
export function exceptionFindings(
	keys: string[],
	exceptions: Exception[],
): string[] {
	const causes = new Map(exceptions.map((e) => [e.key, e.cause]));
	const out: string[] = [];
	for (const k of keys)
		if (!causes.get(k)) out.push(`unexplained difference ${k}`);
	for (const e of exceptions)
		if (!keys.includes(e.key)) out.push(`stale exception ${e.key}`);
	return out;
}

/** Snapshot the reference build of the generated tree. */
export function referenceSnapshot(root: string): Reference {
	const tree = join(root, REF_TREE);
	if (
		!requireGeneratedPath(
			tree,
			"56-tracked-ledger",
			"rebuild the generated tree with /update-yen",
		)
	)
		throw new Error("--snapshot needs the generated tree");
	const build = join(tree, "macos/build");
	const compiled: Record<string, string[]> = {};
	for (const t of REFERENCE_TARGETS) {
		const list = join(
			build,
			`YEN.build/${REFERENCE_CONFIG}/${t}.build/Objects-normal/arm64/${t}.SwiftFileList`,
		);
		compiled[t] = swiftList(list, treePath);
	}
	const products = join(build, REFERENCE_CONFIG);
	const bundles = Object.fromEntries(
		BUNDLES.map((b) => [b, bundleFacts(products, b)]),
	);
	return { configuration: REFERENCE_CONFIG, compiled, bundles };
}

function readJson<T>(root: string, path: string, fallback: T): T {
	const p = join(root, path);
	return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as T) : fallback;
}

function setDiff(
	a: string[],
	b: string[],
): { only_host: string[]; only_reference: string[] } {
	return {
		only_host: a.filter((x) => !b.includes(x)),
		only_reference: b.filter((x) => !a.includes(x)),
	};
}

function swiftKeys(host: FullBuild, ref: Reference): string[] {
	const keys: string[] = [];
	for (const t of REFERENCE_TARGETS) {
		const d = setDiff(host.compiled[t] ?? [], ref.compiled[t] ?? []);
		for (const p of d.only_host) keys.push(`swift-only-host:${t}:${p}`);
		for (const p of d.only_reference)
			keys.push(`swift-only-reference:${t}:${p}`);
		if ((host.compiled[t] ?? []).length === 0) keys.push(`zero-sources:${t}`);
	}
	return keys;
}

function bundleKeys(
	b: string,
	h: BundleFacts | undefined,
	r: BundleFacts,
): string[] {
	if (!h) return [`missing-bundle:${b}`];
	const keys: string[] = [];
	for (const f of ["bundle_id", "executable", "module"] as const)
		if (h[f] !== r[f]) keys.push(`name:${b}:${f}:${h[f]}!=${r[f]}`);
	const d = setDiff(h.libraries, r.libraries);
	for (const l of d.only_host) keys.push(`library-only-host:${b}:${l}`);
	for (const l of d.only_reference)
		keys.push(`library-only-reference:${b}:${l}`);
	return keys;
}

/** Each difference between the host's full build and the reference, as `kind:target:value` keys. */
export function comparisonKeys(
	host: FullBuild | undefined,
	ref: Reference,
): string[] {
	if (!host) return [`missing-build:${ref.configuration}`];
	const keys = swiftKeys(host, ref);
	for (const b of BUNDLES)
		keys.push(...bundleKeys(b, host.bundles[b], ref.bundles[b] as BundleFacts));
	return keys.sort();
}

/** A ledger identifier from a generated-tree path. */
export function rowId(path: string): string {
	return `THA-${path.replace(/[^A-Za-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "")}`;
}

function compiledIn(builds: FullBuild[], path: string): string[] {
	const out = new Set<string>();
	for (const b of builds)
		for (const [t, list] of Object.entries(b.compiled))
			if (list.includes(path)) out.add(t);
	return [...out].sort();
}

export function ledgerRows(loaded: Loaded, builds: FullBuild[]): Row[] {
	const dev = new Map(loaded.deviations.map((d) => [d.path, d]));
	const rows = loaded.plan.map((f) => ({
		class: f.cls,
		compiled_in: f.path.endsWith(".swift") ? compiledIn(builds, f.path) : [],
		deviation: dev.get(f.path)?.source ?? null,
		evidence: builds.length > 0 ? "executed" : "source-inspected",
		host: f.host ?? null,
		id: rowId(f.path),
		order: f.order,
		owner: OWNER,
		path: f.path,
		recorded_order: dev.get(f.path)?.recorded_order ?? f.order,
		step: f.step,
		targets: f.targets,
	}));
	const ids = new Set<string>();
	for (const r of rows) {
		if (ids.has(r.id))
			throw new Error(`${r.id}: two paths share one ledger identifier`);
		ids.add(r.id);
	}
	return rows.sort((a, b) => a.id.localeCompare(b.id));
}

function stepSummary(receipts: Receipt[]): Record<string, number> {
	const out = { builds: receipts.length, linked: 0, link_waits: 0, failed: 0 };
	for (const r of receipts) {
		if (r.findings.length > 0) out.failed += 1;
		else if (r.link_waits_for) out.link_waits += 1;
		else out.linked += 1;
	}
	return out;
}

function counts(values: string[]): Record<string, number> {
	const out: Record<string, number> = {};
	for (const v of values) out[v] = (out[v] ?? 0) + 1;
	return out;
}

export interface Ledger {
	rows: Row[];
	record: Record<string, unknown>;
	findings: string[];
}

export function ledger(root: string, replace?: Exception[]): Ledger {
	const loaded = loadPlan(root);
	const builds = readJson<{ builds: FullBuild[] }>(root, HOST_BUILD_FILE, {
		builds: [],
	}).builds;
	const receipts = readJson<{ builds: Receipt[] }>(root, RECEIPTS_FILE, {
		builds: [],
	}).builds;
	const ref = readJson<Reference | null>(root, REFERENCE_FILE, null);
	// `replace` stands in for the recorded exceptions, so a test can prove the rule is applied.
	const exceptions =
		replace ??
		(loaded.model as unknown as { comparison_exceptions?: Exception[] })
			.comparison_exceptions ??
		[];
	const rows = ledgerRows(loaded, builds);
	const findings: string[] = [];
	if (!ref)
		findings.push(
			`${REFERENCE_FILE}: missing; run 56 --snapshot with the generated tree`,
		);
	const keys = ref
		? comparisonKeys(
				builds.find((b) => b.configuration === REFERENCE_CONFIG),
				ref,
			)
		: [];
	const explained = new Map(exceptions.map((e) => [e.key, e.cause]));
	findings.push(...exceptionFindings(keys, exceptions));
	for (const r of receipts)
		for (const f of r.findings)
			findings.push(
				`receipt ${r.configuration}|${r.action}|${r.through}: ${f}`,
			);
	const record = {
		by_class: counts(loaded.plan.map((f) => f.cls)),
		comparison: {
			differences: keys.length,
			explained: keys.filter((k) => explained.has(k)).length,
			keys,
		},
		deviations: counts(loaded.deviations.map((d) => d.source)),
		evidence: builds.length > 0 ? "executed" : "source-inspected",
		full_builds: builds.map((b) => `${b.configuration}|${b.action}`).sort(),
		rows: rows.length,
		rows_sha256: sha256(canonicalJsonl(rows)),
		steps: stepSummary(receipts),
	};
	return { rows, record, findings };
}

function main(): void {
	if (process.argv.includes("--snapshot")) {
		writeChecked(REFERENCE_FILE, canonicalJson(referenceSnapshot(REPO_ROOT)));
		console.log(`RAN|tracked-ledger|snapshot ${REFERENCE_FILE}`);
	}
	const { rows, record, findings } = ledger(REPO_ROOT);
	const outputs: [string, string][] = [
		[ROWS_FILE, canonicalJsonl(rows)],
		[LEDGER_FILE, canonicalJson(record)],
	];
	for (const f of findings) console.log(`FAIL|tracked-ledger|${f}`);
	const comparison = record.comparison as {
		differences: number;
		explained: number;
	};
	const summary = `rows=${rows.length} differences=${comparison.differences} explained=${comparison.explained} findings=${findings.length}`;
	if (process.argv.includes("--check")) {
		const stale = outputs.filter(
			([p, text]) =>
				!existsSync(join(REPO_ROOT, p)) ||
				readFileSync(join(REPO_ROOT, p), "utf8") !== text,
		);
		for (const [p] of stale) console.log(`FAIL|tracked-ledger|${p}|stale`);
		const ok = stale.length === 0 && findings.length === 0;
		console.log(
			`${ok ? "RAN" : "FAIL"}|tracked-ledger|check ${summary} stale=${stale.length}`,
		);
		process.exit(ok ? 0 : 1);
	}
	for (const [p, text] of outputs) writeChecked(p, text);
	console.log(
		`${findings.length === 0 ? "RAN" : "FAIL"}|tracked-ledger|${summary}`,
	);
	if (findings.length > 0) process.exit(1);
}

if (import.meta.main) main();
