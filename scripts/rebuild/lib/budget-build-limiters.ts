// The build family's limiter rule: one sentence per row from the probe run's
// sampler summaries, naming only the build's own processes, plus the
// background in generic words. Used by 82 and by the recount in 85.

import { limiterFrom, type SamplerSummary } from "./budget-host";
import type { Limiter } from "./budget-model";

/** Commands the build steps start, so a limiter never names another program on the host. */
export const BUILD_PROCESSES = [
	"zig",
	"build",
	"swift-frontend",
	"swift-driver",
	"swiftc",
	"xcodebuild",
	"XCBBuildService",
	"clang",
	"ld",
	"libtool",
	"lipo",
	"ibtool",
	"actool",
	"codesign",
	"bash",
	"perl",
	"python3",
	"git",
	"tar",
	"rsync",
	"ditto",
	"cp",
	"sed",
	"awk",
	"grep",
	"find",
	"msgfmt",
	"bun",
];

/** Top-tier (performance) cores of the reference Mac, from reference.json. */
const PERFORMANCE_CORES = 6;

/** The sampler label of each step in run `i`, keyed by the row it times. */
export function stepLabels(i: number): Record<string, string> {
	return {
		"build-cold-app": `cold-app-${i}`,
		"build-cold-zmx": `cold-zmx-${i}`,
		"build-cold-tools": `tools-${i}`,
		"build-warm-app": `warm-app-${i}`,
		"build-warm-zmx": `warm-zmx-${i}`,
		"build-edit-app": `edit-app-${i}`,
		"bump-engine-steps": `bump-${i}`,
	};
}

export type Summaries = Record<string, SamplerSummary | null>;

/**
 * The background beside a step, in generic words: how many processes outside
 * the build held about a full core, and how many top-tier cores that left.
 * No process name is recorded, because the repository is public.
 */
function backgroundNote(summary: SamplerSummary): string {
	const outside = summary.top.filter(
		(t) => !BUILD_PROCESSES.includes(t.command),
	);
	const full = outside.filter((t) => t.cpu_percent_mean >= 80).length;
	const some = outside.filter(
		(t) => t.cpu_percent_mean >= 10 && t.cpu_percent_mean < 80,
	).length;
	return `background: ${full} process(es) outside the build at about a full core and ${some} more above 10%, so the build had ${Math.max(0, PERFORMANCE_CORES - full)} of the ${PERFORMANCE_CORES} top-tier performance cores free`;
}

export function limitersFrom(summaries: Summaries): Record<string, Limiter> {
	const out: Record<string, Limiter> = {};
	for (const [key, summary] of Object.entries(summaries)) {
		if (!summary) continue;
		const l = limiterFrom(summary, BUILD_PROCESSES);
		out[key] = {
			limiter: `${l.limiter}; ${backgroundNote(summary)}`,
			evidence: l.evidence,
		};
	}
	const total = (key: string, parts: string[]) => {
		const named = parts.map((p) => out[p]).filter((l): l is Limiter => !!l);
		if (named.length !== parts.length) return;
		out[key] = {
			limiter: `the sum of its parts: ${parts.map((p, n) => `${p}: ${named[n]?.limiter}`).join("; ")}`,
			evidence: named.map((l) => l.evidence).join(" | "),
		};
	};
	total("build-cold-total", ["build-cold-app", "build-cold-zmx"]);
	total("build-warm-total", ["build-warm-app", "build-warm-zmx"]);
	total("bump-total", ["bump-engine-steps", "build-cold-zmx"]);
	return out;
}
