// The judge table of the entry-sessions (ESS) rows that the runtime captures
// do not judge (`_docs/16-rebuild.md` → Session contracts and faults in the
// guest): each row names the session-case runs and facts that judge it,
// with the control of each family, or what it waits for and why. Only this
// generator changes those rows' status, evidence, candidate evidence and
// notes; a failing fact keeps a row pending, because a fail goes to the lead
// before it reaches a row file.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJsonl, type Row } from "../../lib/rebuild-data";
import { caseFindings, caseRows, readCases } from "./guest-sessions-check";
import {
	AWAITING,
	KILLED_CAUSE,
	SESSION_RUNS,
	SESSIONS_DIR,
} from "./guest-sessions-plan";
import { readPins } from "./guest-survival-check";
import { readHandRecord, seenEnds } from "./hand-record";
import type { Ends } from "./release-gates";

export const ESS_FILE = "rebuild/rows/entry-sessions.jsonl";

/** What a row that no record can judge yet waits for. */
export const WAITS = [
	"a person",
	"another signed identity",
	"a guest run that is not coded",
] as const;
export type Wait = (typeof WAITS)[number];

/** The facts of one run that judge a row; no facts means the run's record must stand, as a control's does. */
export interface EssBy {
	run: string;
	facts: string[];
	/** Only these sessions' facts; all when absent. */
	sessions?: string[];
}

export interface EssJudge {
	by: EssBy[];
	/**
	 * What a person must see, with the step of the sitting; the row stays
	 * pending until the hand record holds it, and `by` judges the other half.
	 */
	waits?: { for: Wait; reason: string; person: string };
	/** An authored remark the row keeps after its outcome. */
	remark?: string;
}

/** A rows file and the table that judges some of its rows from the session records. */
export interface SessionRows {
	file: string;
	judges: Record<string, EssJudge>;
}

/** One row of the session-case rows (SCF) as the judgment reads it. */
export interface ScfRow {
	run: string;
	session: string;
	stage: string;
	fact: string;
	result: string;
	cause: string;
	observed: string;
	record: string;
}

export interface EssOutcome {
	status: "pass" | "pending";
	evidence: "executed" | "source-inspected";
	candidate_evidence: string | null;
	notes: string;
}

const OPS = "se-ops-candidate";
const OPS_CONTROL = { run: "se-ops-control", facts: [] };
const LOOP = "se-cli-loopback";
const LOOP_CONTROL = { run: "se-cli-loopback-control", facts: [] };
const RELAUNCH_CONTROL = { run: "se-relaunch-control", facts: [] };
const REAPER = "se-reaper-restart";
const REAPER_CONTROL = { run: "se-reaper-restart-control", facts: [] };
const SURVIVAL = ["daemon", "shell", "trap", "counter", "client"];

const ops = (...facts: string[]): EssBy[] => [{ run: OPS, facts }, OPS_CONTROL];
const loop = (...facts: string[]): EssBy[] => [
	{ run: LOOP, facts },
	LOOP_CONTROL,
];
const waits = (
	w: Wait,
	reason: string,
	person: string,
	by: EssBy[] = [],
): EssJudge => ({ by, waits: { for: w, reason, person } });

export const ESS_JUDGES: Record<string, EssJudge> = {
	// Judged by the session operations runs (R1).
	"ESS-close-ends-session": { by: ops("close-ends") },
	"ESS-close-then-quit-ends-session": { by: ops("quit-ends") },
	"ESS-dead-session-gets-fresh-shell": { by: ops("fresh-shell") },
	"ESS-owner-record": { by: ops("owner-rewritten") },
	"ESS-preference-read-at-pane-creation": {
		by: [
			{ run: OPS, facts: ["new-tab-ephemeral"] },
			{ run: OPS, facts: SURVIVAL, sessions: ["p"] },
			OPS_CONTROL,
		],
	},
	"ESS-split-gets-own-session": { by: ops("own-session") },
	"ESS-undo-close-keeps-session": { by: ops("undo-keeps") },
	"ESS-reaper-runs-only-with-preference": waits(
		"another signed identity",
		"The row needs the verify copy (com.yenchat.yenverify) with the preference off beside a release-identity session; the run observes a copy with the preference off that never ends another copy's orphan.",
		"step 6 of the sitting: with YENVerify's own check at 10 seconds, see YEN's sessions still listed",
		ops("reaper-off"),
	),
	// Judged by the upgrade with one daemon killed (R2).
	"ESS-upgrade-restores-old-session": {
		by: [
			{
				run: "se-upgrade-killone",
				facts: [...SURVIVAL, "fresh-shell", "layout"],
			},
			RELAUNCH_CONTROL,
		],
	},
	// Judged by the loopback SSH runs (R3).
	"ESS-loopback-peer": {
		by: loop("failure-classes", "user-config", "list-detached", "reattach"),
	},
	"ESS-remote-attach-never-creates": { by: loop("attach-never-creates") },
	"ESS-dead-session-socket": {
		by: loop("young-dead-socket-kept", "old-dead-socket-removed"),
	},
	// Judged by the reaper runs, at the interval and grace scaled by ruling 2.
	"ESS-reaper-ends-orphans-after-grace": {
		by: [{ run: REAPER, facts: ["restarted", "long-quit"] }, REAPER_CONTROL],
	},
	"ESS-orphan-of-other-copy-not-adopted": {
		by: [{ run: REAPER, facts: ["not-adopted"] }, REAPER_CONTROL],
	},
	// Judged by the committed session records.
	"ESS-quit-detaches": {
		by: [{ run: "se-relaunch-candidate", facts: SURVIVAL }, RELAUNCH_CONTROL],
	},
	"ESS-restore-reattaches-same-uuid": {
		by: [
			{
				run: "se-relaunch-candidate",
				facts: ["pane-id", "scrollback", "wrapped-rows"],
			},
			RELAUNCH_CONTROL,
		],
	},
	"ESS-orphan-adoption-after-crash": {
		by: [
			{
				run: "se-limit-candidate",
				facts: [
					"adopted",
					"waits",
					"timed-end",
					"split-windows",
					"daemon",
					"shell",
					"trap",
					"counter",
				],
			},
			{ run: "se-limit-control", facts: [] },
		],
	},
	"ESS-explicit-command-stays-ephemeral": {
		by: [
			{ run: "se-contracts-candidate", facts: ["ephemeral-command"] },
			{ run: "se-contracts-control", facts: [] },
		],
	},
	"ESS-xtversion-in-pre-upgrade-session": {
		by: [{ run: "se-upgrade-killone", facts: ["xtversion"] }, RELAUNCH_CONTROL],
	},
	// A person.
	"ESS-default-on-in-release-identity": waits(
		"a person",
		"A person reads the General pane's switch; the shell and listing half needs a launch with no persistentSessions value.",
		"step 2 of the sitting: after the first launch see 1 attached session and Keep Sessions Running on",
	),
	"ESS-end-all-sessions": waits(
		"a person",
		"Settings > General and its confirmation need clicks.",
		"step 9 of the sitting: with 3 sessions choose End All Sessions…, and see the panes close and the row go",
	),
	"ESS-quick-terminal-reattach": waits(
		"a person",
		"The row opens the Quick Terminal with Ctrl + Backtick, a global key that no run presses.",
		"step 5 of the sitting: quit YEN with a counter in the Quick Terminal, and see it go on after the relaunch",
	),
	// Judged by the zmx build runs: a session 1.313 started, used with the candidate's CLI.
	"ESS-zmx-build-per-session": {
		by: [
			{
				run: "se-zmx-build",
				facts: ["listed", "attached", "killed", "copy-kept", "unnamed-deleted"],
			},
			{ run: "se-zmx-build-control", facts: [] },
		],
	},
	// `119-guest-tests.ts` judges 10 more rows (`GT_JUDGES`), and `lib/row-waits.ts`
	// the rows that a test of this checkout, a native suite or a person check proves.
};

const recordOf = (run: string) => `${SESSIONS_DIR}/${run}.json`;

function described(by: EssBy): string {
	if (by.facts.length === 0) return `${by.run} (the control stands)`;
	const sessions = by.sessions ? `${by.sessions.join(", ")}: ` : "";
	return `${by.run} (${sessions}${by.facts.join(", ")})`;
}

function listed(items: string[]): string {
	if (items.length <= 1) return items.join("");
	return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** Why the named runs do not judge the row yet, or null when every named fact holds. */
function blocked(
	by: EssBy[],
	scf: ScfRow[],
	notStanding: Map<string, string>,
): string | null {
	for (const b of by) {
		const why = notStanding.get(b.run);
		if (why !== undefined) return `${b.run} ${why}.`;
	}
	for (const b of by) {
		const rows = scf.filter(
			(r) =>
				r.run === b.run &&
				(b.sessions === undefined || b.sessions.includes(r.session)),
		);
		for (const fact of b.facts) {
			const mine = rows.filter((r) => r.fact === fact);
			if (mine.length === 0) return `${b.run} has no ${fact} fact.`;
			const bad = mine.find(
				(r) => r.result !== "holds" && r.cause !== KILLED_CAUSE,
			);
			if (bad)
				return `${b.run} ${bad.session}.${bad.stage}.${bad.fact} fails (${bad.observed}); a fail goes to the lead before it reaches this row.`;
		}
	}
	return null;
}

/** The status, evidence and notes the table gives one row. */
export function essJudgment(
	judge: EssJudge,
	scf: ScfRow[],
	notStanding: Map<string, string>,
	seen: Ends = {},
): EssOutcome {
	const out = outcome(judge, scf, notStanding, seen);
	return judge.remark ? { ...out, notes: `${out.notes} ${judge.remark}` } : out;
}

function outcome(
	judge: EssJudge,
	scf: ScfRow[],
	notStanding: Map<string, string>,
	seen: Ends,
): EssOutcome {
	const person = judge.waits && seen[`person: ${judge.waits.person}`];
	const why = blocked(judge.by, scf, notStanding);
	const by = listed(judge.by.map(described));
	const pending = (notes: string): EssOutcome => ({
		status: "pending",
		evidence: "source-inspected",
		candidate_evidence: null,
		notes,
	});
	if (judge.waits && !person) {
		const half =
			judge.by.length === 0
				? ""
				: why === null
					? ` The observed half holds in ${by}.`
					: ` The observed half: ${why}`;
		return pending(
			`Pending: waits for ${judge.waits.for}. ${judge.waits.reason}${half}`,
		);
	}
	if (why !== null) return pending(`Pending: ${why}`);
	return {
		status: "pass",
		evidence: "executed",
		// Each run's own record, as its SCF rows name it; another generator's
		// records live outside the session records' folder.
		candidate_evidence: [
			...new Set(
				judge.by.map(
					(b) => scf.find((r) => r.run === b.run)?.record ?? recordOf(b.run),
				),
			),
			...(person ? [person.file] : []),
		].join(", "),
		notes: [
			...(by ? [`Judged by ${by}.`] : []),
			...(person ? [`Seen by a person at ${person.by}.`] : []),
		].join(" "),
	};
}

/** A rows file with the outcome fields of every row a judge table names; the other rows stay as they are. */
export function judgedText(
	text: string,
	judges: Record<string, EssJudge>,
	scf: ScfRow[],
	notStanding: Map<string, string>,
	seen: Record<string, Ends> = {},
): string {
	const rows = text
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as Row);
	return canonicalJsonl(
		rows.map((row) => {
			const id = String(row.id);
			const judge = judges[id];
			return judge
				? { ...row, ...essJudgment(judge, scf, notStanding, seen[id]) }
				: row;
		}),
	);
}

/** Each declared run whose record does not stand, with the reason. */
export function notStandingOf(
	ids: string[],
	findings: string[],
): Map<string, string> {
	const out = new Map<string, string>();
	for (const run of Object.keys(SESSION_RUNS)) {
		if (!ids.includes(run)) {
			const reason = AWAITING[run];
			out.set(
				run,
				reason ? `awaits its first record: ${reason}` : "has no record",
			);
			continue;
		}
		const n = findings.filter(
			(f) => f.startsWith(`${recordOf(run)}: `) || f.startsWith(`${run}: `),
		).length;
		if (n > 0)
			out.set(run, `has ${n} findings in 99-guest-sessions.ts --check`);
	}
	return out;
}

/** The SCF rows and the runs that do not stand, from the committed session records. */
export function judgedInputs(root: string): {
	scf: ScfRow[];
	notStanding: Map<string, string>;
} {
	const files = readCases(root);
	const rows = caseRows(files);
	const findings = caseFindings(files, rows, readPins(root), []);
	const ids = files.map((f) => (JSON.parse(f.text) as { id: string }).id);
	const scf = rows
		.trim()
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as ScfRow);
	return { scf, notStanding: notStandingOf(ids, findings) };
}

/** A rows file as its judge table and the committed session records give it. */
export function sessionRowsText(
	root: string,
	{ file, judges }: SessionRows,
): string {
	const { scf, notStanding } = judgedInputs(root);
	return judgedText(
		readFileSync(join(root, file), "utf8"),
		judges,
		scf,
		notStanding,
		seenEnds(readHandRecord(root)),
	);
}

/** A finding when a committed rows file differs from what its table gives. */
export function staleSessionRows(root: string, rows: SessionRows): string[] {
	const { file } = rows;
	return readFileSync(join(root, file), "utf8") === sessionRowsText(root, rows)
		? []
		: [`${file} is stale: run bun scripts/rebuild/99-guest-sessions.ts`];
}
