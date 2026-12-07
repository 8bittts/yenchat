// The freshness rules of the Phase 4 exit inputs (`_docs/16-rebuild.md` →
// Phase 4 exit decision): each input generator's own exported judgment, run
// against the tree at `root`, so a record of another pin or of other sources
// than the tree's fails the exit generator as it fails its own. Each check
// also regenerates the generator's committed rows offline and fails when they
// differ, because the exit rows read those rows.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJsonl, type Finding } from "../../lib/rebuild-data";
import { buildCapabilities } from "../43-capability-assignments";
import { buildTradeoff } from "../44-adapter-tradeoff";
import {
	comparisonOutput,
	readComparisonData,
} from "../74-pane-budget-comparison";
import { decisionOutput, readDecisionData } from "../75-phase1-decision";
import {
	coverageRecord,
	ledgerFindings,
	ledgerRows,
	readLedgerInputs,
} from "../95-vt-pane-ledger";
import {
	compareReplies,
	directProblems,
	readRecords,
	replyRows,
} from "./app-replies-compare";
import {
	BUILD_RECEIPT,
	type BuildReceipt,
	claimRows,
	GUEST_RECORD,
	type GuestRecord,
	guestFindings,
	treeReceiptFindings,
} from "./direct-app";
import { decisionFindings as phase1Findings } from "./exit-decision-outcome";
import {
	ADP_COVERAGE,
	AQR_ROWS,
	CAP_ROWS,
	PHASE1_DECISION,
	PXD_ROWS,
	REHEARSAL,
	TRADEOFF,
	VDA_ROWS,
	VRO_ROWS,
	VRP_ROWS,
	VTP_ROWS,
	ZMX_EXPERIMENT,
	ZMX_OPTIONS,
} from "./phase4-exit-rows";
import { currentBindings } from "./replay-bindings";
import { analyze, RUN_RECORD, type RunRecord } from "./replay-record";
import { inputProblems, readInputs } from "./vt-pane-run";
import {
	type Rehearsal,
	rehearsalProblems,
	rehearsalRows,
	ROWS_FILE as VUR_ROWS,
} from "./vt-update-record";

/** One input generator's rules: its name and the problems it finds at `root`. */
export interface FreshnessCheck {
	script: string;
	problems: (root: string) => string[];
}

const read = (root: string, path: string): string =>
	readFileSync(join(root, path), "utf8");
const json = <T>(root: string, path: string): T =>
	JSON.parse(read(root, path)) as T;

/** A committed file that differs from what its generator writes now. */
function stale(root: string, path: string, text: string): string[] {
	const full = join(root, path);
	return existsSync(full) && readFileSync(full, "utf8") === text
		? []
		: [`${path} differs from what the generator writes from the tree`];
}

function ledger(root: string): string[] {
	const inputs = readLedgerInputs(root);
	return [
		...ledgerFindings(inputs).map((f) => `${f.where}: ${f.problem}`),
		...stale(root, VTP_ROWS, canonicalJsonl(ledgerRows(inputs))),
		...stale(root, ADP_COVERAGE, coverageRecord(inputs)),
	];
}

function replies(root: string): string[] {
	const records = readRecords(root);
	const result = compareReplies(records);
	return [
		...directProblems(root, records, []),
		...result.problems,
		...stale(root, AQR_ROWS, canonicalJsonl(replyRows(result))),
	];
}

function directApp(root: string): string[] {
	const reference = json<{
		libghostty_vt: Parameters<typeof inputProblems>[1];
	}>(root, "rebuild/reference.json");
	const receipt = json<BuildReceipt>(root, BUILD_RECEIPT);
	return [
		...inputProblems(readInputs(root), reference.libghostty_vt),
		...treeReceiptFindings(receipt, readInputs(root), root),
	];
}

function directGuest(root: string): string[] {
	const receipt = json<BuildReceipt>(root, BUILD_RECEIPT);
	const guest = json<GuestRecord>(root, GUEST_RECORD);
	return [
		...guestFindings(guest, receipt, readInputs(root)),
		...stale(root, VDA_ROWS, canonicalJsonl(claimRows(receipt, guest))),
	];
}

function replay(root: string): string[] {
	const record = json<RunRecord>(root, RUN_RECORD);
	const result = analyze(record, undefined, currentBindings(root));
	return [
		...result.problems,
		...stale(root, VRP_ROWS, canonicalJsonl(result.rows)),
		...stale(root, VRO_ROWS, canonicalJsonl(result.openRows)),
	];
}

function rehearsal(root: string): string[] {
	const record = json<Rehearsal>(root, REHEARSAL);
	return [
		...rehearsalProblems(record, readInputs(root)),
		...stale(root, VUR_ROWS, canonicalJsonl(rehearsalRows(record))),
	];
}

function phase1(root: string): string[] {
	const data = readDecisionData(root);
	const committed = json<{ outcome: string }>(root, PHASE1_DECISION);
	return [
		...phase1Findings(committed, data).map((f) => `${f.where}: ${f.problem}`),
		...stale(root, PHASE1_DECISION, decisionOutput(data)),
	];
}

function comparison(root: string): string[] {
	return stale(
		root,
		PXD_ROWS,
		comparisonOutput(readComparisonData(root)).rowsText,
	);
}

function capabilities(root: string): string[] {
	const built = buildCapabilities(root);
	return [...built.problems, ...stale(root, CAP_ROWS, built.rowsText)];
}

function tradeoff(root: string): string[] {
	return stale(root, TRADEOFF, buildTradeoff(root));
}

/** The zmx records must name the release the tree pins. */
function zmx(root: string): string[] {
	const pin = readInputs(root).version;
	return [ZMX_OPTIONS, ZMX_EXPERIMENT]
		.map((path) => ({
			path,
			version: json<{ release?: { version?: string } }>(root, path).release
				?.version,
		}))
		.filter((r) => r.version !== pin)
		.map(
			(r) =>
				`${r.path} names release ${String(r.version)}, and yen-vt/vt-inputs.json pins ${pin}`,
		);
}

export const FRESHNESS_CHECKS: FreshnessCheck[] = [
	{ script: "43-capability-assignments.ts", problems: capabilities },
	{ script: "44-adapter-tradeoff.ts", problems: tradeoff },
	{ script: "66-zmx-options.ts", problems: zmx },
	{ script: "74-pane-budget-comparison.ts", problems: comparison },
	{ script: "75-phase1-decision.ts", problems: phase1 },
	{ script: "76-vt-replay.ts", problems: replay },
	{ script: "77-vt-update-rehearsal.ts", problems: rehearsal },
	{ script: "78-direct-app.ts", problems: directApp },
	{ script: "79-direct-guest.ts", problems: directGuest },
	{ script: "95-vt-pane-ledger.ts", problems: ledger },
	{ script: "96-app-replies.ts", problems: replies },
];

/** Every problem of every check; a check that throws is a problem, never a pass. */
export function freshnessFindings(
	root: string,
	checks: FreshnessCheck[] = FRESHNESS_CHECKS,
): Finding[] {
	const findings: Finding[] = [];
	for (const check of checks) {
		let problems: string[];
		try {
			problems = check.problems(root);
		} catch (error) {
			problems = [`the check cannot run: ${String(error)}`];
		}
		for (const problem of problems)
			findings.push({ where: check.script, problem });
	}
	return findings;
}
