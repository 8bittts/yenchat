// Write the two-pipeline statement (`_docs/16-rebuild.md` → Build
// responsibilities) to `rebuild/duties/two-pipelines.json`: which pipeline
// produces public releases until cutover, how each input class reaches both
// pipelines, and the steps of a vendor bump and of a shipping fix. Every
// citation resolves to exactly one line of a tracked file, or the run fails; a step
// that cites nothing must depend on the tracked host.
//
// The version-and-identity class holds only while its check in
// `duty-holds.ts` passes on every run; a finding fails the run.
//
// Usage: bun scripts/rebuild/48-two-pipelines.ts [--check]

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import { type RepoFiles, repoFiles, versionFindings } from "./lib/duty-holds";
import { type Cite, type DutySource, resolveCite } from "./lib/duty-model";
import {
	INPUT_CLASSES,
	PUBLIC_RELEASES,
	SHIPPING_FIX,
	type Step,
	VENDOR_BUMP,
} from "./lib/duty-pipelines";
import { repoSource } from "./lib/duty-source";
import { REPO_ROOT } from "./lib/host";

export const PIPELINES_RECORD = "rebuild/duties/two-pipelines.json";

const REQUIRED_CLASSES = [
	"inherited-upstream-file",
	"patched-file",
	"resource",
	"vendored-tool",
	"version-and-identity",
	"yen-owned-source",
];

/**
 * Resolve each citation to its one line, and keep the file and line text
 * only: the line number of a backlog or skill file moves with every edit
 * others make, and the text is what the statement rests on.
 */
function cites(list: Cite[], src: DutySource, fatal: string[], where: string) {
	return list.map((c) => {
		const { file, text } = resolveCite(c, src, fatal, where);
		return { file, text };
	});
}

function steps(list: Step[], src: DutySource, fatal: string[], where: string) {
	return list.map((s, i) => {
		if (s.cites.length === 0 && !s.depends_on_tracked_host)
			fatal.push(
				`${where}.${i + 1}|cite|a step that cites nothing must depend on the tracked host`,
			);
		return {
			...s,
			cites: cites(s.cites, src, fatal, `${where}.${i + 1}`),
			n: i + 1,
		};
	});
}

/** The check the version-and-identity class holds on; its findings fail the run. */
export function classChecks(rf: RepoFiles): {
	findings: string[];
	receipts: Record<string, unknown>;
} {
	const version = versionFindings(rf);
	return {
		findings: version.findings,
		receipts: { "version-and-identity": version.receipt },
	};
}

export function statement(
	src: DutySource,
	checks: { findings: string[]; receipts: Record<string, unknown> } = {
		findings: [],
		receipts: {},
	},
): {
	record: Record<string, unknown>;
	fatal: string[];
} {
	const fatal: string[] = [...checks.findings];
	const names = INPUT_CLASSES.map((c) => c.class);
	for (const name of REQUIRED_CLASSES)
		if (!names.includes(name))
			fatal.push(`${name}|missing|the plan names this input class`);
	const classes = INPUT_CLASSES.map((c) => {
		if (c.cites.length === 0)
			fatal.push(`${c.class}|cite|an input class must cite its source`);
		if (c.status === "holds" && c.check_today.startsWith("None"))
			fatal.push(`${c.class}|status|holds with no check`);
		return { ...c, cites: cites(c.cites, src, fatal, c.class) };
	});
	const record = {
		class_checks: checks.receipts,
		depends_on_tracked_host: [
			...classes
				.filter((c) => c.depends_on_tracked_host)
				.map((c) => `input:${c.class}`),
			...VENDOR_BUMP.flatMap((s, i) =>
				s.depends_on_tracked_host ? [`vendor-bump:${i + 1}`] : [],
			),
			...SHIPPING_FIX.flatMap((s, i) =>
				s.depends_on_tracked_host ? [`shipping-fix:${i + 1}`] : [],
			),
		],
		evidence: "source-inspected",
		input_classes: classes,
		public_releases: {
			...PUBLIC_RELEASES,
			cites: cites(PUBLIC_RELEASES.cites, src, fatal, "public-releases"),
		},
		shipping_fix: steps(SHIPPING_FIX, src, fatal, "shipping-fix"),
		status_counts: Object.fromEntries(
			["holds", "missing", "partial"].map((s) => [
				s,
				classes.filter((c) => c.status === s).length,
			]),
		),
		vendor_bump: steps(VENDOR_BUMP, src, fatal, "vendor-bump"),
	};
	return { record, fatal };
}

function main(): void {
	const { record, fatal } = statement(
		repoSource(REPO_ROOT),
		classChecks(repoFiles(REPO_ROOT)),
	);
	for (const f of fatal) console.log(`FAIL|${f}`);
	if (fatal.length > 0) process.exit(1);
	const text = canonicalJson(record);
	const counts = record.status_counts as Record<string, number>;
	const receipt = `classes=${INPUT_CLASSES.length} holds=${counts.holds} partial=${counts.partial} missing=${counts.missing}`;
	if (process.argv.includes("--check")) {
		const p = join(REPO_ROOT, PIPELINES_RECORD);
		const stale = !existsSync(p) || readFileSync(p, "utf8") !== text;
		if (stale) console.log(`FAIL|${PIPELINES_RECORD}|stale`);
		console.log(
			`${stale ? "FAIL" : "RAN"}|two-pipelines|check ${receipt} stale=${stale ? 1 : 0}`,
		);
		process.exit(stale ? 1 : 0);
	}
	writeChecked(PIPELINES_RECORD, text);
	console.log(`RAN|two-pipelines|${receipt} findings=0`);
}

if (import.meta.main) main();
