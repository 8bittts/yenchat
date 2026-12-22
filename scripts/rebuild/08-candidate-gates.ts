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
// gate of that subject, and undoes the change. It writes
// `rebuild/build/gates/candidate-gates.json` and the `candidate-gates` rows
// only when the record passes its own check.
// It executes, signs and opens no file of a bundle: the gates run under a
// sandbox that refuses it. It removes what it unpacked.
// `--control <id>[,<id>]` makes only the named changes and writes no record, so
// an edited control is proven in a minute and not at the end of a whole run.
// A control that gives other reasons prints each difference in both modes.
// The default mode writes the rows again from the record; `--check` judges the
// record and the rows offline.
//
// Usage:
//   bun scripts/rebuild/08-candidate-gates.ts --run --work <empty dir> --tar <tar>
//   bun scripts/rebuild/08-candidate-gates.ts --control <id>[,<id>] --work <empty dir> --tar <tar>
//   bun scripts/rebuild/08-candidate-gates.ts [--check]
// Prints RAN|candidate-gates|... or FAIL and exits 1.

import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	lstatSync,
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
import { diskFreeKb } from "./lib/build-steps";
import { requireAudited } from "./lib/candidate-builds";
import {
	type CandidateArchive,
	type ControlRun,
	candidateArchive,
	checkFindings,
	controlFindings,
	type GatesRecord,
	RECORD_PATH,
	ROWS_PATH,
	reasonDifferences,
	rowsText,
	sourceDigests,
} from "./lib/candidate-gates";
import {
	CONTROLS,
	type Control,
	unstrippedFingerprints,
} from "./lib/candidate-gates-controls";
import {
	BASELINES,
	type GateContext,
	type GateRun,
	runGates,
	SWIFT_PINS,
	sandboxed,
} from "./lib/candidate-gates-run";
import { stripCopy } from "./lib/candidate-gates-strip";
import { bundleDigest } from "./lib/candidate-root-build";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, checkWorkDir, mustRun, REPO_ROOT } from "./lib/host";
import { hostInputs } from "./lib/host-inputs";

/** Lower than the 16 GiB floor of the native builds: this run unpacks and clones one bundle and builds nothing. */
const DISK_FLOOR_KB = 12 * 1024 * 1024;
const ENGINE = "yen-terminal/ghostty";
const ARTIFACT = "macos/YENKit.xcframework";

/** An APFS clone: no data is copied, and a change to one side stays there. */
function clone(from: string, to: string): void {
	mkdirSync(dirname(to), { recursive: true });
	mustRun("/bin/cp", ["-cRp", from, to]);
}

/** Link each entry of a folder except one, so a change never reaches the checkout. */
function linkAllBut(from: string, to: string, left: string): void {
	mkdirSync(to, { recursive: true });
	for (const name of readdirSync(from))
		if (name !== left) symlinkSync(join(from, name), join(to, name));
}

/** The inputs the input gates read, at their repository paths under `dir`. */
export function stageInputs(dir: string): void {
	for (const file of [...BASELINES, SWIFT_PINS])
		clone(join(REPO_ROOT, file), join(dir, file));
	const custom = "yen-terminal/customizations";
	clone(join(REPO_ROOT, custom), join(dir, custom));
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
	mkdirSync(dir, { recursive: true });
	mustRun("/usr/bin/tar", ["--no-mac-metadata", "-xf", tar, "-C", dir]);
	const app = join(dir, "YEN.app");
	if (readdirSync(dir).join() !== "YEN.app")
		throw new Error("the archive holds more than YEN.app");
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

interface Stage {
	ctx: GateContext;
	/** The unchanged copy of each subject. */
	pristine: Record<Control["subject"], string>;
	digest: Record<Control["subject"], string>;
}

/** Put every path a change touched back from the unchanged copy. */
function undo(control: Control, dir: string, pristine: string): void {
	for (const path of control.paths) {
		const full = join(dir, path);
		if (lstatSync(full, { throwIfNoEntry: false })) rmSync(full);
		if (lstatSync(join(pristine, path), { throwIfNoEntry: false }))
			clone(join(pristine, path), full);
	}
}

function runControl(control: Control, stage: Stage): ControlRun {
	const { ctx } = stage;
	const dir = control.subject === "bundle" ? ctx.app : ctx.inputs;
	const allowlist = control.apply(dir, ctx) ?? ctx.allowlist;
	const changed =
		allowlist !== ctx.allowlist ||
		bundleDigest(dir) !== stage.digest[control.subject];
	if (!changed) throw new Error(`${control.id} changed nothing`);
	const runs = runGates({ ...ctx, allowlist }, control.subject);
	undo(control, dir, stage.pristine[control.subject]);
	const failed = Object.entries(runs).filter(([, r]) => !r.passed);
	const result: ControlRun = {
		id: control.id,
		ran: Object.keys(runs).sort(),
		failed: Object.fromEntries(failed.map(([id, r]) => [id, r.issues])),
		restored: bundleDigest(dir) === stage.digest[control.subject],
		// Measured from the file as built, never from the scanner under test.
		...(control.measured
			? { expected: unstrippedFingerprints(ctx.built, control.measured) }
			: {}),
	};
	console.log(
		`CONTROL|${control.id}|failed=${Object.keys(result.failed).join(",") || "none"} restored=${result.restored}`,
	);
	for (const d of reasonDifferences(control, result))
		console.log(`DIFFERENCE|${control.id}|${d}`);
	return result;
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
	stageInputs(pristine.inputs);
	const ctx: GateContext = {
		root: REPO_ROOT,
		scratch,
		app: join(scratch, "YEN.app"),
		built: join(scratch, "as-built/YEN.app"),
		inputs: join(scratch, "inputs"),
		allowlist: join(REPO_ROOT, "scripts/lib/fingerprint-allowlist.txt"),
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

function observe(work: string, tar: string): GatesRecord {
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
	const controls = CONTROLS.map((c) => runControl(c, stage));
	if (canonicalJson(sourceDigests(REPO_ROOT)) !== canonicalJson(sources))
		throw new Error("a gate or its input changed during the run");
	return {
		evidence: "executed",
		archive: {
			sha256: archive.sha256,
			manifest_sha256: archive.manifest_sha256,
		},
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
function inWork<T>(judge: (work: string, tar: string) => T): {
	result: T;
	unregistered: number;
} {
	const work = checkWorkDir(argValue("--work"));
	const tar = argValue("--tar");
	if (!tar) throw new Error("a run needs --tar <the candidate archive>");
	if (readdirSync(work).length > 0) throw new Error("--work is not empty");
	if (diskFreeKb(work) < DISK_FLOOR_KB)
		throw new Error("less than 12 GiB is free");
	let result: T;
	let unregistered = 0;
	try {
		result = judge(work, tar);
	} finally {
		// unregisterUnder reads the database again and throws when a record stays.
		unregistered = unregisterUnder(work).length;
		for (const name of readdirSync(work))
			rmSync(join(work, name), { recursive: true, force: true });
	}
	return { result, unregistered };
}

function runMode(): GatesRecord {
	const { result: record, unregistered } = inWork(observe);
	record.launch_services.unregistered = unregistered;
	return record;
}

/** The controls a comma-separated list names; an empty list or an unknown name throws. */
export function namedControls(list: string): Control[] {
	return list.split(",").map((id) => {
		const control = CONTROLS.find((c) => c.id === id);
		if (!control) throw new Error(`no control is named "${id}"`);
		return control;
	});
}

function controlMode(controls: Control[]): void {
	const { result: runs } = inWork((work, tar) => {
		const { stage } = openStage(work, tar);
		return controls.map((c) => runControl(c, stage));
	});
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

function recordMode(): void {
	const check = process.argv.includes("--check");
	const run = process.argv.includes("--run");
	const text = run ? canonicalJson(runMode()) : readOr(RECORD_PATH);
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

function main(): void {
	const has = (name: string) => process.argv.includes(name);
	if (!has("--control")) recordMode();
	else if (has("--run") || has("--check"))
		throw new Error("--control goes with neither --run nor --check");
	else controlMode(namedControls(argValue("--control") ?? ""));
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|candidate-gates|${(error as Error).message}`);
		process.exit(1);
	}
}
