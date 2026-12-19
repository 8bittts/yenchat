// The claim of BDF-app.kept-latest-pane as a rule over the committed shell
// records of `13-guest-automation.ts`, so a renewed record is judged with no
// value typed from a run (`_docs/16-rebuild.md` → Phase 1 exit records).
//
// The claim: after a pane closes and can no longer be undone, the app can keep
// that pane's terminal, held by the app alone, until it opens more panes.
// As a rule over the shell records:
//   - some shell run held a closed terminal at the first look before the
//     cycles;
//   - the settled count before the cycles kept the pane that the remote case
//     ended (`doomed`), held by the app process and used by none, or nothing;
//   - in each run whose settled count kept it, the count after ten cycles
//     keeps nothing.
// "Held at the first look" reads the terminals the app holds in look 1
// (`before_1`, its second field), against the panes open before the cycles
// (`before.sockets`): the app holds more of them than it has panes. It does
// not read the third field, the held terminals that no child of the app runs
// on, because a closed pane's terminal can still have a child at that look
// and be held by the app alone only later. The look names how many
// terminals the app holds, not which: the settled count names the pane when
// it stays.
// The quit after the cycles is no part of the claim. A missed quit comes from
// zmx's unbounded output queues while App Nap slows the app, in 1.313 and in
// candidates before 1aeb122c (the unbounded-zmx-queue cause of
// `lib/guest-auto-check.ts`); one such run missed its quit with no held
// terminal, so a held terminal is not needed for a missed quit. The re-arm diagnostics observe the hold at quit separately.
// They do not isolate its effect on quit time.
// How long the next pane took to open is no part of the claim either: a
// renewed run that kept the pane opened its first cycle pane faster than one
// that kept nothing.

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
	const problems = [
		...runs
			.filter((r) => !kept.includes(r) && !settledNone.includes(r))
			.map(
				(r) =>
					`${r.name}: the count before the cycles kept ${keptBefore(r)}, not the remote case's pane alone or nothing`,
			),
		...kept
			.filter((r) => (cycles(r.seen)["middle.kept"] ?? "absent") !== "none")
			.map(
				(r) =>
					`${r.name}: the count after ten cycles kept ${cycles(r.seen)["middle.kept"] ?? "absent"}`,
			),
	];
	if (held.length === 0)
		problems.push(
			"no shell run held the remote case's terminal at the first look before the cycles",
		);
	const cleared = kept.filter(
		(r) => (cycles(r.seen)["middle.kept"] ?? "absent") === "none",
	).length;
	const of = (app: AppKind) =>
		`${held.filter((r) => r.app === app).length} of ${runs.filter((r) => r.app === app).length}`;
	return {
		problems,
		shows: `held at the first look before the cycles: release ${of("release")}, candidate ${of("candidate")}; the settled count before the cycles kept the remote case's pane in ${kept.length} of ${runs.length} runs, and the count after ten cycles kept nothing in ${cleared === kept.length ? "each of them" : `${cleared} of them`}`,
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
