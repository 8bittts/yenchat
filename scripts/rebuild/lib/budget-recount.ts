// A named re-judgment of a committed run file, derived without editing it.
// The build run file of the reference was taken under a rule that dropped any
// run whose other work passed 400% of one core at a 3 s poll; that rule
// dropped every run on this Mac. This file states the rule the runs are
// counted under instead, and scripts/rebuild/85-budget-build-recount.ts writes
// the per-run facts it needs (rebuild/budget-runs/build-recount.json).

import type { BudgetRun, Limiter, RunFile } from "./budget-model";

export const RECOUNT_PATH = "rebuild/budget-runs/build-recount.json";

export const RECOUNT_RULE = {
	name: "other-work-recorded",
	taken_under:
		"other-work peak rule: a run during which processes outside the step's own process tree used more than 400% of one core at any 3 s poll was dropped (errors 1, receipt ending dropped=other-work-<n>pct-above-400pct)",
	counted_under:
		"other work is recorded, not judged: run 0 stays the probe and is never reported; every later run is reported, none selected out; a run with any other error still does not count; noise is judged only by a timing row's range against its tolerated regression",
	reason:
		"On the reference Mac the 400% peak was passed in every run, even with every agent idle: system storage and indexing services, media and on-device inference services and one operator process, much of it in reaction to the build's own file churn. Nothing may stop them, so the peak rule measured nothing.",
	probe_index: 0,
} as const;

/** The receipt suffix the peak rule wrote; the only error this rule forgives. */
export const PEAK_RULE_DROP = / dropped=other-work-\d+pct-above-\d+pct$/;

export interface RecountRun {
	index: number;
	other_cpu_start: number | null;
	other_cpu_mean: number;
	other_cpu_peak: number;
	polls: number;
}

export interface Recount {
	rule: typeof RECOUNT_RULE;
	harness: { script: string; sha256: string };
	evidence: "executed";
	source: { path: string; sha256: string; harness_sha256: string };
	inputs: { files: number; sha256: string };
	runs: RecountRun[];
	limiters: Record<string, Limiter>;
}

/** The run counts under the recount rule when its only error is the peak-rule drop. */
export function countsUnderRecount(run: BudgetRun): boolean {
	if (run.index === RECOUNT_RULE.probe_index) return false;
	if (run.errors === 0) return true;
	return run.errors === 1 && PEAK_RULE_DROP.test(run.receipt);
}

/**
 * The run file as the recount rule reads it: the committed bytes stay as
 * they are; this view marks run 0 as the probe, reports every later run,
 * forgives only the peak-rule drop, adds the other-work mean and peak, and
 * takes the limiters derived from run 0's sampler files.
 */
export function recountRunFile(file: RunFile, recount: Recount): RunFile {
	const facts = new Map(recount.runs.map((r) => [r.index, r]));
	return {
		...file,
		runs: file.runs.map((run) => {
			const counts = countsUnderRecount(run);
			const f = facts.get(run.index);
			return {
				...run,
				reported: run.index !== RECOUNT_RULE.probe_index,
				errors: counts ? 0 : Math.max(run.errors, 1),
				...(f
					? {
							other_cpu_mean: f.other_cpu_mean,
							other_cpu_max: f.other_cpu_peak,
						}
					: {}),
			};
		}),
		limiters: recount.limiters,
	};
}
