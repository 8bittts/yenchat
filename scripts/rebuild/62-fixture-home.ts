// Build the synthetic 1.313 home for upgrade acceptance twice in a scratch
// folder, require both builds to give the same digests, print the digest
// manifest and write it with the coverage of every must-carry and
// must-not-touch UPS row to `rebuild/upgrade/fixture-manifest.json`
// (`_docs/16-rebuild.md` → Upgrade from 1.313). Every value is invented;
// nothing reads the operator's home.
//
// Usage: bun scripts/rebuild/62-fixture-home.ts --work <empty scratch dir> [--check]

import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { canonicalJson, type Row, sha256 } from "../lib/rebuild-data";
import { appCommit, readRows, STATE_ROWS } from "./60-persisted-state";
import { trackedAt } from "./61-below-floor";
import { writeChecked } from "./lib/checked-write";
import { REPO_ROOT } from "./lib/host";
import {
	buildFixture,
	fixtureCoverage,
	type ManifestEntry,
	manifestOf,
} from "./lib/upgrade-fixture";
import { PREFERENCES } from "./lib/upgrade-inventory";
import { prefIdKey } from "./lib/upgrade-state";

export const FIXTURE_RECORD = "rebuild/upgrade/fixture-manifest.json";
export const BLOCK_SOURCE =
	"yen-terminal/overlays/macos/Sources/Features/TokenUsage/TokenClaudeLimits.swift";

/** The Swift source that holds the statusline block, at `app.commit`. */
export function blockSwift(repoRoot: string): string {
	const text = trackedAt(repoRoot, appCommit(repoRoot))(BLOCK_SOURCE);
	if (text === null) throw new Error(`${BLOCK_SOURCE} missing at app.commit`);
	return text;
}

export function prefKeyMap(): Map<string, string> {
	return new Map(
		Object.keys(PREFERENCES).map((key) => [`UPS-pref.${prefIdKey(key)}`, key]),
	);
}

export function manifestDigest(entries: ManifestEntry[]): string {
	return sha256(canonicalJson(entries));
}

/** The committed record for one manifest; throws on a coverage finding. */
export function fixtureRecord(
	commit: string,
	entries: ManifestEntry[],
	stateRows: Row[],
): string {
	const { coverage, findings } = fixtureCoverage(
		stateRows.map((row) => ({ id: String(row.id), carry: String(row.carry) })),
		prefKeyMap(),
		new Set(entries.map((entry) => entry.path)),
	);
	if (findings.length > 0) {
		throw new Error(findings.map((f) => `${f.where}: ${f.problem}`).join("\n"));
	}
	const statuses = Object.values(coverage).map((entry) => entry.status);
	const count = (status: string) => statuses.filter((s) => s === status).length;
	return canonicalJson({
		app_commit: commit,
		block_source: BLOCK_SOURCE,
		counts: {
			covered_rows: statuses.length,
			entries: entries.length,
			partial: count("partial"),
			phase2: count("phase2"),
			written: count("written"),
		},
		coverage,
		entries,
		manifest_digest: manifestDigest(entries),
	});
}

/** The real path of `dir`: its nearest existing ancestor resolved, the rest appended. */
function realTarget(dir: string): string {
	let existing = dir;
	while (!existsSync(existing) && dirname(existing) !== existing) {
		existing = dirname(existing);
	}
	return join(realpathSync(existing), relative(existing, dir));
}

function inside(parent: string, path: string): boolean {
	return path === parent || path.startsWith(`${parent}/`);
}

/**
 * The folder the two fixture homes go in. It must be empty or absent, and
 * outside the home folder and the repository even when a link on the way
 * points into one of them, so a build can never land beside real state.
 */
export function fixtureWorkDir(
	value: string | undefined,
	home: string = homedir(),
	repoRoot: string = REPO_ROOT,
): string {
	if (!value) throw new Error("--work <dir> is required");
	const dir = resolve(value);
	const real = realTarget(dir);
	if (inside(realpathSync(home), real)) {
		throw new Error("--work must be outside the home folder");
	}
	if (inside(realpathSync(repoRoot), real)) {
		throw new Error("--work must be outside the repository");
	}
	if (existsSync(dir) && readdirSync(dir).length > 0) {
		throw new Error("--work must be empty or absent");
	}
	return dir;
}

function workDir(): string {
	const index = process.argv.indexOf("--work");
	return fixtureWorkDir(index >= 0 ? process.argv[index + 1] : undefined);
}

function main(): void {
	const work = workDir();
	const swift = blockSwift(REPO_ROOT);
	const builds = ["home-a", "home-b"].map((name) => {
		buildFixture(join(work, name), swift);
		return manifestOf(join(work, name));
	});
	const [a, b] = builds as [ManifestEntry[], ManifestEntry[]];
	if (manifestDigest(a) !== manifestDigest(b)) {
		console.error("FAIL|fixture-home|two builds differ");
		process.exit(1);
	}
	for (const entry of a) {
		console.log(
			`${entry.sha256 || "-".repeat(64)} ${entry.mode} ${entry.path}`,
		);
	}
	const record = fixtureRecord(
		appCommit(REPO_ROOT),
		a,
		readRows(REPO_ROOT, STATE_ROWS),
	);
	const full = join(REPO_ROOT, FIXTURE_RECORD);
	const same = existsSync(full) && readFileSync(full, "utf8") === record;
	const summary = `entries=${a.length} digest=${manifestDigest(a)}`;
	if (process.argv.includes("--check")) {
		if (!same) {
			console.error(`FAIL|fixture-home|${summary} stale=1`);
			process.exit(1);
		}
		console.log(`RAN|fixture-home|${summary} stale=0`);
		return;
	}
	if (!same) writeChecked(FIXTURE_RECORD, record);
	console.log(`RAN|fixture-home|${summary} written=${same ? 0 : 1}`);
}

if (import.meta.main) main();
