// Write the acceptance budget set and its record (`_docs/16-rebuild.md` →
// Acceptance budgets) from the budget definitions and the committed run files
// under rebuild/budget-runs/. --check writes nothing and fails when the
// committed files differ from the derivation.
//
// Usage: bun scripts/rebuild/89-budget-record.ts [--check]
// Prints RAN|budget-record|stage=<harness|partial|incomplete|measured> rows=<n> measured=<n> inconclusive=<n> blocked=<n> pending=<n> waived=<n> findings=0,
// or one FAIL line per finding and exit 1.

import { RECORD_PATH } from "./lib/budget-model";
import {
	committedFindings,
	deriveBudgets,
	ROWS_PATH,
} from "./lib/budget-record";
import { writeChecked } from "./lib/checked-write";
import { REPO_ROOT } from "./lib/host";

function main(): void {
	const derived = deriveBudgets(REPO_ROOT);
	const findings = [...derived.findings];
	if (process.argv.includes("--check"))
		findings.push(...committedFindings(REPO_ROOT, derived));
	for (const finding of findings) console.error(`FAIL ${finding}`);
	const record = JSON.parse(derived.recordText) as {
		stage: string;
		counts: Record<string, number>;
	};
	const c = record.counts;
	const receipt = `stage=${record.stage} rows=${derived.rows.length} measured=${c.measured} inconclusive=${c.inconclusive} blocked=${c.blocked} pending=${c.pending} waived=${c.waived} findings=${findings.length}`;
	if (findings.length > 0) {
		console.error(`FAIL|budget-record|${receipt}`);
		process.exit(1);
	}
	if (!process.argv.includes("--check")) {
		writeChecked(ROWS_PATH, derived.rowsText);
		writeChecked(RECORD_PATH, derived.recordText);
	}
	console.log(`RAN|budget-record|${receipt}`);
}

main();
