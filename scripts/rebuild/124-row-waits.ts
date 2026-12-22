// Give each pending acceptance row what it waits for, and pass the rows that a
// test of this checkout proves (`_docs/16-rebuild.md` → What a row waits for).
// `lib/row-waits.ts` holds the table.
//
// Usage:
//   bun scripts/rebuild/124-row-waits.ts [--check]
//   bun scripts/rebuild/124-row-waits.ts --native <capture.json>[,<capture.json>] --commit <sha>
//
// `--native` reads the captures of `50-native-lanes.ts`, writes the suites that
// passed and the outcome of each lane to `rebuild/native-lanes.json`, and ends
// each wait for one of them. The commit must hold the sources of this tree.
// Run it after every other generator that writes an entry set.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import { argValue, git, REPO_ROOT, run } from "./lib/host";
import { hostInputPaths, hostInputs } from "./lib/host-inputs";
import {
	NATIVE_RECORD,
	nativeRecord,
	rowWaitFindings,
	waitWrites,
} from "./lib/row-waits";

function writeNative(paths: string): void {
	const commit = git(["rev-parse", "--verify", argValue("--commit") ?? ""]);
	const captures = paths
		.split(",")
		.map((p) => JSON.parse(readFileSync(p, "utf8")));
	const sources = hostInputPaths(REPO_ROOT);
	if (run("git", ["diff", "--quiet", commit, "--", ...sources]).status !== 0)
		throw new Error(
			`the app's sources at ${commit} are not those of this tree`,
		);
	const inputs = hostInputs(REPO_ROOT).sha256;
	writeChecked(
		NATIVE_RECORD,
		canonicalJson(nativeRecord(commit, inputs, captures)),
	);
}

function main(): void {
	const native = argValue("--native");
	if (native) writeNative(native);
	const writes = waitWrites(REPO_ROOT);
	const rows = writes.flatMap((w) => w.rows);
	const findings = rowWaitFindings(rows, REPO_ROOT);
	for (const { path, text } of writes) {
		if (!process.argv.includes("--check")) writeChecked(path, text);
		else if (readFileSync(join(REPO_ROOT, path), "utf8") !== text)
			findings.push(
				`${path} is stale: run bun scripts/rebuild/124-row-waits.ts`,
			);
	}
	for (const f of findings) console.error(`FAIL ${f}`);
	const pending = rows.filter((r) => r.status === "pending");
	const only = (kind: string) =>
		pending.filter((r) =>
			(r.waits_for as string[]).every((w) => w.startsWith(kind)),
		).length;
	const receipt = `rows=${rows.length} pending=${pending.length} suite_only=${only("suite")} run_only=${only("run")} person=${pending.filter((r) => (r.waits_for as string[]).some((w) => w.startsWith("person"))).length} findings=${findings.length}`;
	if (findings.length > 0) {
		console.error(`FAIL|row-waits|${receipt}`);
		process.exit(1);
	}
	console.log(`RAN|row-waits|${receipt}`);
}

if (import.meta.main) main();
