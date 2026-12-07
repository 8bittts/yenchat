// Manual prerequisites (`_docs/16-rebuild.md` → Phase 1 exit records): one
// `manual-prerequisites` row (MPR) per distinct thing a person, a second Mac
// or hardware must provide before an acceptance row or a reference-skipped
// native test can run.
//
// Each prerequisite names the rows that need it by ID, by check kind, or by a
// phrase in the row's fixture or expected text; `needed_for` is derived from
// the committed rows on every run. The check fails closed when an acceptance
// row whose check is `human` or `hardware` names no prerequisite, when a test
// the reference run skipped names none, when a prerequisite needs no row, and
// when a listed ID does not exist.
//
// Usage: bun scripts/rebuild/73-manual-prerequisites.ts [--check]

import {
	canonicalJson,
	canonicalJsonl,
	type Finding,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { appCommit } from "./60-persisted-state";
import { acceptanceRows, setRows, writeOrCheck } from "./lib/exit-data";
import { REPO_ROOT } from "./lib/host";

export const MPR_ROWS = "rebuild/rows/manual-prerequisites.jsonl";
export const MPR_RECORD = "rebuild/exit/manual-prerequisites.json";
/** The check kinds that always need a person or hardware. */
export const MANUAL_CHECKS = ["hardware", "human"];

export interface Prerequisite {
	key: string;
	prerequisite: string;
	providers: string[];
	agent: "no" | "yes";
	agent_reason: string;
	evidence: string;
	owner: string;
	ids?: string[];
	checks?: string[];
	text?: string[];
	skips?: string[];
}

/** The reviewed prerequisites. `text` and `skips` are case-insensitive regular expressions. */
export const PREREQS: Prerequisite[] = [
	{
		key: "disposable-user",
		prerequisite:
			"A disposable macOS user account or macOS guest with a synthetic home, removed after the run",
		providers: ["operator", "macos-guest"],
		agent: "no",
		agent_reason:
			"Creating and deleting a macOS user needs an administrator password, so the operator creates the account. A Lima macOS guest on the second Mac is measured in rebuild/guest/evaluation.json: about 52 GiB of host disk with the image cache and 4 GiB of memory, and an agent logs it in, installs and launches the app, and resets it with a clone in about a second. What stays manual is one click-through of Setup Assistant in the guest window of the baseline instance; the baseline is then kept stopped and each run starts from a limactl clone. The reference runs (rebuild/guest/runs/, 28-guest-run.ts) then cloned the baseline, pushed a synthetic home, installed, launched, ended and collected 1.313 and deleted the clone without a person, with Setup Assistant left open; only what needs pixels (window contents, the Accessibility prompt answer) still needs the operator.",
		evidence: "executed",
		owner: "_docs/05-infrastructure.md",
		text: ["disposable (macos )?users?"],
	},
	{
		key: "second-mac",
		prerequisite:
			"A second Mac reachable over SSH with a key, where the candidate CLI, zmx and helpers can be staged",
		providers: ["operator", "second-mac"],
		agent: "no",
		agent_reason:
			"The operator types passwords, accepts host keys and owns the second Mac; an agent can run the attach once both Macs are reachable.",
		evidence: "source-inspected",
		owner: "_docs/01-architecture.md",
		text: ["second mac", "second-mac", "remote mac"],
	},
	{
		key: "tailnet",
		prerequisite:
			"Both Macs signed in to the same tailnet, with a policy that lets them reach each other",
		providers: ["operator"],
		agent: "no",
		agent_reason:
			"Signing in to the tailnet and setting its policy needs the operator's account.",
		evidence: "source-inspected",
		owner: "_docs/01-architecture.md",
		text: ["same tailnet"],
	},
	{
		key: "privacy-grants",
		prerequisite:
			"Microphone, speech recognition, accessibility and notification grants for the app or test host under test",
		providers: ["operator"],
		agent: "no",
		agent_reason:
			"macOS asks a person to approve each privacy grant; tests skip rather than prompt, and an agent cannot answer the prompt.",
		evidence: "executed",
		owner: "_docs/11-speech-to-text.md",
		text: [
			"all three permissions",
			"accessibility granted",
			"grant 1\\.313 microphone",
		],
		skips: ["microphone not granted"],
	},
	{
		key: "audio-path",
		prerequisite:
			"A microphone that hears the Mac's own speakers, so `say` can speak a fixed sentence into dictation",
		providers: ["operator"],
		agent: "yes",
		agent_reason:
			"With the grants in place an agent can play `say` and post the dictation key; the room must stay quiet.",
		evidence: "source-inspected",
		owner: "_docs/11-speech-to-text.md",
		text: ["into the microphone"],
	},
	{
		key: "external-display",
		prerequisite:
			"An external display with its own Spaces that a person can unplug and plug in again",
		providers: ["operator"],
		agent: "no",
		agent_reason: "Unplugging a display is a physical act.",
		evidence: "source-inspected",
		owner: "_docs/13-desktop-features.md",
		text: ["external display"],
	},
	{
		key: "voiceover",
		prerequisite:
			"VoiceOver running and a person listening for the announcement",
		providers: ["operator"],
		agent: "no",
		agent_reason:
			"Hearing what VoiceOver speaks needs a person; an accessibility notification observed by a script is a different contract.",
		evidence: "source-inspected",
		owner: "_docs/13-desktop-features.md",
		text: ["voiceover"],
	},
	{
		key: "quiet-host",
		prerequisite:
			"A measurement Mac with no agent session, load below 4.0 and nobody using it during the run",
		providers: ["operator"],
		agent: "no",
		agent_reason: "An agent session is itself the load the budget excludes.",
		evidence: "source-inspected",
		owner: "_docs/09-quality.md",
		ids: ["EWS-key-latency", "EWS-settings-performance"],
	},
	{
		key: "person-judges",
		prerequisite:
			"A person who looks at or acts on the result: the Finder window, the dictation overlay, the password indicator, a notification click, the Shortcuts library or System Settings",
		providers: ["operator"],
		agent: "no",
		agent_reason:
			"The row's check is human: what it compares is what a person sees or does, and the dictation overlay visuals stay with the operator.",
		evidence: "source-inspected",
		owner: "_docs/09-quality.md",
		ids: [
			"EPV-dmg-layout",
			"ESS-password-detection-in-session",
			"EWS-dictation-matrix",
			"EWS-dictation-troubleshooting",
			"UPG-floor.intents.action-key-fallback",
			"UPG-system.delivered-notifications",
			"UPG-system.grants",
		],
	},
	{
		key: "installed-app-quit",
		prerequisite: "The installed /Applications/YEN.app quit for the run",
		providers: ["operator"],
		agent: "no",
		agent_reason:
			"Agents never quit or touch the installed app; the operator quits it.",
		evidence: "source-inspected",
		owner: "_docs/09-quality.md",
		text: ["/applications/yen\\.app quit"],
	},
	{
		key: "unlocked-session",
		prerequisite:
			"An unlocked login session the run may use: the signed copy opens windows on screen and takes key focus",
		providers: ["operator"],
		agent: "no",
		agent_reason:
			"Only the operator can unlock the screen and hand the desktop over; the runtime capture refuses to start while it is locked.",
		evidence: "source-inspected",
		owner: "_docs/05-infrastructure.md",
		checks: ["signed-app"],
	},
	{
		key: "developer-id",
		prerequisite:
			"A Developer ID signed verify copy built with scripts/manual/18-make-verify-copy.sh",
		providers: ["operator"],
		agent: "yes",
		agent_reason:
			"The signing identity is in this Mac's keychain and the script signs without a prompt; a copy with another identity or an ad-hoc signature asks the operator for access again.",
		evidence: "source-inspected",
		owner: "_docs/05-infrastructure.md",
		checks: ["signed-app"],
	},
	{
		key: "sparkle-update",
		prerequisite:
			"A candidate update that 1.313's updater accepts: an appcast and archive signed with the key 1.313 trusts, served to the disposable user only",
		providers: ["operator"],
		agent: "no",
		agent_reason:
			"Signing an update with the release key is the operator's decision, and the plan does not yet say how a test feed is signed and served.",
		evidence: "unverified",
		owner: "_docs/05-infrastructure.md",
		text: ["through sparkle", "sparkle replaces"],
	},
];

interface Target {
	id: string;
	check: string | null;
	text: string;
}

function anyMatch(patterns: string[] | undefined, text: string): boolean {
	return (patterns ?? []).some((pattern) =>
		new RegExp(pattern, "i").test(text),
	);
}

function needs(pre: Prerequisite, target: Target): boolean {
	if (pre.ids?.includes(target.id)) return true;
	if (target.check !== null && pre.checks?.includes(target.check)) return true;
	return anyMatch(pre.text, target.text);
}

function targetsOf(acceptance: Map<string, Row>): Target[] {
	return [...acceptance.values()]
		.filter((row) => row.status !== "not-applicable")
		.map((row) => ({
			id: String(row.id),
			check: typeof row.check === "string" ? row.check : null,
			text: `${row.fixture ?? ""} ${row.expected ?? ""}`,
		}));
}

export interface PrereqData {
	commit: string;
	acceptance: Map<string, Row>;
	skipped: Row[];
}

/** The rows, derived from the committed acceptance rows and reference skips. */
export function prerequisiteRows(
	data: PrereqData,
	prereqs: Prerequisite[] = PREREQS,
): Row[] {
	const targets = targetsOf(data.acceptance);
	return prereqs.map((pre) => {
		const fromRows = targets
			.filter((target) => needs(pre, target))
			.map((target) => target.id);
		const fromSkips = data.skipped
			.filter((row) => anyMatch(pre.skips, String(row.reason)))
			.map((row) => String(row.id));
		return {
			agent: pre.agent,
			agent_reason: pre.agent_reason,
			evidence: pre.evidence,
			id: `MPR-${pre.key}`,
			match: {
				checks: pre.checks ?? [],
				ids: pre.ids ?? [],
				skips: pre.skips ?? [],
				text: pre.text ?? [],
			},
			needed_for: [...fromRows, ...fromSkips].sort(),
			owner: pre.owner,
			prerequisite: pre.prerequisite,
			providers: pre.providers,
		};
	});
}

/** Every way the prerequisites can fail to cover the manual rows and the reference skips. */
export function prerequisiteFindings(
	data: PrereqData,
	rows: Row[],
	prereqs: Prerequisite[] = PREREQS,
): Finding[] {
	const named = new Set(rows.flatMap((row) => row.needed_for as string[]));
	const findings: Finding[] = [
		...[...data.acceptance.values()]
			.filter((row) => MANUAL_CHECKS.includes(String(row.check)))
			.filter((row) => !named.has(String(row.id)))
			.map((row) => ({
				where: String(row.id),
				problem: `check ${row.check} names no manual prerequisite`,
			})),
		...data.skipped
			.filter((row) => !named.has(String(row.id)))
			.map((row) => ({
				where: String(row.id),
				problem: "a test the reference skipped names no manual prerequisite",
			})),
		...rows
			.filter((row) => (row.needed_for as string[]).length === 0)
			.map((row) => ({ where: String(row.id), problem: "needed by no row" })),
		...prereqs.flatMap((pre) => authoredFindings(pre, data)),
	];
	if (data.acceptance.size === 0)
		findings.push({ where: "acceptance", problem: "no acceptance rows" });
	return findings;
}

/** An authored prerequisite names only existing rows and explains its agent answer. */
function authoredFindings(pre: Prerequisite, data: PrereqData): Finding[] {
	const where = `MPR-${pre.key}`;
	const findings: Finding[] = (pre.ids ?? [])
		.filter((id) => !data.acceptance.has(id))
		.map((id) => ({ where, problem: `names unknown acceptance row ${id}` }));
	if (pre.agent_reason.trim().length < 20)
		findings.push({ where, problem: "no reason for the agent answer" });
	return findings;
}

export function prerequisiteOutput(
	data: PrereqData,
	rows: Row[],
): { rowsText: string; recordText: string } {
	const rowsText = canonicalJsonl(rows);
	const manual = [...data.acceptance.values()].filter((row) =>
		MANUAL_CHECKS.includes(String(row.check)),
	);
	const record = {
		app_commit: data.commit,
		counts: {
			by_prerequisite: Object.fromEntries(
				rows.map((row) => [
					String(row.id),
					(row.needed_for as string[]).length,
				]),
			),
			manual_acceptance_rows: manual.length,
			prerequisites: rows.length,
			reference_skips: data.skipped.length,
			rows_needing_a_prerequisite: new Set(
				rows.flatMap((row) => row.needed_for as string[]),
			).size,
		},
		operator_only: rows
			.filter(
				(row) =>
					row.agent === "no" &&
					(row.providers as string[]).every((p) => p === "operator"),
			)
			.map((row) => String(row.id)),
		set_digest: sha256(rowsText),
	};
	return { rowsText, recordText: canonicalJson(record) };
}

export function readPrereqData(root: string): PrereqData {
	return {
		commit: appCommit(root),
		acceptance: acceptanceRows(root),
		skipped: setRows(root, "native-tests-not-executed").filter(
			(row) => row.result === "skipped",
		),
	};
}

function main(): void {
	const check = process.argv.includes("--check");
	const data = readPrereqData(REPO_ROOT);
	const rows = prerequisiteRows(data);
	const findings = prerequisiteFindings(data, rows);
	for (const finding of findings)
		console.error(`FAIL ${finding.where}: ${finding.problem}`);
	const output = prerequisiteOutput(data, rows);
	const stale = writeOrCheck(
		REPO_ROOT,
		[
			[MPR_ROWS, output.rowsText],
			[MPR_RECORD, output.recordText],
		],
		check,
	);
	const manual = [...data.acceptance.values()].filter((row) =>
		MANUAL_CHECKS.includes(String(row.check)),
	).length;
	const receipt = `prerequisites=${rows.length} manual_rows=${manual} reference_skips=${data.skipped.length} findings=${findings.length}`;
	if (findings.length > 0 || (check && stale > 0)) {
		console.error(`FAIL|manual-prerequisites|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|manual-prerequisites|${receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
