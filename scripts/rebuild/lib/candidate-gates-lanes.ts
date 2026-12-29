// The changes of `08-candidate-gates.ts` in lanes (`_docs/16-rebuild.md` →
// Candidate root → Candidate gates).
//
// Each gate blocks the process that runs it, so a lane is a process of its
// own. It clones the unchanged copies into a folder of its own, which is the
// scratch folder of its sandbox, makes its share of the changes there one at a
// time, and puts each back. Every lane reads the unchanged copies and none
// writes them.
// The run waits until every lane has ended, and then fails when one died or a
// change has not exactly one result. The results stand in the order of the
// given list, whichever lane ended first.

import type { ChildProcess } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { type ControlRun, reasonDifferences } from "./candidate-gates";
import {
	type Control,
	controlsOf,
	unstrippedFingerprints,
} from "./candidate-gates-controls";
import { type GateContext, runGates } from "./candidate-gates-run";
import { bundleDigest } from "./candidate-root-build";
import { mustRun } from "./host";

export const MAX_LANES = 4;
const TASK = "lane.json";
const RUNS = "runs.json";

type PerSubject = Record<Control["subject"], string>;

export interface Stage {
	ctx: GateContext;
	/** The unchanged copy of each subject. */
	pristine: PerSubject;
	/** The digest of each unchanged copy, which a lane's clone must have before and after each change. */
	digest: PerSubject;
}

/** What a lane is told: the run's stage and the ids of its share of the changes. */
interface LaneTask extends Stage {
	controls: string[];
}

/** An APFS clone: no data is copied, and a change to one side stays there. */
export function clone(from: string, to: string): void {
	mkdirSync(dirname(to), { recursive: true });
	mustRun("/bin/cp", ["-cRp", from, to]);
}

/** The controls a comma-separated list names; an empty list or an unknown name throws. */
export function namedControls(list: string, library = false): Control[] {
	const controls = controlsOf(library);
	return list.split(",").map((id) => {
		const control = controls.find((c) => c.id === id);
		if (!control) throw new Error(`no control is named "${id}"`);
		return control;
	});
}

// ---------------------------------------------------------------- one lane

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

/** One lane, in the folder `runInLanes` made for it: its result file is there only when every change of its share ran. */
export function runLane(folder: string): void {
	const { controls, ...given } = JSON.parse(
		readFileSync(join(folder, TASK), "utf8"),
	) as LaneTask;
	const ctx: GateContext = {
		...given.ctx,
		scratch: folder,
		app: join(folder, "YEN.app"),
		inputs: join(folder, "inputs"),
	};
	for (const [subject, dir] of [
		["bundle", ctx.app],
		["inputs", ctx.inputs],
	] as const) {
		clone(given.pristine[subject], dir);
		if (bundleDigest(dir) !== given.digest[subject])
			throw new Error(`the lane's copy of the ${subject} is not the run's`);
	}
	const runs = namedControls(controls.join(","), ctx.library).map((c) =>
		runControl(c, { ...given, ctx }),
	);
	writeFileSync(join(folder, RUNS), JSON.stringify(runs));
}

// --------------------------------------------------------------- all lanes

/** Each lane's share of the controls, dealt in turn; no lane is empty. */
export function laneShares(ids: string[], most = MAX_LANES): string[][] {
	const lanes = Math.min(most, ids.length);
	return Array.from({ length: lanes }, (_, lane) =>
		ids.filter((_id, i) => i % lanes === lane),
	);
}

/** How a lane's process ended: null for exit status 0. */
function ended(child: ChildProcess): Promise<string | null> {
	return new Promise((resolve) => {
		child.once("error", (error) => resolve(error.message));
		child.once("close", (code, signal) =>
			resolve(code === 0 ? null : `it ended with ${signal ?? `exit ${code}`}`),
		);
	});
}

/** A finished lane's results, or why it has none. */
function laneRuns(
	folder: string,
	end: string | null,
): { runs: ControlRun[]; problem: string | null } {
	const path = join(folder, RUNS);
	if (end !== null) return { runs: [], problem: end };
	if (!existsSync(path))
		return { runs: [], problem: "it ended without a result" };
	const runs = JSON.parse(readFileSync(path, "utf8")) as ControlRun[];
	return { runs, problem: null };
}

/**
 * Run the controls in lanes under the run's work folder and return one result
 * for each, in the order of `controls`. `start` starts the process of the lane
 * whose folder it is given.
 */
export async function runInLanes(
	controls: Control[],
	stage: Stage,
	work: string,
	start: (lane: string) => ChildProcess,
): Promise<ControlRun[]> {
	const lanes = laneShares(controls.map((c) => c.id)).map((share, i) => {
		const lane = join(work, `lanes/${i + 1}`);
		mkdirSync(join(lane, "tmp"), { recursive: true });
		const task: LaneTask = { ...stage, controls: share };
		writeFileSync(join(lane, TASK), JSON.stringify(task));
		return { lane, share };
	});
	// Every lane has ended before the caller judges a result or removes the folder.
	const ends = await Promise.all(lanes.map(({ lane }) => ended(start(lane))));
	const results = lanes.map(({ lane }, i) => laneRuns(lane, ends[i] ?? null));
	const problems = results.flatMap(({ problem }, i) =>
		problem
			? [`lane ${i + 1} (${lanes[i]?.share.join(", ")}): ${problem}`]
			: [],
	);
	if (problems.length > 0) throw new Error(problems.join("; "));
	const runs = results.flatMap((r) => r.runs);
	return controls.map((c) => {
		const [run, ...more] = runs.filter((r) => r.id === c.id);
		if (!run || more.length > 0)
			throw new Error(
				`${c.id}: ${run ? more.length + 1 : 0} runs, expected one`,
			);
		return run;
	});
}
