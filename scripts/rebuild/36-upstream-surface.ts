// The upstream surface list and its bump gate (`_docs/16-rebuild.md` →
// Upstream tracking for the tracked host).
//
// Without --from and --to: extract the surface at the engine pin, write one
// `USF` row per item and rebuild/host/surface.json, which also reports every
// disagreement with the Ghostty baseline and engine-surface sets.
//
// With --to (and --from, which defaults to the engine pin of
// rebuild/reference.json): extract both revisions, print ADDED, REMOVED and
// CHANGED lines, and fail unless every addition has a disposition in the
// surface dispositions file. Prints
// `RAN|upstream-surface-bump|from=<12> to=<12> added=<n> removed=<n>
// changed=<n> disposed=<n> findings=0` on success.
//
// Usage: bun scripts/rebuild/36-upstream-surface.ts --ghostty-repo <clone>
//          [--check] | [--to <rev> [--from <rev>] [--dispositions <tsv>]]

import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import { argValue, REPO_ROOT } from "./lib/host";
import { blobSha256, listTree, readBlobs, resolveCommit } from "./lib/host-git";
import {
	diffSurface,
	extractSurface,
	itemKey,
	parseSurfaceDispositions,
	SURFACE_DISPOSITIONS,
	SURFACE_RECORD,
	type SurfaceItem,
	surfaceGateFindings,
	surfacePaths,
	USF_SET_FILE,
} from "./lib/host-surface";

const OWNER = "_docs/16-rebuild.md";

interface Revision {
	commit: string;
	items: SurfaceItem[];
	sources: Record<string, { blob: string; sha256: string }>;
}

export function surfaceAt(repo: string, rev: string): Revision {
	const commit = resolveCommit(repo, rev);
	const tree = listTree(repo, commit);
	const paths = surfacePaths([...tree.keys()]);
	const blobs = readBlobs(
		repo,
		paths.map((p) => tree.get(p)?.blob as string),
	);
	const digests = blobSha256(blobs);
	const files = new Map<string, string>();
	const sources: Revision["sources"] = {};
	for (const path of paths) {
		const blob = tree.get(path)?.blob as string;
		files.set(path, (blobs.get(blob) as Buffer).toString("utf8"));
		sources[path] = { blob, sha256: digests.get(blob) as string };
	}
	return { commit, items: extractSurface(files), sources };
}

export function surfaceRows(rev: Revision): Row[] {
	const rows = rev.items.map((item) => ({
		evidence: "source-inspected",
		id: `USF-${itemKey(item)}`,
		kind: item.kind,
		name: item.name,
		owner: OWNER,
		revision: rev.commit,
		source: item.source,
		value: item.value,
	}));
	const ids = new Set<string>();
	for (const row of rows) {
		if (ids.has(row.id)) throw new Error(`two surface items share ${row.id}`);
		ids.add(row.id);
	}
	return rows.sort((a, b) => a.id.localeCompare(b.id));
}

function setRows(file: string): Row[] {
	return readFileSync(join(REPO_ROOT, "rebuild", file), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Row);
}

function names(items: SurfaceItem[], kind: string): Set<string> {
	return new Set(items.filter((i) => i.kind === kind).map((i) => i.name));
}

function compareSets(
	ours: Set<string>,
	theirs: Set<string>,
): Record<string, unknown> {
	const onlyOurs = [...ours].filter((n) => !theirs.has(n)).sort();
	const onlyTheirs = [...theirs].filter((n) => !ours.has(n)).sort();
	return {
		both: [...ours].filter((n) => theirs.has(n)).length,
		only_other: onlyTheirs,
		only_upstream_source: onlyOurs,
	};
}

/** Every disagreement between the pinned list and the baseline and engine-surface sets. */
export function comparisons(items: SurfaceItem[]): Record<string, unknown> {
	const ghb = setRows("rows/baseline-ghostty.jsonl");
	const esu = setRows("rows/engine-used.jsonl");
	const esr = setRows("rows/vt-release.jsonl");
	const pick = (
		rows: Row[],
		field: string,
		value: string,
		map = (n: string) => n,
	) =>
		new Set(
			rows.filter((r) => r[field] === value).map((r) => map(String(r.name))),
		);
	const engineOnly = (kind: string, origin: string) =>
		new Set(
			esu
				.filter((r) => r.kind === kind && r.origin === origin)
				.map((r) => String(r.name)),
		);
	return {
		"action-tag vs engine-used action-tag": compareSets(
			names(items, "action-tag"),
			pick(esu, "kind", "action-tag"),
		),
		"app-function vs engine-used function": compareSets(
			names(items, "app-function"),
			pick(esu, "kind", "function"),
		),
		"cli-action vs baseline-ghostty cli": compareSets(
			names(items, "cli-action"),
			pick(ghb, "surface", "cli", (n) => n.replace(/^\+/, "")),
		),
		"cli-action vs engine-used cli-action": compareSets(
			names(items, "cli-action"),
			pick(esu, "kind", "cli-action", (n) => n.replace(/^\+/, "")),
		),
		"config-key vs baseline-ghostty config": compareSets(
			names(items, "config-key"),
			pick(ghb, "surface", "config"),
		),
		"config-key vs engine-used config-key": compareSets(
			names(items, "config-key"),
			pick(esu, "kind", "config-key"),
		),
		"keybind-action vs baseline-ghostty keybind-action": compareSets(
			names(items, "keybind-action"),
			pick(ghb, "surface", "keybind-action"),
		),
		"keybind-action vs engine-used engine binding-action": compareSets(
			names(items, "keybind-action"),
			engineOnly("binding-action", "engine-binding"),
		),
		"vt-function vs vt-release function": compareSets(
			names(items, "vt-function"),
			pick(esr, "kind", "function"),
		),
	};
}

function counts(items: SurfaceItem[]): Record<string, number> {
	const out: Record<string, number> = {};
	for (const i of items) out[i.kind] = (out[i.kind] ?? 0) + 1;
	return out;
}

function referencePin(): string {
	const reference = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as { engine: { commit: string } };
	return reference.engine.commit;
}

function generate(repo: string, check: boolean): number {
	const rev = surfaceAt(repo, referencePin());
	const rows = surfaceRows(rev);
	const outputs: [string, string][] = [
		[`rebuild/${USF_SET_FILE}`, canonicalJsonl(rows)],
	];
	outputs.push([
		SURFACE_RECORD,
		canonicalJson({
			comparisons: comparisons(rev.items),
			counts: counts(rev.items),
			evidence: "source-inspected",
			revision: rev.commit,
			set_sha256: sha256(outputs[0]?.[1] as string),
			sources: rev.sources,
		}),
	]);
	if (check) {
		const stale = outputs.filter(([path, text]) => {
			const full = join(REPO_ROOT, path);
			return !existsSync(full) || readFileSync(full, "utf8") !== text;
		});
		for (const [path] of stale) console.log(`FAIL|${path}|stale`);
		console.log(
			`${stale.length === 0 ? "RAN" : "FAIL"}|upstream-surface|check rows=${rows.length} stale=${stale.length}`,
		);
		return stale.length === 0 ? 0 : 1;
	}
	for (const [path, text] of outputs) writeChecked(path, text);
	console.log(
		`RAN|upstream-surface|revision=${rev.commit.slice(0, 12)} rows=${rows.length} findings=0`,
	);
	return 0;
}

export function runGate(argv: {
	repo: string;
	from: string;
	to: string;
	dispositions: string;
}): number {
	const before = surfaceAt(argv.repo, argv.from);
	const after = surfaceAt(argv.repo, argv.to);
	const diff = diffSurface(before.items, after.items);
	for (const i of diff.added)
		console.log(`ADDED|${i.kind}|${i.name}|${i.value ?? ""}`);
	for (const i of diff.removed) console.log(`REMOVED|${i.kind}|${i.name}`);
	for (const c of diff.changed)
		console.log(
			`CHANGED|${c.after.kind}|${c.after.name}|${c.before.value} -> ${c.after.value}`,
		);
	if (!existsSync(argv.dispositions)) {
		console.log(
			`FAIL|surface dispositions file not found: ${argv.dispositions}`,
		);
		return 1;
	}
	const findings = surfaceGateFindings(
		diff.added,
		parseSurfaceDispositions(readFileSync(argv.dispositions, "utf8")),
	);
	const tail = `from=${before.commit.slice(0, 12)} to=${after.commit.slice(0, 12)} added=${diff.added.length} removed=${diff.removed.length} changed=${diff.changed.length}`;
	if (findings.length > 0) {
		for (const f of findings) console.log(`FAIL|${f}`);
		console.log(
			`FAIL|upstream-surface-bump|${tail} findings=${findings.length}`,
		);
		return 1;
	}
	console.log(
		`RAN|upstream-surface-bump|${tail} disposed=${diff.added.length} findings=0`,
	);
	return 0;
}

function main(): void {
	const repo = argValue("--ghostty-repo");
	if (!repo)
		throw new Error(
			"--ghostty-repo <clone of ghostty-org/ghostty> is required",
		);
	const to = argValue("--to");
	if (!to) {
		if (argValue("--from")) throw new Error("--from needs --to");
		process.exit(generate(repo, process.argv.includes("--check")));
	}
	const from = argValue("--from") ?? referencePin();
	const file = argValue("--dispositions") ?? SURFACE_DISPOSITIONS;
	process.exit(
		runGate({
			repo,
			from,
			to,
			dispositions: isAbsolute(file) ? file : join(REPO_ROOT, file),
		}),
	);
}

if (import.meta.main) main();
