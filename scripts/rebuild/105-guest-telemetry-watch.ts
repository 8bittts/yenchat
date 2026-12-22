// The one-hour telemetry watch of the candidate in a disposable guest clone
// (`_docs/16-rebuild.md` → Privacy and reliability in the guest), modeled on
// 104-guest-pane-contracts.ts: one clone of the guest baseline per run and a
// verify copy (com.yenchat.yenverify) made on the host by
// 18-make-verify-copy.sh pushed into it. The guest steps are
// `lib/guest-telemetry-watch.ts`; the record goes to
// `rebuild/guest/telemetry-watch/<run>.json`. Without `--run`, the generator
// writes EPV-no-account-no-telemetry (`WATCH_JUDGES`). It passes only when both
// of its facts hold in `tw-candidate` and both records stand; the control stands
// only when it fails the hour by its length and its stand-in counted a run. A
// failing fact keeps the row pending, because a fail goes to the lead before it
// reaches a row. `lib/row-waits.ts` reads the same records for
// EPV-discovery-on-request, whose other half is a person check.
//
// Usage:
//   bun scripts/rebuild/105-guest-telemetry-watch.ts --run <tw-run> --ssh <target>
//     --work <scratch dir> --forbid <user>,<host> --verify <YENVerify.app>
//   bun scripts/rebuild/105-guest-telemetry-watch.ts            # write the judged EPV row
//   bun scripts/rebuild/105-guest-telemetry-watch.ts --check    # judge the records offline

import {
	factInputs,
	familyMain,
	type RunFamily,
	readRecords,
	signedCommit,
} from "./lib/guest-run-family";
import { EPV_FILE } from "./lib/guest-sessions-epv";
import { type EssJudge, judgedText } from "./lib/guest-sessions-ess";
import {
	judgeWatch,
	readingsOf,
	TW_RECORDS,
	TW_RUNS,
	type WatchRecord,
	watchFindings,
	watchSteps,
} from "./lib/guest-telemetry-watch";

export const WATCH_JUDGES: Record<string, EssJudge> = {
	"EPV-no-account-no-telemetry": {
		by: [
			{ run: "tw-candidate", facts: ["watch-hour", "no-telemetry"] },
			{ run: "tw-control", facts: [] },
		],
	},
};

/** The facts of the watch records, and the runs that do not stand. */
export const watchInputs = (records: WatchRecord[], commit: string) =>
	factInputs(WATCH_FAMILY, records, commit);

/** The EPV rows file with the table's row judged from the watch records. */
export function watchRowsText(
	text: string,
	records: WatchRecord[],
	commit: string,
): string {
	const { scf, notStanding } = watchInputs(records, commit);
	return judgedText(text, WATCH_JUDGES, scf, notStanding);
}

export const WATCH_FAMILY: RunFamily<WatchRecord> = {
	generator: "105-guest-telemetry-watch.ts",
	records: TW_RECORDS,
	runs: TW_RUNS,
	prefix: "tw",
	session: "watch",
	steps: watchSteps,
	record: (base) => ({
		...base,
		watch: readingsOf(base.steps["tw-watch"] ?? {}),
	}),
	judge: judgeWatch,
	findings: watchFindings,
	rows: {
		[EPV_FILE]: (text, records, root) =>
			watchRowsText(text, records, signedCommit(root)),
	},
	judged: Object.keys(WATCH_JUDGES).length,
};

/** The committed watch records. */
export const readWatchRecords = (root?: string) =>
	readRecords(WATCH_FAMILY, root);

if (import.meta.main) familyMain(WATCH_FAMILY);
