// The budget row set and its record, derived from the definitions in
// budget-model.ts and the committed run files (`_docs/16-rebuild.md` →
// Acceptance budgets). scripts/rebuild/89-budget-record.ts writes them, and
// tests/198 derives them again and compares bytes.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../../lib/rebuild-data";
import {
	deriveRows,
	FAMILIES,
	type Family,
	RECORD_PATH,
	RUNS_DIR,
	type RunFile,
	rowFindings,
	SET_FILE,
	stageOf,
	THRESHOLD_RULE,
} from "./budget-model";
import { RECOUNT_PATH, type Recount, recountRunFile } from "./budget-recount";
import {
	COLD_DEFINITION,
	USER_CACHE_PATH,
	type UserCacheRecord,
	userCacheReason,
} from "./budget-user-cache";

export const ROWS_PATH = `rebuild/${SET_FILE}`;

/** The script that writes each family's run file. */
export const FAMILY_SCRIPTS: Record<Family, string> = {
	sizes: "scripts/rebuild/80-budget-sizes.ts",
	history: "scripts/rebuild/81-budget-history.ts",
	build: "scripts/rebuild/82-budget-build.ts",
	runtime: "scripts/rebuild/83-budget-runtime.ts",
};

/** Every file whose bytes decide a measurement or a row. */
export const HARNESS_FILES = [
	...Object.values(FAMILY_SCRIPTS),
	"scripts/rebuild/84-budget-user-cache.ts",
	"scripts/rebuild/85-budget-build-recount.ts",
	"scripts/rebuild/89-budget-record.ts",
	"scripts/rebuild/lib/budget-build-limiters.ts",
	"scripts/rebuild/lib/budget-model.ts",
	"scripts/rebuild/lib/budget-recount.ts",
	"scripts/rebuild/lib/budget-user-cache.ts",
	"scripts/rebuild/lib/budget-host.ts",
	"scripts/rebuild/lib/budget-record.ts",
	"scripts/rebuild/lib/budget-probe.swift",
];

export type RunFiles = Map<
	Family,
	{ file: RunFile; path: string; text: string }
>;

export function readRunFiles(repoRoot: string): RunFiles {
	const files: RunFiles = new Map();
	for (const family of FAMILIES) {
		const path = `${RUNS_DIR}/${family}.json`;
		const full = join(repoRoot, path);
		if (!existsSync(full)) continue;
		const text = readFileSync(full, "utf8");
		files.set(family, { file: JSON.parse(text) as RunFile, path, text });
	}
	return files;
}

/**
 * The text of `script` at a committed version whose digest is `sha`, or null.
 * Content-addressed, so it still finds the version after a rebase.
 */
export type EarlierVersion = (script: string, sha: string) => string | null;

/** The lines of a TypeScript file that are code: no blank line and no line comment. */
export function codeLines(text: string): string {
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "" && !line.startsWith("//"))
		.join("\n");
}

/**
 * A run file's harness digest must be the script's current digest, or the
 * digest of a committed earlier version whose code is the same as now: a
 * later change to comments only, such as a corrected header, keeps the runs.
 */
function scriptStillRan(
	script: string,
	sha: string,
	digest: (path: string) => string,
	read: (path: string) => string,
	earlier: EarlierVersion,
): boolean {
	if (sha === digest(script)) return true;
	const then = earlier(script, sha);
	return then !== null && codeLines(then) === codeLines(read(script));
}

/** A committed run file must be a measured run of its own family's script. */
export function runFileFindings(
	files: RunFiles,
	digest: (path: string) => string,
	read: (path: string) => string = () => "",
	earlier: EarlierVersion = () => null,
	declared: Map<string, string> = new Map(),
): string[] {
	const out: string[] = [];
	for (const [family, { file, path }] of files) {
		// A recount record that names this run file and the digest of the
		// committed script that took it keeps the runs after a later code change.
		const sha = file.harness?.sha256;
		if (
			declared.get(path) === sha &&
			earlier(file.harness.script, sha) !== null
		)
			continue;
		if (file.family !== family)
			out.push(`${path}: holds family ${file.family}`);
		if (file.label !== "measured")
			out.push(`${path}: a ${file.label} run is committed`);
		if (file.harness?.script !== FAMILY_SCRIPTS[family])
			out.push(
				`${path}: written by ${file.harness?.script}, not ${FAMILY_SCRIPTS[family]}`,
			);
		else if (
			!scriptStillRan(
				file.harness.script,
				file.harness.sha256,
				digest,
				read,
				earlier,
			)
		)
			out.push(`${path}: its script changed after the runs; measure again`);
	}
	return out;
}

/** Search the script's committed versions for one with digest `sha`. */
export function gitEarlierVersion(repoRoot: string): EarlierVersion {
	return (script, sha) => {
		const log = spawnSync(
			"git",
			["log", "--format=%H", "-n", "50", "--", script],
			{ cwd: repoRoot, encoding: "utf8", env: gitEnv() },
		);
		if (log.status !== 0) return null;
		for (const commit of log.stdout.split("\n").filter(Boolean)) {
			const shown = spawnSync("git", ["show", `${commit}:${script}`], {
				cwd: repoRoot,
				encoding: "utf8",
				env: gitEnv(),
			});
			if (shown.status === 0 && sha256(shown.stdout) === sha)
				return shown.stdout;
		}
		return null;
	};
}

function gitEnv(): NodeJS.ProcessEnv {
	return { ...process.env, NODE_ENV: process.env.NODE_ENV ?? "production" };
}

/** Cold rows lose their threshold when the shared per-user cache scan is missing or holds a compiled cache. */
export function applyUserCache(
	rows: Row[],
	scan: UserCacheRecord | null,
	buildRan: boolean,
): Row[] {
	if (!buildRan) return rows;
	return rows.map((row) => {
		if (row.status !== "measured") return row;
		const reason = userCacheReason(String(row.id).replace(/^BUD-/, ""), scan);
		if (!reason) return row;
		return {
			...row,
			status: "inconclusive",
			status_reason: reason,
			stop_threshold: null,
		};
	});
}

/** The scan must come from the current 84 and cover a window when the build family ran. */
function userCacheFindings(
	scan: UserCacheRecord | null,
	digest: (path: string) => string,
	buildRan: boolean,
): string[] {
	if (!scan) return [];
	const out: string[] = [];
	if (scan.harness.sha256 !== digest(scan.harness.script))
		out.push(
			`${USER_CACHE_PATH}: its script changed after the scan; scan again`,
		);
	if (!buildRan) out.push(`${USER_CACHE_PATH}: a scan with no build run file`);
	return out;
}

/** The rows whose probe-run evidence must show the Swift compiler at work. */
export const SWIFT_COMPILE_KEYS = ["build-warm-app", "build-edit-app"];

/**
 * A positive field from the probe run's sampled processes: swift-frontend's
 * mean CPU during the step, read from the limiter evidence. Null when the
 * row has no evidence yet; ran is false when swift-frontend is absent.
 */
export function swiftCompilerField(
	row: Row,
): { ran: boolean; cpu_percent_mean: number | null; source: string } | null {
	const key = String(row.id).replace(/^BUD-/, "");
	if (!SWIFT_COMPILE_KEYS.includes(key)) return null;
	const evidence = row.limiter_evidence;
	if (typeof evidence !== "string") return null;
	const match = /\bswift-frontend ([\d.]+)%/.exec(evidence);
	const cpu = match ? Number(match[1]) : null;
	return {
		ran: cpu !== null && cpu > 0,
		cpu_percent_mean: cpu,
		source: "probe-run sampler, mean CPU of swift-frontend during the step",
	};
}

export function applySwiftCompiler(rows: Row[]): Row[] {
	return rows.map((row) => {
		const field = swiftCompilerField(row);
		return field ? { ...row, swift_compiler: field } : row;
	});
}

/** Run file path → the harness digest a committed recount declares it was taken with. */
export function declaredHarness(repoRoot: string): Map<string, string> {
	const recount = readRecount(repoRoot);
	return recount
		? new Map([
				[recount.record.source.path, recount.record.source.harness_sha256],
			])
		: new Map();
}

function readRecount(
	repoRoot: string,
): { record: Recount; text: string } | null {
	const full = join(repoRoot, RECOUNT_PATH);
	if (!existsSync(full)) return null;
	const text = readFileSync(full, "utf8");
	return { record: JSON.parse(text) as Recount, text };
}

/** The build run file as the recount rule reads it; every other file as committed. */
function viewOf(
	family: Family,
	file: RunFile,
	recount: Recount | null,
): RunFile {
	return family === "build" && recount ? recountRunFile(file, recount) : file;
}

/** The recount must come from the current 85 and name the committed run file's exact bytes. */
function recountFindings(
	recount: Recount | null,
	files: RunFiles,
	digest: (path: string) => string,
): string[] {
	if (!recount) return [];
	const out: string[] = [];
	const build = files.get("build");
	if (recount.harness.sha256 !== digest(recount.harness.script))
		out.push(
			`${RECOUNT_PATH}: its script changed after the recount; derive again`,
		);
	if (!build || sha256(build.text) !== recount.source.sha256)
		out.push(`${RECOUNT_PATH}: names run file bytes that are not committed`);
	if (build && build.file.harness.sha256 !== recount.source.harness_sha256)
		out.push(
			`${RECOUNT_PATH}: names a different harness digest than the run file`,
		);
	return out;
}

function readUserCache(
	repoRoot: string,
): { scan: UserCacheRecord; text: string } | null {
	const full = join(repoRoot, USER_CACHE_PATH);
	if (!existsSync(full)) return null;
	const text = readFileSync(full, "utf8");
	return { scan: JSON.parse(text) as UserCacheRecord, text };
}

interface Reference {
	app: { commit: string; tag: string };
	engine: { commit: string };
	release: { version: string; sha256: string };
	machine: Record<string, unknown>;
	toolchain: {
		xcode: { version: string; build: string };
		sdk: { version: string; build: string };
		swift: string;
		zig: { version: string };
	};
	vendors: { zmx: Record<string, string> };
}

export const ROLLBACK_WINDOW = {
	status: "proposal: the operator confirms or changes it before Phase 6",
	duration:
		"at least 14 days after the rebuild release ships, and until every signal below has met its condition",
	reason:
		"YEN collects no desktop telemetry and its download route records nothing, so recovery rests on slow signals: issue reports arrive days after an update, Sparkle reaches most users within a few days of a release, and a session or crash regression shows only across sleep, wake and restart cycles. Two weeks covers two weekly use cycles and the long tail of updates, and the signal conditions keep a quiet but unused release from closing the window early.",
	signals: [
		{
			name: "local crash records",
			source:
				"YEN and zmx crash records on the operator's Macs (.yencrash files and macOS .ips reports), read by scripts/manual/12-check-recent-crashes.sh",
			needs:
				"7 consecutive days of daily use with no new record for the new release",
		},
		{
			name: "GitHub issues",
			source:
				"issues and discussions on the public repository that name the new release",
			needs:
				"14 days from release, with every report triaged and none open as a regression",
		},
		{
			name: "update feed",
			source:
				"download_count of the DMG and delta assets on the release's GitHub Release, which Sparkle fetches; YEN itself records nothing",
			needs:
				"at least half the previous release's count at the same age, so enough installs have updated to surface a regression",
		},
		{
			name: "the operator's own use",
			source:
				"daily sessions on the operator's Macs: persistent sessions, remote attach, and the upgrade from 1.313 with live sessions",
			needs:
				"7 days that include one sleep and wake cycle and one app restart with live sessions",
		},
	],
	holds:
		"until the window ends: the TerminalRestorableState and QuickTerminalRestorableState versions stay, the previous signed artifact and its session clients stay downloadable, and the old app-generation pipeline is not retired",
	halt_on:
		"data loss, a failed reattach, permission drift, a crash record for the new release, or a missed acceptance budget",
};

function referenceFacts(reference: Reference): Record<string, unknown> {
	const zmx = reference.vendors.zmx;
	return {
		app_commit: reference.app.commit,
		engine_commit: reference.engine.commit,
		release: {
			dmg_sha256: reference.release.sha256,
			tag: reference.app.tag,
			version: reference.release.version,
		},
		toolchain: {
			sdk: reference.toolchain.sdk,
			swift: reference.toolchain.swift,
			xcode: reference.toolchain.xcode,
			zig: reference.toolchain.zig.version,
		},
		zmx: {
			build_input_id: zmx.build_input_id,
			output_sha256: zmx.output_sha256,
			source_commit: zmx.source_commit,
			source_tarball_sha256: zmx.source_tarball_sha256,
			upstream_version: zmx.upstream_version,
		},
	};
}

function counts(rows: Row[]): Record<string, number> {
	const out: Record<string, number> = {
		blocked: 0,
		inconclusive: 0,
		measured: 0,
		pending: 0,
	};
	for (const row of rows)
		out[String(row.status)] = (out[String(row.status)] ?? 0) + 1;
	return out;
}

export interface Derived {
	rows: Row[];
	rowsText: string;
	recordText: string;
	findings: string[];
}

export function fileDigest(repoRoot: string): (path: string) => string {
	return (path: string) => sha256(readFileSync(join(repoRoot, path)));
}

/** Derive the set and the record from the committed run files. */
export function deriveBudgets(
	repoRoot: string,
	files: RunFiles = readRunFiles(repoRoot),
): Derived {
	const digest = fileDigest(repoRoot);
	const userCache = readUserCache(repoRoot);
	const recount = readRecount(repoRoot);
	const rows = applyUserCache(
		applySwiftCompiler(
			deriveRows(
				new Map(
					[...files].map(([f, v]) => [
						f,
						{ file: viewOf(f, v.file, recount?.record ?? null), path: v.path },
					]),
				),
			),
		),
		userCache?.scan ?? null,
		files.has("build"),
	);
	const rowsText = canonicalJsonl(rows);
	const stage = stageOf(rows);
	const reference = JSON.parse(
		readFileSync(join(repoRoot, "rebuild/reference.json"), "utf8"),
	) as Reference;
	const record = {
		schema: 1,
		stage,
		counts: counts(rows),
		cold_definition: COLD_DEFINITION,
		recount: recount
			? {
					path: RECOUNT_PATH,
					sha256: sha256(recount.text),
					rule: recount.record.rule,
					source: recount.record.source,
				}
			: null,
		user_cache: userCache
			? {
					path: USER_CACHE_PATH,
					sha256: sha256(userCache.text),
					compiled_files: userCache.scan.compiled.files,
					tool_folders: userCache.scan.tool_folders,
					other: userCache.scan.other,
					window: userCache.scan.window,
				}
			: null,
		harness: Object.fromEntries(HARNESS_FILES.map((p) => [p, digest(p)])),
		machine: reference.machine,
		reference: referenceFacts(reference),
		rollback_window: ROLLBACK_WINDOW,
		row_set: { file: ROWS_PATH, rows: rows.length, sha256: sha256(rowsText) },
		runs: Object.fromEntries(
			[...files].map(([family, v]) => [
				family,
				{
					label: v.file.label,
					path: v.path,
					runs: v.file.runs.length,
					sha256: sha256(v.text),
				},
			]),
		),
		threshold_rule: THRESHOLD_RULE,
	};
	return {
		rows,
		rowsText,
		recordText: canonicalJson(record),
		findings: [
			...runFileFindings(
				files,
				digest,
				(p) => readFileSync(join(repoRoot, p), "utf8"),
				gitEarlierVersion(repoRoot),
				declaredHarness(repoRoot),
			),
			...userCacheFindings(userCache?.scan ?? null, digest, files.has("build")),
			...recountFindings(recount?.record ?? null, files, digest),
			...rowFindings(rows, stage),
		],
	};
}

/** The committed files must be exactly what the derivation gives. */
export function committedFindings(
	repoRoot: string,
	derived: Derived,
): string[] {
	const out: string[] = [];
	const read = (p: string) =>
		existsSync(join(repoRoot, p))
			? readFileSync(join(repoRoot, p), "utf8")
			: null;
	if (read(ROWS_PATH) !== derived.rowsText)
		out.push(
			`${ROWS_PATH} differs from the derivation; run 89-budget-record.ts`,
		);
	if (read(RECORD_PATH) !== derived.recordText)
		out.push(
			`${RECORD_PATH} differs from the derivation; run 89-budget-record.ts`,
		);
	return out;
}
