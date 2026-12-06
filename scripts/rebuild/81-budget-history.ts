// Budget counts from git (`_docs/16-rebuild.md` → Acceptance budgets): owned
// lines of non-product code at app.commit, and per engine bump the upstream
// commits triaged, the VT commits among them and the patch-pipeline files the
// bump commit changed; per zmx source pin bump, the upstream zmx commits.
// Nothing here is a timing. The owned-line count runs --runs times and must
// agree; each bump is one run of the history family.
//
// Usage: bun scripts/rebuild/81-budget-history.ts --work <scratch> --ghostty-repo <clone> --zmx-repo <clone> [--runs 5] [--smoke]
// Prints RAN|budget-history|bumps=<n> zmx_bumps=<n> owned_lines=<n> errors=0, or FAIL and exit 1.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	finishRun,
	newRun,
	parseOptions,
	writeRunFile,
} from "./lib/budget-host";
import {
	type BudgetRun,
	INTERVENTION_GLOBS,
	type Limiter,
	median,
	OWNED_LINE_GLOBS,
	VT_PATHS,
} from "./lib/budget-model";
import { argValue, checkWorkDir, git, mustRun, REPO_ROOT } from "./lib/host";

const SCRIPT = "scripts/rebuild/81-budget-history.ts";
const BUMP_SAMPLE = 20;
const ENGINE_BASELINE = "yen-terminal/.ghostty-baseline";
const ZMX_BASELINE = "yen-terminal/.zmx-baseline";

/** `**` matches any characters, `*` any characters except a slash. */
export function globRegExp(glob: string): RegExp {
	let out = "";
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i] as string;
		if (c === "*" && glob[i + 1] === "*") {
			out += ".*";
			i++;
		} else if (c === "*") out += "[^/]*";
		else out += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
	}
	return new RegExp(`^${out}$`);
}

export function matchesAny(path: string, globs: string[]): boolean {
	return globs.some((g) => globRegExp(g).test(path));
}

/** The owned-line group of a path: the first group whose glob matches, in declaration order. */
export function lineGroup(path: string): string | null {
	for (const [key, globs] of Object.entries(OWNED_LINE_GLOBS))
		if (matchesAny(path, globs)) return key;
	return null;
}

function nonBlankLines(text: string): number {
	return text.split("\n").filter((line) => line.trim().length > 0).length;
}

/** Non-blank lines per owned group at a commit, read from git objects. */
export function ownedLines(commit: string): {
	values: Record<string, number>;
	files: number;
} {
	const paths = git(["ls-tree", "-r", "--name-only", commit]).split("\n");
	const values: Record<string, number> = Object.fromEntries(
		Object.keys(OWNED_LINE_GLOBS).map((k) => [k, 0]),
	);
	let files = 0;
	for (const path of paths) {
		const group = lineGroup(path);
		if (!group) continue;
		const text = mustRun("git", ["show", `${commit}:${path}`]);
		if (text.includes("\u0000")) continue;
		values[group] = (values[group] ?? 0) + nonBlankLines(text);
		files++;
	}
	values["lines-total"] = Object.values(values).reduce((s, v) => s + v, 0);
	return { values, files };
}

function baselineField(
	commit: string,
	file: string,
	field: string,
): string | null {
	try {
		const text = mustRun("git", ["show", `${commit}:${file}`]);
		return new RegExp(`^${field}=([0-9a-f]{40})$`, "m").exec(text)?.[1] ?? null;
	} catch {
		return null;
	}
}

interface Bump {
	commit: string;
	date: string;
	old: string;
	next: string;
	changed: string[];
}

/** Commits reachable from app.commit that moved a baseline's pin, newest first. */
function bumps(appCommit: string, file: string, field: string): Bump[] {
	const out: Bump[] = [];
	for (const line of git([
		"log",
		"--format=%H %cI",
		appCommit,
		"--",
		file,
	]).split("\n")) {
		const [commit, date] = line.split(" ");
		if (!commit || !date) continue;
		const next = baselineField(commit, file, field);
		const old = baselineField(`${commit}^`, file, field);
		if (!next || !old || next === old) continue;
		const changed = git([
			"diff-tree",
			"--no-commit-id",
			"--name-only",
			"-r",
			commit,
		]).split("\n");
		out.push({ commit, date, old, next, changed });
	}
	return out;
}

function countCommits(
	repo: string,
	old: string,
	next: string,
	paths: string[] = [],
): number {
	for (const c of [old, next])
		mustRun("git", ["-C", repo, "cat-file", "-e", `${c}^{commit}`]);
	const args = ["-C", repo, "rev-list", "--count", `${old}..${next}`];
	if (paths.length > 0) args.push("--", ...paths);
	return Number(mustRun("git", args).trim());
}

function engineRuns(
	appCommit: string,
	repo: string,
): { runs: BudgetRun[]; days: number[] } {
	const list = bumps(appCommit, ENGINE_BASELINE, "upstream_commit").slice(
		0,
		BUMP_SAMPLE,
	);
	const runs = list.map((b, i) => {
		const r = newRun(i, true);
		const interventions = b.changed.filter((p) =>
			matchesAny(p, INTERVENTION_GLOBS),
		);
		r.values = {
			"bump-upstream-commits": countCommits(repo, b.old, b.next),
			"bump-vt-commits": countCommits(repo, b.old, b.next, VT_PATHS),
			"bump-patch-interventions": interventions.length,
		};
		return finishRun(
			r,
			`bump ${b.commit.slice(0, 12)} ${b.date.slice(0, 10)} engine ${b.old.slice(0, 12)}..${b.next.slice(0, 12)} zmx_rebuilt=${b.changed.includes(ZMX_BASELINE)}`,
		);
	});
	const times = list.map((b) => Date.parse(b.date)).sort((a, z) => a - z);
	const days = times
		.slice(1)
		.map((t, i) => (t - (times[i] as number)) / 86400000);
	return { runs, days };
}

function zmxRuns(appCommit: string, repo: string, offset: number): BudgetRun[] {
	return bumps(appCommit, ZMX_BASELINE, "source_commit").map((b, i) => {
		const r = newRun(offset + i, true);
		r.values = {
			"bump-zmx-upstream-commits": countCommits(repo, b.old, b.next),
		};
		return finishRun(
			r,
			`zmx pin ${b.commit.slice(0, 12)} ${b.old.slice(0, 12)}..${b.next.slice(0, 12)}`,
		);
	});
}

function lineRuns(
	appCommit: string,
	count: number,
	offset: number,
): BudgetRun[] {
	const runs: BudgetRun[] = [];
	for (let i = 0; i < count; i++) {
		const r = newRun(offset + i, true);
		const { values, files } = ownedLines(appCommit);
		r.values = values;
		runs.push(
			finishRun(r, `owned lines at ${appCommit.slice(0, 12)}: files=${files}`),
		);
	}
	const first = JSON.stringify(runs[0]?.values);
	if (runs.some((r) => JSON.stringify(r.values) !== first))
		throw new Error("owned-line counts differ between runs");
	return runs;
}

function limiters(
	engine: BudgetRun[],
	days: number[],
): Record<string, Limiter> {
	const touched = engine.filter(
		(r) => (r.values["bump-patch-interventions"] ?? 0) > 0,
	).length;
	const cadence = days.length > 0 ? Math.round(median(days) * 10) / 10 : 0;
	const upstream: Limiter = {
		limiter: "upstream commit volume between pins, set by the bump cadence",
		evidence: `${engine.length} bumps; median ${cadence} days between bumps; counted with git rev-list in the upstream clone`,
	};
	const count: Limiter = {
		limiter: "none: a count of tracked files at app.commit, not a timing",
		evidence: "repeated counts from git objects at app.commit were identical",
	};
	return {
		"bump-upstream-commits": upstream,
		"bump-vt-commits": upstream,
		"bump-zmx-upstream-commits": {
			limiter: "upstream zmx releases, which YEN adopts by hand",
			evidence:
				"counted with git rev-list in the zmx clone for every zmx pin bump reachable from app.commit",
		},
		"bump-patch-interventions": {
			limiter:
				"upstream changes that move an overlay anchor, a replaced file or a zmx patch anchor",
			evidence: `${touched} of ${engine.length} bump commits changed a patch-pipeline file`,
		},
		...Object.fromEntries(
			[...Object.keys(OWNED_LINE_GLOBS), "lines-total"].map((k) => [k, count]),
		),
	};
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const opts = parseOptions(process.argv, work);
	const ghostty = argValue("--ghostty-repo");
	const zmx = argValue("--zmx-repo");
	if (!ghostty || !zmx)
		throw new Error("--ghostty-repo and --zmx-repo are required");
	const reference = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as {
		app: { commit: string };
	};
	const app = reference.app.commit;
	const engine = engineRuns(app, ghostty);
	if (engine.runs.length === 0)
		throw new Error("no engine bump reachable from app.commit");
	const zmxBumps = zmxRuns(app, zmx, engine.runs.length);
	const lines = lineRuns(app, opts.runs, engine.runs.length + zmxBumps.length);
	const runs = [...engine.runs, ...zmxBumps, ...lines];
	const notes = [
		`Engine bumps are the latest ${BUMP_SAMPLE} reachable from app.commit; this repository's history starts at the open-source import, so older bumps are not countable.`,
		"Each bump is one run; its load is the host load when it was counted, not when it happened.",
	];
	const path = writeRunFile(
		"history",
		SCRIPT,
		opts,
		runs,
		limiters(engine.runs, engine.days),
		{},
		notes,
	);
	console.log(
		`RAN|budget-history|bumps=${engine.runs.length} zmx_bumps=${zmxBumps.length} owned_lines=${lines[0]?.values["lines-total"]} errors=0 out=${path.startsWith("rebuild/") ? path : "<work>"}`,
	);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|budget-history|${(error as Error).message}`);
		process.exit(1);
	}
}
