// The real runs of the three builds that call the unregister step outside the
// tracked build (`_docs/16-rebuild.md` → Unregister runs): each run's receipt
// fields, and the LaunchServices counts sampled around it by a second reader
// that does not share the scripts' parser.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJsonl,
	type PrivacyContext,
	privacyFindings,
	type Row,
} from "../../lib/rebuild-data";

export const RECORD_PATH = "rebuild/build/unregister-runs.json";
export const ROWS_PATH = "rebuild/rows/unregister-runs.jsonl";
export const OWNER = "_docs/16-rebuild.md";

/** The libraries every run's unregister step goes through. */
export const LIBRARIES = [
	"scripts/rebuild/lib/build-unregister.ts",
	"scripts/rebuild/lib/app-registration.ts",
] as const;

export interface ScriptSpec {
	file: string;
	receipt: string;
	/** True when the script builds YEN.app, so its run must remove at least one record. */
	builds_app: boolean;
}

/** The three scripts, keyed by number; what each builds comes from here, never from a record. */
export const SCRIPTS: Record<string, ScriptSpec> = {
	"24": {
		file: "scripts/rebuild/24-clean-root.ts",
		receipt: "clean-root",
		builds_app: true,
	},
	"27": {
		file: "scripts/rebuild/27-offline-rebuild.ts",
		receipt: "offline-rebuild",
		builds_app: false,
	},
	"82": {
		file: "scripts/rebuild/82-budget-build.ts",
		receipt: "budget-build",
		builds_app: true,
	},
};

/** The source files a run of `script` depends on for its unregister step. */
export function sourcesOf(script: string): string[] {
	const spec = SCRIPTS[script];
	if (!spec) throw new Error(`unknown script ${script}`);
	return [spec.file, ...LIBRARIES];
}

export function fileDigest(repoRoot: string, path: string): string | null {
	const full = join(repoRoot, path);
	if (!existsSync(full)) return null;
	return createHash("sha256").update(readFileSync(full)).digest("hex");
}

/** The bundle paths of a dump, with the ` (0x...)` suffix removed. */
function dumpPaths(dump: string): Set<string> {
	const out = new Set<string>();
	for (const line of dump.split("\n")) {
		if (!line.startsWith("path:")) continue;
		const path = line
			.slice("path:".length)
			.trim()
			.replace(/ \(0x[0-9a-f]+\)$/, "");
		if (path.startsWith("/")) out.add(path);
	}
	return out;
}

/** `/private/tmp/x` is also `/tmp/x`, and `/private/var/x` also `/var/x`. */
function spellings(dir: string): string[] {
	const out = [dir];
	const m = /^\/private(\/(?:tmp|var)\/.*)$/.exec(dir);
	if (m?.[1]) out.push(m[1]);
	return out;
}

/** Distinct registered paths equal to `dir` or under it, in either spelling of a private folder. */
export function countUnder(dump: string, dir: string): number {
	const roots = spellings(dir.replace(/\/+$/, ""));
	let n = 0;
	for (const path of dumpPaths(dump))
		if (roots.some((r) => path === r || path.startsWith(`${r}/`))) n++;
	return n;
}

/** The number of bundle paths a dump holds; zero means the dump was not read. */
export function pathCount(dump: string): number {
	return dumpPaths(dump).size;
}

export interface RunLine {
	exit: number | null;
	status: "RAN" | "FAIL" | null;
	line: string | null;
	fields: Record<string, string>;
}

/** The script's receipt line (`RAN|<receipt>|...` or `FAIL|<receipt>|...`) and the log's last `exit=` marker. */
export function parseRunLog(text: string, receipt: string): RunLine {
	const lines = text.split("\n").map((l) => l.trim());
	const exits = lines.filter((l) => /^exit=\d+$/.test(l));
	const last = exits.at(-1);
	const exit = last ? Number(last.slice(5)) : null;
	const prefix = new RegExp(`^(RAN|FAIL)\\|${receipt}\\|`);
	const line = lines.filter((l) => prefix.test(l)).at(-1) ?? null;
	const status = line ? (line.startsWith("RAN|") ? "RAN" : "FAIL") : null;
	const fields: Record<string, string> = {};
	if (status === "RAN" && line)
		for (const token of line.split("|").slice(2).join("|").split(" ")) {
			const m = /^([a-z0-9_]+)=(.*)$/.exec(token);
			if (m?.[1] && m[2] !== undefined) fields[m[1]] = m[2];
		}
	return { exit, status, line, fields };
}

/** LaunchServices counts around one run, from dumps read outside the script. */
export interface Counts {
	work_before: number;
	work_peak_during: number;
	samples_during: number;
	work_after: number;
	work_after_removal: number;
	scratch_before: number;
	scratch_after: number;
	installed_app_before: number;
	installed_app_after: number;
	/** The bundle paths of the whole database, so a record left outside the scratch folder shows. */
	database_paths_before: number;
	database_paths_after: number;
}

/** One read of the database, as `59-unregister-runs.ts --sample` writes it. Paths stay in the sample. */
export interface Sample {
	script: string;
	sources: Record<string, string>;
	work: number;
	scratch: number;
	installed_app: number;
	dump_paths: number;
	work_path: string;
	scratch_path: string;
}

/** The samples around one run: before it, during it, after it, and after its folder was removed. */
export interface RunSamples {
	before: Sample;
	during: Sample[];
	after: Sample;
	removed: Sample;
}

/** Every reason the samples are not reads of one run of `script`; empty when they are. */
export function sampleProblems(script: string, s: RunSamples): string[] {
	const out: string[] = [];
	const named: [string, Sample][] = [
		["--before", s.before],
		["--after", s.after],
		["--removed", s.removed],
	];
	for (const [flag, sample] of named) {
		if (sample.script !== script)
			out.push(`${flag} is a sample of ${sample.script}`);
		if (!(sample.dump_paths > 0)) out.push(`${flag} read no dump`);
	}
	for (const [flag, sample] of named.slice(1)) {
		if (sample.work_path !== s.before.work_path)
			out.push(`${flag} samples another work folder than --before`);
		if (sample.scratch_path !== s.before.scratch_path)
			out.push(`${flag} samples another scratch folder than --before`);
	}
	const strays = s.during.filter(
		(x) =>
			x.script !== script ||
			!(x.dump_paths > 0) ||
			x.work_path !== s.before.work_path ||
			x.scratch_path !== s.before.scratch_path,
	);
	if (strays.length > 0)
		out.push(
			"--during holds a sample of another script, of another folder or with no dump",
		);
	return out;
}

/** Which sample feeds which count: the end counts come from the sample taken after the folder's removal. */
export function countsFrom(s: RunSamples): Counts {
	return {
		work_before: s.before.work,
		work_peak_during: Math.max(0, ...s.during.map((x) => x.work)),
		samples_during: s.during.length,
		work_after: s.after.work,
		work_after_removal: s.removed.work,
		scratch_before: s.before.scratch,
		scratch_after: s.removed.scratch,
		installed_app_before: s.before.installed_app,
		installed_app_after: s.removed.installed_app,
		database_paths_before: s.before.dump_paths,
		database_paths_after: s.removed.dump_paths,
	};
}

function numberField(
	fields: Record<string, string>,
	key: string,
): number | null {
	const v = fields[key];
	return v !== undefined && /^\d+$/.test(v) ? Number(v) : null;
}

/** The record entry of one run, from its log and its samples. */
export function entryFrom(
	script: string,
	run: RunLine & { exit: number; status: "RAN" | "FAIL" },
	s: RunSamples,
): RunEntry {
	const spec = SCRIPTS[script];
	if (!spec) throw new Error(`unknown script ${script}`);
	return {
		script,
		file: spec.file,
		builds_app: spec.builds_app,
		status: run.status,
		exit: run.exit,
		unregistered: numberField(run.fields, "unregistered"),
		remaining: numberField(run.fields, "remaining"),
		fields: run.fields,
		counts: countsFrom(s),
		sources: s.before.sources,
	};
}

export interface RunEntry {
	script: string;
	file: string;
	builds_app: boolean;
	status: "RAN" | "FAIL";
	exit: number;
	unregistered: number | null;
	remaining: number | null;
	fields: Record<string, string>;
	counts: Counts;
	sources: Record<string, string>;
}

export interface UnregisterRecord {
	evidence: "executed";
	rule: string;
	runs: RunEntry[];
}

export const RULE =
	"Each of 24-clean-root, 27-offline-rebuild and 82-budget-build ran once for real, each in its own empty work folder. The counts come from lsregister -dump read outside the script before the run, during it, after it and after its folder was removed: the records under the work folder, under the whole scratch folder and at the installed app's path, and the bundle paths of the whole database. unregistered and remaining are the script's own receipt fields. A run is bound to this tree by the digests of its script and of the two unregister libraries.";

export function rowsFrom(record: UnregisterRecord): Row[] {
	return record.runs.map((r) => ({
		id: `LSR-${r.script}`,
		owner: OWNER,
		evidence: "executed",
		builds_app: r.builds_app,
		counts: r.counts,
		exit: r.exit,
		file: r.file,
		remaining: r.remaining,
		status: r.status,
		unregistered: r.unregistered,
	}));
}

export function rowsText(record: UnregisterRecord): string {
	return canonicalJsonl(rowsFrom(record));
}

/** Every reason the committed record is no evidence for this tree; empty when it is. */
export function recordFindings(
	repoRoot: string,
	recordText: string,
	committedRows: string | null,
	privacy: PrivacyContext,
): string[] {
	const record = JSON.parse(recordText) as UnregisterRecord;
	const findings: string[] = [];
	for (const script of Object.keys(SCRIPTS)) {
		const runs = record.runs.filter((r) => r.script === script);
		if (runs.length === 0) findings.push(`${script}: no run recorded`);
		for (const r of runs) findings.push(...runFindings(repoRoot, r));
	}
	for (const f of privacyFindings(recordText, RECORD_PATH, privacy))
		findings.push(`${f.where}: ${f.problem}`);
	if (committedRows !== rowsText(record))
		findings.push(`${ROWS_PATH} is stale`);
	return findings;
}

/** The receipt of one run: it printed RAN, exited 0, left nothing, and removed something when it built the app. */
function receiptFindings(r: RunEntry, spec: ScriptSpec): string[] {
	const out: string[] = [];
	const at = `${r.script}:`;
	if (r.builds_app !== spec.builds_app)
		out.push(
			`${at} builds_app=${r.builds_app}, but the script ${spec.builds_app ? "builds" : "does not build"} YEN.app`,
		);
	if (r.status !== "RAN") out.push(`${at} status=${r.status}, not RAN`);
	if (r.exit !== 0) out.push(`${at} exit=${r.exit}, not 0`);
	if (r.remaining !== 0) out.push(`${at} remaining=${r.remaining}, not 0`);
	if (spec.builds_app && !(Number(r.unregistered) > 0))
		out.push(`${at} builds YEN.app but unregistered=${r.unregistered}`);
	return out;
}

/** The counts read outside the script: nothing under the work or scratch folder, and the installed app and the database's total unchanged. */
function countFindings(r: RunEntry): string[] {
	const out: string[] = [];
	const c = r.counts;
	for (const key of [
		"work_before",
		"work_after",
		"work_after_removal",
		"scratch_after",
	] as const)
		if (c[key] !== 0) out.push(`${r.script}: ${key}=${c[key]}, not 0`);
	if (c.installed_app_after !== c.installed_app_before)
		out.push(
			`${r.script}: installed_app_after=${c.installed_app_after}, but installed_app_before=${c.installed_app_before}`,
		);
	if (c.database_paths_after !== c.database_paths_before)
		out.push(
			`${r.script}: database_paths_after=${c.database_paths_after}, but database_paths_before=${c.database_paths_before}`,
		);
	return out;
}

/** The run's sources must be the tree's: the script and both unregister libraries. */
function sourceFindings(repoRoot: string, r: RunEntry): string[] {
	const out: string[] = [];
	for (const path of sourcesOf(r.script)) {
		const current = fileDigest(repoRoot, path);
		if (!current || r.sources?.[path] !== current)
			out.push(`${r.script}: ${path} digest differs from the tree's`);
	}
	return out;
}

function runFindings(repoRoot: string, r: RunEntry): string[] {
	const spec = SCRIPTS[r.script] as ScriptSpec;
	return [
		...receiptFindings(r, spec),
		...countFindings(r),
		...sourceFindings(repoRoot, r),
	];
}
