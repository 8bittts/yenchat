// The release gates on the candidate, and one change at a time that each must
// refuse (`_docs/16-rebuild.md` → Candidate root → Candidate gates).
//
// `--run --work <empty dir> --tar <tar>` unpacks the candidate archive into
// `<dir>`, requires the tar digest of the pack record `86 --pack` wrote and the
// bundle digest of `root.json`, both proven to agree (`candidateArchive`),
// strips the copy as a release does before it signs, and runs each gate on
// that bundle and on a copy of the inputs. The signature gate and one scan read
// the bundle as it was built, because the strip ends an ad hoc signature. It
// then makes each change of `lib/candidate-gates-controls.ts`, runs every
// gate of that subject, and undoes the change, in the lanes of
// `lib/candidate-gates-lanes.ts`. It writes
// `rebuild/build/gates/candidate-gates.json` and the `candidate-gates` rows
// only when the record passes its own check.
// It executes, signs and opens no file of a bundle: the gates run under a
// sandbox that refuses it. It removes what it unpacked.
// `--control <id>[,<id>]` makes only the named changes and writes no record, so
// an edited control is proven in a minute and not at the end of a whole run.
// A control that gives other reasons prints each difference in both modes.
// `--lane <folder>` is one lane; only this script starts it.
// The default mode writes the rows again from the record; `--check` judges the
// record and the rows offline.
//
// Usage:
//   bun scripts/rebuild/08-candidate-gates.ts --run --work <empty dir> --tar <tar>
//   bun scripts/rebuild/08-candidate-gates.ts --control <id>[,<id>] --work <empty dir> --tar <tar>
//   bun scripts/rebuild/08-candidate-gates.ts [--check]
// Prints RAN|candidate-gates|... or FAIL and exits 1.

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
	sha256,
} from "../lib/rebuild-data";
import { unregisterUnder } from "./lib/app-registration";
import { requireAudited } from "./lib/candidate-builds";
import {
	type CandidateArchive,
	candidateArchive,
	checkFindings,
	controlFindings,
	type GatesRecord,
	namedArchive,
	RECORD_PATH,
	ROWS_PATH,
	rowsText,
	sourceDigests,
} from "./lib/candidate-gates";
import {
	CONTROLS,
	type Control,
	controlsOf,
} from "./lib/candidate-gates-controls";
import {
	clone,
	namedControls,
	runInLanes,
	runLane,
	type Stage,
} from "./lib/candidate-gates-lanes";
import {
	BASELINES,
	type GateContext,
	type GateRun,
	runGates,
	SWIFT_PINS,
	sandboxed,
} from "./lib/candidate-gates-run";
import { stripCopy } from "./lib/candidate-gates-strip";
import { bundleDigest, unpackApp } from "./lib/candidate-root-build";
import { diskFreeKb } from "./lib/disk-guard";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";
import { hostInputs } from "./lib/host-inputs";
import { SHARE_FILE } from "./lib/tracked-host";
import { LIBRARY_INPUT, vtPin } from "./lib/vt-pin";
import { releaseSlice } from "./lib/vt-static";

/** Lower than the 16 GiB floor of the native builds: this run unpacks and clones one bundle and builds nothing. */
const DISK_FLOOR_KB = 12 * 1024 * 1024;
const ENGINE = "yen-terminal/ghostty";
const ARTIFACT = "macos/YENKit.xcframework";

/** Link each entry of a folder except one, so a change never reaches the checkout. */
function linkAllBut(from: string, to: string, left: string): void {
	mkdirSync(to, { recursive: true });
	for (const name of readdirSync(from))
		if (name !== left) symlinkSync(join(from, name), join(to, name));
}

/** The inputs the input gates read, at their repository paths under `dir`; `library` puts the released library in the engine's place. */
export function stageInputs(dir: string, library = false): void {
	for (const file of [...BASELINES, SWIFT_PINS, SHARE_FILE])
		clone(join(REPO_ROOT, file), join(dir, file));
	const custom = "yen-terminal/customizations";
	clone(join(REPO_ROOT, custom), join(dir, custom));
	if (library) {
		const work = dirname(join(dir, LIBRARY_INPUT));
		mkdirSync(work, { recursive: true });
		releaseSlice(vtPin(), work);
		return;
	}
	linkAllBut(join(REPO_ROOT, ENGINE), join(dir, ENGINE), "macos");
	linkAllBut(
		join(REPO_ROOT, ENGINE, "macos"),
		join(dir, ENGINE, "macos"),
		"YENKit.xcframework",
	);
	clone(join(REPO_ROOT, ENGINE, ARTIFACT), join(dir, ENGINE, ARTIFACT));
}

/** The candidate's archive, refused before any gate runs when it is of other host inputs than the tree, or was not audited. */
export function currentArchive(
	root: string,
	inputs = hostInputs(root).sha256,
): CandidateArchive {
	const archive = candidateArchive(root);
	if (archive.host_inputs !== inputs)
		throw new Error(
			"the candidate was built from other host inputs than this tree holds: run the gates in a checkout of the candidate's commit",
		);
	requireAudited(root, archive.manifest_sha256);
	return archive;
}

/** Unpack the candidate tar, refusing any tar or bundle other than the ones the records name. */
export function unpack(
	tar: string,
	dir: string,
	archive: Pick<CandidateArchive, "sha256" | "manifest_sha256">,
): string {
	if (sha256(readFileSync(tar)) !== archive.sha256)
		throw new Error("the archive is not the candidate the pack record names");
	const app = unpackApp(tar, dir);
	if (bundleDigest(app) !== archive.manifest_sha256)
		throw new Error("the unpacked bundle is not the one the receipt names");
	return app;
}

/** Show that the sandbox refuses what it must, with a script of this run's own. */
function probeSandbox(work: string, scratch: string): GatesRecord["sandbox"] {
	const tool = join(scratch, "tmp/probe");
	const outside = join(work, "outside");
	writeFileSync(tool, "#!/bin/bash\necho executed\n");
	chmodSync(tool, 0o755);
	const direct = spawnSync(tool, { encoding: "utf8" });
	if (direct.stdout !== "executed\n")
		throw new Error("the probe does not run without the sandbox");
	const program = '"$1"; echo "exec $?"; echo x > "$2"; echo "write $?"';
	const command = ["/bin/bash", "-c", program, "probe", tool, outside];
	const strict = sandboxed(scratch, command).out;
	const scripts = sandboxed(scratch, command, "no-script").out;
	const refused = (out: string) =>
		/^exec 126$/m.test(out) && !/^executed$/m.test(out);
	return {
		exec_refused: refused(strict),
		script_refused: refused(scripts),
		write_refused:
			[strict, scripts].every((out) => /^write 1$/m.test(out)) &&
			!existsSync(outside),
	};
}

interface Opened {
	archive: CandidateArchive;
	stage: Stage;
	strip: ReturnType<typeof stripCopy>;
}

/** The stripped copy, the inputs and an unchanged copy of each, from the archive the records name. */
function openStage(work: string, tar: string): Opened {
	const scratch = join(work, "gates");
	mkdirSync(join(scratch, "tmp"), { recursive: true });
	// The archive the generated records name: the pack record, proven against the receipt.
	const archive = currentArchive(REPO_ROOT);
	const unpacked = unpack(tar, join(work, "unpacked"), archive);
	const pristine = {
		bundle: join(work, "pristine-app/YEN.app"),
		inputs: join(work, "pristine-inputs"),
	};
	const library = archive.library !== undefined;
	stageInputs(pristine.inputs, library);
	const ctx: GateContext = {
		root: REPO_ROOT,
		scratch,
		app: join(scratch, "YEN.app"),
		built: join(scratch, "as-built/YEN.app"),
		inputs: join(scratch, "inputs"),
		allowlist: join(REPO_ROOT, "scripts/lib/fingerprint-allowlist.txt"),
		library,
	};
	clone(unpacked, ctx.built);
	clone(unpacked, ctx.app);
	clone(pristine.inputs, ctx.inputs);
	const strip = stripCopy(REPO_ROOT, scratch, ctx.app);
	clone(ctx.app, pristine.bundle);
	const digest = {
		bundle: bundleDigest(ctx.app),
		inputs: bundleDigest(ctx.inputs),
	};
	return { archive, stage: { ctx, pristine, digest }, strip };
}

/** A lane is this script with `--lane`; it prints beside the run. */
export const startLane = (lane: string): ChildProcess =>
	spawn(process.execPath, [import.meta.path, "--lane", lane], {
		stdio: ["ignore", "inherit", "inherit"],
	});

async function observe(work: string, tar: string): Promise<GatesRecord> {
	const sources = sourceDigests(REPO_ROOT);
	const { archive, stage, strip: stripped } = openStage(work, tar);
	const { ctx } = stage;
	const asBuilt = { ...ctx, app: ctx.built };
	const strip = {
		...stripped,
		as_built: runGates(asBuilt, "bundle").fingerprints as GateRun,
	};
	const sandbox = probeSandbox(work, ctx.scratch);
	const unchanged = {
		...runGates(ctx, "bundle"),
		...runGates(ctx, "inputs"),
		...runGates(asBuilt, "signature"),
	};
	const controls = await runInLanes(
		controlsOf(ctx.library === true),
		stage,
		work,
		startLane,
	);
	if (canonicalJson(sourceDigests(REPO_ROOT)) !== canonicalJson(sources))
		throw new Error("a gate or its input changed during the run");
	return {
		evidence: "executed",
		archive: namedArchive(archive),
		host_inputs: archive.host_inputs,
		sources,
		strip,
		unchanged,
		controls,
		sandbox,
		launch_services: { unregistered: 0, remaining: 0 },
	};
}

/** Judge the archive in the empty work folder, which holds nothing of it afterwards. */
async function inWork<T>(
	judge: (work: string, tar: string) => Promise<T>,
): Promise<{ result: T; unregistered: number }> {
	const work = checkWorkDir(argValue("--work"));
	const tar = argValue("--tar");
	if (!tar) throw new Error("a run needs --tar <the candidate archive>");
	if (readdirSync(work).length > 0) throw new Error("--work is not empty");
	if (diskFreeKb(work) < DISK_FLOOR_KB)
		throw new Error("less than 12 GiB is free");
	let result: T;
	let unregistered = 0;
	try {
		result = await judge(work, tar);
	} finally {
		// unregisterUnder reads the database again and throws when a record stays.
		unregistered = unregisterUnder(work).length;
		for (const name of readdirSync(work))
			rmSync(join(work, name), { recursive: true, force: true });
	}
	return { result, unregistered };
}

async function runMode(): Promise<GatesRecord> {
	const { result: record, unregistered } = await inWork(observe);
	record.launch_services.unregistered = unregistered;
	return record;
}

async function controlMode(controls: Control[]): Promise<void> {
	const { result: runs } = await inWork((work, tar) =>
		runInLanes(controls, openStage(work, tar).stage, work, startLane),
	);
	const findings = controls.flatMap((c) => controlFindings(c, runs));
	for (const f of findings) console.error(`FINDING|candidate-gates|${f}`);
	if (findings.length > 0) throw new Error(`${findings.length} findings`);
	console.log(
		`RAN|candidate-control|controls=${controls.length} findings=0 record=none`,
	);
}

const readOr = (path: string): string | null =>
	existsSync(join(REPO_ROOT, path))
		? readFileSync(join(REPO_ROOT, path), "utf8")
		: null;

async function recordMode(): Promise<void> {
	const check = process.argv.includes("--check");
	const run = process.argv.includes("--run");
	const text = run ? canonicalJson(await runMode()) : readOr(RECORD_PATH);
	const record = text === null ? null : (JSON.parse(text) as GatesRecord);
	const rows = record && !check ? rowsText(record) : readOr(ROWS_PATH);
	const findings = checkFindings(
		REPO_ROOT,
		text,
		rows,
		machinePrivacyContext(),
	);
	for (const f of findings) console.error(`FINDING|candidate-gates|${f}`);
	if (findings.length > 0 || !record || !rows || !text)
		throw new Error(`${findings.length} findings`);
	const written = writeOrCheck(
		REPO_ROOT,
		[
			[RECORD_PATH, text],
			[ROWS_PATH, rows],
		],
		check,
	);
	const gates = Object.keys(record.unchanged).length;
	const kind = (k: string) => CONTROLS.filter((c) => c.kind === k).length;
	console.log(
		`RAN|candidate-gates|gates=${gates} controls=${kind("control")} gaps=${kind("gap")} rows=${rows.split("\n").length - 1} unregistered=${record.launch_services.unregistered} remaining=${record.launch_services.remaining} findings=0 ${check ? "stale=0" : `written=${written}`}`,
	);
}

async function main(): Promise<void> {
	const has = (name: string) => process.argv.includes(name);
	const lane = argValue("--lane");
	if (lane) runLane(lane);
	else if (!has("--control")) await recordMode();
	else if (has("--run") || has("--check"))
		throw new Error("--control goes with neither --run nor --check");
	else
		await controlMode(
			namedControls(
				argValue("--control") ?? "",
				candidateArchive(REPO_ROOT).library !== undefined,
			),
		);
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(`FAIL|candidate-gates|${(error as Error).message}`);
		process.exit(1);
	}
}
