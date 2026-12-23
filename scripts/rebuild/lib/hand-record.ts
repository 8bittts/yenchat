// The record of what no script can judge (`_docs/16-rebuild.md` → What a person
// saw): each wait of a row that a person ended at a step of the sitting or a
// check on this Mac, and each run that writes no record of its own. It names
// the signed image, so another build ends none of it. `124-row-waits.ts`
// writes it and ends the waits with it.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Row } from "../../lib/rebuild-data";
import { sha256 } from "../../lib/rebuild-data";
import { type Ends, readGatesRecord } from "./release-gates";

export const HAND_RECORD = "rebuild/hand-checks.json";

/** The runs that write no record; their log is the evidence. */
export const HAND_RUNS = [
	"scripts/manual/12-check-recent-crashes.sh",
	"scripts/manual/15-verify-applescript.sh",
	"scripts/manual/17-verify-sparkle-delta-dryrun.sh",
	"scripts/manual/38-check-update-menu.sh",
	"scripts/native/01-macos-smoke.sh",
	"scripts/native/02-dictation-live-matrix.sh",
	"scripts/rebuild/129-render-compare.ts",
];

export interface HandRecord {
	/** The signed image whose app was looked at. */
	image_sha256: string;
	/** By row, each wait that a person ended, with the day. */
	seen: Record<string, Record<string, string>>;
	/** By command, the day and the log of a run that ended with exit 0. */
	ran: Record<string, { day: string; log_sha256: string }>;
}

/** The committed record, or null when it is of another image than the release gates. */
export function readHandRecord(root: string): HandRecord | null {
	const path = join(root, HAND_RECORD);
	if (!existsSync(path)) return null;
	const record = JSON.parse(readFileSync(path, "utf8")) as HandRecord;
	return record.image_sha256 === readGatesRecord(root)?.image_sha256
		? record
		: null;
}

/** The place that the words of a person's wait name: `step 2` or `check 1`. */
const placeOf = (wait: string): string | undefined =>
	/^person: ((?:step|check) \d+) (?:of the sitting|on this Mac): /.exec(
		wait,
	)?.[1];

/** The waits of these rows that a person ends at a place. */
export function waitsAt(
	rows: Row[],
	place: string,
): { id: string; wait: string }[] {
	return rows.flatMap((r) =>
		((r.waits_for ?? []) as string[])
			.filter((w) => placeOf(w) === place)
			.map((wait) => ({ id: String(r.id), wait })),
	);
}

/** The record with a place added, but for the rows where the person saw something else. */
export function withSeen(
	record: HandRecord,
	rows: Row[],
	place: string,
	but: string[],
	day: string,
): HandRecord {
	const waits = waitsAt(rows, place);
	if (waits.length === 0) throw new Error(`no row waits for ${place}`);
	const unknown = but.filter((id) => !waits.some((w) => w.id === id));
	if (unknown.length > 0)
		throw new Error(`${unknown.join(", ")} does not wait for ${place}`);
	const seen = { ...record.seen };
	for (const { id, wait } of waits)
		if (!but.includes(id)) seen[id] = { ...seen[id], [wait]: day };
	return { ...record, seen };
}

/** The record with a run added; its log must end with the line `exit=0`. */
export function withRun(
	record: HandRecord,
	command: string,
	log: string,
	day: string,
): HandRecord {
	if (!HAND_RUNS.includes(command))
		throw new Error(`${command} is no run that this record holds`);
	const lines = log.trimEnd().split("\n");
	if (lines.length < 2 || lines.at(-1) !== "exit=0")
		throw new Error(`the log of ${command} does not end with exit=0`);
	const ran = { ...record.ran, [command]: { day, log_sha256: sha256(log) } };
	return { ...record, ran };
}

/** The waits for runs that the record ends. */
export const ranEnds = (record: HandRecord | null): Ends =>
	Object.fromEntries(
		Object.entries(record?.ran ?? {}).map(([command, { day }]) => [
			`run ${command}`,
			{ file: HAND_RECORD, by: `${command.split("/").pop()} on ${day}` },
		]),
	);

/** By row, the waits for a person that the record ends. */
export const seenEnds = (record: HandRecord | null): Record<string, Ends> =>
	Object.fromEntries(
		Object.entries(record?.seen ?? {}).map(([id, waits]) => [
			id,
			Object.fromEntries(
				Object.entries(waits).map(([wait, day]) => [
					wait,
					{ file: HAND_RECORD, by: `${placeOf(wait)} on ${day}` },
				]),
			),
		]),
	);
