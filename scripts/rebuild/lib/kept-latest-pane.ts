// The claim of BDF-app.kept-latest-pane as a rule over the committed shell
// records of `13-guest-automation.ts`, so a renewed record is judged with no
// value typed from a run (`_docs/16-rebuild.md` → Phase 1 exit records).
//
// The claim: after a pane closes and can no longer be undone, the app can keep
// that pane's terminal, held by the app alone, until it opens more panes; in
// the same launches the app does not end within 30 s of the quit after the
// cycles. As a rule over the shell records:
//   - each app has a run whose count before the cycles kept the pane that the
//     remote case ended (`doomed`), held by the app process and used by none,
//     and every other run kept nothing then;
//   - in each run that kept it, the count after ten cycles keeps nothing;
//   - at least one run kept nothing, the quit after the cycles timed out in
//     each run that kept the pane, and it ended the app in each run that kept
//     nothing.
// How long the next pane took to open is no part of the claim: a renewed run
// that kept the pane opened its first cycle pane faster than one that kept
// nothing.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AUTO_RUNS, RECORDS } from "./guest-auto";
import { AUTO_DIR, type Seen } from "./guest-auto-check";
import type { AppKind } from "./guest-survival";

export interface ShellRun {
	name: string;
	app: AppKind;
	seen: Seen;
}

export interface RuleResult {
	problems: string[];
	/** What the records show, in one line. */
	shows: string;
}

/** A count that kept the remote case's pane, held by the app alone. */
const KEPT_DOOMED =
	/^\d+: pane doomed, session [0-9A-F-]{36}, opened earlier, closed earlier, held by yen \d+ \d+u, used by none$/;

const cycles = (seen: Seen) => seen["au-cycles"] ?? {};
const keptBefore = (r: ShellRun) => cycles(r.seen)["before.kept"] ?? "absent";
const quit = (r: ShellRun) => r.seen["au-end-2"]?.ended_by ?? "absent";

export function keptLatestPane(runs: ShellRun[]): RuleResult {
	const kept = runs.filter((r) => KEPT_DOOMED.test(keptBefore(r)));
	const none = runs.filter((r) => keptBefore(r) === "none");
	const problems = [
		...runs
			.filter((r) => !kept.includes(r) && !none.includes(r))
			.map(
				(r) =>
					`${r.name}: the count before the cycles kept ${keptBefore(r)}, not the remote case's pane alone or nothing`,
			),
		...(["release", "candidate"] as const)
			.filter((app) => !kept.some((r) => r.app === app))
			.map((app) => `no shell run of the ${app} kept the remote case's pane`),
		...kept
			.filter((r) => (cycles(r.seen)["middle.kept"] ?? "absent") !== "none")
			.map(
				(r) =>
					`${r.name}: the count after ten cycles kept ${cycles(r.seen)["middle.kept"] ?? "absent"}`,
			),
		...kept
			.filter((r) => quit(r) !== "quit-timeout")
			.map(
				(r) =>
					`${r.name}: kept the pane, and the quit after the cycles ended by ${quit(r)}`,
			),
		...none
			.filter((r) => quit(r) !== "quit")
			.map(
				(r) =>
					`${r.name}: kept nothing, and the quit after the cycles ended by ${quit(r)}`,
			),
	];
	if (none.length === 0)
		problems.push(
			"no shell run kept nothing, so no quit shows what a launch that kept no pane does",
		);
	const of = (app: AppKind) =>
		`${kept.filter((r) => r.app === app).length} of ${runs.filter((r) => r.app === app).length}`;
	return {
		problems,
		shows: `kept before the cycles: release ${of("release")}, candidate ${of("candidate")}; the quit after the cycles timed out in ${kept.filter((r) => quit(r) === "quit-timeout").length} of ${kept.length} runs that kept it and ended the app in ${none.filter((r) => quit(r) === "quit").length} of ${none.length} that kept nothing`,
	};
}

/** The committed shell records under `root`, each with its app, and the declared ones that are missing. */
export function committedShellRuns(root: string): {
	runs: ShellRun[];
	missing: string[];
} {
	const runs: ShellRun[] = [];
	const missing: string[] = [];
	for (const [name, { run }] of Object.entries(RECORDS)) {
		const decl = AUTO_RUNS[run];
		if (decl?.family !== "shell") continue;
		const path = join(root, AUTO_DIR, `${name}.json`);
		if (!existsSync(path)) {
			missing.push(name);
			continue;
		}
		const record = JSON.parse(readFileSync(path, "utf8")) as { seen: Seen };
		runs.push({ name, app: decl.app, seen: record.seen });
	}
	return { runs, missing };
}

/** The rule's problems on the committed records; a missing record is one. */
export function keptLatestPaneProblems(root: string): string[] {
	const { runs, missing } = committedShellRuns(root);
	return [
		...missing.map((name) => `the shell record ${name} is missing`),
		...keptLatestPane(runs).problems,
	];
}
