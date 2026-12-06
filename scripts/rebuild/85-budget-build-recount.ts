// The per-run facts the `other-work-recorded` rule needs for the committed
// build run file (`_docs/16-rebuild.md` → Acceptance budgets,
// lib/budget-recount.ts). It reads the scratch step logs and sampler files of
// that family, never edits the run file, and writes
// rebuild/budget-runs/build-recount.json: per run the other-work CPU at start
// (from the run file), its mean and peak over every 3 s poll of the timed
// steps, and the limiters derived from run 0's sampler files by the same rule
// 82 uses. Only numbers and the build's own process names leave the logs.
//
// Usage: bun scripts/rebuild/85-budget-build-recount.ts --logs <work>/budget-build-logs [--smoke --work <scratch>]
// Prints RAN|budget-build-recount|runs=<n> probe_limiters=<n> inputs=<n> errors=0, or FAIL and exit 1.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import {
	limitersFrom,
	type Summaries,
	stepLabels,
} from "./lib/budget-build-limiters";
import { scriptDigest, summarize } from "./lib/budget-host";
import type { RunFile } from "./lib/budget-model";
import {
	RECOUNT_PATH,
	RECOUNT_RULE,
	type Recount,
	type RecountRun,
} from "./lib/budget-recount";
import { writeChecked } from "./lib/checked-write";
import { argValue, REPO_ROOT } from "./lib/host";

const SCRIPT = "scripts/rebuild/85-budget-build-recount.ts";
const RUN_FILE = "rebuild/budget-runs/build.json";

/** Every `BUDGET_OTHER <percent>` poll in a step log. */
function otherPolls(log: string): number[] {
	return [...log.matchAll(/^BUDGET_OTHER (\d+)/gm)].map((m) => Number(m[1]));
}

function runFacts(
	logs: string,
	file: RunFile,
	used: Map<string, string>,
): RecountRun[] {
	return file.runs.map((run) => {
		const polls: number[] = [];
		for (const label of Object.values(stepLabels(run.index))) {
			const path = join(logs, `${label}.log`);
			if (!existsSync(path)) continue;
			const text = readFileSync(path, "utf8");
			used.set(`${label}.log`, sha256(text));
			polls.push(...otherPolls(text));
		}
		if (polls.length === 0)
			throw new Error(`run ${run.index}: no other-work poll in its step logs`);
		const peak = Math.max(...polls);
		if (run.other_cpu_max !== undefined && run.other_cpu_max !== peak)
			throw new Error(
				`run ${run.index}: the logs give peak ${peak}, the run file ${run.other_cpu_max}`,
			);
		return {
			index: run.index,
			other_cpu_start: run.other_cpu_start ?? null,
			other_cpu_mean: Math.round(
				polls.reduce((s, v) => s + v, 0) / polls.length,
			),
			other_cpu_peak: peak,
			polls: polls.length,
		};
	});
}

/** Limiters from the probe run's sampler files, by the rule 82 uses. */
function probeLimiters(
	logs: string,
	file: RunFile,
	used: Map<string, string>,
): Summaries {
	const probe = file.runs.find((r) => r.index === RECOUNT_RULE.probe_index);
	if (!probe) throw new Error("the run file has no probe run");
	const summaries: Summaries = {};
	for (const [key, label] of Object.entries(stepLabels(probe.index))) {
		const path = join(logs, `sampler-${label}.txt`);
		if (!existsSync(path)) throw new Error(`no sampler file for ${label}`);
		const text = readFileSync(path, "utf8");
		used.set(`sampler-${label}.txt`, sha256(text));
		const seconds = probe.values[key];
		if (seconds === undefined) throw new Error(`the probe has no ${key}`);
		summaries[key] = summarize(text, seconds);
	}
	return summaries;
}

function main(): void {
	const logs = argValue("--logs");
	if (!logs || !existsSync(logs)) throw new Error("--logs <dir> is required");
	const text = readFileSync(join(REPO_ROOT, RUN_FILE), "utf8");
	const file = JSON.parse(text) as RunFile;
	const used = new Map<string, string>();
	const runs = runFacts(logs, file, used);
	const limiters = limitersFrom(probeLimiters(logs, file, used));
	const inputs = [...used]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([name, digest]) => `${name} ${digest}`)
		.join("\n");
	const record: Recount = {
		rule: RECOUNT_RULE,
		harness: { script: SCRIPT, sha256: scriptDigest(SCRIPT) },
		evidence: "executed",
		source: {
			path: RUN_FILE,
			sha256: sha256(text),
			harness_sha256: file.harness.sha256,
		},
		inputs: { files: used.size, sha256: sha256(inputs) },
		runs,
		limiters,
	};
	const out = canonicalJson(record);
	const smoke = process.argv.includes("--smoke");
	if (smoke) {
		const work = argValue("--work");
		if (!work) throw new Error("--smoke needs --work");
		writeFileSync(join(work, "build-recount.json"), out);
	} else writeChecked(RECOUNT_PATH, out);
	console.log(
		`RAN|budget-build-recount|runs=${runs.length} probe_limiters=${Object.keys(limiters).length} inputs=${used.size} logs_in_dir=${readdirSync(logs).length} errors=0`,
	);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|budget-build-recount|${(error as Error).message}`);
		process.exit(1);
	}
}
