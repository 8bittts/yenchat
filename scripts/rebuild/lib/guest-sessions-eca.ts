// The judge table of the shell and CLI (ECA) rows that the CLI contract run
// observes (`_docs/16-rebuild.md` → Session contracts and faults in the
// guest): each row takes its outcome from its own fact of
// `se-cli-contracts`, with the control `se-cli-contracts-control`. The same
// writer as the ESS rows (`99-guest-sessions.ts`) changes only these rows'
// status, evidence, candidate evidence and notes; a failing fact keeps a row
// pending, because a fail goes to the lead before it reaches a row file. The
// rows the runtime captures own (`lib/runtime-capture-judges.ts`) are not here,
// and neither are the privacy facts, whose EPV rows `lib/guest-sessions-epv.ts`
// judges, nor the facts whose EPV row another run's generator judges
// (`CLI_JOINT_ROWS`).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type EssJudge,
	judgedInputs,
	judgedText,
	type ScfRow,
} from "./guest-sessions-ess";
import {
	CLI_FACTS,
	CLI_JOINT_ROWS,
	CLI_PRIVACY_ROWS,
} from "./guest-sessions-plan";

export const ECA_FILE = "rebuild/rows/entry-shell-cli.jsonl";

const RUN = "se-cli-contracts";
const CONTROL = "se-cli-contracts-control";

/** The authored remarks the rows carried before the table; each stays after the outcome. */
export const ECA_REMARKS: Record<string, string> = {
	"ECA-init-fish":
		"Code supports fish; 12-commands → Terminal Commands and Shell Integration say init prints for zsh or bash only.",
	"ECA-suggest-hidden-builtin":
		"Hidden builtin: no owner doc names it; 12-commands → Adding New Commands names suggest_command() only. The command matches a part of a name and not a misspelling: `sesions` prints nothing in both builds.",
	"ECA-suggest-list-baseline":
		"12-commands says `bun test` does not check it; only 03-verify-components.sh does at release.",
};

/**
 * Rows whose contract a decision changed after the committed record ran: the
 * record proves the earlier contract, so the row waits for a run of a
 * candidate built after the decision.
 */
export const ECA_WAITS: Record<string, EssJudge> = {
	"ECA-init-wrapper-set": {
		by: [],
		waits: {
			for: "the candidate build that carries 2.000",
			reason:
				"The ide-removal decision turned yenide and yenwhy into retired-command stubs; the committed se-cli-contracts record checked the earlier set, in which they passed `ide`.",
		},
	},
};

export const ECA_JUDGES: Record<string, EssJudge> = Object.fromEntries(
	Object.keys(CLI_FACTS)
		.filter((fact) => !(fact in CLI_PRIVACY_ROWS) && !(fact in CLI_JOINT_ROWS))
		.map((fact) => {
			const id = `ECA-${fact}`;
			const waiting = ECA_WAITS[id];
			if (waiting) return [id, waiting];
			const remark = ECA_REMARKS[id];
			const judge: EssJudge = {
				by: [
					{ run: RUN, facts: [fact] },
					{ run: CONTROL, facts: [] },
				],
				...(remark ? { remark } : {}),
			};
			return [id, judge];
		}),
);

/** The ECA rows file with the table's rows judged from the SCF rows. */
export function ecaText(
	text: string,
	scf: ScfRow[],
	notStanding: Map<string, string>,
): string {
	return judgedText(text, ECA_JUDGES, scf, notStanding);
}

/** The ECA rows file that the committed session records give. */
export function ecaFor(root: string): string {
	const { scf, notStanding } = judgedInputs(root);
	return ecaText(readFileSync(join(root, ECA_FILE), "utf8"), scf, notStanding);
}

/** A finding when the committed ECA rows differ from what the table gives. */
export function ecaFindings(root: string): string[] {
	const text = readFileSync(join(root, ECA_FILE), "utf8");
	return text === ecaFor(root)
		? []
		: [`${ECA_FILE} is stale: run bun scripts/rebuild/99-guest-sessions.ts`];
}
