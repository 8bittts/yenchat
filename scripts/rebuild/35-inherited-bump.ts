// The inherited-file bump check (`_docs/16-rebuild.md` → Upstream tracking
// for the tracked host). Lists every inherited file whose upstream blob
// changed, was renamed or was removed between the manifest's revision and a
// new revision, and every new upstream file under the host scope, and fails
// unless each has a disposition in the dispositions file.
//
// Usage: bun scripts/rebuild/35-inherited-bump.ts
//          --ghostty-repo <clone> --to <new revision>
//          [--from <revision, default the manifest's>]
//          [--manifest <tsv>] [--dispositions <tsv>] [--template]
//          [--record]
//
// Prints one CHANGE line per change, then
// `RAN|upstream-inherited-bump|from=<12> to=<12> changed=<n> renamed=<n>
// removed=<n> added=<n> retired=<n> disposed=<n> findings=0`, or FAIL lines
// and exit 1. `--template` also prints a disposition line for each change that
// has none, for the reviewer to complete. `--record` writes the changes and
// counts to rebuild/host/inherited-bump-proof.json, the committed proof run.

import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { canonicalJson } from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import { argValue, REPO_ROOT } from "./lib/host";
import {
	bumpChanges,
	changeKey,
	countKinds,
	DISPOSITIONS_TSV,
	dispositionFindings,
	parseDispositions,
	templateLines,
} from "./lib/host-bump";
import { detectRenames, listTree, resolveCommit } from "./lib/host-git";
import { MANIFEST_TSV, parseManifestTsv } from "./lib/host-inherited";

export const PROOF_FILE = "rebuild/host/inherited-bump-proof.json";

function repoPath(path: string): string {
	return isAbsolute(path) ? path : join(REPO_ROOT, path);
}

function readRequired(path: string, what: string): string {
	if (!existsSync(path)) throw new Error(`${what} not found: ${path}`);
	return readFileSync(path, "utf8");
}

export function runBump(argv: {
	repo: string;
	to: string;
	from?: string | undefined;
	manifest: string;
	dispositions: string;
	template: boolean;
	record: boolean;
}): number {
	const manifest = parseManifestTsv(
		readRequired(argv.manifest, "inherited manifest"),
	);
	const from = resolveCommit(argv.repo, argv.from ?? manifest.revision);
	const to = resolveCommit(argv.repo, argv.to);
	if (from !== manifest.revision) {
		console.log(
			`FAIL|from|the manifest is at ${manifest.revision}, not ${from}; regenerate it first`,
		);
		return 1;
	}
	const fromTree = listTree(argv.repo, from);
	const toTree = listTree(argv.repo, to);
	const missing = manifest.entries
		.filter((e) => !toTree.has(e.path))
		.map((e) => e.path);
	const result = bumpChanges({
		entries: manifest.entries,
		scope: manifest.scope,
		fromTree,
		toTree,
		renames: detectRenames(argv.repo, from, to, missing),
	});
	const dispositions = parseDispositions(
		readRequired(argv.dispositions, "dispositions file"),
	);
	const byKey = new Map(dispositions.map((d) => [changeKey(d), d]));
	for (const c of result.changes) {
		const d = byKey.get(changeKey(c));
		const from_path = c.from_path ? ` from=${c.from_path}` : "";
		console.log(
			`CHANGE|${c.kind}|${c.path}|${c.blob}|${d ? `${d.disposition}:${d.reviewer}` : "none"}${from_path}`,
		);
	}
	const findings = [
		...result.findings,
		...dispositionFindings(result.changes, dispositions),
	];
	if (argv.template)
		for (const line of templateLines(result.changes, dispositions))
			console.log(`TEMPLATE|${line}`);
	const counts = countKinds(result.changes);
	if (argv.record) {
		writeChecked(
			PROOF_FILE,
			canonicalJson({
				changes: result.changes,
				counts,
				evidence: "executed",
				from,
				method:
					"scripts/rebuild/35-inherited-bump.ts against a blobless clone of ghostty-org/ghostty",
				retired: result.retired,
				to,
				undisposed: findings.length,
			}),
		);
	}
	const tail = `from=${from.slice(0, 12)} to=${to.slice(0, 12)} changed=${counts.changed} renamed=${counts.renamed} removed=${counts.removed} added=${counts.added} retired=${result.retired}`;
	if (findings.length > 0) {
		for (const f of findings) console.log(`FAIL|${f}`);
		console.log(
			`FAIL|upstream-inherited-bump|${tail} findings=${findings.length}`,
		);
		return 1;
	}
	const disposed = result.changes.length;
	console.log(
		`RAN|upstream-inherited-bump|${tail} disposed=${disposed} findings=0`,
	);
	return 0;
}

function main(): void {
	const repo = argValue("--ghostty-repo");
	const to = argValue("--to");
	if (!repo || !to) {
		throw new Error("--ghostty-repo <clone> and --to <revision> are required");
	}
	process.exit(
		runBump({
			repo,
			to,
			from: argValue("--from"),
			manifest: repoPath(argValue("--manifest") ?? MANIFEST_TSV),
			dispositions: repoPath(argValue("--dispositions") ?? DISPOSITIONS_TSV),
			template: process.argv.includes("--template"),
			record: process.argv.includes("--record"),
		}),
	);
}

if (import.meta.main) main();
