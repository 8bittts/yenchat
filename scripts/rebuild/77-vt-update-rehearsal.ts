// Rehearse an update of the pinned libghostty-vt release in scratch, without
// editing the checkout (`_docs/16-rebuild.md` → Library update rehearsal).
//
// --run finds the published releases on the official release host, verifies
// both releases of the pair with the pinned minisign key and their signed
// SHA256SUMS, diffs their public headers, stages the yen-vt package against
// each (changing only the pin and the linked archive, then any second pin the
// first attempt trips on), builds it and runs its suite once with libdispatch
// strict as 93-vt-pane-run.ts does, replays the committed streams at the
// committed chunkings through each release with 76's driver and comparison,
// and writes rebuild/vt-update/rehearsal.json.
//
// Without --run it checks that record against the tree's pin and writes the
// vt-update rows; --check compares the rows instead of writing them.
//
// Usage: bun scripts/rebuild/77-vt-update-rehearsal.ts --run --work <empty scratch dir> --from <version> --to <version>
//        bun scripts/rebuild/77-vt-update-rehearsal.ts [--check]

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, canonicalJsonl, sha256 } from "../lib/rebuild-data";
import { swiftVersion } from "./93-vt-pane-run";
import { unregisterUnder } from "./lib/app-registration";
import { diskFreeKb } from "./lib/budget-host";
import { writeChecked } from "./lib/checked-write";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, REPO_ROOT } from "./lib/host";
import { checkEmptyWork } from "./lib/official-release";
import { DRIVER_SOURCE } from "./lib/replay-build";
import { CAUSES } from "./lib/replay-causes";
import { CHUNKINGS } from "./lib/replay-chunk";
import type { State } from "./lib/replay-compare";
import type { RunRecord } from "./lib/replay-record";
import { STREAMS } from "./lib/replay-streams";
import {
	declaredTests,
	PACKAGE_DIR,
	readInputs,
	readSources,
	type VtInputs,
} from "./lib/vt-pane-run";
import { diffHeaders, headerSide } from "./lib/vt-update-headers";
import {
	type Attempt,
	finalAttempt,
	RECORD_FILE,
	REGENERATE,
	type Rehearsal,
	ROWS_FILE,
	rehearsalProblems,
	rehearsalRows,
	runOutcome,
	type Side,
	sameOutcome,
	type VersionDifference,
	versionDifferences,
} from "./lib/vt-update-record";
import {
	type Edit,
	type Fetched,
	fetchRelease,
	inputsFor,
	packageTexts,
	readHeaders,
	releaseDir,
	replayRelease,
	runAttempt,
	signedSums,
} from "./lib/vt-update-run";
import {
	changedFiles,
	fileMap,
	listFailures,
	pinLiterals,
} from "./lib/vt-update-suite";

const MINISIGN = process.env.MINISIGN ?? "minisign";
/** The brief's floor for a build on this Mac: 12 GiB free. */
const FLOOR_KB = 12 * 1024 * 1024;
const REPLAY_RECORD = "rebuild/replay/run.json";

interface Probe {
	version: string;
	status: number;
}

/** The plain GET status of one URL; the body goes to a scratch file. */
function httpStatus(url: string, out: string): number {
	const r = spawnSync(
		"curl",
		["-sS", "--proto", "=https", "-o", out, "-w", "%{http_code}", url],
		{ encoding: "utf8" },
	);
	if (r.error) throw r.error;
	if (r.status !== 0) throw new Error(`curl ${url} exited ${r.status}`);
	return Number(r.stdout.trim());
}

/** Candidate versions near the pin: every patch of its minor up to three past it, the next minor's first patches and the next major. */
function candidates(pin: string): string[] {
	const [major, minor, patch] = pin.split(".").map(Number) as [
		number,
		number,
		number,
	];
	const out: string[] = [];
	for (let p = 0; p <= patch + 3; p++) out.push(`${major}.${minor}.${p}`);
	for (let p = 0; p <= 2; p++) out.push(`${major}.${minor + 1}.${p}`);
	out.push(`${major + 1}.0.0`);
	return out;
}

function findReleases(work: string, pin: VtInputs) {
	const dir = join(work, "probe");
	mkdirSync(dir);
	const parent = pin.release_dir.replace(/[^/]+\/$/, "");
	const listing = httpStatus(parent, join(dir, "listing"));
	const probes: Probe[] = candidates(pin.version).map((version, i) => ({
		version,
		status: httpStatus(
			`${releaseDir(pin, version)}SHA256SUMS`,
			join(dir, `sums-${i}`),
		),
	}));
	const found = probes.filter((p) => p.status === 200).map((p) => p.version);
	return {
		found,
		listing: `GET ${parent} answers ${listing}, so the host publishes no folder listing; a GET of <version>/SHA256SUMS answers 200 for ${found.join(", ")} and 404 for ${probes
			.filter((p) => p.status !== 200)
			.map((p) => p.version)
			.join(", ")}.`,
	};
}

const newer = (a: string, b: string): boolean => {
	const x = a.split(".").map(Number);
	const y = b.split(".").map(Number);
	for (let i = 0; i < 3; i++)
		if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
	return false;
};

function pairWhy(from: string, to: string, pin: string, found: string[]) {
	const later = found.filter((v) => newer(v, pin));
	if (later.length > 0)
		return `A release newer than the pin exists (${later.join(", ")}), so the rehearsal updates the pin ${from} to ${to}.`;
	return `No version the script asks for beyond the pin ${pin} is published, so this rehearses the procedure on the last real version step, ${from} to ${to}; it is not a pending update.`;
}

/** Point HOME, the temporary folder and the compiler caches of this process into scratch, for curl, clang and minisign. */
function scratchEnv(work: string): void {
	const env = join(work, "env");
	for (const d of ["home", "tmp", "cache"])
		mkdirSync(join(env, d), { recursive: true });
	process.env.HOME = join(env, "home");
	process.env.CFFIXED_USER_HOME = join(env, "home");
	process.env.TMPDIR = `${join(env, "tmp")}/`;
	process.env.CLANG_MODULE_CACHE_PATH = join(env, "cache/clang");
	process.env.XDG_CACHE_HOME = join(env, "cache");
}

interface Staging {
	pin: VtInputs;
	declared: string[];
	literalFiles: string[];
}

function attempts(
	work: string,
	version: string,
	fetched: Fetched,
	inputs: VtInputs,
	st: Staging,
	tracked: Record<string, string>,
): Attempt[] {
	const pinned = version === st.pin.version;
	const plans: { label: string; edits: Edit[] }[] = pinned
		? [{ label: "pin", edits: [] }]
		: [{ label: "pin-only", edits: [] }];
	if (!pinned && st.literalFiles.length > 0)
		plans.push({
			label: "pin-and-literals",
			edits: st.literalFiles.map((path) => ({
				path,
				from: `"${st.pin.version}"`,
				to: `"${version}"`,
			})),
		});
	return plans.map((p) => {
		const r = runAttempt(
			work,
			`${version}-${p.label}`,
			fetched,
			inputs,
			!pinned,
			p.edits,
			st.declared,
		);
		console.log(
			`STEP|attempt|${version}|${p.label}|build=${r.build_exit} total=${r.suite?.summary_total ?? "none"}`,
		);
		return {
			label: p.label,
			edits: p.edits,
			changed_files: changedFiles(tracked, r.files),
			files: r.files,
			build_exit: r.build_exit,
			suite: r.suite,
			listed_failures: r.suite ? listFailures(r.suite) : [],
		};
	});
}

function prepareSide(work: string, version: string, pin: VtInputs) {
	const dir = releaseDir(pin, version);
	const sums = signedSums(
		work,
		dir,
		version,
		pin.minisign_public_key,
		MINISIGN,
	);
	const inputs = inputsFor(pin, version, sums);
	const fetched = fetchRelease(work, inputs);
	return { sums, inputs, fetched };
}

function sideRecord(
	work: string,
	version: string,
	prepared: ReturnType<typeof prepareSide>,
	st: Staging,
	tracked: Record<string, string>,
	states: Map<string, State>,
): Side {
	const { sums, inputs, fetched } = prepared;
	return {
		version,
		verification: {
			release_dir: inputs.release_dir,
			sha256sums_sha256: sums.sha256sums_sha256,
			sums_digest_pinned: sums.sha256sums_sha256 === st.pin.sha256sums_sha256,
			minisign_public_key: st.pin.minisign_public_key,
			trusted_comment: fetched.trusted_comment,
			xcframework: inputs.xcframework.name,
			xcframework_sha256: inputs.xcframework.sha256,
			listed_in_sums: sums.xcframework_sha256 === inputs.xcframework.sha256,
			header_version: fetched.header_version,
			slice_headers_equal: fetched.slice_headers_equal,
		},
		headers: headerSide(readHeaders(fetched.headers)),
		attempts: attempts(work, version, fetched, inputs, st, tracked),
		replay: replayRelease(work, version, fetched, states),
	};
}

function stateDifferences(
	from: Map<string, State>,
	to: Map<string, State>,
	sides: { from: Side; to: Side },
) {
	const differences: VersionDifference[] = [];
	const differing: Record<string, { from: State; to: State }> = {};
	for (const s of STREAMS)
		for (const c of CHUNKINGS) {
			const oa = runOutcome(sides.from, s.name, c.name);
			const ob = runOutcome(sides.to, s.name, c.name);
			// A run that crashes in one release only, or with another message, differs by exit status.
			if (oa.exit !== ob.exit || oa.crash !== ob.crash) {
				differences.push({
					stream: s.name,
					chunking: c.name,
					kind: "exit",
					where: "driver",
				});
				continue;
			}
			const a = from.get(`${s.name}|${c.name}`);
			const b = to.get(`${s.name}|${c.name}`);
			if (!a || !b) continue;
			const diffs = versionDifferences(s.name, c.name, a, b);
			differences.push(...diffs);
			if (c.name === "whole" && diffs.length > 0)
				differing[s.name] = { from: a, to: b };
		}
	return { differences, differing };
}

function keyDifferences(sides: { from: Side; to: Side }) {
	const keyDiffs: string[] = [];
	let cells = 0;
	for (const [ci, row] of sides.from.replay.keys.entries())
		for (const [ei, bytes] of row.entries()) {
			cells++;
			if (sides.to.replay.keys[ci]?.[ei] !== bytes)
				keyDiffs.push(`config ${ci}|event ${ei}`);
		}
	return { keyDiffs, cells };
}

function compareReplay(
	from: Map<string, State>,
	to: Map<string, State>,
	sides: { from: Side; to: Side },
) {
	return { ...stateDifferences(from, to, sides), ...keyDifferences(sides) };
}

/** The pinned side's digests against 76's committed candidate run, when that run used this driver and this release. */
function committedMatch(side: Side) {
	const rec = JSON.parse(
		readFileSync(join(REPO_ROOT, REPLAY_RECORD), "utf8"),
	) as RunRecord;
	const driver = sha256(readFileSync(join(REPO_ROOT, DRIVER_SOURCE)));
	if (
		rec.driver_sha256 !== driver ||
		rec.candidate.header_version !== side.version
	)
		return {
			compared: 0,
			equal: 0,
			unequal: ["76's record is of another driver or release"],
		};
	const unequal: string[] = [];
	let compared = 0;
	for (const [stream, run] of Object.entries(rec.cores.candidate))
		for (const [c, digest] of Object.entries(run.digests)) {
			compared++;
			if (
				side.replay.digests[stream]?.[c] !== digest ||
				side.replay.exits[stream]?.[c] !== run.exits[c]
			)
				unequal.push(`${stream}|${c}`);
		}
	return { compared, equal: compared - unequal.length, unequal };
}

/** The VTC rows behind 76's two known differences, and whether the pair closes each. */
function knownDifferences(
	sides: { from: Side; to: Side },
	pinnedSide: "from" | "to",
) {
	const rec = JSON.parse(
		readFileSync(join(REPO_ROOT, REPLAY_RECORD), "utf8"),
	) as RunRecord;
	return CAUSES.flatMap((cause) =>
		(cause.source.match(/VTC-[0-9a-f]+/g) ?? []).flatMap((id) =>
			cause.streams.map((stream) => {
				// A run's result is its state digest and its exit status, so a crash compares too.
				const result = (side: Side) =>
					`${side.replay.digests[stream]?.whole}|${side.replay.exits[stream]?.whole}`;
				const committed = (core: "reference" | "candidate") =>
					`${rec.cores[core][stream]?.digests.whole}|${rec.cores[core][stream]?.exits.whole}`;
				return {
					id,
					stream,
					versions_equal: sameOutcome(
						runOutcome(sides.from, stream, "whole"),
						runOutcome(sides.to, stream, "whole"),
					),
					pinned_matches_committed:
						result(sides[pinnedSide]) === committed("candidate"),
					// Only a release newer than 76's candidate can close a difference: its result must equal the reference.
					closed_by_pair:
						pinnedSide === "from" &&
						result(sides.to) === committed("reference"),
				};
			}),
		),
	);
}

/** The work folder and the pair from the command line, refused when unusable. */
function runArgs(): { work: string; from: string; to: string } {
	const work = checkEmptyWork(argValue("--work"));
	const from = argValue("--from");
	const to = argValue("--to");
	if (!from || !to)
		throw new Error("--from <version> and --to <version> are required");
	if (!newer(to, from))
		throw new Error(`--to ${to} is not newer than --from ${from}`);
	if (diskFreeKb(work) < FLOOR_KB)
		throw new Error("less than 12 GiB free; wait before building");
	return { work, from, to };
}

function runRehearsal(): void {
	const { work, from, to } = runArgs();
	scratchEnv(work);
	const pin = readInputs();
	const pinnedSide =
		pin.version === to ? "to" : pin.version === from ? "from" : null;
	if (!pinnedSide)
		throw new Error(`neither ${from} nor ${to} is the pin ${pin.version}`);
	const releases = findReleases(work, pin);
	for (const v of [from, to])
		if (!releases.found.includes(v))
			throw new Error(`${v} is not published on the release host`);
	const trackedTexts = packageTexts(join(REPO_ROOT, PACKAGE_DIR));
	const tracked = fileMap(trackedTexts);
	const st: Staging = {
		pin,
		declared: declaredTests(readSources(REPO_ROOT, `${PACKAGE_DIR}/Tests`)),
		literalFiles: pinLiterals(readSources(REPO_ROOT, PACKAGE_DIR), pin.version),
	};
	if (st.declared.length === 0)
		throw new Error("the package declares no tests");
	const prepared = {
		from: prepareSide(work, from, pin),
		to: prepareSide(work, to, pin),
	};
	const states = {
		from: new Map<string, State>(),
		to: new Map<string, State>(),
	};
	const sides = {
		from: sideRecord(work, from, prepared.from, st, tracked, states.from),
		to: sideRecord(work, to, prepared.to, st, tracked, states.to),
	};
	const cmp = compareReplay(states.from, states.to, sides);
	const a = finalAttempt(sides.from);
	const b = finalAttempt(sides.to);
	const record: Rehearsal = {
		library: pin.library,
		releases_found: releases.found.map((version) => ({
			version,
			how: "GET <release_dir>/SHA256SUMS answers 200 and its signature verifies with the pinned key",
		})),
		release_listing: releases.listing,
		pair: { from, to, why: pairWhy(from, to, pin.version, releases.found) },
		pinned_side: pinnedSide,
		tracked_package: tracked,
		declared_tests: st.declared,
		header_diff: diffHeaders(sides.from.headers, sides.to.headers),
		sides,
		replay: {
			driver_sha256: sha256(readFileSync(join(REPO_ROOT, DRIVER_SOURCE))),
			streams: STREAMS.map((s) => s.name),
			chunkings: CHUNKINGS.map((c) => c.name),
			differences: cmp.differences,
			differing_states: cmp.differing,
			key_cells: cmp.cells,
			key_differences: cmp.keyDiffs,
			pinned_matches_committed_candidate: committedMatch(sides[pinnedSide]),
		},
		known_differences: knownDifferences(sides, pinnedSide),
		update_must_edit: a && b ? changedFiles(a.files, b.files) : [],
		regenerate: [...REGENERATE],
		evidence: "executed",
		swift: swiftVersion(),
		timing_claims: "none",
	};
	verifyReleasesFound(work, pin, releases.found);
	writeChecked(RECORD_FILE, canonicalJson(record));
	const unregistered = unregisterUnder(work);
	const problems = rehearsalProblems(record, pin);
	for (const p of problems) console.error(`FAIL|vt-update|${p}`);
	console.log(
		`RAN|vt-update-run|from=${from} to=${to} found=${releases.found.join(",")} header_changes=${record.header_diff.changed.length + record.header_diff.added.length + record.header_diff.removed.length} replay_differences=${cmp.differences.length} update_must_edit=${record.update_must_edit.length} unregistered=${unregistered.length} problems=${problems.length}`,
	);
	if (problems.length > 0) process.exit(1);
}

/** Each release the probe found must carry a SHA256SUMS signed with the pinned key. */
function verifyReleasesFound(
	work: string,
	pin: VtInputs,
	found: string[],
): void {
	const dir = join(work, "found");
	if (!existsSync(dir)) mkdirSync(dir);
	for (const v of found)
		signedSums(dir, releaseDir(pin, v), v, pin.minisign_public_key, MINISIGN);
}

function checkRecord(): void {
	const check = process.argv.includes("--check");
	const pin = readInputs();
	const record = JSON.parse(
		readFileSync(join(REPO_ROOT, RECORD_FILE), "utf8"),
	) as Rehearsal;
	const problems = rehearsalProblems(record, pin);
	if (problems.length > 0) {
		for (const p of problems) console.error(`FAIL|vt-update|${p}`);
		process.exit(1);
	}
	const rows = rehearsalRows(record);
	const stale = writeOrCheck(
		REPO_ROOT,
		[[ROWS_FILE, canonicalJsonl(rows)]],
		check,
	);
	if (check && stale > 0) process.exit(1);
	console.log(
		`RAN|vt-update|from=${record.pair.from} to=${record.pair.to} pinned=${record.sides[record.pinned_side].version} rows=${rows.length} update_must_edit=${record.update_must_edit.join(",")} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

function main(): void {
	if (process.argv.includes("--run")) runRehearsal();
	else checkRecord();
}

if (import.meta.main) main();
