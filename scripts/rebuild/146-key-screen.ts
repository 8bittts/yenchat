// Key to screen of a direct pane, a pane of the engine and a stock Ghostty in
// one session, with a delayed run of the direct pane as the control
// (`_docs/09-quality.md` → Key to screen). A run sends 150 keys to one new
// window and reads the time of the frame that shows each answer.
//
// It needs the screen and hands off. The launches, the preferences and the
// quit are those of `83-app-runtime.ts`. It asks macOS for no permission: it
// names the ones that are missing and stops before the first window. YEN's
// sessions are off, because a stock Ghostty has none.
//
// Usage: bun scripts/rebuild/146-key-screen.ts --app <YEN.app> --app <Ghostty.app> --work <scratch>
//   [--runs 5] [--smoke] [--max-busy 2] [--may-sign] [--verify-dir <folder>]
//        bun scripts/rebuild/146-key-screen.ts --access --work <scratch>    only names the permissions
// Writes <scratch>/keys.json, control.json and each receipt. Prints a VALUE
// line per number, a VERDICT line per comparison, CONTROL|held or
// CONTROL|not held, and RAN|key-screen|label=<measured|not a measurement>
// runs=<n>, or FAIL and exit 1.

import { spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
	type Ctx,
	compileProbe,
	makeContext,
	measuredApp,
	type Observed,
	oneRun,
	openWindow,
	type RunState,
	requireSigningWord,
	type Side,
	sidesOf,
	unregisterVerifyCopies,
	usage,
} from "./83-app-runtime";
import { unregisterUnder } from "./lib/app-registration";
import type { Fixture } from "./lib/fixture-shell";
import {
	argValue,
	argValues,
	checkWorkDir,
	git,
	mustRun,
	REPO_ROOT,
} from "./lib/host";
import { failureExitCode, waitFor, watchSignals } from "./lib/interrupt";
import {
	accessProblems,
	type ControlRun,
	confirmObserver,
	controlOf,
	KEYS,
	type KeyRun,
	keyConfig,
	keyValuesOf,
	order,
	type ScreenReceipt,
	targetScript,
	trialIds,
} from "./lib/key-screen-runs";
import {
	cpuLimiters,
	finishRun,
	type MeasuredRun,
	type Measurement,
	newRun,
	nowMs,
	type Options,
	parseOptions,
	reportLines,
	startBusyReading,
	subjectNames,
	waitForQuiet,
	writeRunFile,
} from "./lib/measure";
import { type QuietReading, requireQuiet } from "./lib/quiet-mac";
import { variantsFor } from "./lib/runtime-workload";

const SCRIPT = "scripts/rebuild/146-key-screen.ts";
/** 150 keys take about half a minute; a missing answer ends the tool sooner. */
const RUN_LIMIT_MS = 120_000;
const SMOKE_KEYS = 10;

function buildTool(work: string): string {
	const tool = join(work, "key-latency");
	mustRun("/usr/bin/swiftc", [
		...["-O", "-parse-as-library", "-o", tool],
		join(REPO_ROOT, "scripts/manual/34-key-marker.swift"),
		join(REPO_ROOT, "scripts/manual/34-measure-key-latency.swift"),
	]);
	return tool;
}

/** The record of the trial IDs that every checkout of this Mac shares. */
function ledger(): string {
	const common = resolve(REPO_ROOT, git(["rev-parse", "--git-common-dir"]));
	const dir = join(dirname(common), ".security-audit");
	mkdirSync(dir, { recursive: true });
	return join(dir, "key-trials");
}

interface Plan {
	tool: string;
	keys: number;
	delay: number;
	trial: number;
}

/** The numbered keys of one window, from the first marker to the target's own end. */
async function observeKeys(
	plan: Plan,
	control: ControlRun[],
	ctx: Ctx,
	state: RunState,
	fixture: Fixture,
	runDir: string,
): Promise<Observed> {
	const { win } = await openWindow(ctx, state, fixture, runDir, 0);
	const path = join(runDir, "receipt.json");
	const [before] = usage(ctx, [state.pid]);
	const mac = startBusyReading();
	const at = nowMs();
	const child = spawn(
		plan.tool,
		[
			...["screen", String(state.pid), String(state.window)],
			...[String(plan.keys), path, String(plan.delay), String(plan.trial)],
		],
		{ env: { NODE_ENV: "production" } },
	);
	let said = "";
	for (const stream of [child.stdout, child.stderr])
		stream.on("data", (data: Buffer) => {
			said += data.toString();
		});
	const ended = () => child.exitCode !== null || child.signalCode !== null;
	try {
		if (!(await waitFor(ended, RUN_LIMIT_MS)))
			throw new Error("the key tool did not end");
	} finally {
		if (!ended()) child.kill("SIGTERM");
		writeFileSync(join(runDir, "key-latency.log"), said);
	}
	if (child.exitCode !== 0) throw new Error(`the key tool: ${said.trim()}`);
	const seconds = (nowMs() - at) / 1000;
	const [after] = usage(ctx, [state.pid]);
	const own =
		((after?.cpuSeconds ?? Number.NaN) - (before?.cpuSeconds ?? Number.NaN)) /
		seconds;
	const busy = Math.max(0, mac() - own);
	const receipt: ScreenReceipt = JSON.parse(readFileSync(path, "utf8"));
	confirmObserver(fixture.out, receipt, plan);
	const exit = join(fixture.out, "target-exit");
	if (
		!(await waitFor(() => existsSync(exit) && statSync(exit).size > 0, 10_000))
	)
		throw new Error("the target in the pane did not end");
	const targetExit = readFileSync(exit, "utf8");
	const values = keyValuesOf(receipt, plan, targetExit);
	control.push({
		targetExit: Number(targetExit),
		observerExit: child.exitCode,
		receipt,
	});
	return {
		values,
		cores: Object.fromEntries(
			Object.keys(values).map((name) => [name, { [ctx.target.process]: own }]),
		),
		busy: [busy],
		shape: `window=${win.w}x${win.h}`,
		receipt: `trial=${plan.trial} delay=${plan.delay} window=${win.w}x${win.h} answers=${receipt.samples.length}`,
	};
}

async function measured(
	opts: Options,
	ctx: Ctx,
	{ round }: KeyRun,
	plan: Plan,
	control: ControlRun[],
): Promise<MeasuredRun> {
	const [shipped] = variantsFor(ctx.target.copy);
	if (!shipped) throw new Error("no launch");
	const r = newRun(round, true);
	r.busy_cores.push(await waitForQuiet(opts));
	const seen = await oneRun(
		ctx,
		round,
		{ ...shipped, key: `keys-${plan.delay}`, sessions: false },
		{
			configOf: ({ home, out }) => {
				const script = join(home, "target.sh");
				writeFileSync(
					script,
					targetScript(plan.tool, out, plan.delay, plan.trial, plan.keys),
				);
				return keyConfig(script);
			},
			observe: (...launch) => {
				const [context, state, fixture, runDir] = launch;
				return observeKeys(plan, control, context, state, fixture, runDir);
			},
		},
	);
	r.values = seen.values;
	r.cores = seen.cores;
	r.busy_cores.push(...seen.busy);
	return finishRun(r, seen.receipt);
}

interface Measured {
	side: Side;
	ctx: Ctx;
	runs: MeasuredRun[];
}

async function allRuns(
	opts: Options,
	tool: string,
	mac: QuietReading,
	subjects: Measured[],
): Promise<{ delayed: MeasuredRun[]; control: ControlRun[] }> {
	const runs = order(opts.runs, subjects.length);
	const trials = trialIds(ledger(), runs.length);
	const keys = opts.smoke ? SMOKE_KEYS : KEYS;
	const delayed: MeasuredRun[] = [];
	const control: ControlRun[] = [];
	for (const [i, run] of runs.entries()) {
		const subject = subjects[run.side] as Measured;
		const delay = run.delayed ? Math.round(1e6 / mac.hz) : 0;
		const plan = { tool, keys, delay, trial: trials[i] as number };
		const kept = run.side === 0 ? control : [];
		const r = await measured(opts, subject.ctx, run, plan, kept);
		(run.delayed ? delayed : subject.runs).push(r);
		console.log(
			`RAN|key-screen-run|${subject.side.name} ${i + 1}/${runs.length} ${r.receipt} ${JSON.stringify(r.values)}`,
		);
	}
	return { delayed, control };
}

/** Build the key tool, or name every permission that this terminal lacks. */
function allowedTool(work: string): string {
	const tool = buildTool(work);
	const missing = accessProblems(mustRun(tool, ["access"]));
	if (missing.length > 0) throw new Error(missing.join(". "));
	return tool;
}

async function main(): Promise<void> {
	const opts = parseOptions(process.argv, checkWorkDir(argValue("--work")));
	if (process.argv.includes("--access")) {
		allowedTool(opts.work);
		console.log("RAN|key-screen-access|screen=true post=true");
		return;
	}
	const apps = argValues("--app");
	if (apps.length !== 2)
		throw new Error("--app <YEN.app> --app <Ghostty.app> are required");
	requireSigningWord(apps.map(measuredApp), process.argv);
	const names = subjectNames(apps);
	const sides = sidesOf(
		apps.map((app, i) => ({ app, name: names[i] as string })),
		true,
	);
	watchSignals();
	const tool = allowedTool(opts.work);
	const mac = await requireQuiet(opts);
	const probe = compileProbe(opts.work);
	const subjects: Measured[] = [];
	const contexts: Ctx[] = [];
	let result: Awaited<ReturnType<typeof allRuns>>;
	try {
		for (const side of sides) {
			const ctx = makeContext(side, opts, probe, contexts);
			contexts.push(ctx);
			subjects.push({ side, ctx, runs: [] });
		}
		result = await allRuns(opts, tool, mac, subjects);
	} finally {
		// A copy left in the app database can answer for the installed app.
		unregisterUnder(opts.work);
		unregisterVerifyCopies(contexts);
	}
	const [first] = sides as [Side];
	const control = opts.smoke
		? undefined
		: controlOf(
				{ hz: mac.hz, cores: mac.cores, load: mac.load[0] as number },
				result.control,
			);
	const measurement: Measurement = {
		kind: "keys",
		delayControlHeld: control?.held ?? false,
		script: SCRIPT,
		smoke: opts.smoke,
		maxBusy: opts.maxBusy,
		subjects: [
			...subjects.map(({ side, runs }) => ({
				name: side.name,
				app: side.app,
				runs,
				limiters: cpuLimiters(runs),
			})),
			{
				name: `${first.name}-one-frame-later`,
				app: first.app,
				runs: result.delayed,
				limiters: cpuLimiters(result.delayed),
			},
		],
		notes: [
			`the display showed ${mac.display}`,
			"A key is posted to the app, so the keyboard and the panel itself are in no number.",
			"YEN's sessions are off, as a stock Ghostty has none.",
		],
	};
	writeRunFile(opts.work, measurement);
	const lines = reportLines(measurement);
	for (const line of lines) console.log(line);
	if (control) {
		const { held, answer } = control;
		writeFileSync(
			join(opts.work, "control.json"),
			`${JSON.stringify(answer, null, "\t")}\n`,
		);
		console.log(
			`CONTROL|${held ? "held" : "not held"}|one frame of ${mac.hz} Hz ${JSON.stringify(answer)}`,
		);
	}
	console.log(
		`RAN|key-screen|label=${lines.at(-1)?.split("|")[1]} runs=${opts.runs} sides=${subjects.length} out=<work>/keys.json`,
	);
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(`FAIL|key-screen|${(error as Error).message}`);
		process.exit(failureExitCode());
	}
}
