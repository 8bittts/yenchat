// The inherited-file manifest of the tracked host (`_docs/16-rebuild.md` →
// Upstream tracking for the tracked host): one row per upstream Ghostty file
// the 1.313 app compiles, bundles or ships, with the upstream blob at the
// engine pin, how YEN uses it and its inventory label.
//
// Pure functions over already-read inputs, so tests can drive every finding
// with small fixtures; `34-inherited-manifest.ts` reads the inputs.

import { canonicalJsonl, type Row, sha256 } from "../../lib/rebuild-data";
import { underPrefix } from "./host-git";
import { extensionKind, rowId } from "./tree";

export const OWNER = "_docs/16-rebuild.md";
export const UIF_SET_FILE = "rows/host-inherited.jsonl";
export const MANIFEST_TSV = "rebuild/host/inherited-files.tsv";
export const SUMMARY_FILE = "rebuild/host/inherited.json";
export const PAIR_MANIFEST = "yen-terminal/.overlay-upstream-pairs.txt";

/**
 * Upstream paths the tracked host can inherit. `macos/` is the app project;
 * the two headers are what the app compiles against; the rest are sources of
 * resources the bundle ships (locales, shell integration, terminfo, shell
 * completions and editor syntax, shaders). Engine source outside these paths
 * reaches the host only through the pinned engine artifact.
 */
export const HOST_SCOPE = [
	"macos/",
	"include/ghostty.h",
	"include/module.modulemap",
	"images/Ghostty.icon/",
	"po/",
	"src/extra/",
	"src/renderer/shaders/",
	"src/shell-integration/",
	"src/terminfo/",
];

/** A file under one of these is a project definition even when no build unit names it. */
const PROJECT_FILE =
	/^macos\/(?:[^/]+\.xcodeproj\/.+|[^/]+\.(?:entitlements|plist|xctestplan|sdef))$/;

const SHELL_ROOT = "src/shell-integration/";
const SHELL_BUNDLE = "Contents/Resources/yen/shell-integration/";

/**
 * Upstream shell-integration entry points YEN does not ship: the bundle phase
 * (`scripts/lib/bundle-resource-phases/05-shell-integration.sh`) deletes or
 * overwrites them and copies these YEN files in their place.
 */
export const SHELL_REPLACED: Record<string, string> = {
	"src/shell-integration/bash/ghostty.bash":
		"yen-terminal/customizations/shell-integration/bash/yen-integration.bash",
	"src/shell-integration/zsh/.zshenv":
		"yen-terminal/customizations/shell-integration/zsh/.zshenv",
	"src/shell-integration/zsh/ghostty-integration":
		"yen-terminal/customizations/shell-integration/zsh/yen-integration.zsh",
};

export interface UpstreamFile {
	blob: string;
	sha256: string;
}

export interface PairRow {
	overlay: string;
	sha256: string;
	upstream: string;
}

export interface Label {
	group: string;
	disposition: string;
}

export interface InheritedInputs {
	pin: string;
	/** Every file under HOST_SCOPE at the pin. */
	upstream: Map<string, UpstreamFile>;
	sources: Row[];
	bundle: Row[];
	pairs: PairRow[];
	/** Inventory label per fact row, keyed `<set>:<row id>`. */
	labels: Map<string, Label>;
	/** A license line from the file's own header, when it has one. */
	ownLicense: Map<string, string>;
	license: string;
}

export interface Finding {
	where: string;
	problem: string;
}

export function inHostScope(path: string): boolean {
	return HOST_SCOPE.some((prefix) => underPrefix(path, prefix));
}

/** Rows of `.overlay-upstream-pairs.txt`: overlay path, upstream SHA-256, optional upstream path. */
export function parsePairManifest(text: string): PairRow[] {
	const rows: PairRow[] = [];
	for (const line of text.split("\n")) {
		if (!line.trim() || line.startsWith("#")) continue;
		const [overlay, digest, upstream] = line.split("\t");
		if (!overlay || !digest) throw new Error(`pair manifest row: ${line}`);
		rows.push({ overlay, sha256: digest, upstream: upstream ?? overlay });
	}
	if (rows.length === 0) throw new Error("pair manifest has no rows");
	return rows;
}

function list(row: Row, field: string): string[] {
	const value = row[field];
	return Array.isArray(value) ? value.map(String) : [];
}

function usedByBuild(row: Row): boolean {
	return list(row, "units").length > 0 || PROJECT_FILE.test(String(row.path));
}

/** A source row the manifest must cover: upstream-derived, used, and in host scope. */
export function selectsSource(row: Row): boolean {
	if (row.root !== "mirror") return false;
	if (row.origin !== "inherited" && row.origin !== "patched") return false;
	const upstream = row.upstream_path;
	if (typeof upstream !== "string" || !inHostScope(upstream)) return false;
	if (upstream.startsWith(SHELL_ROOT)) return false;
	return usedByBuild(row);
}

function rowUse(
	row: Row,
	pairs: Map<string, PairRow>,
): { use: string; via: string[] } {
	const mechanisms = list(row, "mechanisms");
	const overlay = mechanisms.find((m) => m.startsWith("overlay:"));
	const pair = pairs.get(String(row.upstream_path));
	if (overlay && pair)
		return { use: "replaced", via: [`pair:${pair.overlay}`] };
	if (row.origin === "inherited") return { use: "unchanged", via: [] };
	return { use: "patched", via: mechanisms };
}

interface Draft {
	upstream_path: string;
	path: string | null;
	use: string;
	via: string[];
	consumers: string[];
	label: Label | null;
	source_row: string | null;
}

function sourceDrafts(inputs: InheritedInputs, findings: Finding[]): Draft[] {
	const pairs = new Map(inputs.pairs.map((p) => [p.upstream, p]));
	const drafts: Draft[] = [];
	for (const row of inputs.sources.filter(selectsSource)) {
		const { use, via } = rowUse(row, pairs);
		if (use === "patched" && via.some((m) => m.startsWith("overlay:"))) {
			findings.push({
				where: String(row.upstream_path),
				problem:
					"an overlay replaces this upstream file but the pair manifest has no row for it",
			});
		}
		drafts.push({
			upstream_path: String(row.upstream_path),
			path: String(row.path),
			use,
			via,
			consumers: list(row, "units"),
			label: inputs.labels.get(`source-files:${row.id}`) ?? null,
			source_row: String(row.id),
		});
	}
	return drafts;
}

function brandedShellPath(rel: string): string {
	const slash = rel.lastIndexOf("/");
	const base = rel.slice(slash + 1).replace(/ghostty/g, "yen");
	return `${rel.slice(0, slash + 1)}${base}`;
}

function shellDraft(
	path: string,
	file: UpstreamFile,
	inputs: InheritedInputs,
	bundleFiles: Map<string, Row>,
): Draft | null {
	const rel = path.slice(SHELL_ROOT.length);
	const source = inputs.sources.find(
		(r) => r.root === "mirror" && r.upstream_path === path,
	);
	const replacement = SHELL_REPLACED[path];
	if (replacement) {
		return {
			upstream_path: path,
			path: null,
			use: "replaced",
			via: [`customization:${replacement}`],
			consumers: [
				"bundle-phase:scripts/lib/bundle-resource-phases/05-shell-integration.sh",
			],
			label: inputs.labels.get(`change-inputs:custom:${replacement}`) ?? null,
			source_row: source ? String(source.id) : null,
		};
	}
	const shipped = [rel, brandedShellPath(rel)]
		.map((candidate) => bundleFiles.get(`${SHELL_BUNDLE}${candidate}`))
		.find((row) => row !== undefined);
	if (!shipped) return null;
	const unchanged = shipped.sha256 === file.sha256;
	return {
		upstream_path: path,
		path: String(shipped.path),
		use: unchanged ? "unchanged" : "patched",
		via: unchanged
			? []
			: [
					...(source ? list(source, "mechanisms") : []),
					String(shipped.producer),
				],
		consumers: [`bundle:${shipped.path}`],
		label: inputs.labels.get(`bundle-paths:${shipped.id}`) ?? null,
		source_row: source ? String(source.id) : null,
	};
}

function shellDrafts(inputs: InheritedInputs): Draft[] {
	const bundleFiles = new Map(
		inputs.bundle
			.filter((r) => r.type === "file")
			.map((r) => [String(r.path), r]),
	);
	const drafts: Draft[] = [];
	for (const [path, file] of inputs.upstream) {
		if (!path.startsWith(SHELL_ROOT)) continue;
		const draft = shellDraft(path, file, inputs, bundleFiles);
		if (draft) drafts.push(draft);
	}
	return drafts;
}

function toRow(
	draft: Draft,
	inputs: InheritedInputs,
	findings: Finding[],
): Row | null {
	const file = inputs.upstream.get(draft.upstream_path);
	if (!file) {
		findings.push({
			where: draft.upstream_path,
			problem: `the app uses this upstream file but it is not in the upstream tree at ${inputs.pin}`,
		});
		return null;
	}
	if (!draft.label) {
		findings.push({
			where: draft.upstream_path,
			problem: "no inventory group labels this file",
		});
	}
	return {
		consumers: [...new Set(draft.consumers)].sort(),
		evidence: "executed",
		group: draft.label?.group ?? null,
		id: rowId("UIF", draft.upstream_path),
		kind: extensionKind(draft.upstream_path),
		label: draft.label?.disposition ?? null,
		license: inputs.ownLicense.get(draft.upstream_path) ?? inputs.license,
		owner: OWNER,
		path: draft.path,
		revision: inputs.pin,
		source_row: draft.source_row,
		upstream_blob: file.blob,
		upstream_path: draft.upstream_path,
		upstream_sha256: file.sha256,
		use: draft.use,
		via: [...new Set(draft.via)].sort(),
	};
}

/** Source rows whose upstream digest disagrees with the clone at the pin. */
function digestFindings(inputs: InheritedInputs, rows: Row[]): Finding[] {
	const findings: Finding[] = [];
	const bySource = new Map(inputs.sources.map((r) => [String(r.id), r]));
	for (const row of rows) {
		const source = row.source_row ? bySource.get(String(row.source_row)) : null;
		if (source && source.upstream_sha256 !== row.upstream_sha256) {
			findings.push({
				where: String(row.upstream_path),
				problem: `the source inventory records upstream SHA-256 ${source.upstream_sha256} but the clone has ${row.upstream_sha256} at the pin`,
			});
		}
	}
	return findings;
}

/** Pair manifest rows in host scope must be replaced rows with the same upstream digest. */
function pairFindings(inputs: InheritedInputs, rows: Row[]): Finding[] {
	const findings: Finding[] = [];
	const byPath = new Map(rows.map((r) => [String(r.upstream_path), r]));
	for (const pair of inputs.pairs) {
		if (!inHostScope(pair.upstream)) continue;
		const row = byPath.get(pair.upstream);
		if (row?.use !== "replaced") {
			findings.push({
				where: pair.upstream,
				problem:
					"the pair manifest lists this file but the manifest has no replaced row for it",
			});
		} else if (row.upstream_sha256 !== pair.sha256) {
			findings.push({
				where: pair.upstream,
				problem: `the pair manifest pins ${pair.sha256} but the upstream file at the pin is ${row.upstream_sha256}`,
			});
		}
	}
	return findings;
}

/** The YEN customization files the shell-integration bundle phase copies in. */
const CUSTOM_SHELL_FILES = new Set([
	`${SHELL_BUNDLE}bash/yen.bash`,
	`${SHELL_BUNDLE}zsh/.zshenv`,
	`${SHELL_BUNDLE}zsh/yen-integration`,
	`${SHELL_BUNDLE}yen-welcome.sh`,
]);

/** Bundle files built from a named source must trace to a manifest row or a YEN-owned file. */
function bundleFindings(inputs: InheritedInputs, rows: Row[]): Finding[] {
	const findings: Finding[] = [];
	const paths = new Set(rows.map((r) => String(r.path)));
	const yenOwned = new Set(
		inputs.sources
			.filter((r) => r.origin === "yen-owned")
			.map((r) => String(r.path)),
	);
	for (const row of inputs.bundle) {
		const basis = String(row.origin_basis ?? "");
		if (!basis.startsWith("source ") || row.origin === "yen-owned") continue;
		const source = basis.slice("source ".length);
		if (!paths.has(source) && !yenOwned.has(source)) {
			findings.push({
				where: String(row.path),
				problem: `the bundle ships this from ${source}, which neither the manifest nor the pair manifest covers`,
			});
		}
	}
	for (const row of inputs.bundle) {
		const path = String(row.path);
		if (row.type !== "file" || !path.startsWith(SHELL_BUNDLE)) continue;
		if (!paths.has(path) && !CUSTOM_SHELL_FILES.has(path)) {
			findings.push({
				where: path,
				problem:
					"the bundle ships this shell integration file but no manifest row or YEN customization covers it",
			});
		}
	}
	return findings;
}

export interface Manifest {
	rows: Row[];
	findings: Finding[];
}

export function buildManifest(inputs: InheritedInputs): Manifest {
	const findings: Finding[] = [];
	const drafts = [...sourceDrafts(inputs, findings), ...shellDrafts(inputs)];
	const seen = new Set<string>();
	const rows: Row[] = [];
	for (const draft of drafts) {
		if (seen.has(draft.upstream_path)) {
			findings.push({
				where: draft.upstream_path,
				problem: "two source rows name this upstream file",
			});
			continue;
		}
		seen.add(draft.upstream_path);
		const row = toRow(draft, inputs, findings);
		if (row) rows.push(row);
	}
	rows.sort((a, b) => String(a.id).localeCompare(String(b.id)));
	findings.push(
		...digestFindings(inputs, rows),
		...pairFindings(inputs, rows),
		...bundleFindings(inputs, rows),
	);
	if (rows.length === 0)
		findings.push({ where: "manifest", problem: "no inherited files" });
	return { rows, findings };
}

/** The compact manifest a shell gate reads: path, blob, use and label, tab-separated. */
export function renderManifestTsv(pin: string, rows: Row[]): string {
	const lines = rows
		.map((r) =>
			[r.upstream_path, r.upstream_blob, r.use, r.label ?? "none"].join("\t"),
		)
		.sort();
	return [
		"# Inherited upstream files of the tracked host (_docs/16-rebuild.md -> Upstream tracking for the tracked host).",
		"# Generated by scripts/rebuild/34-inherited-manifest.ts; do not edit by hand.",
		"# Fields: upstream path, git blob at the revision, use (unchanged, patched, replaced), inventory label.",
		`# revision=${pin}`,
		`# scope=${HOST_SCOPE.join(" ")}`,
		...lines,
		"",
	].join("\n");
}

export interface ManifestEntry {
	path: string;
	blob: string;
	use: string;
	label: string;
}

export interface ParsedManifest {
	revision: string;
	scope: string[];
	entries: ManifestEntry[];
}

export function parseManifestTsv(text: string): ParsedManifest {
	const revision = text.match(/^# revision=([0-9a-f]{40})$/m)?.[1];
	if (!revision)
		throw new Error("inherited manifest has no '# revision=<commit>' line");
	const scope =
		text
			.match(/^# scope=(.+)$/m)?.[1]
			?.split(" ")
			.filter(Boolean) ?? [];
	if (scope.length === 0)
		throw new Error("inherited manifest has no '# scope=<prefixes>' line");
	const entries: ManifestEntry[] = [];
	for (const line of text.split("\n")) {
		if (!line || line.startsWith("#")) continue;
		const [path, blob, use, label, extra] = line.split("\t");
		if (!path || !blob || !use || !label || extra !== undefined) {
			throw new Error(`inherited manifest row: ${line}`);
		}
		entries.push({ path, blob, use, label });
	}
	if (entries.length === 0) throw new Error("inherited manifest has no rows");
	return { revision, scope, entries };
}

function countBy(rows: Row[], field: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const row of rows) {
		const key = String(row[field] ?? "none");
		out[key] = (out[key] ?? 0) + 1;
	}
	return out;
}

function dirOf(path: string): string {
	return path.slice(0, path.lastIndexOf("/") + 1) || "./";
}

/**
 * Directories whose every upstream file at the pin is inherited (wholesale),
 * and the others with how many of their files are inherited.
 */
export function directoryCoverage(
	upstream: Map<string, UpstreamFile>,
	rows: Row[],
): { wholesale: string[]; partial: Record<string, string> } {
	const inherited = new Set(rows.map((r) => String(r.upstream_path)));
	const totals = new Map<string, [number, number]>();
	for (const path of upstream.keys()) {
		const dir = dirOf(path);
		const [have, all] = totals.get(dir) ?? [0, 0];
		totals.set(dir, [have + (inherited.has(path) ? 1 : 0), all + 1]);
	}
	const wholesale: string[] = [];
	const partial: Record<string, string> = {};
	for (const [dir, [have, all]] of [...totals].sort()) {
		if (have === all) wholesale.push(dir);
		else if (have > 0) partial[dir] = `${have}/${all}`;
	}
	return { wholesale, partial };
}

export function manifestSummary(
	inputs: InheritedInputs,
	rows: Row[],
	engineScope: number,
): Record<string, unknown> {
	const inherited = new Set(rows.map((r) => String(r.upstream_path)));
	const removed = new Set(
		inputs.sources
			.filter((r) => r.origin === "removed")
			.map((r) => String(r.upstream_path ?? r.path)),
	);
	const unused = [...inputs.upstream.keys()]
		.filter((p) => !inherited.has(p) && !removed.has(p))
		.sort();
	return {
		by_kind: countBy(rows, "kind"),
		by_label: countBy(rows, "label"),
		by_use: countBy(rows, "use"),
		directories: directoryCoverage(inputs.upstream, rows),
		engine_scope_files: engineScope,
		host_scope: HOST_SCOPE,
		license: inputs.license,
		own_license_files: [...inputs.ownLicense.keys()].sort(),
		removed_in_scope: [...removed].filter(inHostScope).sort(),
		revision: inputs.pin,
		rows: rows.length,
		set_sha256: sha256(canonicalJsonl(rows)),
		tsv_sha256: sha256(renderManifestTsv(inputs.pin, rows)),
		unused_in_scope: unused,
		upstream_in_scope: inputs.upstream.size,
	};
}

/** Used upstream-derived source rows outside the host scope: the engine's share. */
export function engineScopeCount(sources: Row[]): number {
	return sources.filter(
		(r) =>
			r.root === "mirror" &&
			(r.origin === "inherited" || r.origin === "patched") &&
			typeof r.upstream_path === "string" &&
			!inHostScope(r.upstream_path) &&
			list(r, "units").length > 0,
	).length;
}

/**
 * The license a file's own header states, if any, in its first 15 lines; a
 * file whose header names another project's repository is third-party code
 * Ghostty vendors, and its license is not Ghostty's.
 */
export function headerLicense(text: string): string | null {
	const head = text.split("\n").slice(0, 15);
	for (const line of head) {
		const m = line.match(
			/\b(?:Licensed under|License:|SPDX-License-Identifier:)\s*(.+)$/i,
		);
		if (m) return m[0].trim().slice(0, 120);
	}
	for (const line of head.slice(0, 3)) {
		const url = line.match(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)/)?.[1];
		if (url && !url.startsWith("ghostty-org/")) {
			return `third-party (${url}); the file states no license`;
		}
	}
	return null;
}
