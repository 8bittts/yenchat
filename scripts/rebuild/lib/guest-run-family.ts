// The generators with one record per run of a verify copy (104, 105 and 106):
// run a clone and write its record, turn the records' facts into the rows a
// judge table reads, and check the committed records and rows offline.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { canonicalJson } from "../../lib/rebuild-data";
import { writeChecked } from "./checked-write";
import { copyInput, guestBlock, runCopy } from "./guest-copy-run";
import { writeGuestRecord } from "./guest-record";
import type { GuestStep } from "./guest-run";
import type { ScfRow } from "./guest-sessions-ess";
import { argValue, REPO_ROOT } from "./host";
import { readReceipt } from "./signed-candidate";

export interface CopyRecord {
	id: string;
	control: boolean;
	copy: { commit: string; version: string; exe_sha256: string };
	steps: Record<string, Record<string, string>>;
}

export interface GuestFact {
	fact: string;
	holds: boolean;
	observed: string;
}

export interface RunFamily<R extends CopyRecord> {
	/** The generator's file name. */
	generator: string;
	/** The folder of the records, one file for each run. */
	records: string;
	runs: Record<string, { control: boolean }>;
	/** What the step names start with. */
	prefix: string;
	/** The session name the facts carry as rows. */
	session: string;
	steps: (appSha256: string, run: string) => GuestStep[];
	/** The record, from what every run of a copy records. */
	record: (base: CopyRecord) => R;
	judge: (r: R) => GuestFact[];
	/** Why a record does not stand for the candidate of `commit`. */
	findings: (r: R, commit: string) => string[];
	/** Each rows file that the records judge, with its judged text. */
	rows: Record<string, (text: string, records: R[], root: string) => string>;
	/** How many rows those are. */
	judged: number;
}

/** The commit the signed candidate carries, which the pushed copy must carry too. */
export const signedCommit = (root = REPO_ROOT): string =>
	readReceipt(root).source.commit.slice(0, 7);

const pathOf = <R extends CopyRecord>(f: RunFamily<R>, run: string) =>
	`${f.records}/${run}.json`;

/** The committed records. */
export function readRecords<R extends CopyRecord>(
	f: RunFamily<R>,
	root = REPO_ROOT,
): R[] {
	const dir = join(root, f.records);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((n) => n.endsWith(".json"))
		.sort()
		.map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")) as R);
}

/** The facts of the records as rows, and each declared run that does not stand with the reason. */
export function factInputs<R extends CopyRecord>(
	f: RunFamily<R>,
	records: R[],
	commit: string,
): { scf: ScfRow[]; notStanding: Map<string, string> } {
	const scf = records.flatMap((r) =>
		f.judge(r).map((x) => ({
			run: r.id,
			session: f.session,
			stage: "run",
			fact: x.fact,
			result: x.holds ? "holds" : "fails",
			cause: "none",
			observed: x.observed,
			record: pathOf(f, r.id),
		})),
	);
	const notStanding = new Map<string, string>();
	const byId = new Map(records.map((r) => [r.id, r]));
	for (const run of Object.keys(f.runs)) {
		const r = byId.get(run);
		if (!r) {
			notStanding.set(run, "awaits its first record");
			continue;
		}
		const n = f.findings(r, commit).length;
		if (n > 0)
			notStanding.set(run, `has ${n} findings in ${f.generator} --check`);
	}
	return { scf, notStanding };
}

/** Each rows file with its judged rows as the committed records give them. */
function judgedFiles<R extends CopyRecord>(
	f: RunFamily<R>,
	root: string,
): [path: string, now: string, judged: string][] {
	const records = readRecords(f, root);
	return Object.entries(f.rows).map(([path, rows]) => {
		const now = readFileSync(join(root, path), "utf8");
		return [path, now, rows(now, records, root)];
	});
}

/** A finding for each committed rows file that differs from what the records give. */
export function staleRows<R extends CopyRecord>(
	f: RunFamily<R>,
	root = REPO_ROOT,
): string[] {
	return judgedFiles(f, root)
		.filter(([, now, judged]) => now !== judged)
		.map(
			([path]) => `${path} is stale: run bun scripts/rebuild/${f.generator}`,
		);
}

const receiptName = (generator: string) =>
	basename(generator, ".ts").replace(/^\d+-/, "");

function runOne<R extends CopyRecord>(f: RunFamily<R>, run: string): void {
	const plan = f.runs[run];
	if (!plan) throw new Error(`--run ${Object.keys(f.runs).join("|")}`);
	const commit = signedCommit();
	const input = copyInput(run, commit);
	const ran = runCopy(input, f.prefix, f.steps(input.sha256, run));
	const record = f.record({
		id: run,
		control: plan.control,
		copy: ran.copy,
		steps: ran.seen,
	});
	writeGuestRecord(
		pathOf(f, run),
		canonicalJson({ ...record, guest: guestBlock(ran, f.generator) }),
		ran.names,
		input.scratch,
	);
	const facts = f.judge(record);
	for (const x of facts.filter((y) => !y.holds))
		console.log(`FAILS ${x.fact}: ${x.observed}`);
	console.log(
		`RAN|${receiptName(f.generator)}|run=${run} control=${plan.control} facts=${facts.length} holds=${facts.filter((x) => x.holds).length} findings=${f.findings(record, commit).length} deleted=${ran.cleanup.deleted}`,
	);
}

function check<R extends CopyRecord>(f: RunFamily<R>, write: boolean): void {
	if (write)
		for (const [path, , judged] of judgedFiles(f, REPO_ROOT))
			writeChecked(path, judged);
	const records = readRecords(f);
	const commit = signedCommit();
	const errors = [
		...records.flatMap((r) => f.findings(r, commit)),
		...staleRows(f),
	];
	for (const e of errors) console.error(`FAIL ${e}`);
	const receipt = `${receiptName(f.generator)}|records=${records.length} of ${Object.keys(f.runs).length} rows=${f.judged} findings=${errors.length}`;
	if (errors.length > 0) console.error(`FAIL|${receipt}`);
	else console.log(`RAN|${receipt}`);
	process.exitCode = errors.length > 0 ? 1 : 0;
}

/** `--run <id>` runs one clone; `--check` judges the committed records; no flag writes the judged rows first. */
export function familyMain<R extends CopyRecord>(f: RunFamily<R>): void {
	const run = argValue("--run");
	if (process.argv.includes("--run")) runOne(f, run ?? "");
	else check(f, !process.argv.includes("--check"));
}
