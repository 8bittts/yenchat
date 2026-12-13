// The fix of BDF-app.dock-tile-record-never-written as a rule over the
// committed guest CLI records of `98-guest-cli.ts`, so a renewed record is
// judged with no count or digest typed from a run
// (`_docs/16-rebuild.md` → Phase 1 exit records).
//
// The claim: every launch of the candidate in these records stores the Dock
// tile record CustomYENIcon2, and no launch of 1.313 does. The candidate writes
// the record when its icon update runs, and each launch of these runs starts
// with no applied icon, so each one runs the update. The cause `icon-record` of
// `guest-cli-check.ts` states the value a launch must store and refutes a
// 1.313 launch that stores one; this rule adds that each candidate launch
// stored a record at all, so a candidate that stops running its icon update
// fails here as well.

import { CLI_CAUSES, CLI_RECORDS, readCliRecords } from "./guest-cli-check";

const ICON_KEY = "CustomYENIcon2";

/** Why the committed records do not show the candidate's Dock tile record, or nothing. */
export function iconRecordProblems(root: string): string[] {
	const cause = CLI_CAUSES.find((c) => c.id === "icon-record");
	if (!cause?.refuted) return ["the guest CLI cause icon-record is missing"];
	const out: string[] = [];
	const records = readCliRecords(root);
	for (const path of Object.keys(CLI_RECORDS)) {
		const record = records[path];
		if (!record) {
			out.push(`the guest CLI record ${path} is missing`);
			continue;
		}
		const launches = Object.values(record.launches ?? {});
		const stored = launches.filter((by) =>
			by?.candidate?.after?.pref_keys?.some((p) => p.key === ICON_KEY),
		).length;
		if (launches.length === 0 || stored !== launches.length)
			out.push(
				`${path}: ${stored} of ${launches.length} candidate launches stored ${ICON_KEY}`,
			);
		for (const why of cause.refuted(record)) out.push(`${path}: ${why}`);
	}
	return out;
}
