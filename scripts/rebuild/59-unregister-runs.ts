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
	type Counts,
	countUnder,
	fileDigest,
	parseRunLog,
	pathCount,
	RECORD_PATH,
	ROWS_PATH,
	RULE,
	type RunEntry,
	recordFindings,
	rowsText,
	SCRIPTS,
	sourcesOf,
	type UnregisterRecord,
} from "./lib/unregister-runs";

const INSTALLED_APP = "/Applications/YEN.app";

interface Sample {
	script: string;
	commit: string;
	sources: Record<string, string>;
	work: number;
	scratch: number;
	installed_app: number;
	dump_paths: number;
	work_path: string;
	scratch_path: string;
}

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

function readSample(flag: string, script: string): Sample {
	const s = JSON.parse(readFileSync(need(flag), "utf8")) as Sample;
	if (s.script !== script)
		throw new Error(`${flag} is a sample of ${s.script}`);
	if (!(s.dump_paths > 0)) throw new Error(`${flag} read no dump`);
	return s;
}

/** The peak and count of the samples taken during the run, one JSON sample per line. */
function during(path: string | undefined, script: string): [number, number] {
	if (!path) return [0, 0];
	const lines = readFileSync(path, "utf8")
		.split("\n")
		.filter((l) => l.trim().length > 0);
	const samples = lines.map((l) => JSON.parse(l) as Sample);
	if (samples.some((s) => s.script !== script || !(s.dump_paths > 0)))
		throw new Error("--during holds a sample of another script or no dump");
	return [Math.max(0, ...samples.map((s) => s.work)), samples.length];
}

function readRecord(): UnregisterRecord {
	const path = `${REPO_ROOT}/${RECORD_PATH}`;
	if (!existsSync(path)) return { evidence: "executed", rule: RULE, runs: [] };
	return JSON.parse(readFileSync(path, "utf8")) as UnregisterRecord;
}

function numberField(
	fields: Record<string, string>,
	key: string,
): number | null {
	const v = fields[key];
	return v !== undefined && /^\d+$/.test(v) ? Number(v) : null;
}

function recordMode(): void {
	const script = scriptArg();
	const spec = SCRIPTS[script] as (typeof SCRIPTS)[string];
	const run = parseRunLog(readFileSync(need("--log"), "utf8"), spec.receipt);
	if (run.exit === null || !run.status)
		throw new Error("the log holds no exit= marker or no receipt line");
	const before = readSample("--before", script);
	const after = readSample("--after", script);
	const removed = readSample("--removed", script);
	if (before.work_path !== after.work_path)
		throw new Error("--before and --after sample other work folders");
	const [peak, n] = during(argValue("--during"), script);
	const counts: Counts = {
		work_before: before.work,
		work_peak_during: peak,
		samples_during: n,
		work_after: after.work,
		work_after_removal: removed.work,
		scratch_before: before.scratch,
		scratch_after: removed.scratch,
		installed_app_before: before.installed_app,
		installed_app_after: removed.installed_app,
	};
	const entry: RunEntry = {
		script,
		file: spec.file,
		builds_app: spec.builds_app,
		status: run.status,
		exit: run.exit,
		unregistered: numberField(run.fields, "unregistered"),
		remaining: numberField(run.fields, "remaining"),
		fields: run.fields,
		counts,
		commit: before.commit,
		sources: before.sources,
	};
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
