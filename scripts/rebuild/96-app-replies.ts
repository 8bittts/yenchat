// Compare the terminal query replies of the 1.313 app with sessions off and
// with sessions on (`_docs/16-rebuild.md` → VT core replay → App query
// replies).
//
// The two records are the committed reply probes of `28-guest-run.ts`
// (`app-replies-off`, `app-replies-on`): the release in the guest, sessions
// off and on. The default mode compares them and writes
// `rebuild/vt-replies/comparison.json` and the `app-query-replies` rows;
// `--check` reads the committed records offline, compares again, and fails on
// a broken rule or a stale file.
//
// Usage:
//   bun scripts/rebuild/96-app-replies.ts [--check] [--forbid <user>,<host>]

import { canonicalJson, canonicalJsonl } from "../lib/rebuild-data";
import { forbidFromArgs } from "./17-guest-evaluation";
import { QUERIES } from "./lib/app-replies";
import {
	COMPARISON_RECORD,
	compareReplies,
	ROWS_FILE,
	readRecords,
	recordProblems,
	replyRows,
} from "./lib/app-replies-compare";
import { writeOrCheck } from "./lib/exit-data";
import { REPO_ROOT } from "./lib/host";

function compare(check: boolean): void {
	const records = readRecords(REPO_ROOT);
	const problems = recordProblems(REPO_ROOT, records, forbidFromArgs());
	const result = compareReplies(records);
	const all = [...problems, ...result.problems];
	for (const p of all) console.error(`FAIL|app-replies|${p}`);
	if (all.length > 0) {
		console.error(`FAIL|app-replies|findings=${all.length}`);
		process.exit(1);
	}
	const stale = writeOrCheck(
		REPO_ROOT,
		[
			[COMPARISON_RECORD, canonicalJson(result.record)],
			[ROWS_FILE, canonicalJsonl(replyRows(result))],
		],
		check,
	);
	if (check && stale > 0) {
		console.error(`FAIL|app-replies|stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|app-replies|queries=${QUERIES.length} equal=${result.equal} differences=${result.differences.length} findings=${result.findings} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) compare(process.argv.includes("--check"));
