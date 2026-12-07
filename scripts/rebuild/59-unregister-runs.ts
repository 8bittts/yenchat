// Record the real runs of 24-clean-root, 27-offline-rebuild and
// 82-budget-build with their unregister step (`_docs/16-rebuild.md` →
// Unregister runs), and check the record offline.
//
// Usage:
//   bun scripts/rebuild/59-unregister-runs.ts --sample --script <24|27|82> --work <dir> --scratch <dir> [--out <file>]
//     Reads lsregister -dump (read-only) and prints, or writes to --out, the
//     records under the work folder and the scratch folder, the records at the
//     installed app's path, the tree's commit and the digests of the run's
//     sources. Paths stay in the sample; the record keeps counts only.
//   bun scripts/rebuild/59-unregister-runs.ts --record --script <24|27|82> --log <run log> --before <sample> --after <sample> --removed <sample> [--during <samples file>]
//     Adds or replaces that script's run in rebuild/build/unregister-runs.json
//     and rewrites rebuild/rows/unregister-runs.jsonl.
//   bun scripts/rebuild/59-unregister-runs.ts --check
//     Writes nothing; fails on each finding of lib/unregister-runs.ts.
// Prints RAN|unregister-runs|... or FAIL and exit 1.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { canonicalJson, machinePrivacyContext } from "../lib/rebuild-data";
import { LSREGISTER } from "./lib/app-registration";
import { writeChecked } from "./lib/checked-write";
import { argValue, git, REPO_ROOT } from "./lib/host";
import {
	countUnder,
	entryFrom,
	fileDigest,
	parseRunLog,
	pathCount,
	RECORD_PATH,
	ROWS_PATH,
	RULE,
	type RunSamples,
	recordFindings,
	rowsText,
	type Sample,
	SCRIPTS,
	sampleProblems,
	sourcesOf,
	type UnregisterRecord,
} from "./lib/unregister-runs";

const INSTALLED_APP = "/Applications/YEN.app";

function need(flag: string): string {
	const v = argValue(flag);
	if (!v) throw new Error(`${flag} is required`);
	return v;
}

function scriptArg(): string {
	const script = need("--script");
	if (!SCRIPTS[script]) throw new Error(`--script must be one of 24, 27, 82`);
	return script;
}

function readDump(): string {
	const r = spawnSync(LSREGISTER, ["-dump"], {
		encoding: "utf8",
		maxBuffer: 1024 * 1024 * 1024,
	});
	const text = r.stdout ?? "";
	if (r.status !== 0 || pathCount(text) === 0)
		throw new Error(`lsregister -dump: exit ${r.status}, no bundle path read`);
	return text;
}

function sourceDigests(script: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const path of sourcesOf(script)) {
		const d = fileDigest(REPO_ROOT, path);
		if (!d) throw new Error(`${path} is missing`);
		out[path] = d;
	}
	return out;
}

function sampleMode(): void {
	const script = scriptArg();
	const work = need("--work");
	const scratch = realpathSync(need("--scratch"));
	// The work folder may not exist yet (before the run) or any more (after removal).
	const workPath = existsSync(work) ? realpathSync(work) : work;
	const dump = readDump();
	const sample: Sample = {
		script,
		commit: git(["rev-parse", "HEAD"]),
		sources: sourceDigests(script),
		work: countUnder(dump, workPath),
		scratch: countUnder(dump, scratch),
		installed_app: countUnder(dump, INSTALLED_APP),
		dump_paths: pathCount(dump),
		work_path: workPath,
		scratch_path: scratch,
	};
	const text = `${JSON.stringify(sample)}\n`;
	const out = argValue("--out");
	if (out) writeFileSync(out, text);
	console.log(
		`RAN|unregister-sample|script=${script} work=${sample.work} scratch=${sample.scratch} installed_app=${sample.installed_app} dump_paths=${sample.dump_paths}`,
	);
}

function readSample(flag: string): Sample {
	return JSON.parse(readFileSync(need(flag), "utf8")) as Sample;
}

/** The samples taken during the run, one JSON sample per line. */
function during(path: string | undefined): Sample[] {
	if (!path) return [];
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((l) => l.trim().length > 0)
		.map((l) => JSON.parse(l) as Sample);
}

function readRecord(): UnregisterRecord {
	const path = `${REPO_ROOT}/${RECORD_PATH}`;
	if (!existsSync(path)) return { evidence: "executed", rule: RULE, runs: [] };
	return JSON.parse(readFileSync(path, "utf8")) as UnregisterRecord;
}

function recordMode(): void {
	const script = scriptArg();
	const spec = SCRIPTS[script] as (typeof SCRIPTS)[string];
	const run = parseRunLog(readFileSync(need("--log"), "utf8"), spec.receipt);
	const { exit, status } = run;
	if (exit === null || !status)
		throw new Error("the log holds no exit= marker or no receipt line");
	const samples: RunSamples = {
		before: readSample("--before"),
		during: during(argValue("--during")),
		after: readSample("--after"),
		removed: readSample("--removed"),
	};
	const problems = sampleProblems(script, samples);
	if (problems.length > 0) throw new Error(problems.join("; "));
	const entry = entryFrom(script, { ...run, exit, status }, samples);
	const counts = entry.counts;
	const record = readRecord();
	record.runs = [...record.runs.filter((r) => r.script !== script), entry].sort(
		(a, b) => a.script.localeCompare(b.script),
	);
	record.rule = RULE;
	writeChecked(RECORD_PATH, canonicalJson(record));
	writeChecked(ROWS_PATH, rowsText(record));
	console.log(
		`RAN|unregister-runs|recorded=${script} status=${entry.status} exit=${entry.exit} unregistered=${entry.unregistered} remaining=${entry.remaining} work_after=${counts.work_after} runs=${record.runs.length}`,
	);
}

function checkMode(): void {
	const recordPath = `${REPO_ROOT}/${RECORD_PATH}`;
	if (!existsSync(recordPath)) throw new Error(`${RECORD_PATH} is missing`);
	const rowsPath = `${REPO_ROOT}/${ROWS_PATH}`;
	const findings = recordFindings(
		REPO_ROOT,
		readFileSync(recordPath, "utf8"),
		existsSync(rowsPath) ? readFileSync(rowsPath, "utf8") : null,
		machinePrivacyContext(),
	);
	for (const f of findings) console.error(`FAIL ${f}`);
	if (findings.length > 0) {
		console.error(`FAIL|unregister-runs|findings=${findings.length}`);
		process.exit(1);
	}
	const record = JSON.parse(
		readFileSync(recordPath, "utf8"),
	) as UnregisterRecord;
	const removed = record.runs
		.map((r) => `${r.script}:${r.unregistered}`)
		.join(",");
	console.log(
		`RAN|unregister-runs|runs=${record.runs.length} unregistered=${removed} remaining=0 work_after=0 findings=0`,
	);
}

function main(): void {
	if (process.argv.includes("--sample")) sampleMode();
	else if (process.argv.includes("--record")) recordMode();
	else if (process.argv.includes("--check")) checkMode();
	else throw new Error("--sample, --record or --check is required");
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|unregister-runs|${(error as Error).message}`);
		process.exit(1);
	}
}
