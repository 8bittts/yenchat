// The claim of BDF-app.kept-latest-pane as a rule over the committed shell
// records of `13-guest-automation.ts`, so a renewed record is judged with no
// value typed from a run (`_docs/16-rebuild.md` → Phase 1 exit records).
//
// The claim: after a pane closes and can no longer be undone, the app can keep
// that pane's terminal, held by the app alone, until it opens more panes; and
// the quit after the cycles times out exactly in the launches whose app still
// holds a closed terminal at the first look of the count before the cycles.
// As a rule over the shell records:
//   - each app has a run that held a closed terminal at the first look, and
//     at least one run held none;
//   - the quit after the cycles timed out in each run that held one at the
//     first look, and ended the app in each run that held none;
//   - the settled count before the cycles kept the pane that the remote case
//     ended (`doomed`), held by the app process and used by none, or nothing;
//   - in each run whose settled count kept it, the count after ten cycles
//     keeps nothing.
// "Held at the first look" reads the terminals the app holds in look 1
// (`before_1`, its second field), against the panes open before the cycles
// (`before.sockets`): the app holds more of them than it has panes. It does
// not read the third field, the held terminals that no child of the app runs
// on, because a closed pane's terminal can still have a child at that look
// and be held by the app alone only later; one 1.313 restart run of the
// earlier build did so from look 6 and timed out. The look names how many
// terminals the app holds, not which: the settled count names the pane when
// it stays. A run can let the terminal go before the count settles and still
// time out, so the settled count does not decide the quit.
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

/** Whether the app held more terminals than its panes at the first look before the cycles. */
function heldFirst(r: ShellRun): boolean {
	const c = cycles(r.seen);
	const held = (c.before_1 ?? "").split("|")[1] ?? "";
	const panes = Number(c["before.sockets"] ?? Number.NaN);
	return held !== "" && held !== "none" && held.split(",").length > panes;
}

export function keptLatestPane(runs: ShellRun[]): RuleResult {
	const kept = runs.filter((r) => KEPT_DOOMED.test(keptBefore(r)));
	const settledNone = runs.filter((r) => keptBefore(r) === "none");
	const held = runs.filter(heldFirst);
	const none = runs.filter((r) => !held.includes(r));
	const problems = [
		...runs
			.filter((r) => !kept.includes(r) && !settledNone.includes(r))
			.map(
				(r) =>
					`${r.name}: the count before the cycles kept ${keptBefore(r)}, not the remote case's pane alone or nothing`,
			),
		...(["release", "candidate"] as const)
			.filter((app) => !held.some((r) => r.app === app))
			.map(
				(app) =>
					`no shell run of the ${app} held the remote case's terminal at the first look`,
			),
		...kept
			.filter((r) => (cycles(r.seen)["middle.kept"] ?? "absent") !== "none")
			.map(
				(r) =>
					`${r.name}: the count after ten cycles kept ${cycles(r.seen)["middle.kept"] ?? "absent"}`,
			),
		...held
			.filter((r) => quit(r) !== "quit-timeout")
			.map(
				(r) =>
					`${r.name}: held the remote case's terminal at the first look, and the quit after the cycles ended by ${quit(r)}`,
			),
		...none
			.filter((r) => quit(r) !== "quit")
			.map(
				(r) =>
					`${r.name}: held no closed terminal at the first look, and the quit after the cycles ended by ${quit(r)}`,
			),
	];
	if (none.length === 0)
		problems.push(
			"no shell run held no closed terminal at the first look, so no quit shows what such a launch does",
		);
	const of = (app: AppKind) =>
		`${held.filter((r) => r.app === app).length} of ${runs.filter((r) => r.app === app).length}`;
	return {
		problems,
		shows: `held at the first look before the cycles: release ${of("release")}, candidate ${of("candidate")}; the quit after the cycles timed out in ${held.filter((r) => quit(r) === "quit-timeout").length} of ${held.length} runs that held it and ended the app in ${none.filter((r) => quit(r) === "quit").length} of ${none.length} that held none`,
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
