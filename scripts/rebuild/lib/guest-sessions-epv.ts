// The judge table of the privacy (EPV) rows that the CLI contract run
// observes (`_docs/16-rebuild.md` → Session contracts and faults in the
// guest): each row takes its outcome from its own privacy fact of
// `se-cli-contracts` (`CLI_PRIVACY_ROWS`), with the control
// `se-cli-contracts-control`. The same writer as the ESS rows
// (`99-guest-sessions.ts`) changes only these rows' status, evidence,
// candidate evidence and notes; a failing fact keeps a row pending, because a
// fail goes to the lead before it reaches a row file.

import type { EssJudge } from "./guest-sessions-ess";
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
