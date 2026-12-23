// Give each pending acceptance row what it waits for, and pass the rows that a
// test of this checkout proves (`_docs/16-rebuild.md` → What a row waits for).
// `lib/row-waits.ts` holds the table.
//
// Usage:
//   bun scripts/rebuild/124-row-waits.ts [--check | --release]
//   bun scripts/rebuild/124-row-waits.ts --native <capture.json>[,<capture.json>] --commit <sha>
//
// `--release` is `--check` that also fails while a row waits for a run, a suite or
// a person that can come before the release; publish mode of /update-yen runs it.
// `--native` reads the captures of `50-native-lanes.ts`, writes the suites that
// passed and the outcome of each lane to `rebuild/native-lanes.json`, and ends
// each wait for one of them. Each capture must be of a run that passed on the
// sources of this tree, and the commit must hold those sources.
// Run it after every other generator that writes an entry set.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import { argValue, git, REPO_ROOT, run } from "./lib/host";
import { hostInputPaths, hostInputs } from "./lib/host-inputs";
import { captureProblems, type LaneCapture } from "./lib/native-lanes";
import {
	NATIVE_RECORD,
	nativeRecord,
	openBeforeRelease,
	rowWaitFindings,
	waitWrites,
} from "./lib/row-waits";

/** The captures, when each is of a run that passed on the sources with the digest `inputs`. */
export function passedCaptures(paths: string, inputs: string): LaneCapture[] {
	const captures = paths
		.split(",")
		.map((p) => JSON.parse(readFileSync(p, "utf8")) as LaneCapture);
	const read = (path: string) => readFileSync(join(REPO_ROOT, path), "utf8");
	const problems = captures.flatMap((c) =>
		[
			...(c.host_inputs === inputs ? [] : ["ran on other sources"]),
			...captureProblems(c, read),
		].map((p) => `${c.lane}: ${p}`),
	);
	if (problems.length > 0) throw new Error(problems.join("; "));
	return captures;
}

function writeNative(paths: string): void {
	const inputs = hostInputs(REPO_ROOT).sha256;
	const captures = passedCaptures(paths, inputs);
	const commit = git(["rev-parse", "--verify", argValue("--commit") ?? ""]);
	const sources = hostInputPaths(REPO_ROOT);
	if (run("git", ["diff", "--quiet", commit, "--", ...sources]).status !== 0)
		throw new Error(
			`the app's sources at ${commit} are not those of this tree`,
		);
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
	const release = process.argv.includes("--release");
	const findings = rowWaitFindings(rows, REPO_ROOT);
	if (release) findings.push(...openBeforeRelease(rows));
	for (const { path, text } of writes) {
		if (!release && !process.argv.includes("--check")) writeChecked(path, text);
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
