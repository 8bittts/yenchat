// The sessions-on run of the session directory in a disposable guest clone
// (`_docs/16-rebuild.md` → Privacy and reliability in the guest), modeled on
// 105-guest-telemetry-watch.ts: one clone of the guest baseline per run and a
// verify copy (com.yenchat.yenverify) made on the host by
// 18-make-verify-copy.sh pushed into it. The guest steps are
// `lib/guest-session-dir.ts`; the record goes to
// `rebuild/guest/session-dir/<run>.json`. Without `--run`, the generator writes
// two EPV rows (`SD_JUDGES`). EPV-session-dir-private takes its observed half
// from `sd-candidate` and the control, and waits for a person for the
// foreign-owned file. EPV-session-dir-modes needs two records: the CLI half
// from the 99 run `se-cli-contracts` (`CLI_JOINT_ROWS`) and the app half from
// `sd-candidate`; it is pending while either is absent or names another
// candidate. A failing fact keeps a row pending, because a fail goes to the
// lead before it reaches a row.
//
// Usage:
//   bun scripts/rebuild/106-guest-session-dir.ts --run <sd-run> --ssh <target>
//     --work <scratch dir> --forbid <user>,<host> --verify <YENVerify.app>
//   bun scripts/rebuild/106-guest-session-dir.ts            # write the judged EPV rows
//   bun scripts/rebuild/106-guest-session-dir.ts --check    # judge the records offline

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	factInputs,
	familyMain,
	type RunFamily,
	signedCommit,
} from "./lib/guest-run-family";
import {
	judgeSessionDir,
	SD_RECORDS,
	SD_RUNS,
	type SessionDirRecord,
	sessionDirFindings,
	sessionDirSteps,
} from "./lib/guest-session-dir";
import { EPV_FILE } from "./lib/guest-sessions-epv";
import {
	type EssJudge,
	judgedInputs,
	judgedText,
	type ScfRow,
} from "./lib/guest-sessions-ess";
import { SESSIONS_DIR } from "./lib/guest-sessions-plan";
import { readHandRecord, seenEnds } from "./lib/hand-record";
import type { Ends } from "./lib/release-gates";

const PRIVATE = "EPV-session-dir-private";
const MODES = "EPV-session-dir-modes";
const CLI_RUN = "se-cli-contracts";

export const SD_JUDGES: Record<string, EssJudge> = {
	[PRIVATE]: {
		by: [
			{
				run: "sd-candidate",
				facts: ["repaired", "link-skipped", "nothing-added", "session-kept"],
			},
			{ run: "sd-control", facts: [] },
		],
		waits: {
			for: "a person",
			reason:
				"The foreign-owned-file clause needs a file another user owns in the directory, which takes root or a second account; both are the operator's.",
			person:
				"step 8 of the sitting: with root's file in the folder open YEN again, and see the file as it was",
		},
	},
	[MODES]: {
		by: [
			{ run: CLI_RUN, facts: ["session-dir-modes"] },
			{ run: "se-cli-contracts-control", facts: [] },
			{ run: "sd-candidate", facts: ["app-modes"] },
			{ run: "sd-control", facts: [] },
		],
	},
};

/** The 99 session records' half: their SCF rows, the runs that do not stand, and the candidate commit the CLI record names. */
export interface SessionsHalf {
	scf: ScfRow[];
	notStanding: Map<string, string>;
	cliCommit: string | null;
	/** The waits for a person that the hand record ends, by row. */
	seen?: Record<string, Ends>;
}

/** The EPV rows file with the two rows judged from this run's records and the 99 session records. */
export function sessionDirRowsText(
	text: string,
	records: SessionDirRecord[],
	commit: string,
	sessions: SessionsHalf,
): string {
	const own = factInputs(SESSION_DIR_FAMILY, records, commit);
	const scf = [...sessions.scf, ...own.scf];
	const notStanding = new Map([...sessions.notStanding, ...own.notStanding]);
	const half = judgedText(
		text,
		{ [PRIVATE]: SD_JUDGES[PRIVATE] as EssJudge },
		scf,
		notStanding,
		sessions.seen,
	);
	// The modes row reads both records, so they must name one candidate.
	const paired = new Map(notStanding);
	const candidate = records.find((x) => x.id === "sd-candidate");
	if (
		candidate &&
		sessions.cliCommit !== null &&
		!paired.has("sd-candidate") &&
		!sessions.cliCommit.startsWith(candidate.copy.commit)
	)
		paired.set(
			"sd-candidate",
			`names candidate ${candidate.copy.commit}, and ${CLI_RUN} names ${sessions.cliCommit.slice(0, 7)}`,
		);
	return judgedText(
		half,
		{ [MODES]: SD_JUDGES[MODES] as EssJudge },
		scf,
		paired,
	);
}

/** The 99 records' half: the judged SCF rows, and the candidate commit of the CLI record. */
function sessionsHalfOf(root: string): SessionsHalf {
	const { scf, notStanding } = judgedInputs(root);
	const path = join(root, SESSIONS_DIR, `${CLI_RUN}.json`);
	const cli = existsSync(path)
		? (JSON.parse(readFileSync(path, "utf8")) as {
				apps?: { candidate?: { commit?: string } };
			})
		: null;
	return {
		scf,
		notStanding,
		cliCommit: cli ? (cli.apps?.candidate?.commit ?? "") : null,
		seen: seenEnds(readHandRecord(root)),
	};
}

export const SESSION_DIR_FAMILY: RunFamily<SessionDirRecord> = {
	generator: "106-guest-session-dir.ts",
	records: SD_RECORDS,
	runs: SD_RUNS,
	prefix: "sd",
	session: "dir",
	steps: sessionDirSteps,
	record: (base) => base,
	judge: judgeSessionDir,
	findings: sessionDirFindings,
	rows: {
		[EPV_FILE]: (text, records, root) =>
			sessionDirRowsText(
				text,
				records,
				signedCommit(root),
				sessionsHalfOf(root),
			),
	},
	judged: Object.keys(SD_JUDGES).length,
};

if (import.meta.main) familyMain(SESSION_DIR_FAMILY);
