// The pane contracts of the candidate in a disposable guest clone
// (`_docs/16-rebuild.md` → Session contracts and faults in the guest), modeled
// on 102-guest-runtime-capture.ts: one clone of the guest baseline per run, a
// verify copy (com.yenchat.yenverify) made on the host by
// 18-make-verify-copy.sh pushed into it, and persistent sessions off. The
// guest steps are `lib/guest-pane-contracts.ts`; the record goes to
// `rebuild/guest/pane-contracts/<run>.json`. Without `--run`, the generator
// writes the ECA rows its table names (`PANE_JUDGES`): the two ssh rows,
// version, pane-hook and resources-missing, and the
// EPV row of the token fact (`PANE_EPV_JUDGES`); the clipboard fact has no
// row. A row passes only when its fact holds in `pc-candidate` and both
// records stand; a failing fact keeps the row pending, because a fail goes to
// the lead before it reaches a row.
//
// Usage:
//   bun scripts/rebuild/104-guest-pane-contracts.ts --run <pc-run> --ssh <target>
//     --work <scratch dir> --forbid <user>,<host> --verify <YENVerify.app>
//   bun scripts/rebuild/104-guest-pane-contracts.ts            # write the judged ECA and EPV rows
//   bun scripts/rebuild/104-guest-pane-contracts.ts --check    # judge the records offline

import {
	checksOf,
	judgePane,
	PANE_FACTS,
	PANE_OTHER_ROWS,
	type PaneRecord,
	PC_RECORDS,
	PC_RUNS,
	paneFindings,
	paneSteps,
} from "./lib/guest-pane-contracts";
import {
	factInputs,
	familyMain,
	type RunFamily,
	signedCommit,
} from "./lib/guest-run-family";
import { ECA_FILE } from "./lib/guest-sessions-eca";
import { EPV_FILE } from "./lib/guest-sessions-epv";
import { type EssJudge, judgedText } from "./lib/guest-sessions-ess";

export { signedCommit };

const judgeOf = (fact: string): EssJudge => ({
	by: [
		{ run: "pc-candidate", facts: [fact] },
		{ run: "pc-control", facts: [] },
	],
});

/** Each ECA row the pane runs judge: its own fact of `pc-candidate`, with the control `pc-control`. */
export const PANE_JUDGES: Record<string, EssJudge> = Object.fromEntries(
	Object.keys(PANE_FACTS)
		.filter((fact) => !(fact in PANE_OTHER_ROWS))
		.map((fact) => [`ECA-${fact}`, judgeOf(fact)]),
);

/** Each EPV row the pane runs judge, the same way (`PANE_OTHER_ROWS`). */
export const PANE_EPV_JUDGES: Record<string, EssJudge> = Object.fromEntries(
	Object.entries(PANE_OTHER_ROWS)
		.filter((e): e is [string, string] => e[1]?.startsWith("EPV-") === true)
		.map(([fact, id]) => [id, judgeOf(fact)]),
);

const judged = (
	text: string,
	judges: Record<string, EssJudge>,
	records: PaneRecord[],
	commit: string,
): string => {
	const { scf, notStanding } = factInputs(PANE_FAMILY, records, commit);
	return judgedText(text, judges, scf, notStanding);
};

/** The ECA rows file with each row of the table judged from the pane records. */
export const paneRowsText = (
	text: string,
	records: PaneRecord[],
	commit: string,
) => judged(text, PANE_JUDGES, records, commit);

/** The EPV rows file with each row of the EPV table judged from the pane records. */
export const paneEpvText = (
	text: string,
	records: PaneRecord[],
	commit: string,
) => judged(text, PANE_EPV_JUDGES, records, commit);

export const PANE_FAMILY: RunFamily<PaneRecord> = {
	generator: "104-guest-pane-contracts.ts",
	records: PC_RECORDS,
	runs: PC_RUNS,
	prefix: "pc",
	session: "pane",
	steps: (sha, run) => paneSteps(sha, PC_RUNS[run]?.control === true),
	record: (base) => ({
		...base,
		checks: Object.assign({}, ...Object.values(base.steps).map(checksOf)),
	}),
	judge: judgePane,
	findings: paneFindings,
	rows: {
		[ECA_FILE]: (text, records, root) =>
			paneRowsText(text, records, signedCommit(root)),
		[EPV_FILE]: (text, records, root) =>
			paneEpvText(text, records, signedCommit(root)),
	},
	judged: Object.keys(PANE_JUDGES).length + Object.keys(PANE_EPV_JUDGES).length,
};

if (import.meta.main) familyMain(PANE_FAMILY);
