// Replay the same synthetic byte streams through the reference terminal core
// and the candidate libghostty-vt release and compare what each holds
// afterwards (`_docs/16-rebuild.md` → VT core replay).
//
// --run builds both cores in scratch: the official release, fetched and
// verified with SHA256SUMS, the pin and the minisign key, and the library
// target of the pinned engine, built from an APFS clone of the generated mirror
// inside a sandbox that denies the network and every write outside the build
// root. It proves the reference library's sources are the bytes the 1.313
// engine compiled, compiles one driver against each core, feeds every stream
// of lib/replay-streams.ts at every chunking of lib/replay-chunk.ts to each,
// runs the key matrix of lib/replay-keys.ts, and writes rebuild/replay/run.json.
//
// Without --run it reads that record, compares the cores and the chunkings
// again with lib/replay-compare.ts, maps each difference to its cause in
// lib/replay-causes.ts, and writes the vt-replay and vt-replay-open rows.
// --check regenerates and compares instead of writing.
//
// Usage: PATH=<zig 0.17 folder>:$PATH bun scripts/rebuild/76-vt-replay.ts --run --work <empty scratch dir>
//        bun scripts/rebuild/76-vt-replay.ts [--check]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, canonicalJsonl, sha256 } from "../lib/rebuild-data";
import { unregisterUnder } from "./lib/app-registration";
import { DISK_FLOOR_KB, diskFreeKb } from "./lib/budget-host";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, mustRun, REPO_ROOT, run } from "./lib/host";
import { checkEmptyWork } from "./lib/official-release";
import { currentBindings } from "./lib/replay-bindings";
import {
	buildReference,
	cloneMirror,
	compareHeaders,
	compileDriver,
	DRIVER_SOURCE,
	debrandHeaders,
	fetchCandidate,
	provenance,
	REFERENCE_OPTIMIZE,
	renameHeader,
	type SourceRow,
} from "./lib/replay-build";
import { CHUNKINGS, chunkOps, cutCounts, encodeOps } from "./lib/replay-chunk";
import { normalizeState, type State, stateDigest } from "./lib/replay-compare";
import { CONFIGS, EVENTS, encodeKeys, keyValues } from "./lib/replay-keys";
import {
	analyze,
	type CoreRun,
	OPEN_ROWS_FILE,
	ROWS_FILE,
	RUN_RECORD,
	type RunRecord,
} from "./lib/replay-record";
import { STREAMS, streamDescriptor } from "./lib/replay-streams";

const ZIG_VERSION = "0.17.0";
/** The run keeps about 1 GiB of build output in scratch, so it starts only with 2 GiB above the shared disk floor. */
const BUILD_FLOOR_KB = DISK_FLOOR_KB + 2 * 1024 * 1024;
const MINISIGN = process.env.MINISIGN ?? "minisign";

function sourceRows(): SourceRow[] {
	return readFileSync(
		join(REPO_ROOT, "rebuild/rows/source-files.jsonl"),
		"utf8",
	)
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as SourceRow);
}

function replayCore(
	driver: string,
	dir: string,
	label: string,
): Record<string, CoreRun> {
	const out: Record<string, CoreRun> = {};
	for (const s of STREAMS) {
		const runs: CoreRun = {
			state: null,
			digests: {},
			exits: {},
			differing: {},
		};
		const states: Record<string, State> = {};
		for (const c of CHUNKINGS) {
			const file = join(dir, `${label}-${s.name}-${c.name}.yrp`);
			writeFileSync(file, encodeOps(s.cols, s.rows, chunkOps(s, c)));
			const r = run(driver, ["screen", file]);
			runs.exits[c.name] = r.status ?? -1;
			if (r.status !== 0) {
				runs.digests[c.name] = null;
				continue;
			}
			const state = normalizeState(r.stdout);
			runs.digests[c.name] = stateDigest(state);
			states[c.name] = state;
		}
		runs.state = states.whole ?? null;
		for (const [c, state] of Object.entries(states))
			if (runs.digests[c] !== runs.digests.whole) runs.differing[c] = state;
		out[s.name] = runs;
	}
	return out;
}

function keyTable(driver: string, file: string): string[][] {
	const r = run(driver, ["keys", file]);
	if (r.status !== 0)
		throw new Error(`${driver} keys exited ${r.status}: ${r.stderr}`);
	return (JSON.parse(r.stdout) as { configs: string[][] }).configs;
}

function runAll(workArg: string | undefined): void {
	const work = checkEmptyWork(workArg);
	if (diskFreeKb(work) < BUILD_FLOOR_KB)
		throw new Error(
			`less than ${BUILD_FLOOR_KB / 1024 / 1024} GiB free; wait before building`,
		);
	const zigExe = mustRun("/bin/sh", ["-c", "command -v zig"]).trim();
	const zig = mustRun(zigExe, ["version"]).trim();
	if (zig !== ZIG_VERSION)
		throw new Error(
			`zig on PATH is ${zig}; the engine pin needs ${ZIG_VERSION}`,
		);
	const candidate = fetchCandidate(work, MINISIGN);
	const root = join(work, "reference");
	mkdirSync(root);
	writeFileSync(join(root, ".yen-vt-replay-root"), "vt replay build root\n");
	const src = cloneMirror(root);
	const build = buildReference(root, src, zigExe);
	const prov = provenance(
		src,
		[build.local_cache, build.global_cache],
		sourceRows(),
	);
	if (
		prov.mismatched.length > 0 ||
		prov.digest_mismatch.length > 0 ||
		prov.in_app_engine === 0
	)
		throw new Error(
			`reference provenance fails: ${prov.mismatched.length} mismatched, ${prov.digest_mismatch.length} digest mismatches, ${prov.in_app_engine} in the app engine`,
		);
	const inc = debrandHeaders(
		join(build.out, "include"),
		join(work, "reference-include"),
	);
	const headers = compareHeaders(candidate.headers, inc);
	if (headers.other.length > 0)
		throw new Error(
			`the debranded reference headers differ beyond version and comments: ${headers.other.join(", ")}`,
		);
	const refArchive = join(build.out, "lib/libyen-vt.a");
	const rename = renameHeader(refArchive, join(work, "rename.h"));
	const refDriver = compileDriver(
		join(work, "driver-reference"),
		inc,
		refArchive,
		rename.path,
	);
	const candDriver = compileDriver(
		join(work, "driver-candidate"),
		candidate.headers,
		candidate.library,
	);
	if (refDriver.defined_ghostty !== 0 || refDriver.defined_yen === 0)
		throw new Error(
			"the reference driver does not link only the reference library",
		);
	if (candDriver.defined_yen !== 0 || candDriver.defined_ghostty === 0)
		throw new Error(
			"the candidate driver does not link only the release library",
		);
	const info = (d: string) =>
		JSON.parse(mustRun(d, ["info"])) as Record<string, unknown>;
	const ops = join(work, "ops");
	mkdirSync(ops);
	const keysFile = join(work, "keys.yrk");
	writeFileSync(
		keysFile,
		encodeKeys(keyValues(candidate.headers), EVENTS, CONFIGS),
	);
	const unregistered = unregisterUnder(work);
	const reference = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as { engine: { commit: string }; app: { commit: string } };
	const record: RunRecord = {
		chunkings: CHUNKINGS.map((c) => c.name),
		driver_sha256: sha256(readFileSync(join(REPO_ROOT, DRIVER_SOURCE))),
		reference: {
			what: "the libghostty-vt library target of the pinned engine, built from the generated mirror",
			engine_commit: reference.engine.commit,
			app_commit: reference.app.commit,
			build: `zig build -Demit-lib-vt=true -Doptimize=${REFERENCE_OPTIMIZE}, sandboxed: no network, writes only in the build root and the per-user temporary and cache folders`,
			zig: build.zig,
			build_info: info(refDriver.binary),
			terminal_options: prov.terminal_options
				.trim()
				.split("\n")
				.filter((l) => l.startsWith("pub const") && !l.includes("enum")),
			inputs: prov.inputs,
			inputs_in_app_engine: prov.in_app_engine,
			library_only_inputs: prov.library_only,
			header_comparison: {
				files: headers.files,
				version_lines: headers.version_lines,
				comment_lines: headers.comment_lines,
			},
			renamed_functions: rename.functions,
			driver_defined: {
				ghostty: refDriver.defined_ghostty,
				yen: refDriver.defined_yen,
			},
		},
		candidate: {
			what: "the official libghostty-vt release XCFramework, macOS slice",
			xcframework_sha256: candidate.xcframework_sha256,
			sha256sums_sha256: candidate.sha256sums_sha256,
			minisign_trusted_comment: candidate.trusted_comment,
			header_version: candidate.header_version,
			build_info: info(candDriver.binary),
			driver_defined: {
				ghostty: candDriver.defined_ghostty,
				yen: candDriver.defined_yen,
			},
		},
		streams: STREAMS.map((s) => ({
			name: s.name,
			covers: s.covers,
			size: [s.cols, s.rows],
			descriptor_sha256: sha256(streamDescriptor(s)),
			cuts: Object.fromEntries(CHUNKINGS.map((c) => [c.name, cutCounts(s, c)])),
		})),
		cores: {
			reference: replayCore(refDriver.binary, ops, "reference"),
			candidate: replayCore(candDriver.binary, ops, "candidate"),
		},
		keys: {
			events: EVENTS.map((e) => e.name),
			configs: CONFIGS.map((c) => c.name),
			reference: keyTable(refDriver.binary, keysFile),
			candidate: keyTable(candDriver.binary, keysFile),
		},
		launch_services_unregistered: unregistered.length,
	};
	writeOrCheck(REPO_ROOT, [[RUN_RECORD, canonicalJson(record)]], false);
	console.log(
		`RAN|vt-replay-run|streams=${STREAMS.length} chunkings=${CHUNKINGS.length} inputs=${prov.inputs} in_app_engine=${prov.in_app_engine} library_only=${prov.library_only.length}`,
	);
}

function main(): void {
	if (process.argv.includes("--run")) {
		runAll(argValue("--work"));
		return;
	}
	const check = process.argv.includes("--check");
	const record = JSON.parse(
		readFileSync(join(REPO_ROOT, RUN_RECORD), "utf8"),
	) as RunRecord;
	const result = analyze(record, undefined, currentBindings(REPO_ROOT));
	if (result.problems.length > 0) {
		for (const p of result.problems) console.error(`FAIL|vt-replay|${p}`);
		process.exit(1);
	}
	const stale = writeOrCheck(
		REPO_ROOT,
		[
			[ROWS_FILE, canonicalJsonl(result.rows)],
			[OPEN_ROWS_FILE, canonicalJsonl(result.openRows)],
		],
		check,
	);
	if (check && stale > 0) process.exit(1);
	console.log(
		`RAN|vt-replay|streams=${result.summary.streams} chunkings=${result.summary.chunkings} cross_core_equal=${result.summary.equal} differing=${result.summary.differing} differences=${result.summary.differences} explained=${result.summary.explained} unexplained=${result.summary.unexplained} within_core_failures=${result.summary.withinFailures} key_cells=${result.summary.keyCells} key_differences=${result.summary.keyDifferences} option_flip_changed=${result.summary.optionFlipChanged} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

main();
