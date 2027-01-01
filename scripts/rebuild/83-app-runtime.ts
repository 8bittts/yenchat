// Runtime of one to three apps in one session: launch to the first window and
// to the first prompt, a key-latency proxy, scroll throughput with sessions
// off and on and in each pane style, the time from a new pane to its first
// prompt in zsh and in bash, memory with 1 and 10 panes, idle CPU and wakeups,
// also with 4 hidden tabs.
//
// Each `--app` names a YEN app or a stock Ghostty. A YEN app is measured as the
// signed verify copy (com.yenchat.yenverify) that
// scripts/manual/18-make-verify-copy.sh makes of it for the session.
// A stock Ghostty is measured as an unchanged copy in the work
// folder. All read the same config and run the same fixture shell. The apps
// take turns, and the first `--app` is compared with each other one.
//
// It needs the screen. Each launch is a user's: `open` brings the copy to the
// front, from an empty environment and with a short synthetic fixture home,
// and the app opens its own first window. The run fails when that window is
// not in front the whole time, also when another window of the app covers it.
// Keys and splits are guarded Apple events to the copy; nothing posts a key
// or mouse event to the desktop, and only processes the run recorded are ever
// signaled. The operator's YEN state is hashed before and after every launch,
// the copy's preference domain is put back, and any difference or stranded
// process fails the run. Control-C stops the copy and puts the domain back
// first.
//
// An app macOS does not let the terminal control gets no Apple event, because
// the event would raise a question only the operator may answer. Its numbers
// for keys and new panes are then absent, each named by an ABSENT line. With
// --allow a person is at the Mac: each app is started once before the runs, so
// macOS can ask, and a refusal ends the run at once.
//
// Usage: bun scripts/rebuild/83-app-runtime.ts --app <app> [--app <app>]... --work <scratch>
//   [--runs 5] [--smoke] [--max-busy 2] [--engine-panes] [--may-sign | --reuse-verify] [--verify-dir <folder>] [--allow]
// --engine-panes measures the first app twice, with direct panes and with
// panes of the engine it still links. --may-sign is the operator's word for
// a Developer ID signature. --reuse-verify requires an existing signed copy.
// Writes <scratch>/runtime.json. Prints a VALUE line per number, a VERDICT line
// per comparison and RAN|app-runtime|label=<measured|not a measurement>
// apps=<n> runs=<n> launches=<n>, or FAIL and exit 1 (128 and the signal's
// number after a signal).

import { type ChildProcess, spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { unregisterUnder } from "./lib/app-registration";
import {
	copyDescendants,
	endLeftovers,
	mergeRecorded,
	type RecordedProc,
	recordProc,
} from "./lib/capture-cleanup";
import { manifestSha256 } from "./lib/capture-input";
import {
	exportDomainState,
	procIdentity,
	restoreVerifyDomain,
	sameProcess,
	VERIFY_DOMAIN,
} from "./lib/capture-safety";
import { type Fixture, isFixtureHome, makeFixture } from "./lib/fixture-shell";
import {
	argValue,
	argValues,
	checkWorkDir,
	freshDir,
	mustRun,
	REPO_ROOT,
	run,
} from "./lib/host";
import {
	failureExitCode,
	pause,
	throwIfInterrupted,
	uninterrupted,
	waitFor,
	watchSignals,
} from "./lib/interrupt";
import {
	fixtureEnvironment,
	isolatedOpenEnv,
	SHARED_MAC_ENV,
} from "./lib/isolated-launch";
import {
	appFacts,
	cpuLimiters,
	finishRun,
	type Limiter,
	type MeasuredRun,
	type Measurement,
	median,
	newRun,
	nowMs,
	type Options,
	parseOptions,
	reportLines,
	rotation,
	startBusyReading,
	subjectNames,
	waitForQuiet,
	writeRunFile,
} from "./lib/measure";
import {
	diffSnapshots,
	OPERATOR_ROOTS,
	type Snapshot,
	snapshotDigest,
	snapshotOperatorState,
} from "./lib/operator-state";
import {
	type AfterReport,
	afterReceipt,
	beforeReceipt,
	beforeRun,
	type GuardSession,
	afterRun as guardAfterRun,
	recordStarted,
	singleBackendPlan,
} from "./lib/run-guard";
import { TOKEN_VARIABLE } from "./lib/run-guard-leftover";
import { userProcesses } from "./lib/run-guard-proc";
import {
	appCommandScript,
	jxaQuitScript,
	type ScriptTarget,
	SPLITS,
} from "./lib/run-guard-script";
import {
	guardTarget,
	recordTarget,
	type TargetIdentity,
} from "./lib/run-guard-target";
import {
	absentLines,
	automationRefusal,
	BASH_SPLITS,
	BASHRC,
	focusProblem,
	frontSamples,
	frontWindow,
	higherIsBetter,
	keyLatencies,
	keyValues,
	launchPreferences,
	type PaneEvent,
	paneConfig,
	paneEvent,
	scrollRate,
	scrollSeconds,
	scrollText,
	splitTrace,
	stampMs,
	sweepWait,
	TABS,
	type Variant,
	variantsFor,
	ZSHRC,
} from "./lib/runtime-workload";
import { comparisonReady, staticFacts } from "./lib/vt-static";

const SCRIPT = "scripts/rebuild/83-app-runtime.ts";
const KEYS = 40;
const KEY_INTERVAL_MS = 100;
/** The longest the probe may wait for an app's or the system's answer. */
const ANSWER_LIMIT_MS = 30_000;
/** The longest a person may take to answer macOS. */
const PERSON_LIMIT_MS = 120_000;
const SCROLL_MIB = 32;
// One print lasts about 0.14 s, so a single scheduling gap would move the rate
// by a fifth; 8 prints of the same file span about a second.
const SCROLL_REPEAT = 8;
const SETTLE_MS = 1000;
const IDLE_SETTLE_MS = 2000;
// The idle window ends before YEN's session sweep, 30 s after the launch.
const IDLE_WINDOW_MS = 12000;
/** The longest one app's run may take, apart from the wait for a quiet Mac. */
const RUN_LIMIT_MS = 15 * 60 * 1000;
/** More than one launch takes from its first guard to its last. */
const LAUNCH_S = 120;
const CLEAN_ENV = [
	`HOME=${homedir()}`,
	`USER=${userInfo().username}`,
	`LOGNAME=${userInfo().username}`,
	"SHELL=/bin/zsh",
	"PATH=/usr/bin:/bin:/usr/sbin:/sbin",
	"LANG=en_US.UTF-8",
	`TMPDIR=${process.env.TMPDIR ?? "/tmp"}`,
];

/** How an app is measured: the process name, the preference domain, and the copy that runs. */
export interface MeasuredApp {
	process: string;
	domain: string;
	copy: "verify" | "as-is";
}

export function measuredApp(app: string): MeasuredApp {
	const { executable, identifier } = appFacts(app);
	if (executable === "yen")
		return {
			process: "yenverify",
			domain: VERIFY_DOMAIN,
			copy: "verify",
		};
	if (executable === "ghostty")
		return { process: "ghostty", domain: identifier, copy: "as-is" };
	throw new Error(
		`${identifier} (${executable}) is neither a YEN app nor a stock Ghostty`,
	);
}

type Panes = "direct" | "engine";

/** One side of the comparison: an app, and the kind of pane when an app gives two sides. */
export interface Side {
	app: string;
	name: string;
	panes?: Panes;
}

/** An app with no direct pane ignores the preference, so both its sides would be the engine. */
function linksDirectPanes({ app }: Side): boolean {
	const main = join(app, "Contents/MacOS", appFacts(app).executable);
	return comparisonReady(staticFacts(main, "yen"));
}

/** The sides of a run. With `both`, the first app is measured with each kind of pane. */
export function sidesOf(
	apps: Side[],
	both: boolean,
	links: (side: Side) => boolean = linksDirectPanes,
): Side[] {
	const [first, ...others] = apps;
	if (!both || !first) return apps;
	if (!links(first))
		throw new Error(
			`${first.name} links no direct pane or lacks a self-contained comparison build`,
		);
	const side = (panes: Panes): Side => ({
		...first,
		name: `${first.name}-${panes}`,
		panes,
	});
	return [side("direct"), side("engine"), ...others];
}

/** The verify copy of a YEN app is signed with the release's identity, which only the operator allows. */
export function requireSigningWord(
	targets: Pick<MeasuredApp, "copy">[],
	argv: string[],
): void {
	if (argv.includes("--reuse-verify")) {
		if (argv.includes("--may-sign"))
			throw new Error("--reuse-verify conflicts with --may-sign");
		const folders = argValues("--verify-dir", argv);
		if (
			folders.length !== 1 ||
			!folders[0] ||
			!statSync(folders[0], { throwIfNoEntry: false })?.isDirectory()
		)
			throw new Error("--reuse-verify requires one existing --verify-dir");
		return;
	}
	if (argv.includes("--may-sign")) return;
	if (targets.some((target) => target.copy === "verify"))
		throw new Error(
			"use --reuse-verify with an existing --verify-dir or ask the operator before passing --may-sign",
		);
}

export interface Ctx {
	opts: Options;
	work: string;
	target: MeasuredApp;
	name: string;
	app: string;
	probe: string;
	/** The copy's preference domain as it was before the session. */
	backup: string;
	domain: "present" | "absent";
	/** The kind of pane a YEN app with both kinds opens. */
	panes?: Panes;
	/** The operator's state no launch may change. */
	roots: readonly string[];
	/**
	 * Why this app gets no Apple event, empty when it does, and undefined until
	 * its first launch asked. The answer holds for the session, so every round
	 * has the same metrics.
	 */
	noEvents?: string;
	launches: number;
	runs: MeasuredRun[];
}

/** No measured copy carries the release identity, so a shared Mac is assumed. */
const TARGET_OPTIONS = { sharedMac: true };

/** One launch's guard session and the copy it started, once recorded. */
export interface RunState {
	session: GuardSession;
	pid: number;
	/** The number of the terminal window the launch opened. */
	window: number;
	target: TargetIdentity | null;
	/** Whether the copy may be sent an Apple event without a dialog. */
	mayScript: boolean;
}

// ---------------------------------------------------------------- measured copy

function processPids(name: string): number[] {
	const result = run("/usr/bin/pgrep", ["-x", name]);
	if (result.status === 1) return [];
	if (result.status !== 0)
		throw new Error(`pgrep could not list ${name} processes`);
	return result.stdout.trim().split("\n").map(Number);
}

/**
 * The key sender addresses the copy by its path in this run's own work folder.
 * Whatever process that path resolves to, it can only be the recorded pid when
 * no other process of that name runs; another session's copy fails the run.
 */
export function onlyCopyProblem(
	name: string,
	pid: number,
	running: number[],
): string {
	if (running.length === 1 && running[0] === pid) return "";
	return `expected only the launched copy ${pid}, found ${name} pids ${running.join(", ") || "none"}`;
}

function onlyCopy(ctx: Ctx, pid: number, when: string): void {
	const name = ctx.target.process;
	const problem = onlyCopyProblem(name, pid, processPids(name));
	if (problem) throw new Error(`${when}: ${problem}`);
}

function preflight(name: string): void {
	const lock = run("/usr/sbin/ioreg", ["-n", "Root", "-d1", "-a"]).stdout;
	if (/CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(lock))
		throw new Error(
			"the screen is locked; a launched copy would create no window",
		);
	const running = processPids(name);
	if (running.length > 0)
		throw new Error(
			`a ${name} process is already running (pid ${running.join(", ")}); wait for its session`,
		);
}

/** The copy the runs launch. A quarantined app would open a dialog, so it is refused. */
function makeCopy(work: string, app: string, target: MeasuredApp): string {
	if (run("xattr", ["-p", "com.apple.quarantine", app]).status === 0)
		throw new Error(`${app} is quarantined; measure a copy that is not`);
	if (target.copy === "verify") {
		requireSigningWord([target], process.argv);
		const folder = argValues("--verify-dir")[0];
		if (!folder) return makeVerifyCopy(work, app, freshDir(work, "verify"));
		checkWorkDir(dirname(folder));
		const copy = sharedVerifyCopy(
			folder,
			app,
			process.argv.includes("--may-sign")
				? () => makeVerifyCopy(work, app, folder)
				: undefined,
		);
		mustRun("bash", [
			join(REPO_ROOT, "scripts/lib/verify-check-only-copy.sh"),
			copy,
		]);
		const team = mustRun("/bin/bash", [
			"-euc",
			'source "$1"; printf "%s" "$TEAM_ID"',
			"verify",
			join(REPO_ROOT, "scripts/lib/signing-constants.sh"),
		]);
		mustRun("/usr/bin/codesign", [
			"--verify",
			`-R=anchor apple generic and identifier "com.yenchat.yenverify" and certificate leaf[subject.OU] = "${team}" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists`,
			copy,
		]);
		return copy;
	}
	const copy = join(realpathSync(freshDir(work, "copy")), "Measured.app");
	mustRun("/usr/bin/ditto", [app, copy]);
	return copy;
}

export function sharedVerifyCopy(
	folder: string,
	source: string,
	sign: (() => string) | undefined,
): string {
	const receipt = join(folder, "signed.json");
	const app = join(folder, "YENVerify.app");
	const original = manifestSha256(source);
	if (!existsSync(folder)) {
		if (!sign) throw new Error("the signed verify copy is missing");
		mkdirSync(folder);
		if (realpathSync(sign()) !== realpathSync(app))
			throw new Error("unexpected location of verify copy");
		writeFileSync(
			receipt,
			JSON.stringify({ original, copy: manifestSha256(app) }),
			{ flag: "wx" },
		);
	} else {
		if (!existsSync(receipt))
			throw new Error(
				"incomplete verify copy; check the previous signing attempt",
			);
		const saved = JSON.parse(readFileSync(receipt, "utf8"));
		if (saved.original !== original || saved.copy !== manifestSha256(app))
			throw new Error("the app or its signed copy changed");
	}
	return realpathSync(app);
}

export function unregisterVerifyCopies(contexts: Ctx[]): void {
	for (const app of new Set(
		contexts.filter((c) => c.target.copy === "verify").map((c) => c.app),
	)) {
		unregisterUnder(app);
	}
}

function makeVerifyCopy(
	work: string,
	source: string,
	verifyDir: string,
): string {
	const result = run(
		"bash",
		[join(REPO_ROOT, "scripts/manual/18-make-verify-copy.sh"), "--app", source],
		{
			env: {
				...process.env,
				NODE_ENV: "production",
				YEN_VERIFY_DIR: verifyDir,
			},
		},
	);
	writeFileSync(join(work, "verify-copy.log"), result.stdout + result.stderr);
	const app = /^YEN_VERIFY_APP=(.+)$/m.exec(result.stdout)?.[1];
	if (
		result.status !== 0 ||
		!app ||
		!result.stdout.includes("RAN|verify-copy|")
	)
		throw new Error(
			`18-make-verify-copy.sh failed (exit ${result.status}); see verify-copy.log in the work directory`,
		);
	return app;
}

/**
 * A clean preference domain with the launch's settings. A stock Ghostty shares
 * its domain with the operator's own, so nothing is written there.
 */
function prepareDomain(ctx: Ctx, variant: Variant): void {
	if (ctx.target.copy !== "verify") return;
	const { domain } = ctx.target;
	run("defaults", ["delete", domain]);
	for (const preference of launchPreferences(variant, ctx.panes))
		mustRun("defaults", ["write", domain, ...preference]);
}

export function compileProbe(work: string): string {
	const out = join(work, "runtime-probe");
	mustRun("swiftc", [
		"-O",
		"-o",
		out,
		join(REPO_ROOT, "scripts/rebuild/lib/runtime-probe.swift"),
	]);
	return out;
}

// ---------------------------------------------------------------- one run

/** Whether the pid runs. One of root, such as login(1), refuses the signal but runs. */
export function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/**
 * The config both apps read, with no automatic update check: YEN from the file
 * SHARED_MAC_ENV names (YEN_CONFIG_PATH inside the fixture
 * home), a stock Ghostty from XDG_CONFIG_HOME. Without YEN_CONFIG_PATH the engine and Settings use the fixed folder
 * `Application Support/com.yenchat.yen`, which is the operator's own whatever
 * the bundle identifier.
 */
export const RUNTIME_CONFIG = `# Synthetic runtime-measurement config.
window-save-state = never
window-width = 120
window-height = 36
confirm-close-surface = false
auto-update = off
`;

/** Extra variables a launch may add: the workload's own, and fixture overrides inside the home. */
const EXTRA_NAME = /^(BUD_[A-Z_]+|YEN_RUN_GUARD_TOKEN)$/;

/**
 * The `open --env` arguments of a launch, without launching. Every variable of
 * the committed isolation list points inside the fixture home; it throws when
 * the home is not a fixture folder, when an extra variable is not the
 * workload's own or reaches outside, and when the config file is missing.
 */
export function runtimeOpenEnv(
	template: Record<string, string>,
	fixture: Fixture,
	extras: Record<string, string>,
): string[] {
	if (!isFixtureHome(fixture.home))
		throw new Error(
			`refusing to launch: ${fixture.home} is not a fixture home made by makeFixture`,
		);
	for (const name of Object.keys(extras))
		if (!EXTRA_NAME.test(name) && !(name in template))
			throw new Error(
				`refusing to launch: ${name} is not a workload or isolation variable`,
			);
	const args = isolatedOpenEnv(template, fixture.home, extras);
	const config = fixtureEnvironment(template, fixture.home).YEN_CONFIG_PATH;
	if (!config || !/^auto-update = off$/m.test(readFileSync(config, "utf8")))
		throw new Error(
			"refusing to launch: the fixture config does not set auto-update = off",
		);
	return args;
}

/** Write the runtime config where each app reads it, inside the fixture home. */
export function writeRuntimeConfig(
	template: Record<string, string>,
	home: string,
	text: string = RUNTIME_CONFIG,
): void {
	const env = fixtureEnvironment(template, home);
	if (!env.YEN_CONFIG_PATH || !env.XDG_CONFIG_HOME)
		throw new Error("SHARED_MAC_ENV names no config path");
	for (const path of [
		env.YEN_CONFIG_PATH,
		join(env.XDG_CONFIG_HOME, "ghostty/config"),
	]) {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
	}
}

/** The `open` arguments of a launch: a new copy, brought to the front as a click does. */
export function openArguments(
	app: string,
	environment: string[],
	runDir: string,
): string[] {
	return [
		"-n",
		"-a",
		app,
		...environment,
		"--stdout",
		join(runDir, "app-stdout.log"),
		"--stderr",
		join(runDir, "app-stderr.log"),
	];
}

/** Launch the copy; needs the session `beforeRun` returned. */
function launch(
	session: GuardSession,
	ctx: Ctx,
	fixture: Fixture,
	runDir: string,
	keys: number,
): void {
	const environment = runtimeOpenEnv(SHARED_MAC_ENV, fixture, {
		BUD_OUT: fixture.out,
		BUD_SCROLL_FILE: join(fixture.home, "s.txt"),
		BUD_SCROLL_REPEAT: String(SCROLL_REPEAT),
		BUD_KEYS: String(keys),
		[TOKEN_VARIABLE]: session.token,
	});
	mustRun("/usr/bin/env", [
		"-i",
		...CLEAN_ENV,
		"/usr/bin/open",
		...openArguments(ctx.app, environment, runDir),
	]);
}

interface Probe {
	child: ChildProcess;
	output: () => string;
}

function startProbe(ctx: Ctx, args: string[]): Probe {
	let out = "";
	const child = spawn(ctx.probe, args, { env: { NODE_ENV: "production" } });
	child.stdout?.on("data", (d: Buffer) => {
		out += d.toString();
	});
	return { child, output: () => out };
}

async function stopProbe(probe: Probe): Promise<void> {
	if (probe.child.exitCode === null) probe.child.kill("SIGTERM");
	await waitFor(
		() => probe.child.exitCode !== null || probe.child.signalCode !== null,
		5000,
	);
}

interface Usage {
	cpuSeconds: number;
	wakeups: number;
}

/** CPU seconds and wakeups of each process since it started. */
export function parseUsage(text: string, pids: number[]): Usage[] {
	const lines = text
		.trim()
		.split("\n")
		.map((l) => l.replaceAll(" ", "\n"));
	const read = lines.map(keyValues);
	return pids.map((pid) => {
		const line = read.find((l) => l.pid === String(pid));
		const cpuSeconds = Number(line?.cpu_us ?? Number.NaN) / 1e6;
		const wakeups = Number(line?.wakeups ?? Number.NaN);
		if (!(cpuSeconds >= 0 && wakeups >= 0))
			throw new Error(`the probe gave no usage for pid ${pid}`);
		return { cpuSeconds, wakeups };
	});
}

export function usage(ctx: Ctx, pids: number[]): Usage[] {
	if (pids.length === 0) return [];
	return parseUsage(mustRun(ctx.probe, ["usage", ...pids.map(String)]), pids);
}

/** What `footprint -f bytes` says a process holds, in MiB. */
export function footprintMiB(text: string): number {
	const m =
		/phys_footprint:\s*([\d,]+)/.exec(text) ??
		/Footprint:\s*([\d,]+)\s*B/.exec(text);
	const bytes = Number(m?.[1]?.replace(/,/g, "") ?? Number.NaN);
	if (!(bytes > 0)) throw new Error("footprint printed no physical footprint");
	return bytes / 1048576;
}

function memoryMiB(pids: number[]): number {
	return pids.reduce(
		(sum, pid) =>
			sum + footprintMiB(mustRun("footprint", ["-f", "bytes", String(pid)])),
		0,
	);
}

/** Milliseconds from the process start to the shell's first prompt. */
export function promptLatency(promptMs: number, startMicros: number): number {
	const ms = promptMs - startMicros / 1000;
	if (!(startMicros > 0 && ms > 0))
		throw new Error(`the first prompt has no valid time: ${ms}`);
	return ms;
}

/** Interrupt wakeups per second between two readings of the counter. */
export function wakeupRate(
	first: number,
	last: number,
	seconds: number,
): number {
	const delta = last - first;
	if (!(delta >= 0 && seconds > 0))
		throw new Error("the wakeups counter gave no difference");
	return delta / seconds;
}

/**
 * The key sender's AppleScript: the copy's path, guarded by `if it is
 * running then`, through the run-guard lint (`_docs/16-rebuild.md` → Run
 * guards).
 */
export function keyScript(target: ScriptTarget): string {
	return appCommandScript(target, 'send key "a" to terminal 1 of window 1');
}

/** The target guard's refusal, or null when the pid is still the recorded copy. */
function refusal(state: RunState, app: string): string | null {
	if (!state.target) return "no recorded target";
	try {
		guardTarget(state.target, app, TARGET_OPTIONS);
		return null;
	} catch (error) {
		return (error as Error).message;
	}
}

/** Ask macOS, without a dialog, whether this app may be sent an Apple event. */
function askPermission(ctx: Ctx, state: RunState): void {
	ctx.noEvents ??= automationRefusal(
		mustRun(ctx.probe, [
			"permission",
			String(state.pid),
			String(ANSWER_LIMIT_MS),
		]),
	);
	state.mayScript = ctx.noEvents === "";
}

/**
 * Quit the copy this run started, addressed by its process identifier: another
 * session may run a copy with the same bundle identifier, and an address by
 * path or identifier could reach it (`_docs/05-infrastructure.md`). The quit
 * and the signal each pass the target guard first. A copy that may get no Apple
 * event gets the signal only.
 */
async function stopCopy(state: RunState, app: string): Promise<string> {
	const pid = state.pid;
	const first = refusal(state, app);
	if (first || !state.target) return `refused: ${first}`;
	if (state.mayScript) {
		run("osascript", ["-l", "JavaScript", "-e", jxaQuitScript(state.target)]);
		if (await waitFor(() => !alive(pid), 20000))
			return "apple-event-quit-by-pid";
	}
	const second = refusal(state, app);
	if (second) return `refused: ${second}`;
	process.kill(pid, "SIGTERM");
	if (await waitFor(() => !alive(pid), 10000)) return "sigterm";
	return "still-running";
}

/** The zmx processes of this launch: their file is in the copy or in the fixture home. */
function sessionPids(ctx: Ctx, fixture: Fixture): number[] {
	const roots = [ctx.app, fixture.home].map((path) => realpathSync(path));
	return userProcesses()
		.filter(({ executable }) => {
			if (!executable || !basename(executable).startsWith("zmx")) return false;
			return roots.some((root) => executable.startsWith(`${root}/`));
		})
		.map((p) => p.pid);
}

/** The copy's processes now; a session's daemon and its shell are not below the copy. */
function launchTree(
	ctx: Ctx,
	state: RunState,
	fixture: Fixture,
): RecordedProc[] {
	return [state.pid, ...sessionPids(ctx, fixture)].reduce<RecordedProc[]>(
		(tree, pid) => {
			const root = recordProc(pid);
			if (!root) return tree;
			const own = pid === state.pid ? [] : [root];
			return mergeRecorded(tree, [...own, ...copyDescendants(root)]);
		},
		[],
	);
}

/** One step of a launch: its length and the CPU the app and its sessions used. */
interface Step {
	ctx: Ctx;
	state: RunState;
	zmx: number[];
}

function stepUsage({ ctx, state, zmx }: Step) {
	const [app, ...sessions] = usage(ctx, [state.pid, ...zmx]);
	if (!app) throw new Error("the app has no usage");
	return {
		app,
		zmx: sessions.reduce((sum, s) => sum + s.cpuSeconds, 0),
	};
}

/** Cores the app and its sessions used between two readings. */
function stepCores(
	step: Step,
	first: ReturnType<typeof stepUsage>,
	last: ReturnType<typeof stepUsage>,
	seconds: number,
): Record<string, number> {
	const cores: Record<string, number> = {
		[step.ctx.target.process]:
			(last.app.cpuSeconds - first.app.cpuSeconds) / seconds,
	};
	if (step.zmx.length > 0) cores.zmx = (last.zmx - first.zmx) / seconds;
	return cores;
}

type SplitTrace = ReturnType<typeof splitTrace>;

export interface Observed {
	splitTrace?: SplitTrace;
	values: Record<string, number>;
	cores: Record<string, Record<string, number>>;
	busy: number[];
	/** The window and the grid, to prove that a pane style took effect. */
	shape: string;
	receipt: string;
}

/** Print the file and wait until the terminal has read it. */
async function scrollStep(
	step: Step,
	fixture: Fixture,
	seen: Observed,
): Promise<void> {
	const first = stepUsage(step);
	writeFileSync(join(fixture.out, "go-scroll"), "");
	const path = join(fixture.out, "scroll.txt");
	if (!(await waitFor(() => existsSync(path), 180000)))
		throw new Error("the fixture shell never finished the print");
	const last = stepUsage(step);
	const text = readFileSync(path, "utf8");
	const metric = "scroll-throughput";
	const bytes = statSync(join(fixture.home, "s.txt")).size;
	seen.values[metric] = scrollRate(text, bytes, SCROLL_REPEAT);
	seen.cores[metric] = stepCores(
		step,
		first,
		last,
		scrollSeconds(text, SCROLL_REPEAT),
	);
	const shell = keyValues(readFileSync(join(fixture.out, "shell.txt"), "utf8"));
	if (!(Number(shell.columns) >= 80))
		throw new Error(`the pane has ${shell.columns} columns; a line would wrap`);
	seen.shape += ` grid=${shell.columns}x${shell.lines}`;
}

async function keyStep(
	step: Step,
	fixture: Fixture,
	runDir: string,
	seen: Observed,
): Promise<void> {
	const { ctx, state } = step;
	if (!state.mayScript) return;
	const { pid } = state;
	onlyCopy(ctx, pid, "before the keys");
	const refused = refusal(state, ctx.app);
	if (refused || !state.target)
		throw new Error(`target guard before the keys: ${refused}`);
	const first = stepUsage(step);
	const at = nowMs();
	const sender = mustRun(ctx.probe, [
		"keys",
		keyScript(state.target),
		String(KEYS),
		String(KEY_INTERVAL_MS),
		String(ANSWER_LIMIT_MS),
	]);
	const last = stepUsage(step);
	const seconds = (nowMs() - at) / 1000;
	onlyCopy(ctx, pid, "after the keys");
	writeFileSync(join(runDir, "keys-sent.txt"), sender);
	if (!(await waitFor(() => existsSync(join(fixture.out, "done")), 30000)))
		throw new Error("the fixture shell never finished the keys");
	const read = readFileSync(join(fixture.out, "keys.txt"), "utf8");
	seen.values["key-latency-send-key"] = median(
		keyLatencies(read, sender, KEYS),
	);
	seen.cores["key-latency-send-key"] = stepCores(step, first, last, seconds);
}

/** CPU and wakeups of a focused window that prints nothing, and other work on the Mac. */
async function idleStep(step: Step, seen: Observed): Promise<void> {
	await pause(IDLE_SETTLE_MS);
	const mac = startBusyReading();
	const at = nowMs();
	const first = stepUsage(step);
	await pause(IDLE_WINDOW_MS);
	const last = stepUsage(step);
	const seconds = (nowMs() - at) / 1000;
	const cores = stepCores(step, first, last, seconds);
	const own = Object.values(cores).reduce((sum, n) => sum + n, 0);
	seen.busy.push(Math.max(0, mac() - own));
	seen.cores["idle-cpu"] = cores;
	seen.values["idle-cpu"] = (cores[step.ctx.target.process] as number) * 100;
	seen.values["idle-wakeups"] = wakeupRate(
		first.app.wakeups,
		last.app.wakeups,
		seconds,
	);
}

/** Send each command, which opens one pane; each time runs from the event to the new shell's prompt. */
async function openPanes(
	{ ctx, state }: Step,
	fixture: Fixture,
	commands: string[],
): Promise<PaneEvent[]> {
	if (!state.mayScript) throw new Error("no permission to open a pane");
	const prompts = () =>
		readdirSync(fixture.out).filter((f) => f.startsWith("pane-"));
	const known = new Set(prompts());
	if (known.size > 0)
		throw new Error(`${known.size} panes opened that the run did not ask for`);
	const events: PaneEvent[] = [];
	for (const command of commands) {
		const refused = refusal(state, ctx.app);
		if (refused || !state.target)
			throw new Error(`target guard before a new pane: ${refused}`);
		const script = appCommandScript(state.target, command);
		const sent = mustRun(ctx.probe, [
			"keys",
			script,
			"1",
			"0",
			String(ANSWER_LIMIT_MS),
		]);
		const added = () => prompts().filter((f) => !known.has(f));
		if (!(await waitFor(() => added().length > 0, 30000)))
			throw new Error(`pane ${events.length + 2} had no prompt`);
		const [name, ...more] = added();
		if (!name || more.length > 0)
			throw new Error("one command opened more than one pane");
		known.add(name);
		const promptUs = Number(
			statSync(join(fixture.out, name), { bigint: true }).birthtimeNs / 1000n,
		);
		events.push(paneEvent(sent, name, promptUs));
	}
	return events;
}

async function splitStep(
	step: Step,
	fixture: Fixture,
	variant: Variant,
	seen: Observed,
): Promise<void> {
	if (!step.state.mayScript) return;
	const metric = `pane-first-prompt-${variant.shell}`;
	const count = variant.shell === "bash" ? BASH_SPLITS : SPLITS.length;
	const first = stepUsage({ ...step, zmx: [] });
	const at = nowMs();
	const events = await openPanes(step, fixture, SPLITS.slice(0, count));
	const last = stepUsage({ ...step, zmx: [] });
	seen.cores[metric] = stepCores(
		{ ...step, zmx: [] },
		first,
		last,
		(nowMs() - at) / 1000,
	);
	requireSessions(step.ctx, fixture, variant, count + 1);
	const births = variant.sessions
		? null
		: mustRun(step.ctx.probe, [
				"births",
				String(step.state.pid),
				...events.map((e) => String(e.pid)),
			]);
	seen.splitTrace = splitTrace(variant, events, births);
}

/** Hide the first pane behind new tabs; the newest one is then the window that must stay in front. */
async function tabStep(step: Step, fixture: Fixture): Promise<void> {
	const { ctx, state } = step;
	if (!state.mayScript) return;
	const command = "new tab in window 1";
	await openPanes(step, fixture, Array(TABS - 1).fill(command));
	const watch = startProbe(ctx, ["watch"]);
	try {
		await pause(SETTLE_MS);
		state.window = frontWindow(watch.output(), state.pid);
	} finally {
		await uninterrupted(() => stopProbe(watch));
	}
}

/** Sessions must be as the launch asked, or its numbers belong to another launch. */
function requireSessions(
	ctx: Ctx,
	fixture: Fixture,
	variant: Variant,
	panes: number,
): number[] {
	const pids = sessionPids(ctx, fixture);
	if (variant.sessions ? pids.length < panes : pids.length > 0)
		throw new Error(
			`${pids.length} zmx processes for ${panes} panes with sessions ${variant.sessions ? "on" : "off"}`,
		);
	return pids;
}

/** Launch the copy and return its first window; the copy's path is this run's alone. */
async function launchToWindow(
	ctx: Ctx,
	state: RunState,
	fixture: Fixture,
	runDir: string,
	keys: number,
): Promise<{ win: Record<string, string>; openMs: number }> {
	const probe = startProbe(ctx, ["window", ctx.app, "30000"]);
	try {
		if (!(await waitFor(() => probe.output().includes("ready"), 5000)))
			throw new Error("the window probe did not start");
		const openMs = Date.now();
		launch(state.session, ctx, fixture, runDir, keys);
		await waitFor(() => probe.child.exitCode !== null, 35000, 5);
		const win = windowFields(probe.output());
		if (!(Number(win.start_us) / 1000 >= openMs))
			throw new Error(`pid ${win.pid} started before this launch`);
		return { win, openMs };
	} finally {
		await uninterrupted(() => stopProbe(probe));
	}
}

/** Launch the copy and record it as the one process that the run may drive and end. */
export async function openWindow(
	ctx: Ctx,
	state: RunState,
	fixture: Fixture,
	runDir: string,
	keys: number,
): Promise<{ win: Record<string, string>; openMs: number }> {
	const opened = await launchToWindow(ctx, state, fixture, runDir, keys);
	const pid = Number(opened.win.pid);
	state.pid = pid;
	state.window = Number(opened.win.id);
	recordStarted(state.session, pid);
	state.target = recordTarget(pid, ctx.app, TARGET_OPTIONS);
	return opened;
}

async function firstWindow(
	ctx: Ctx,
	state: RunState,
	fixture: Fixture,
	runDir: string,
	variant: Variant,
	seen: Observed,
): Promise<void> {
	const keys = variant.full ? KEYS : 0;
	const { win, openMs } = await openWindow(ctx, state, fixture, runDir, keys);
	const { pid } = state;
	const prompt = join(fixture.out, "prompt");
	if (!(await waitFor(() => existsSync(prompt), 30000)))
		throw new Error("the first pane had no prompt");
	const [used] = usage(ctx, [pid]);
	const startMs = Number(win.start_us) / 1000;
	const seconds = (Date.now() - startMs) / 1000;
	seen.shape = `window=${win.w}x${win.h}`;
	if (!variant.full) return;
	const cores = {
		[ctx.target.process]: (used?.cpuSeconds ?? Number.NaN) / seconds,
	};
	const windowMs = Number(win.window_us) / 1000;
	Object.assign(seen.values, {
		"launch-first-window": windowMs - startMs,
		"launch-first-prompt": promptLatency(stampMs(prompt), Number(win.start_us)),
		"launch-open-to-window": windowMs - openMs,
	});
	for (const metric of Object.keys(seen.values)) seen.cores[metric] = cores;
}

async function tenPanesMemory(
	{ ctx, state }: Step,
	fixture: Fixture,
	variant: Variant,
	seen: Observed,
): Promise<void> {
	await pause(IDLE_SETTLE_MS);
	seen.values["memory-10-panes"] = memoryMiB([state.pid]);
	const all = requireSessions(ctx, fixture, variant, 10);
	if (variant.sessions)
		seen.values["memory-sessions-10-panes"] = memoryMiB(all);
}

/** What a window with hidden tabs uses while it prints nothing. */
async function tabsIdle(
	{ ctx, state }: Step,
	fixture: Fixture,
	variant: Variant,
	seen: Observed,
): Promise<void> {
	if (!state.mayScript) return;
	const zmx = requireSessions(ctx, fixture, variant, TABS);
	await idleStep({ ctx, state, zmx }, seen);
	seen.values.memory = memoryMiB([state.pid]);
}

async function observe(
	ctx: Ctx,
	state: RunState,
	fixture: Fixture,
	runDir: string,
	variant: Variant,
): Promise<Observed> {
	const seen: Observed = {
		values: {},
		cores: {},
		busy: [],
		shape: "",
		receipt: "",
	};
	const began = nowMs();
	await firstWindow(ctx, state, fixture, runDir, variant, seen);
	await pause(SETTLE_MS);
	askPermission(ctx, state);
	const zmx = requireSessions(ctx, fixture, variant, 1);
	const step: Step = { ctx, state, zmx };
	if (variant.tabs) await tabStep(step, fixture);
	const watch = startProbe(ctx, ["watch"]);
	const watched = nowMs();
	try {
		if (variant.tabs) await tabsIdle(step, fixture, variant, seen);
		else if (variant.shell === "zsh") await scrollStep(step, fixture, seen);
		else await splitStep(step, fixture, variant, seen);
		if (variant.full) {
			await keyStep(step, fixture, runDir, seen);
			seen.values["memory-1-pane"] = memoryMiB([state.pid]);
			await idleStep(step, seen);
			await splitStep(step, fixture, variant, seen);
			if (state.mayScript) await tenPanesMemory(step, fixture, variant, seen);
		}
		const away = focusProblem(
			frontSamples(watch.output(), state.pid, state.window),
			(nowMs() - watched) / 1000,
		);
		if (away) throw new Error(away);
	} finally {
		await uninterrupted(() => stopProbe(watch));
	}
	seen.receipt = `${variant.key}: ${seen.shape} zmx=${sessionPids(ctx, fixture).length} seconds=${Math.round((nowMs() - began) / 1000)}`;
	return seen;
}

/** The probe's `pid= id= window_us= start_us= w= h=` line. */
function windowFields(text: string): Record<string, string> {
	const line = text.split("\n").find((l) => l.startsWith("pid="));
	if (!line)
		throw new Error(
			`the window probe saw no window: ${text.trim() || "no output"}`,
		);
	return Object.fromEntries(
		line.split(" ").map((kv) => kv.split("=") as [string, string]),
	);
}

function writeFixture(configOf: Workload["configOf"]): Fixture {
	const fixture = makeFixture();
	writeFileSync(join(fixture.zdotdir, ".zshrc"), ZSHRC);
	writeFileSync(join(fixture.home, "bashrc"), BASHRC);
	writeFileSync(join(fixture.home, "s.txt"), scrollText(SCROLL_MIB));
	writeRuntimeConfig(
		SHARED_MAC_ENV,
		fixture.home,
		RUNTIME_CONFIG + configOf(fixture),
	);
	return fixture;
}

/** The guard's session of one launch; a refusal leaves no fixture home. */
function guardSession(ctx: Ctx, i: number, fixture: Fixture): GuardSession {
	try {
		return beforeRun(
			singleBackendPlan("measured", ctx.app, fixture.home, homedir()),
			// The first round also requires that the operator's state is at rest.
			{ harnessPid: process.pid, quietSeconds: i === 0 ? 3 : undefined },
		);
	} catch (error) {
		rmSync(fixture.home, { recursive: true, force: true });
		throw error;
	}
}

/** Wait when the operator's own YEN would check its sessions during the next launch. */
async function afterSessionCheck(): Promise<void> {
	const dir = join(homedir(), ".local/state/yen/zmx/logs");
	const names = existsSync(dir)
		? readdirSync(dir).filter((n) => n.endsWith(".log"))
		: [];
	const seconds = sweepWait(
		names.map((n) => readFileSync(join(dir, n), "utf8")),
		Date.now() / 1000,
		LAUNCH_S,
	);
	if (seconds === 0) return;
	console.log(`RAN|runtime-wait|session_check seconds=${Math.ceil(seconds)}`);
	await pause(seconds * 1000);
	throwIfInterrupted();
}

/** What a launch does between the start of the copy and its end. */
export interface Workload {
	/** Lines after `RUNTIME_CONFIG`. */
	configOf: (fixture: Fixture) => string;
	observe: (
		ctx: Ctx,
		state: RunState,
		fixture: Fixture,
		runDir: string,
		variant: Variant,
	) => Promise<Observed>;
}

/** One launch of one app. Its cleanup runs to the end also after a signal. */
export async function oneRun(
	ctx: Ctx,
	i: number,
	variant: Variant,
	{ configOf, observe }: Workload,
): Promise<Observed> {
	await afterSessionCheck();
	preflight(ctx.target.process);
	const runDir = freshDir(ctx.work, `runtime-${i}-${variant.key}`);
	const before = snapshotOperatorState(homedir(), ctx.roots);
	const fixture = writeFixture(configOf);
	const session = guardSession(ctx, i, fixture);
	console.log(beforeReceipt(session));
	const state: RunState = {
		session,
		pid: 0,
		window: 0,
		target: null,
		mayScript: false,
	};
	const problems: string[] = [];
	/** Run a step; its failure fails the launch, and the later steps still run. */
	const attempt = async <T>(step: () => T | Promise<T>): Promise<T | null> => {
		try {
			return await step();
		} catch (error) {
			problems.push((error as Error).message);
			return null;
		}
	};
	const observed = await attempt(() => {
		prepareDomain(ctx, variant);
		return observe(ctx, state, fixture, runDir, variant);
	});
	await uninterrupted(async () => {
		if (!state.target) await adoptLaunched(state, ctx);
		let left: RecordedProc[] = [];
		await attempt(async () => {
			const tree = launchTree(ctx, state, fixture);
			const stoppedBy = state.pid
				? await stopCopy(state, ctx.app)
				: "not-launched";
			console.log(`RAN|runtime-stop|by=${stoppedBy} processes=${tree.length}`);
			// Sessions outlive a quit by design; anything else gets time to end alone.
			left = endLeftovers(
				tree,
				variant.sessions ? 0 : 3000,
				10000,
			).stillRunning;
		});
		await attempt(() => {
			if (!restoreDomain(ctx))
				throw new Error(
					`the preference domain ${ctx.target.domain} was not put back; its backup is ${basename(ctx.backup)} in the work folder`,
				);
		});
		await attempt(() => {
			mustRun("/usr/bin/ditto", [fixture.out, join(runDir, "fixture-out")]);
		});
		await attempt(() => {
			const guard = guardAfterRun(session);
			console.log(afterReceipt(guard));
			problems.push(...guardProblems(guard));
		});
		rmSync(fixture.home, { recursive: true, force: true });
		await attempt(() => {
			problems.push(...afterRun(ctx, before, left));
		});
	});
	if (problems.length > 0 || !observed)
		throw new Error(`run ${i}: ${problems.join("; ")}`);
	return observed;
}

/**
 * Record a copy that started but failed before observe recorded it. The
 * preflight refused to start while any process of its name ran, so the only one now is
 * this run's; the target guard still checks it is inside the copy.
 */
async function adoptLaunched(state: RunState, ctx: Ctx): Promise<void> {
	if (!state.pid)
		await waitFor(() => processPids(ctx.target.process).length > 0, 2000);
	const pid = state.pid || (processPids(ctx.target.process)[0] ?? 0);
	if (!pid) return;
	try {
		const target = recordTarget(pid, ctx.app, TARGET_OPTIONS);
		state.pid = pid;
		state.target = target;
		if (!state.session.started.some((s) => s.pid === pid))
			recordStarted(state.session, pid);
	} catch {
		// Not this run's copy, or gone; a copy that still runs fails afterRun.
	}
}

/** Put the copy's preference domain back; an unchanged one is not written. */
function restoreDomain(ctx: Ctx): boolean {
	const now = `${ctx.backup}.now`;
	if (
		exportDomainState(now, ctx.target.domain) === ctx.domain &&
		readFileSync(now).equals(readFileSync(ctx.backup))
	)
		return true;
	return restoreVerifyDomain(ctx.backup, ctx.domain, ctx.target.domain);
}

/** The run guard's problems, each marked as the guard's; every one fails the run. */
export function guardProblems(guard: AfterReport): string[] {
	return guard.problems.map((p) => `run guard: ${p}`);
}

/**
 * The checks after a launch: the operator's state, stranded processes and the
 * quit. Changed paths are listed, never their content.
 */
function afterRun(ctx: Ctx, before: Snapshot, left: RecordedProc[]): string[] {
	const after = snapshotOperatorState(homedir(), ctx.roots);
	const changed = diffSnapshots(before, after);
	const stranded = [
		...left
			.filter((p) => sameProcess(p, procIdentity(p.pid)))
			.map((p) => p.pid),
		...processPids(ctx.target.process),
	];
	console.log(
		`RAN|runtime-after|operator_before=${snapshotDigest(before).slice(0, 16)} operator_after=${snapshotDigest(after).slice(0, 16)} operator_changed=${changed.length} stranded=${stranded.length}`,
	);
	return [
		changed.length > 0 ? `operator state changed: ${changed.join(", ")}` : "",
		stranded.length > 0 ? `processes left running: ${stranded.join(", ")}` : "",
	].filter(Boolean);
}

function mergeMetrics<T>(
	round: Record<string, T>,
	launch: Record<string, T>,
	suffix: string,
) {
	for (const [key, value] of Object.entries(launch)) {
		const name = key + suffix;
		if (Object.hasOwn(round, name))
			throw new Error(`duplicate runtime metric: ${name}`);
		round[name] = value;
	}
}

export function mergeLaunch(
	round: MeasuredRun & { splitTraces: SplitTrace[] },
	seen: Observed,
	variant: Variant,
	mayScript: boolean,
) {
	const trace = seen.splitTrace;
	if (
		Boolean(trace) !== (mayScript && (variant.full || variant.shell === "bash"))
	)
		throw new Error(`unexpected split coverage for ${variant.key}`);
	if (trace) {
		seen.values[`pane-first-prompt-${variant.shell}`] = median(
			trace.splits.map((e) => (e.promptUs - e.requestUs) / 1000),
		);
		round.splitTraces.push(trace);
	}
	mergeMetrics(round.values, seen.values, variant.suffix);
	mergeMetrics(round.cores, seen.cores, variant.suffix);
	round.busy_cores.push(...seen.busy);
}

/** Every launch of one app in one round. */
async function oneRound(
	ctx: Ctx,
	i: number,
	reported: boolean,
): Promise<MeasuredRun> {
	const r = { ...newRun(i, reported), splitTraces: [] as SplitTrace[] };
	r.busy_cores.push(await waitForQuiet(ctx.opts));
	const began = nowMs();
	const shapes = new Map<string, string>();
	const receipts: string[] = [];
	for (const variant of variantsFor(ctx.target.copy)) {
		if (nowMs() - began > RUN_LIMIT_MS)
			throw new Error("one run of an app took more than 15 minutes");
		// These launches only open panes, each with an Apple event.
		if (ctx.noEvents && (variant.shell === "bash" || variant.tabs)) continue;
		ctx.launches += 1;
		const seen = await oneRun(ctx, i, variant, {
			configOf: ({ home }) => paneConfig(variant, home),
			observe,
		});
		throwIfInterrupted();
		mergeLaunch(r, seen, variant, ctx.noEvents === "");
		shapes.set(variant.key, seen.shape);
		receipts.push(seen.receipt);
	}
	if (shapes.has("compact") && shapes.get("compact") === shapes.get("shipped"))
		throw new Error(
			`the pane style changed nothing: ${shapes.get("shipped")} in both`,
		);
	const seconds = Math.round((nowMs() - began) / 1000);
	finishRun(r, `${receipts.join("; ")}; total ${seconds} s`);
	console.log(
		`RAN|runtime-round|${ctx.name} round=${i} reported=${reported} seconds=${seconds} busy_cores=${r.busy_cores.map((n) => n.toFixed(1)).join(",")} ${JSON.stringify(r.values)}`,
	);
	return r;
}

/** Start each app once and let macOS ask the person whether this terminal may control it. */
async function askPerson(contexts: Ctx[]): Promise<void> {
	for (const ctx of contexts.filter((c) => c.panes !== "engine")) {
		const [shipped] = variantsFor(ctx.target.copy);
		if (!shipped) throw new Error("no launch");
		await waitForQuiet(ctx.opts);
		const variant = { ...shipped, key: "allow", sessions: false };
		await oneRun(ctx, 0, variant, {
			configOf: ({ home }) => paneConfig(variant, home),
			observe: async (_ctx, state, fixture, runDir) => {
				await openWindow(ctx, state, fixture, runDir, 0);
				console.log(
					`If macOS asks whether this terminal may control ${basename(ctx.app, ".app")}, click Allow.`,
				);
				ctx.noEvents = automationRefusal(
					mustRun(ctx.probe, [
						"ask",
						String(state.pid),
						String(PERSON_LIMIT_MS),
					]),
				);
				if (ctx.noEvents)
					throw new Error(
						`${ctx.noEvents}; allow it in System Settings > Privacy & Security > Automation`,
					);
				state.mayScript = true;
				return { values: {}, cores: {}, busy: [], shape: "", receipt: "" };
			},
		});
		throwIfInterrupted();
	}
	console.log("RAN|runtime-allow|every app may be controlled");
}

/** One unreported round that warms the caches, then the reported ones. */
async function allRuns(contexts: Ctx[], warmUp: boolean): Promise<void> {
	const rounds = (contexts[0]?.opts.runs ?? 0) + (warmUp ? 1 : 0);
	for (let i = 0; i < rounds; i++)
		for (const at of rotation(contexts.length, i)) {
			const ctx = contexts[at] as Ctx;
			ctx.runs.push(await oneRound(ctx, i, !(warmUp && i === 0)));
		}
}

/** The state of the operator's own Ghostty, which a stock copy must not change. */
const GHOSTTY_ROOTS = [
	".config/ghostty",
	"Library/Application Support/com.mitchellh.ghostty",
	"Library/Saved Application State/com.mitchellh.ghostty.savedState",
];

export function makeContext(
	{ app, name, panes }: Side,
	opts: Options,
	probe: string,
	made: Ctx[],
): Ctx {
	const target = measuredApp(app);
	preflight(target.process);
	const work = freshDir(opts.work, name);
	const backup = join(work, `${target.domain}.plist`);
	const domain = exportDomainState(backup, target.domain);
	if (domain === "failed")
		throw new Error(`the preference domain ${target.domain} has no backup`);
	return {
		opts,
		work,
		target,
		name,
		// The engine's side runs the copy of the direct side, so one signature and one permission serve both.
		app:
			panes === "engine" && made[0] ? made[0].app : makeCopy(work, app, target),
		...(panes ? { panes } : {}),
		probe,
		backup,
		domain,
		roots:
			target.copy === "verify"
				? OPERATOR_ROOTS
				: [...OPERATOR_ROOTS, ...GHOSTTY_ROOTS],
		launches: 0,
		runs: [],
	};
}

const COUNTER: Limiter = {
	limiter: "none: a counter read over a fixed time, not a timing",
	evidence: `the kernel's counters over ${IDLE_WINDOW_MS / 1000} s of an idle window in front`,
};
const FOOTPRINT: Limiter = {
	limiter: "none: a footprint after a fixed workload, not a timing",
	evidence: "read with footprint once a run",
};

function limiters(runs: MeasuredRun[]): Record<string, Limiter> {
	const metrics = runs.flatMap((r) => Object.keys(r.values));
	return {
		...cpuLimiters(runs),
		...Object.fromEntries(
			metrics.filter((m) => m.startsWith("idle-")).map((m) => [m, COUNTER]),
		),
		...Object.fromEntries(
			metrics.filter((m) => m.startsWith("memory-")).map((m) => [m, FOOTPRINT]),
		),
	};
}

export function stockMetric(metric: string): string {
	return higherIsBetter(metric)
		? "scroll-throughput"
		: metric.replace(/-sessions-off$/, "");
}

async function main(): Promise<void> {
	const opts = parseOptions(process.argv, checkWorkDir(argValue("--work")));
	const apps = argValues("--app");
	if (apps.length === 0) throw new Error("--app <app bundle> is required");
	requireSigningWord(apps.map(measuredApp), process.argv);
	const names = subjectNames(apps);
	const sides = sidesOf(
		apps.map((app, i) => ({ app, name: names[i] as string })),
		process.argv.includes("--engine-panes"),
	);
	watchSignals();
	await waitForQuiet(opts);
	const probe = compileProbe(opts.work);
	const contexts: Ctx[] = [];
	try {
		for (const side of sides)
			contexts.push(makeContext(side, opts, probe, contexts));
		if (process.argv.includes("--allow")) await askPerson(contexts);
		await allRuns(contexts, !opts.smoke);
	} finally {
		// A copy left in the app database can answer for the installed app.
		unregisterUnder(opts.work);
		unregisterVerifyCopies(contexts);
	}
	const absent = contexts.flatMap((ctx) =>
		ctx.noEvents ? absentLines(ctx.name, ctx.noEvents, ctx.target.copy) : [],
	);
	const measurement: Measurement = {
		kind: "runtime",
		script: SCRIPT,
		smoke: opts.smoke,
		maxBusy: opts.maxBusy,
		subjects: contexts.map((ctx, i) => ({
			name: ctx.name,
			app: (sides[i] as Side).app,
			runs: ctx.runs,
			limiters: limiters(ctx.runs),
		})),
		higherIsBetter,
		standIn: stockMetric,
		within: [
			["scroll-throughput", "scroll-throughput-sessions-off"],
			["scroll-throughput", "scroll-throughput-compact"],
			[
				"scroll-throughput-sessions-off",
				"scroll-throughput-compact-sessions-off",
			],
		],
		notes: [
			"A YEN app is measured as its signed verify copy with the release's defaults: sessions on, Comfortable panes. A stock Ghostty is an unchanged copy.",
			"CPU, wakeups and memory are of the app's own process. The session processes are apart: their CPU is in cores, their memory is memory-sessions-10-panes.",
			"Each launch has a new home. The first pane with sessions enabled also makes the app's copy of zmx.",
			"Each run keeps ordered event and shell prompt times in splitTraces. With sessions off it includes login and shell process creation.",
			"The key proxy leaves out the HID path, the window server, the NSEvent route and drawing the echo.",
			"A print ends when the terminal has read it, not when it is drawn.",
			"The bash panes run macOS's bash with a startup file of the run; the engine adds no integration to it.",
			...absent,
		],
	};
	writeRunFile(opts.work, measurement);
	for (const line of absent) console.log(line);
	const lines = reportLines(measurement);
	for (const line of lines) console.log(line);
	const label = lines.at(-1)?.split("|")[1];
	console.log(
		`RAN|app-runtime|label=${label} apps=${contexts.length} runs=${opts.runs} launches=${contexts.reduce((n, c) => n + c.launches, 0)} out=<work>/runtime.json`,
	);
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(`FAIL|app-runtime|${(error as Error).message}`);
		process.exit(failureExitCode());
	}
}
