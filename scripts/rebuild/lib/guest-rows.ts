// The guest runs that close what 3 acceptance rows left to a person
// (`_docs/16-rebuild.md` → Keychain, repair scripts and a 1x display in the
// guest): their plans, their record and which waits a record ends. Each part's
// steps and facts are in its own file.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { displaySteps, judgeDisplay, MODE_SOURCES } from "./guest-rows-display";
import {
	judgeKeychain,
	KEYCHAIN_CONTROL,
	keychainSteps,
	PROBE_SOURCES,
} from "./guest-rows-keychain";
import {
	judgeRepair,
	REPAIR_CONTROL,
	REPAIR_SOURCES,
	type RepairFacts,
	repairSteps,
} from "./guest-rows-repair";
import { fileAt, recordCommit } from "./record-tree";
import { type Ends, readGatesRecord } from "./release-gates";

export const ROW_RECORDS = "rebuild/guest/rows";
export const ROW_SCRIPT = "scripts/rebuild/128-guest-rows.ts";
export const recordPath = (run: string) => `${ROW_RECORDS}/${run}.json`;

/** What each step of a run printed, by step name. */
export type Steps = Record<string, Record<string, string>>;

export interface GuestStep {
	name: string;
	script: string;
	seconds: number;
	/** A file of the run folder to copy out after the step. */
	pull?: string;
	/** The name of a picture of the clone's window to take after the step. */
	picture?: string;
	/** Restart the clone after the step. */
	restart?: boolean;
}

export interface Fact {
	fact: string;
	holds: boolean;
	observed: string;
}

export type Part = "keychain" | "repair" | "display";
export interface RowRun {
	part: Part;
	/** The facts that a control must break; it must keep every other one. */
	breaks: string[];
}

export const ROW_RUNS: Record<string, RowRun> = {
	"rr-keychain": { part: "keychain", breaks: [] },
	"rr-keychain-control": { part: "keychain", breaks: KEYCHAIN_CONTROL },
	"rr-repair": { part: "repair", breaks: [] },
	"rr-repair-control": { part: "repair", breaks: REPAIR_CONTROL },
	"rr-display": { part: "display", breaks: [] },
};

export interface RowRecord {
	run: string;
	/** The digest of the image the run installed or opened; "" when it used none. */
	image_sha256: string;
	/** The digest of each tracked file the run was made from. */
	sources: Record<string, string>;
	steps: Steps;
	repair?: RepairFacts;
	/** The digest of each picture; the pictures are not committed. */
	pictures?: Record<string, string>;
	deleted: boolean;
}

/** What a record must be of: the image that ships and the files of this tree. */
export interface RowFacts {
	image_sha256: string;
	sources: Record<Part, Record<string, string>>;
}

/** The steps of a run, from the digest of each file that it pushes. */
export function rowSteps(run: string, digests: string[]): GuestStep[] {
	const [sha = "", tool = ""] = digests;
	const plan = ROW_RUNS[run];
	if (!plan) throw new Error(`no run ${run}`);
	if (plan.part === "keychain")
		return keychainSteps(sha, plan.breaks.length > 0);
	return plan.part === "repair" ? repairSteps(sha) : displaySteps(sha, tool);
}

const EMPTY = { removed: [], added: [], changed: [] };
const NO_LISTS: RepairFacts = {
	listed: 0,
	not_planted: [],
	by_macos: { changed: [], removed: [] },
	diagnose: EMPTY,
	fix: EMPTY,
	clear: EMPTY,
	config: { start: "none", fixed: "none", cleared: "none" },
	copies: { fix: "none", clear: "none" },
};

export function judgeRow(r: RowRecord): Fact[] {
	const part = ROW_RUNS[r.run]?.part;
	if (part === "keychain") return judgeKeychain(r.steps);
	return part === "repair"
		? judgeRepair(r.steps, r.repair ?? NO_LISTS)
		: judgeDisplay(r.steps, r.pictures ?? {});
}

/** Why a record proves nothing, or no reason when it stands. */
export function rowFindings(r: RowRecord, f: RowFacts): string[] {
	const plan = ROW_RUNS[r.run];
	if (!plan) return [`${r.run}: no such run`];
	const image = plan.part === "keychain" ? "" : f.image_sha256;
	const want = f.sources[plan.part];
	const other = Object.keys({ ...want, ...r.sources }).filter(
		(path) => want[path] !== r.sources[path],
	);
	const why = [
		...(r.image_sha256 === image ? [] : ["it is of another image"]),
		...other.map((path) => `${path} changed since`),
		...(r.deleted ? [] : ["its clone was not deleted"]),
		...judgeRow(r).flatMap(({ fact, holds, observed }) =>
			holds === !plan.breaks.includes(fact)
				? []
				: [`${fact} ${holds ? "holds in the control" : "fails"}: ${observed}`],
		),
	];
	return why.map((w) => `${r.run}: ${w}`);
}

export const rowWait = (run: string) => `run ${ROW_SCRIPT} --run ${run}`;

/** The waits that the standing records end: each run and each control is a wait of its own. */
export function rowEnds(records: RowRecord[], f: RowFacts): Ends {
	const stands = new Set(
		records.filter((r) => rowFindings(r, f).length === 0).map((r) => r.run),
	);
	return Object.fromEntries(
		[...stands].map((run) => [
			rowWait(run),
			{ file: recordPath(run), by: `128 --run ${run}` },
		]),
	);
}

export function readRowRecords(root: string): RowRecord[] {
	return Object.keys(ROW_RUNS)
		.map((run) => join(root, recordPath(run)))
		.filter((path) => existsSync(path))
		.map((path) => JSON.parse(readFileSync(path, "utf8")) as RowRecord);
}

/** The sources are those of this tree, and after the release those that the records were committed with. */
export function readRowFacts(root: string): RowFacts {
	const at = recordCommit(root, Object.keys(ROW_RUNS).map(recordPath));
	const read = (path: string) =>
		at ? fileAt(root, at, path) : readFileSync(join(root, path));
	// A source that is newer than the records ends them; it does not stop the check.
	const digest = (text: string | Buffer | undefined) =>
		text === undefined ? "absent" : sha256(text);
	const digests = (paths: string[]) =>
		Object.fromEntries(paths.map((path) => [path, digest(read(path))]));
	return {
		image_sha256: readGatesRecord(root)?.image_sha256 ?? "",
		sources: {
			keychain: digests(PROBE_SOURCES),
			repair: digests(REPAIR_SOURCES),
			display: digests(MODE_SOURCES),
		},
	};
}
