// Pin the list of upstream files the tracked host took
// (`_docs/16-rebuild.md` → Upstream tracking for the tracked host) at the
// engine pin of rebuild/reference.json: rebuild/host/inherited-files.tsv,
// which 35 compares with a new upstream revision and 53 holds the host to.
// The pin stays through a bump, because the dispositions accumulate from it.
//
// Usage: bun scripts/rebuild/34-inherited-manifest.ts
//          --ghostty-repo <clone of ghostty-org/ghostty> [--check]
//          [--set <upstream path>=<host file>]... [--drop <upstream path>]...
//
// A host file is a repository path, or `engine` for a file that only the
// engine build uses. A listed file that upstream moved needs a --drop and a
// --set. The clone may be blobless and one commit deep: only its tree is read.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeChecked } from "./lib/checked-write";
import { argValue, REPO_ROOT } from "./lib/host";
import { listTree, resolveCommit } from "./lib/host-git";
import {
	editEntries,
	HOST_SCOPE,
	IN_ENGINE,
	MANIFEST_TSV,
	parseManifestTsv,
	refreshManifest,
	renderManifestTsv,
} from "./lib/host-inherited";
import { REF_TREE } from "./lib/tracked-host";

function argValues(flag: string): string[] {
	return process.argv.flatMap((a, i, all) =>
		a === flag ? [all[i + 1] ?? ""] : [],
	);
}

function enginePin(): string {
	const text = readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8");
	return (JSON.parse(text) as { engine: { commit: string } }).engine.commit;
}

function fail(findings: string[]): void {
	if (findings.length === 0) return;
	for (const f of findings) console.log(`FAIL|inherited-manifest|${f}`);
	process.exit(1);
}

function main(): void {
	const repo = argValue("--ghostty-repo");
	if (!repo)
		throw new Error(
			"--ghostty-repo <clone of ghostty-org/ghostty> is required",
		);
	const pin = resolveCommit(repo, enginePin());
	const tree = listTree(repo, pin, HOST_SCOPE);
	const committed = readFileSync(join(REPO_ROOT, MANIFEST_TSV), "utf8");
	const { entries, findings } = refreshManifest(
		editEntries(
			parseManifestTsv(committed).entries,
			argValues("--set"),
			argValues("--drop"),
		),
		new Map([...tree].map(([path, e]) => [path, e.blob])),
	);
	for (const e of entries)
		if (
			e.host !== IN_ENGINE &&
			!e.host.startsWith(`${REF_TREE}/`) &&
			!existsSync(join(REPO_ROOT, e.host))
		)
			findings.push(`${e.path}: ${e.host} does not exist`);
	const text = renderManifestTsv(pin, entries);
	const check = process.argv.includes("--check");
	if (check && text !== committed) findings.push(`${MANIFEST_TSV}: stale`);
	fail(findings);
	if (!check) writeChecked(MANIFEST_TSV, text);
	console.log(
		`RAN|inherited-manifest|${check ? "check " : ""}revision=${pin.slice(0, 12)} files=${entries.length} findings=0`,
	);
}

if (import.meta.main) main();
