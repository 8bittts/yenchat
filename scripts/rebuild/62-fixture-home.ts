// Build the populated 1.313 home the guest runs start from twice in a scratch
// folder, require both builds to give the same digests, print the digest
// manifest and write it to `rebuild/upgrade/fixture-manifest.json`
// (`_docs/16-rebuild.md` → Upgrade from 1.313). Every value is invented;
// nothing reads the operator's home.
//
// Usage: bun scripts/rebuild/62-fixture-home.ts --work <empty scratch dir> [--check]

import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import { appCommit } from "./lib/exit-data";
import { gitShow, REPO_ROOT } from "./lib/host";
import {
	buildFixture,
	homePreferences,
	type ManifestEntry,
	manifestOf,
} from "./lib/upgrade-fixture";

export const FIXTURE_RECORD = "rebuild/upgrade/fixture-manifest.json";
export const BLOCK_SOURCE =
	"yen-terminal/overlays/macos/Sources/Features/TokenUsage/TokenClaudeLimits.swift";

/** The Swift source that holds the statusline block, at `app.commit`. */
export function blockSwift(repoRoot: string): string {
	return gitShow(appCommit(repoRoot), BLOCK_SOURCE);
}

export function manifestDigest(entries: ManifestEntry[]): string {
	return sha256(canonicalJson(entries));
}

/** The committed record of the built home. */
export function fixtureRecord(
	commit: string,
	entries: ManifestEntry[],
): string {
	return canonicalJson({
		app_commit: commit,
		block_source: BLOCK_SOURCE,
		entries,
		manifest_digest: manifestDigest(entries),
		preference_keys: Object.keys(homePreferences("$HOME")).sort(),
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
 * The folder the two builds go in. It must be empty or absent, and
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

/** Build the home twice under `work` and return its manifest; exits when the builds differ. */
function buildTwice(work: string, swift: string): ManifestEntry[] {
	const [a, b] = ["a", "b"].map((name) => {
		const home = join(work, name);
		buildFixture(home, swift);
		return manifestOf(home);
	}) as [ManifestEntry[], ManifestEntry[]];
	if (manifestDigest(a) !== manifestDigest(b)) {
		console.error("FAIL|fixture-home|two builds differ");
		process.exit(1);
	}
	for (const entry of a)
		console.log(
			`${entry.sha256 || "-".repeat(64)} ${entry.mode} ${entry.path}`,
		);
	return a;
}

function main(): void {
	const entries = buildTwice(workDir(), blockSwift(REPO_ROOT));
	const record = fixtureRecord(appCommit(REPO_ROOT), entries);
	const full = join(REPO_ROOT, FIXTURE_RECORD);
	const same = existsSync(full) && readFileSync(full, "utf8") === record;
	const summary = `entries=${entries.length} digest=${manifestDigest(entries)}`;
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
