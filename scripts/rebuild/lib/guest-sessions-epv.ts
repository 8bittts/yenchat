// The judge table of the privacy (EPV) rows that the CLI contract run
// observes (`_docs/16-rebuild.md` → Session contracts and faults in the
// guest): each row takes its outcome from its own privacy fact of
// `se-cli-contracts` (`CLI_PRIVACY_ROWS`), with the control
// `se-cli-contracts-control`. The same writer as the ESS rows
// (`99-guest-sessions.ts`) changes only these rows' status, evidence,
// candidate evidence and notes; a failing fact keeps a row pending, because a
// fail goes to the lead before it reaches a row file.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type EssJudge,
	judgedInputs,
	judgedText,
	type ScfRow,
} from "./guest-sessions-ess";
import { CLI_PRIVACY_ROWS } from "./guest-sessions-plan";

export const EPV_FILE = "rebuild/rows/entry-privacy.jsonl";

export const EPV_JUDGES: Record<string, EssJudge> = Object.fromEntries(
	Object.entries(CLI_PRIVACY_ROWS).map(([fact, id]) => [
		id,
		{
			by: [
				{ run: "se-cli-contracts", facts: [fact] },
				{ run: "se-cli-contracts-control", facts: [] },
			],
		},
	]),
);

/** The EPV rows file with the table's rows judged from the SCF rows. */
export function epvText(
	text: string,
	scf: ScfRow[],
	notStanding: Map<string, string>,
): string {
	return judgedText(text, EPV_JUDGES, scf, notStanding);
}

/** The EPV rows file that the committed session records give. */
export function epvFor(root: string): string {
	const { scf, notStanding } = judgedInputs(root);
	return epvText(readFileSync(join(root, EPV_FILE), "utf8"), scf, notStanding);
}

/** A finding when the committed EPV rows differ from what the table gives. */
export function epvFindings(root: string): string[] {
	const text = readFileSync(join(root, EPV_FILE), "utf8");
	return text === epvFor(root)
		? []
		: [`${EPV_FILE} is stale: run bun scripts/rebuild/99-guest-sessions.ts`];
}
