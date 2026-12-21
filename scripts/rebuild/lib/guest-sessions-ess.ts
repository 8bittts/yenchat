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

export const ESS_FILE = "rebuild/rows/entry-sessions.jsonl";

/** What a row that no record can judge yet waits for. */
export const WAITS = [
	"a person",
	"the tools base",
	"the second Mac",
	"another signed identity",
	"the candidate build that carries 2.000",
	"a guest run that is not coded",
	"a guest probe of the window names",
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
	/** A row that stays pending names what it waits for; `by` then judges only the half a run observes. */
	waits?: { for: Wait; reason: string };
	/** An authored remark the row keeps after its outcome. */
	remark?: string;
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
const waits = (w: Wait, reason: string, by: EssBy[] = []): EssJudge => ({
	by,
	waits: { for: w, reason },
});

const TOOLS =
	"The row runs a test of this checkout against the candidate bundle, which needs the guest base with the developer tools.";
const MAPPING =
	"The app's RemoteSessionList mapping is checked by the native tests, which need the guest base with the developer tools.";
const toolsWith = (by: EssBy[]) =>
	waits(
		"the tools base",
		`${MAPPING} The run observes the real exit status through OpenSSH.`,
		by,
	);
const tools = (what: string) => waits("the tools base", `${TOOLS} ${what}`);
/** RemotePanes.open is called only from the palette and the Hosts sidebar, and RemotePanes.prepare honors only a token issued in the process. */
const REMOTE_PANE =
	"A remote pane opens only from the palette or the Hosts sidebar, by a key or a click, and the pane token is one-time and in-process, so no Apple event, action or loopback run opens one.";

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
	// Ruling 3: the observable half is recorded; the row stays pending.
	"ESS-long-socket-path-stays-ephemeral": waits(
		"a person",
		"No run reads the screen, so a person confirms that no error dialog opens.",
		ops("long-path-ephemeral"),
	),
	"ESS-reaper-runs-only-with-preference": waits(
		"another signed identity",
		"The row needs the verify copy (com.yenchat.yenverify) with the preference off beside a release-identity session; the run observes a copy with the preference off that never ends another copy's orphan.",
		ops("reaper-off"),
	),
	// Judged by the upgrade with one daemon killed (R2) and the upgrade run.
	"ESS-upgrade-restores-old-session": {
		by: [
			{ run: "se-upgrade", facts: [...SURVIVAL, "layout"] },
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
	"ESS-stale-socket-parity": { by: loop("stale-parity", "stale-not-live") },
	"ESS-remote-exit-0": toolsWith(loop("list-detached")),
	"ESS-remote-exit-10": toolsWith(loop("failure-classes")),
	"ESS-remote-exit-11": toolsWith(loop("failure-classes")),
	"ESS-remote-exit-12": toolsWith(loop("failure-classes")),
	"ESS-remote-exit-14": toolsWith(loop("attach-never-creates")),
	"ESS-remote-exit-15": toolsWith(loop("failure-classes")),
	"ESS-remote-exit-16": toolsWith(loop("failure-classes")),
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
	"ESS-explicit-command-stays-ephemeral": waits(
		"a person",
		"The palette's file browser action needs a key and a click; the run observes the pane with an explicit command.",
		[
			{ run: "se-contracts-candidate", facts: ["ephemeral-command"] },
			{ run: "se-contracts-control", facts: [] },
		],
	),
	// Ruling (b).
	"ESS-xtversion-in-pre-upgrade-session": waits(
		"the candidate build that carries 2.000",
		"Both apps answer XTVERSION with 1.313, because the candidate's version is set by the release build, so the reply cannot tell which app answered.",
		[{ run: "se-upgrade", facts: ["xtversion"] }, RELAUNCH_CONTROL],
	),
	// A person.
	"ESS-default-on-in-release-identity": waits(
		"a person",
		"A person reads the General pane's switch; the shell and listing half needs a launch with no persistentSessions value.",
	),
	"ESS-end-all-sessions": waits(
		"a person",
		"Settings > General and its confirmation need clicks.",
	),
	"ESS-hosts-action-rows-type-only": waits(
		"a person",
		"Each state row is chosen in the palette by a key or a click.",
	),
	"ESS-hosts-sidebar-section": waits(
		"a person",
		"The background tab, the minimized window and another Space need a person at the screen.",
	),
	"ESS-password-detection-in-session": waits(
		"a person",
		"A person sees the engine's password-input indicator.",
	),
	"ESS-quick-terminal-reattach": waits(
		"a person",
		"The row opens the Quick Terminal with Ctrl + Backtick, a global key that no run presses.",
	),
	"ESS-reconnecting-mark-tab": waits(
		"a person",
		"A person sees the sidebar mark and its tooltip.",
	),
	"ESS-remote-pane-open-or-focus": waits(
		"a person",
		"The session is selected twice from the palette by a key or a click.",
	),
	// The second Mac.
	"ESS-two-mac-end-to-end": waits(
		"the second Mac",
		"The row attaches to a session on a consenting second Mac on the same tailnet.",
	),
	// A guest run that is not coded: each goes to the lead as a question.
	// The lead's ruling on question 1.
	"ESS-quit-skips-remote-pane": waits("a person", REMOTE_PANE),
	"ESS-remote-pane-restore": waits(
		"a person",
		`${REMOTE_PANE} The saved state that restores one is written from such a pane.`,
	),
	"ESS-remote-pane-split-is-local": waits("a person", REMOTE_PANE),
	// Ruling 5.
	"ESS-rollback-after-candidate-state": waits(
		"a guest probe of the window names",
		"se-names-probe reads the app's windows from a pane, by the app's dictionary and by the window server's list, with one normal window and with a bad config line; se-rollback-names and its control, which adds that line before the rollback's launch, tell the Configuration Errors window by its level or its name, and the probe must confirm that shape before the row is judged.",
		[
			{ run: "se-upgrade", facts: [...SURVIVAL, "layout"] },
			RELAUNCH_CONTROL,
			{ run: "se-rollback-names", facts: ["no-config-errors"] },
			{ run: "se-rollback-names-control", facts: [] },
		],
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
	// The tools base.
	"ESS-attach-exit-status": tools("tests/180 runs against the bundle's CLI."),
	"ESS-cli-attach-local": tools("tests/165 runs against the bundle's CLI."),
	"ESS-cli-kill-local": tools("tests/165 runs against the bundle's CLI."),
	"ESS-cli-list": tools("tests/165 runs against the bundle's CLI."),
	"ESS-cli-porcelain": tools("tests/165 runs against the bundle's CLI."),
	"ESS-hosts-intent-only": tools("The native palette tests run it."),
	"ESS-hosts-palette-rows": tools("The native palette tests run it."),
	"ESS-hosts-refresh-cadence": tools("The native store tests run it."),
	"ESS-inherited-zmx-session-dropped": tools(
		"The CLI half runs from a synthetic environment.",
	),
	"ESS-reconnecting-mark-cli": tools("The fake ssh drives it."),
	"ESS-remote-attach-failure-under-login": tools("The fake ssh drives it."),
	"ESS-remote-close-no-confirmation": tools("The native tests run it."),
	"ESS-remote-command-fixed-text": tools("The fake ssh records the argv."),
	"ESS-remote-exit-1": tools("The fake ssh drives it."),
	"ESS-remote-exit-13": tools("The fake ssh drives it."),
	"ESS-remote-exit-17": tools("The fake ssh drives it."),
	"ESS-remote-exit-2": tools("The fake ssh drives it."),
	"ESS-remote-kill-stays-local": tools("The fake ssh drives it."),
	"ESS-remote-pane-labels": tools("The native tests run it."),
	"ESS-remote-pane-wrapper-exit": tools("A fake CLI drives the wrapper."),
	"ESS-remote-reconnect-backoff": tools("The fake ssh drives it."),
	"ESS-remote-signals-clean-up": tools("The fake ssh drives it."),
	"ESS-remote-status-in-band": tools("The fake ssh drives it."),
	"ESS-retry-unreachable-flag": tools("The fake ssh drives it."),
	"ESS-tab-session-state": tools("The native tests run it."),
	"ESS-tailscale-check-approval": tools("The fake ssh drives it."),
	"ESS-tailscale-peer-filter": tools("A synthetic Tailscale status drives it."),
	"ESS-tailscale-states": tools("Fake Tailscale CLIs drive it."),
	"ESS-tailscale-target-resolution": tools(
		"A synthetic status and resolver drive it.",
	),
	"ESS-unusable-record-unreachable": tools(
		"A synthetic session directory drives it.",
	),
	"ESS-zmx-daemon-clean-exit": tools(
		"scripts/manual/36-check-zmx-shutdown.sh runs it.",
	),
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
): EssOutcome {
	const out = outcome(judge, scf, notStanding);
	return judge.remark ? { ...out, notes: `${out.notes} ${judge.remark}` } : out;
}

function outcome(
	judge: EssJudge,
	scf: ScfRow[],
	notStanding: Map<string, string>,
): EssOutcome {
	const why = blocked(judge.by, scf, notStanding);
	const by = listed(judge.by.map(described));
	const pending = (notes: string): EssOutcome => ({
		status: "pending",
		evidence: "source-inspected",
		candidate_evidence: null,
		notes,
	});
	if (judge.waits) {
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
		].join(", "),
		notes: `Judged by ${by}.`,
	};
}

/** The ESS rows file with every judged row's outcome fields from the table. */
export function essText(
	text: string,
	scf: ScfRow[],
	notStanding: Map<string, string>,
): string {
	return judgedText(text, ESS_JUDGES, scf, notStanding);
}

/** A rows file with the outcome fields of every row a judge table names; the other rows stay as they are. */
export function judgedText(
	text: string,
	judges: Record<string, EssJudge>,
	scf: ScfRow[],
	notStanding: Map<string, string>,
): string {
	const rows = text
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as Row);
	return canonicalJsonl(
		rows.map((row) => {
			const judge = judges[String(row.id)];
			return judge ? { ...row, ...essJudgment(judge, scf, notStanding) } : row;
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

/** The ESS rows file that the committed session records give. */
export function essFor(root: string): string {
	const { scf, notStanding } = judgedInputs(root);
	return essText(readFileSync(join(root, ESS_FILE), "utf8"), scf, notStanding);
}

/** A finding when the committed ESS rows differ from what the table gives. */
export function essFindings(root: string): string[] {
	const text = readFileSync(join(root, ESS_FILE), "utf8");
	return text === essFor(root)
		? []
		: [`${ESS_FILE} is stale: run bun scripts/rebuild/99-guest-sessions.ts`];
}
