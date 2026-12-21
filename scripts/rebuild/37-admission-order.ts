// Write the admission order of the tracked host (`_docs/16-rebuild.md` →
// Upstream tracking for the tracked host): one `ADM` row per step, in the
// order Phase 3 admits files into the empty tracked Xcode project.
//
// The universe is every source-inventory file an Xcode target reads or that
// lives under `macos/`, except removed files. A file labeled retire is in no
// step. Swift and xib text comes from the generated tree, and each file must
// still hash to its source-inventory digest, so the order describes the
// reference sources.
//
// Usage: bun scripts/rebuild/37-admission-order.ts [--check]

import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { inventoryLabels } from "./34-inherited-manifest";
import { writeChecked } from "./lib/checked-write";
import { REPO_ROOT } from "./lib/host";
import {
	ADM_SET_FILE,
	ADMISSION_RECORD,
	type AdmFile,
	admissionFindings,
	buildGraph,
	type Graph,
	orderFindings,
	PRECISION,
	primaryTarget,
	stepNeeds,
	stepRow,
	steps,
	TARGET_ORDER,
} from "./lib/host-admission";
import { referenceReplayRoot, replayBytes } from "./lib/reference-replay";

const OWNER = "_docs/16-rebuild.md";
export const MIRROR = "yen-terminal/ghostty";

function setRows(root: string, file: string): Row[] {
	return readFileSync(join(root, "rebuild", file), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Row);
}

function list(row: Row, field: string): string[] {
	return Array.isArray(row[field]) ? (row[field] as unknown[]).map(String) : [];
}

/** The admission universe: Xcode-read or `macos/` files of the source inventory, removed ones excluded. */
export function inUniverse(row: Row): boolean {
	if (row.root !== "mirror" || row.origin === "removed") return false;
	return (
		list(row, "units").some((u) => u.startsWith("xcode:")) ||
		String(row.path).startsWith("macos/")
	);
}

/** The reference's text of one Swift or xib row, from the reference replay under `replay`. */
export function readText(replay: string, row: Row): string | null {
	if (row.kind !== "swift" && row.kind !== "xib") return null;
	const full = join(replay, MIRROR, String(row.path));
	// A symlink is a second path to a file the inventory already lists.
	if (!existsSync(full) || lstatSync(full).isSymbolicLink()) return null;
	const bytes = replayBytes(replay, String(row.path), String(row.sha256));
	if (!bytes) {
		throw new Error(
			`${row.path}: the reference replay differs from the source inventory; regenerate the inventory from the reference replay`,
		);
	}
	return bytes.toString("utf8");
}

function xcodeTargets(row: Row): string[] {
	return [
		...new Set(
			list(row, "units")
				.filter((u) => u.startsWith("xcode:"))
				.map((u) => u.split(":")[1] as string),
		),
	].sort();
}

/** The reference targets the host still has; a file only a retired target compiled leaves the universe. */
function hostTargets(row: Row): string[] {
	return xcodeTargets(row).filter((t) => TARGET_ORDER.includes(t));
}

export function universeFiles(root: string, withText: boolean): AdmFile[] {
	const labels = inventoryLabels(root);
	const acceptance = new Map(
		setRows(root, "rows/inventory-groups.jsonl").map((g) => [
			String(g.id),
			list(g, "acceptance"),
		]),
	);
	// The text of the reference sources is the replay at app.commit, never the live tree.
	const replay = withText ? referenceReplayRoot(root) : "";
	return setRows(root, "rows/source-files.jsonl")
		.filter(inUniverse)
		.filter(
			(row) => xcodeTargets(row).length === 0 || hostTargets(row).length > 0,
		)
		.map((row) => {
			const label = labels.get(`source-files:${row.id}`);
			return {
				path: String(row.path),
				kind: String(row.kind),
				targets: hostTargets(row),
				label: label?.disposition ?? "none",
				group: label?.group ?? "none",
				acceptance: label ? (acceptance.get(label.group) ?? []) : [],
				text: withText ? readText(replay, row) : null,
			};
		});
}

/** Admitted files that name a type only a retired file declares: the build must pass without it. */
function retiredDependencies(
	universe: AdmFile[],
	graph: Graph,
): Record<string, string[]> {
	const retired = new Set(
		universe.filter((f) => f.label === "retire").map((f) => f.path),
	);
	const out: Record<string, string[]> = {};
	for (const file of universe) {
		if (retired.has(file.path)) continue;
		const hits = [...(graph.deps.get(file.path) ?? [])]
			.filter((d) => retired.has(d))
			.sort();
		if (hits.length > 0) out[file.path] = hits;
	}
	return out;
}

export function admission(root: string): {
	rows: Row[];
	record: Record<string, unknown>;
	findings: string[];
} {
	const universe = universeFiles(root, true);
	const unlabeled = universe
		.filter((f) => f.label === "none")
		.map((f) => `${f.path}: no inventory group labels this file`);
	const full = buildGraph(universe);
	const admitted = universe.filter((f) => f.label !== "retire");
	const keep = new Set(admitted.map((f) => f.path));
	const graph: Graph = {
		deps: new Map(
			[...full.deps]
				.filter(([p]) => keep.has(p))
				.map(([p, d]) => [p, new Set([...d].filter((x) => keep.has(x)))]),
		),
		unresolved: full.unresolved,
		imports: full.imports,
		ambiguous: full.ambiguous,
	};
	const plan = steps(admitted, graph);
	const seen = new Set<string>();
	const rows = plan.steps.map((step, i) =>
		stepRow(step, i + 1, stepNeeds(step, graph, seen), OWNER),
	);
	const findings = [
		...unlabeled,
		...admissionFindings(universe, rows),
		...orderFindings(rows, graph),
	];
	const byTarget: Record<string, number> = {};
	for (const f of admitted)
		byTarget[primaryTarget(f)] = (byTarget[primaryTarget(f)] ?? 0) + 1;
	const ordered = canonicalJsonl(
		[...rows].sort((a, b) => String(a.id).localeCompare(String(b.id))),
	);
	const record = {
		admitted: admitted.length,
		ambiguous_names: Object.fromEntries([...full.ambiguous].sort()),
		by_target: byTarget,
		cycles: plan.cycles
			.map((c) => ({ files: c, size: c.length }))
			.sort((a, b) => b.size - a.size),
		evidence: "source-inspected",
		precision: PRECISION,
		retired: universe
			.filter((f) => f.label === "retire")
			.map((f) => f.path)
			.sort(),
		retired_dependencies: retiredDependencies(universe, full),
		set_sha256: sha256(ordered),
		steps: rows.length,
		universe: universe.length,
		unresolved: Object.fromEntries([...full.unresolved].sort()),
	};
	return { rows, record, findings };
}

function main(): void {
	const { rows, record, findings } = admission(REPO_ROOT);
	for (const f of findings) console.log(`FAIL|${f}`);
	if (findings.length > 0) process.exit(1);
	const outputs: [string, string][] = [
		[
			`rebuild/${ADM_SET_FILE}`,
			canonicalJsonl(
				[...rows].sort((a, b) => String(a.id).localeCompare(String(b.id))),
			),
		],
		[ADMISSION_RECORD, canonicalJson(record)],
	];
	if (process.argv.includes("--check")) {
		const stale = outputs.filter(([path, text]) => {
			const p = join(REPO_ROOT, path);
			return !existsSync(p) || readFileSync(p, "utf8") !== text;
		});
		for (const [path] of stale) console.log(`FAIL|${path}|stale`);
		console.log(
			`${stale.length === 0 ? "RAN" : "FAIL"}|admission-order|check steps=${rows.length} stale=${stale.length}`,
		);
		process.exit(stale.length === 0 ? 0 : 1);
	}
	for (const [path, text] of outputs) writeChecked(path, text);
	console.log(
		`RAN|admission-order|steps=${rows.length} admitted=${record.admitted} cycles=${(record.cycles as unknown[]).length} findings=0`,
	);
}

if (import.meta.main) main();
