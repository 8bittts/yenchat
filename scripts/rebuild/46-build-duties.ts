// Write the build-responsibility ledger (`_docs/16-rebuild.md` → Build
// responsibilities): one `BRS` row per responsibility of the reference
// pipeline, with the step that produces it, its inputs, the bundle paths it
// writes, the checks that guard it and what the tracked host must provide.
// Every `BND` row is claimed by exactly one `BRS` row, or the run fails.
//
// Usage: bun scripts/rebuild/46-build-duties.ts [--check]

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, canonicalJsonl, sha256 } from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import { DUTIES, HOST_TRANSFER, REQUIRED_KEYS } from "./lib/duty-ledger";
import { buildLedger } from "./lib/duty-model";
import { repoSource } from "./lib/duty-source";
import { REPO_ROOT } from "./lib/host";

export const BRS_FILE = "rebuild/rows/build-duties.jsonl";
export const BRS_RECORD = "rebuild/duties/build-duties.json";

export function outputs(root: string): {
	files: [string, string][];
	fatal: string[];
	summary: Record<string, unknown>;
} {
	const ledger = buildLedger(
		DUTIES,
		REQUIRED_KEYS,
		repoSource(root),
		HOST_TRANSFER,
	);
	const set = canonicalJsonl(ledger.rows);
	const record = {
		...ledger.summary,
		evidence: "source-inspected",
		set_sha256: sha256(set),
	};
	return {
		files: [
			[BRS_FILE, set],
			[BRS_RECORD, canonicalJson(record)],
		],
		fatal: ledger.fatal,
		summary: ledger.summary,
	};
}

function main(): void {
	const { files, fatal, summary } = outputs(REPO_ROOT);
	for (const f of fatal) console.log(`FAIL|${f}`);
	if (fatal.length > 0) process.exit(1);
	if (process.argv.includes("--check")) {
		const stale = files.filter(([path, text]) => {
			const p = join(REPO_ROOT, path);
			return !existsSync(p) || readFileSync(p, "utf8") !== text;
		});
		for (const [path] of stale) console.log(`FAIL|${path}|stale`);
		console.log(
			`${stale.length === 0 ? "RAN" : "FAIL"}|build-duties|check rows=${summary.rows} stale=${stale.length}`,
		);
		process.exit(stale.length === 0 ? 0 : 1);
	}
	for (const [path, text] of files) writeChecked(path, text);
	console.log(
		`RAN|build-duties|rows=${summary.rows} bundle_paths=${summary.bundle_paths} claimed_once=${summary.claimed_once} without_check=${summary.rows_without_check} findings=0`,
	);
}

if (import.meta.main) main();
