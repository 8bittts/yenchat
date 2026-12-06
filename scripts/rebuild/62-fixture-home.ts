// Build each synthetic 1.313 home for upgrade acceptance (`current`, the forms
// 1.313 writes, and `older-forms`, the older forms it leaves in place) twice in
// a scratch folder, require both builds of each to give the same digests, print
// the digest manifests and write them with the coverage of every must-carry and
// must-not-touch UPS row and every reaches-floor UPF row to
// `rebuild/upgrade/fixture-manifest.json` (`_docs/16-rebuild.md` → Upgrade from
// 1.313). Every value is invented; nothing reads the operator's home.
//
// Usage: bun scripts/rebuild/62-fixture-home.ts --work <empty scratch dir> [--check]

import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { canonicalJson, type Row, sha256 } from "../lib/rebuild-data";
import { appCommit, readRows, STATE_ROWS } from "./60-persisted-state";
import { floorRows, trackedAt } from "./61-below-floor";
import { writeChecked } from "./lib/checked-write";
import { REPO_ROOT } from "./lib/host";
import {
	buildFixture,
	FLOOR_COVERAGE,
	fixtureCoverage,
	floorCoverageFindings,
	HOME_VARIANTS,
	type HomeVariant,
	homePreferences,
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

/** The preference keys one home's domain holds, sorted. */
export function homeKeys(variant: HomeVariant): string[] {
	return Object.keys(homePreferences("$HOME", variant)).sort();
}

function throwOn(findings: { where: string; problem: string }[]): void {
	if (findings.length > 0) {
		throw new Error(findings.map((f) => `${f.where}: ${f.problem}`).join("\n"));
	}
}

/**
 * The committed record for the built homes; throws on a coverage finding.
 * The current home's fields stay at the top level; each other home sits
 * under `variants` with its own manifest and digest.
 */
export function fixtureRecord(
	commit: string,
	homes: Record<HomeVariant, ManifestEntry[]>,
	stateRows: Row[],
	floor: Row[] = floorRows(),
): string {
	const entries = homes.current;
	const { coverage, findings } = fixtureCoverage(
		stateRows.map((row) => ({ id: String(row.id), carry: String(row.carry) })),
		prefKeyMap(),
		new Set(entries.map((entry) => entry.path)),
	);
	throwOn(findings);
	const contents = Object.fromEntries(
		HOME_VARIANTS.map((variant) => [
			variant,
			{
				paths: new Set(homes[variant].map((entry) => entry.path)),
				keys: new Set(homeKeys(variant)),
			},
		]),
	);
	throwOn(
		floorCoverageFindings(
			floor.map((row) => ({ id: String(row.id), reach: String(row.reach) })),
			contents,
		),
	);
	const statuses = Object.values(coverage).map((entry) => entry.status);
	const count = (status: string) => statuses.filter((s) => s === status).length;
	const floorStatuses = Object.values(FLOOR_COVERAGE).map((e) => e.status);
	const variants = Object.fromEntries(
		HOME_VARIANTS.filter((variant) => variant !== "current").map((variant) => [
			variant,
			{
				entries: homes[variant],
				manifest_digest: manifestDigest(homes[variant]),
				preference_keys: homeKeys(variant),
			},
		]),
	);
	return canonicalJson({
		app_commit: commit,
		block_source: BLOCK_SOURCE,
		counts: {
			covered_rows: statuses.length,
			entries: entries.length,
			floor_phase2: floorStatuses.filter((s) => s === "phase2").length,
			floor_written: floorStatuses.filter((s) => s === "written").length,
			partial: count("partial"),
			phase2: count("phase2"),
			written: count("written"),
		},
		coverage,
		entries,
		floor_coverage: FLOOR_COVERAGE,
		manifest_digest: manifestDigest(entries),
		preference_keys: homeKeys("current"),
		variants,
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

/** Build one home twice under `work` and return its manifest; exits when the builds differ. */
function buildTwice(
	work: string,
	swift: string,
	variant: HomeVariant,
): ManifestEntry[] {
	const builds = ["a", "b"].map((name) => {
		const home = join(work, `${variant}-${name}`);
		buildFixture(home, swift, variant);
		return manifestOf(home);
	});
	const [a, b] = builds as [ManifestEntry[], ManifestEntry[]];
	if (manifestDigest(a) !== manifestDigest(b)) {
		console.error(`FAIL|fixture-home|two ${variant} builds differ`);
		process.exit(1);
	}
	for (const entry of a) {
		console.log(
			`${variant} ${entry.sha256 || "-".repeat(64)} ${entry.mode} ${entry.path}`,
		);
	}
	return a;
}

function main(): void {
	const work = workDir();
	const swift = blockSwift(REPO_ROOT);
	const homes = Object.fromEntries(
		HOME_VARIANTS.map((variant) => [variant, buildTwice(work, swift, variant)]),
	) as Record<HomeVariant, ManifestEntry[]>;
	const record = fixtureRecord(
		appCommit(REPO_ROOT),
		homes,
		readRows(REPO_ROOT, STATE_ROWS),
	);
	const full = join(REPO_ROOT, FIXTURE_RECORD);
	const same = existsSync(full) && readFileSync(full, "utf8") === record;
	const summary = HOME_VARIANTS.map(
		(variant) =>
			`${variant}:entries=${homes[variant].length},digest=${manifestDigest(homes[variant])}`,
	).join(" ");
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
