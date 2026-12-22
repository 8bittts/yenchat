// Runtime of one app: launch to the first window and to the first prompt, a
// key-latency proxy, scrolling throughput, memory after the workload and with
// 10 panes, idle CPU and idle wakeups.
//
// `--app` names a YEN app or a stock Ghostty. A YEN app is measured as the
// signed verify copy (com.yenchat.yenverify) that
// scripts/manual/18-make-verify-copy.sh makes of it in this run's own
// YEN_VERIFY_DIR; a stock Ghostty is measured as an unchanged copy in the work
// folder. Both read the same config and run the same fixture shell.
//
// The copy is launched with open -g from an empty environment against a short
// synthetic fixture home. That launch creates no window, so after the target
// guard the run sends the same guarded `new window` event as
// 04-capture-runtime.ts. The fixture zsh prints a fixed file 8 times, then
// reads keys that a compiled NSAppleScript sends to the copy's path with `send
// key`, then sleeps. Nothing posts key or mouse events to the desktop, and only
// the recorded pid is ever signaled. The operator's YEN state is hashed before
// and after every run, and any difference, stranded process or unrestored
// preference domain fails.
//
// Usage: bun scripts/rebuild/83-app-runtime.ts --app <app> --work <scratch> [--runs 5] [--smoke] [--max-load 2]
// Writes <scratch>/runtime.json.
// Prints RAN|app-runtime|runs=<n> probe=<0|1> operator_changed=0 stranded=0, or FAIL and exit 1.

import { type ChildProcess, spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { sha256 } from "../lib/rebuild-data";
import { type Fixture, makeFixture } from "./lib/fixture-shell";
import {
	argValue,
	checkWorkDir,
	freshDir,
	mustRun,
	REPO_ROOT,
	run,
} from "./lib/host";
import {
	fixtureEnvironment,
	isolatedOpenEnv,
	sharedMacTemplate,
} from "./lib/isolated-launch";
import {
	appFacts,
	finishRun,
	type Limiter,
	limiterFrom,
	type MeasuredRun,
	median,
	newRun,
	nowMs,
	type Options,
	parseOptions,
	requireQuietHost,
	type Sampler,
	type SamplerSummary,
	startSampler,
	waitForQuiet,
	writeRunFile,
} from "./lib/measure";
import {
	diffSnapshots,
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

const SCRIPT = "scripts/rebuild/83-app-runtime.ts";
const KEYS = 40;
const KEY_INTERVAL_MS = 100;
const SCROLL_MIB = 32;
// One print lasts about 0.14 s, so a single scheduling gap would move the rate
// by a fifth; 8 prints of the same file span about a second.
const SCROLL_REPEAT = 8;
const IDLE_SETTLE_S = 5;
const IDLE_WINDOW_S = 30;
const CLEAN_ENV = [
	`HOME=${homedir()}`,
	`USER=${userInfo().username}`,
	`LOGNAME=${userInfo().username}`,
	"SHELL=/bin/zsh",
	"PATH=/usr/bin:/bin:/usr/sbin:/sbin",
	"LANG=en_US.UTF-8",
	`TMPDIR=${process.env.TMPDIR ?? "/tmp"}`,
];

// Runs once at the first prompt and writes only under $BUD_OUT: the time, the
// print, then one timestamp per key read, then a sleep, so a stray key runs
// nothing. The shell of a later pane only leaves its marker.
export const ZSHRC = `zmodload zsh/datetime
HISTFILE="$ZDOTDIR/.zsh_history"
_bud_run() {
  if [[ -e "$BUD_OUT/prompt.txt" ]]; then
    : > "$BUD_OUT/pane-$$"
    return
  fi
  print -r -- "$EPOCHREALTIME" > "$BUD_OUT/prompt.txt"
  print -r -- "columns=$COLUMNS" > "$BUD_OUT/shell.txt"
  print -r -- "lines=$LINES" >> "$BUD_OUT/shell.txt"
  local i=0 t0 t1 n=0 c
  t0=$EPOCHREALTIME
  while (( i < BUD_SCROLL_REPEAT )); do /bin/cat "$BUD_SCROLL_FILE"; (( i++ )); done
  t1=$EPOCHREALTIME
  print -r -- "start=$t0" > "$BUD_OUT/scroll.txt"
  print -r -- "end=$t1" >> "$BUD_OUT/scroll.txt"
  print -r -- "repeat=$BUD_SCROLL_REPEAT" >> "$BUD_OUT/scroll.txt"
  print -n -- $'\\e[H\\e[2J'
  : > "$BUD_OUT/keys-ready"
  while (( n < BUD_KEYS )); do
    if read -s -t 20 -k 1 c; then
      print -r -- "$EPOCHREALTIME" >> "$BUD_OUT/keys.txt"
      (( n++ ))
    else
      print -r -- "timeout" >> "$BUD_OUT/keys.txt"
      break
    fi
  done
  : > "$BUD_OUT/done"
  exec /bin/sleep 3600
}
precmd_functions+=(_bud_run)
`;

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
			domain: "com.yenchat.yenverify",
			copy: "verify",
		};
	if (executable === "ghostty")
		return { process: "ghostty", domain: identifier, copy: "as-is" };
	throw new Error(
		`${identifier} (${executable}) is neither a YEN app nor a stock Ghostty`,
	);
}

interface Ctx {
	opts: Options;
	work: string;
	target: MeasuredApp;
	app: string;
	probe: string;
	backup: string;
	domainExisted: boolean;
}

/** No measured copy carries the release identity, so a shared Mac is assumed. */
const TARGET_OPTIONS = { sharedMac: true };

/** One run's guard session and the copy it started, once recorded. */
interface RunState {
	session: GuardSession;
	pid: number;
	target: TargetIdentity | null;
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
	if (target.copy === "verify") return makeVerifyCopy(work, app);
	const copy = join(realpathSync(freshDir(work, "copy")), "Measured.app");
	mustRun("/usr/bin/ditto", [app, copy]);
	return copy;
}

function makeVerifyCopy(work: string, source: string): string {
	const verifyDir = freshDir(work, "verify");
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

function exportDomain(domain: string, path: string): boolean {
	return run("defaults", ["export", domain, path]).status === 0;
}

function restoreDomain(ctx: Ctx): boolean {
	const { domain } = ctx.target;
	run("defaults", ["delete", domain]);
	if (ctx.domainExisted) mustRun("defaults", ["import", domain, ctx.backup]);
	const check = `${ctx.backup}.after`;
	const now = exportDomain(domain, check);
	if (!ctx.domainExisted)
		return !now || readFileSync(check, "utf8").includes("<dict/>");
	const normalize = (p: string) =>
		mustRun("plutil", ["-convert", "xml1", "-o", "-", p]);
	return now && normalize(ctx.backup) === normalize(check);
}

function compileProbe(work: string): string {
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

/** A fixed 32 MiB print: 80-byte numbered lines, every eighth one colored. */
export function scrollText(mib: number): string {
	const lines: string[] = [];
	const body =
		"abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-+=";
	const count = Math.floor((mib * 1048576) / 80);
	for (let i = 0; i < count; i++) {
		const text = `${String(i).padStart(8, "0")} ${body}`.slice(0, 79);
		lines.push(
			i % 8 === 0 ? `\u001b[3${i % 7}m${text.slice(0, 70)}\u001b[0m` : text,
		);
	}
	return `${lines.join("\n")}\n`;
}

function sleep(ms: number): void {
	Bun.sleepSync(ms);
}

function waitFor(check: () => boolean, ms: number): boolean {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (check()) return true;
		sleep(100);
	}
	return check();
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/**
 * The config both apps read, with no automatic update check: YEN from the file
 * the shared-Mac isolation record names (YEN_CONFIG_PATH inside the fixture
 * home), a stock Ghostty from XDG_CONFIG_HOME. Without YEN_CONFIG_PATH the engine and Settings use the fixed folder
 * `Application Support/com.yenchat.yen`, which is the operator's own whatever
 * the bundle identifier.
 */
export const RUNTIME_CONFIG = `# Synthetic runtime-measurement config.
window-save-state = never
confirm-close-surface = false
auto-update = off
`;

/** The fixture folder `makeFixture` creates every home in. */
const FIXTURE_HOME = /^\/tmp\/yp1-[^/]+$/;

/** Extra variables a launch may add: the workload's own, and fixture overrides inside the home. */
const EXTRA_NAME = /^(BUD_[A-Z_]+|YEN_P1_RUN|YEN_RUN_GUARD_TOKEN)$/;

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
	if (!FIXTURE_HOME.test(fixture.home))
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
): void {
	const env = fixtureEnvironment(template, home);
	if (!env.YEN_CONFIG_PATH || !env.XDG_CONFIG_HOME)
		throw new Error("the isolation record names no config path");
	for (const path of [
		env.YEN_CONFIG_PATH,
		join(env.XDG_CONFIG_HOME, "ghostty/config"),
	]) {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, RUNTIME_CONFIG);
	}
}

/** Launch the copy; needs the session `beforeRun` returned. */
function launch(
	session: GuardSession,
	ctx: Ctx,
	fixture: Fixture,
	token: string,
	runDir: string,
): void {
	const template = sharedMacTemplate(REPO_ROOT);
	mustRun("/usr/bin/env", [
		"-i",
		...CLEAN_ENV,
		"/usr/bin/open",
		"-g",
		"-n",
		"-a",
		ctx.app,
		...runtimeOpenEnv(template, fixture, {
			BUD_OUT: fixture.out,
			BUD_SCROLL_FILE: join(fixture.home, "s.txt"),
			BUD_SCROLL_REPEAT: String(SCROLL_REPEAT),
			BUD_KEYS: String(KEYS),
			YEN_P1_RUN: token,
			[TOKEN_VARIABLE]: session.token,
		}),
		"--stdout",
		join(runDir, "app-stdout.log"),
		"--stderr",
		join(runDir, "app-stderr.log"),
	]);
}

function pidForToken(name: string, token: string): number {
	let pid = 0;
	waitFor(() => {
		for (const candidate of processPids(name)) {
			const env = run("ps", [
				"eww",
				"-o",
				"command=",
				"-p",
				String(candidate),
			]).stdout;
			if (env.includes(`YEN_P1_RUN=${token}`)) pid = candidate;
		}
		return pid > 0;
	}, 30000);
	if (!pid)
		throw new Error("the launched copy never appeared with this run's token");
	return pid;
}

function startWindowProbe(ctx: Ctx): {
	child: ChildProcess;
	output: () => string;
} {
	let out = "";
	const child = spawn(ctx.probe, ["window", ctx.app, "30000"], {
		env: { NODE_ENV: "production" },
	});
	child.stdout?.on("data", (d: Buffer) => {
		out += d.toString();
	});
	return { child, output: () => out };
}

/** Bun runs child callbacks only while the event loop turns, so wait asynchronously. */
async function settle(child: ChildProcess, ms: number): Promise<void> {
	const end = Date.now() + ms;
	while (child.exitCode === null && Date.now() < end) await Bun.sleep(20);
}

function keyValues(path: string): Record<string, string> {
	const out: Record<string, string> = {};
	if (!existsSync(path)) return out;
	for (const line of readFileSync(path, "utf8").split("\n")) {
		const at = line.indexOf("=");
		if (at > 0) out[line.slice(0, at)] = line.slice(at + 1);
	}
	return out;
}

/** CPU seconds of a pid from ps -o time ([[hh:]mm:]ss.cc). */
function cpuSeconds(pid: number): number {
	const text = mustRun("ps", ["-o", "time=", "-p", String(pid)]).trim();
	return text.split(":").reduce((s, part) => s * 60 + Number(part), 0);
}

function footprintMiB(pid: number): number {
	const text = mustRun("footprint", ["-f", "bytes", String(pid)]);
	const m =
		/phys_footprint:\s*([\d,]+)/.exec(text) ??
		/Footprint:\s*([\d,]+)\s*B/.exec(text);
	if (!m?.[1]) throw new Error("footprint printed no physical footprint");
	return Number(m[1].replace(/,/g, "")) / 1048576;
}

/** Milliseconds from the process start to the time the shell stamped at its first prompt. */
export function promptLatency(stamp: string, startMicros: number): number {
	const ms = Number(stamp.trim() || Number.NaN) * 1000 - startMicros / 1000;
	if (!(ms > 0)) throw new Error(`the first prompt has no valid time: ${ms}`);
	return ms;
}

/** Interrupt wakeups per second between two readings of the probe's counter. */
export function wakeupRate(
	first: string,
	last: string,
	seconds: number,
): number {
	const count = (text: string) =>
		Number(/^wakeups=(\d+)$/m.exec(text)?.[1] ?? Number.NaN);
	const delta = count(last) - count(first);
	if (!(delta >= 0)) throw new Error("the wakeups counter gave no difference");
	return delta / seconds;
}

/** The footprint with 10 panes: split the guarded copy, then wait for each new shell's prompt. */
function tenPaneMemory(ctx: Ctx, state: RunState, fixture: Fixture): number {
	for (const split of SPLITS) {
		const refused = refusal(state, ctx.app);
		if (refused || !state.target)
			throw new Error(`target guard before a split: ${refused}`);
		mustRun("osascript", [
			"-e",
			appCommandScript(scriptTarget(state.target), split),
		]);
	}
	const panes = () =>
		readdirSync(fixture.out).filter((f) => f.startsWith("pane-")).length;
	if (!waitFor(() => panes() >= SPLITS.length, 30000))
		throw new Error(`${panes()} of ${SPLITS.length} new panes had a prompt`);
	sleep(IDLE_SETTLE_S * 1000);
	return footprintMiB(state.pid);
}

function keyLatencies(
	fixture: Fixture,
	sender: string,
): { latencies: number[]; roundTrips: number[] } {
	const arrivals = readFileSync(join(fixture.out, "keys.txt"), "utf8")
		.trim()
		.split("\n");
	const sends = sender
		.trim()
		.split("\n")
		.map((l) => l.split(" "));
	if (
		arrivals.length !== KEYS ||
		sends.length !== KEYS ||
		arrivals.includes("timeout") ||
		sends.some((s) => s[3] !== "ok")
	)
		throw new Error(
			`keys: sent ${sends.length}, read ${arrivals.length}; every key must arrive`,
		);
	const latencies = arrivals.map(
		(a, i) => Number(a) * 1000 - Number(sends[i]?.[1]) / 1000,
	);
	const roundTrips = sends.map((s) => (Number(s[2]) - Number(s[1])) / 1000);
	if (latencies.some((l) => !(l > 0 && l < 5000)))
		throw new Error("a key latency is outside 0 to 5000 ms");
	return { latencies, roundTrips };
}

function scriptTarget(target: TargetIdentity): ScriptTarget {
	return { pid: target.pid, bundle: target.bundle };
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

/**
 * Quit the copy this run started, addressed by its process identifier: another
 * session may run a copy with the same bundle identifier, and an address by
 * path or identifier could reach it (`_docs/05-infrastructure.md`). The quit
 * and the signal each pass the target guard first.
 */
function stopCopy(state: RunState, app: string): string {
	const pid = state.pid;
	const first = refusal(state, app);
	if (first || !state.target) return `refused: ${first}`;
	run("osascript", [
		"-l",
		"JavaScript",
		"-e",
		jxaQuitScript(scriptTarget(state.target)),
	]);
	if (waitFor(() => !alive(pid), 20000)) return "apple-event-quit-by-pid";
	const second = refusal(state, app);
	if (second) return `refused: ${second}`;
	process.kill(pid, "SIGTERM");
	if (waitFor(() => !alive(pid), 10000)) return "sigterm";
	return "still-running";
}

function descendants(root: number): number[] {
	const table = mustRun("ps", ["-A", "-o", "pid=,ppid="])
		.trim()
		.split("\n")
		.map((l) => l.trim().split(/\s+/).map(Number));
	const found: number[] = [];
	let frontier = [root];
	while (frontier.length > 0) {
		const next = table
			.filter(([, ppid]) => frontier.includes(ppid as number))
			.map(([p]) => p as number);
		found.push(...next);
		frontier = next;
	}
	return found;
}

interface Observed {
	values: Record<string, number>;
	summaries: Record<string, SamplerSummary | null>;
	receipt: string;
}

async function observe(
	ctx: Ctx,
	state: RunState,
	fixture: Fixture,
	runDir: string,
	sample: boolean,
): Promise<Observed & { pid: number; tree: number[] }> {
	const token = sha256(`${runDir}${Date.now()}`).slice(0, 16);
	const probe = startWindowProbe(ctx);
	await settle(probe.child, 300);
	const sampler: Sampler | null = sample
		? startSampler(runDir, "launch-scroll")
		: null;
	const openMs = nowMs();
	launch(state.session, ctx, fixture, token, runDir);
	const pid = pidForToken(ctx.target.process, token);
	state.pid = pid;
	recordStarted(state.session, pid);
	state.target = recordTarget(pid, ctx.app, TARGET_OPTIONS);
	requestWindow(state, ctx.app);
	await settle(probe.child, 30000);
	const win = windowFields(probe.output());
	if (Number(win.pid) !== pid)
		throw new Error(
			`window probe saw pid ${win.pid ?? "none"}, not the launched ${pid}`,
		);
	if (!waitFor(() => existsSync(join(fixture.out, "keys-ready")), 180000))
		throw new Error("the fixture shell never finished the print");
	const launchScroll = sampler?.stop() ?? null;
	const keysSampler = sample ? startSampler(runDir, "keys") : null;
	onlyCopy(ctx, pid, "before the keys");
	const refused = refusal(state, ctx.app);
	if (refused || !state.target)
		throw new Error(`target guard before the keys: ${refused}`);
	const sender = mustRun(ctx.probe, [
		"keys",
		keyScript(scriptTarget(state.target)),
		String(KEYS),
		String(KEY_INTERVAL_MS),
	]);
	onlyCopy(ctx, pid, "after the keys");
	if (!waitFor(() => existsSync(join(fixture.out, "done")), 30000))
		throw new Error("the fixture shell never finished the keys");
	const keys = keysSampler?.stop() ?? null;
	const memory = footprintMiB(pid);
	sleep(IDLE_SETTLE_S * 1000);
	const idleSampler = sample ? startSampler(runDir, "idle") : null;
	const wakeups = () => mustRun(ctx.probe, ["wakeups", String(pid)]);
	const wakeups0 = wakeups();
	const cpu0 = cpuSeconds(pid);
	sleep(IDLE_WINDOW_S * 1000);
	const idleCpu = ((cpuSeconds(pid) - cpu0) / IDLE_WINDOW_S) * 100;
	const idleWakeups = wakeupRate(wakeups0, wakeups(), IDLE_WINDOW_S);
	const idle = idleSampler?.stop() ?? null;
	const tenPanes = tenPaneMemory(ctx, state, fixture);
	const scroll = keyValues(join(fixture.out, "scroll.txt"));
	const seconds = Number(scroll.end) - Number(scroll.start);
	const { latencies, roundTrips } = keyLatencies(fixture, sender);
	writeFileSync(join(runDir, "keys-sent.txt"), sender);
	const values = {
		"launch-first-window":
			(Number(win.window_us) - Number(win.start_us)) / 1000,
		"launch-first-prompt": promptLatency(
			readFileSync(join(fixture.out, "prompt.txt"), "utf8"),
			Number(win.start_us),
		),
		"launch-open-to-window": Number(win.window_us) / 1000 - openMs,
		"key-latency-send-key": median(latencies),
		"scroll-throughput": (SCROLL_MIB * SCROLL_REPEAT) / seconds,
		"memory-after-workload": memory,
		"memory-10-panes": tenPanes,
		"idle-cpu": idleCpu,
		"idle-wakeups": idleWakeups,
	};
	const shell = keyValues(join(fixture.out, "shell.txt"));
	const receipt = `window=${win.w}x${win.h} grid=${shell.columns}x${shell.lines} keys=${latencies.length} ae_round_trip_ms_median=${Math.round(median(roundTrips) * 100) / 100} scroll_s=${Math.round(seconds * 1000) / 1000}`;
	return {
		values,
		summaries: { launchScroll, keys, idle },
		receipt,
		pid,
		tree: descendants(pid),
	};
}

/**
 * Ask the recorded copy for its first window. `open -g` leaves it with none,
 * so the probe would time out. The event is the same guarded `new window`
 * 04-capture-runtime.ts sends, and it runs only after the target guard.
 */
function requestWindow(state: RunState, app: string): void {
	const blocked = refusal(state, app);
	if (blocked || !state.target)
		throw new Error(`target guard before the window: ${blocked}`);
	mustRun("osascript", [
		"-e",
		appCommandScript(scriptTarget(state.target), "new window"),
	]);
}

/** The probe's `pid= window_us= start_us= w= h=` line. */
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

async function oneRun(
	ctx: Ctx,
	i: number,
	reported: boolean,
	sample: boolean,
): Promise<{
	run: MeasuredRun;
	summaries: Record<string, SamplerSummary | null>;
}> {
	if (reported) waitForQuiet(ctx.opts);
	preflight(ctx.target.process);
	const runDir = freshDir(ctx.work, `runtime-${i}`);
	const before = snapshotOperatorState();
	const r = newRun(i, reported);
	const fixture = makeFixture();
	writeFileSync(join(fixture.zdotdir, ".zshrc"), ZSHRC);
	writeFileSync(join(fixture.home, "s.txt"), scrollText(SCROLL_MIB));
	writeRuntimeConfig(sharedMacTemplate(REPO_ROOT), fixture.home);
	const session = beforeRun(
		REPO_ROOT,
		singleBackendPlan(REPO_ROOT, "measured", ctx.app, fixture.home, homedir()),
		{ harnessPid: process.pid },
	);
	console.log(beforeReceipt(session));
	const state: RunState = { session, pid: 0, target: null };
	let observed: Awaited<ReturnType<typeof observe>> | null = null;
	let failure: unknown = null;
	try {
		observed = await observe(ctx, state, fixture, runDir, sample);
	} catch (error) {
		failure = error;
	}
	if (!state.target) adoptLaunched(state, ctx);
	const stoppedBy = state.pid ? stopCopy(state, ctx.app) : "not-launched";
	sleep(1000);
	const restored = restoreDomain(ctx);
	mustRun("/usr/bin/ditto", [fixture.out, join(runDir, "fixture-out")]);
	const guard = guardAfterRun(session);
	rmSync(fixture.home, { recursive: true, force: true });
	if (failure || !observed)
		throw failure ?? new Error("the run observed nothing");
	if (!restored)
		throw new Error("the copy's preference domain was not restored");
	const after = afterRun(ctx, before, observed.tree, stoppedBy);
	const problems = [...after.problems, ...guardProblems(guard)];
	if (problems.length > 0) throw new Error(`run ${i}: ${problems.join("; ")}`);
	r.values = observed.values;
	finishRun(r, `${observed.receipt} stopped_by=${stoppedBy} ${after.receipt}`);
	console.log(afterReceipt(guard));
	return { run: r, summaries: observed.summaries };
}

/**
 * Record a copy that started but failed before observe recorded it. The
 * preflight refused to start while any process of its name ran, so the only one now is
 * this run's; the target guard still checks it is inside the copy.
 */
function adoptLaunched(state: RunState, ctx: Ctx): void {
	const pid = state.pid || (processPids(ctx.target.process)[0] ?? 0);
	if (!pid) return;
	state.pid = pid;
	try {
		if (!state.session.started.some((s) => s.pid === pid))
			recordStarted(state.session, pid);
		state.target = recordTarget(pid, ctx.app, TARGET_OPTIONS);
	} catch {
		// stopCopy then refuses with "no recorded target" and names it.
	}
}

/** The run guard's problems, each marked as the guard's; every one fails the run. */
export function guardProblems(guard: AfterReport): string[] {
	return guard.problems.map((p) => `run guard: ${p}`);
}

/**
 * The checks after a run: the operator's state, stranded processes and the
 * quit. Changed paths are listed, never their content.
 */
function afterRun(
	ctx: Ctx,
	before: ReturnType<typeof snapshotOperatorState>,
	tree: number[],
	stoppedBy: string,
): { problems: string[]; receipt: string } {
	const after = snapshotOperatorState();
	const changed = diffSnapshots(before, after);
	const stranded =
		tree.filter(alive).length + processPids(ctx.target.process).length;
	const problems = [
		changed.length > 0 ? `operator state changed: ${changed.join(", ")}` : "",
		stranded > 0 ? `${stranded} processes left running` : "",
		stoppedBy === "still-running" ? "the copy did not quit" : "",
	].filter(Boolean);
	return {
		problems,
		receipt: `operator_before=${snapshotDigest(before).slice(0, 16)} operator_after=${snapshotDigest(after).slice(0, 16)} operator_changed=${changed.length} stranded=${stranded}`,
	};
}

function limiters(
	name: string,
	summaries: Record<string, SamplerSummary | null>,
): Record<string, Limiter> {
	const out: Record<string, Limiter> = {};
	const focus = [name, "zsh", "cat"];
	if (summaries.launchScroll) {
		const l = limiterFrom(summaries.launchScroll, focus);
		const note = `probe run printed the file ${SCROLL_REPEAT} times so the sampler spans it; `;
		for (const key of [
			"launch-first-window",
			"launch-first-prompt",
			"launch-open-to-window",
			"scroll-throughput",
		])
			out[key] = { limiter: l.limiter, evidence: note + l.evidence };
	}
	if (summaries.keys)
		out["key-latency-send-key"] = limiterFrom(summaries.keys, [
			name,
			"runtime-probe",
			"zsh",
		]);
	if (summaries.idle) {
		const l = limiterFrom(summaries.idle, [name]);
		out["idle-cpu"] = l;
		out["idle-wakeups"] = l;
		for (const key of ["memory-after-workload", "memory-10-panes"])
			out[key] = {
				limiter:
					"none: a footprint reading after a fixed workload, not a timing",
				evidence: `read with footprint once per run; ${l.evidence}`,
			};
	}
	return out;
}

/** The probe run (unreported, sampled), then the reported runs. */
async function allRuns(
	ctx: Ctx,
	probe: boolean,
): Promise<{
	runs: MeasuredRun[];
	summaries: Record<string, SamplerSummary | null>;
}> {
	const runs: MeasuredRun[] = [];
	let summaries: Record<string, SamplerSummary | null> = {};
	for (let i = 0; i < ctx.opts.runs + (probe ? 1 : 0); i++) {
		const reported = !(probe && i === 0);
		const sample = !reported || ctx.opts.smoke;
		const result = await oneRun(ctx, i, reported, sample);
		runs.push(result.run);
		if (sample) summaries = result.summaries;
	}
	return { runs, summaries };
}

async function main(): Promise<void> {
	const work = checkWorkDir(argValue("--work"));
	const opts = parseOptions(process.argv, work);
	const app = argValue("--app");
	if (!app) throw new Error("--app <app bundle> is required");
	const target = measuredApp(app);
	requireQuietHost(opts);
	preflight(target.process);
	const startState = snapshotOperatorState();
	const backup = join(work, `${target.domain}-${Date.now()}.plist`);
	const ctx: Ctx = {
		opts,
		work,
		target,
		app: makeCopy(work, app, target),
		probe: compileProbe(work),
		backup,
		domainExisted: exportDomain(target.domain, backup),
	};
	const probe = !opts.smoke;
	const { runs, summaries } = await allRuns(ctx, probe);
	const changedPaths = diffSnapshots(startState, snapshotOperatorState());
	if (changedPaths.length > 0)
		throw new Error(
			`operator state changed across the runs: ${changedPaths.join(", ")}`,
		);
	writeRunFile(work, {
		kind: "runtime",
		script: SCRIPT,
		app,
		smoke: opts.smoke,
		runs,
		limiters: limiters(target.process, summaries),
		notes: [
			target.copy === "verify"
				? "Measured as the signed verify copy of the app, with persistent sessions off, so no zmx daemon runs."
				: "Measured as an unchanged copy of the app.",
			"The key proxy leaves out the HID path, the window server, the NSEvent route and drawing the echo.",
		],
	});
	console.log(
		`RAN|app-runtime|runs=${runs.filter((r) => r.reported).length} probe=${probe ? 1 : 0} operator_changed=0 stranded=0 out=<work>/runtime.json`,
	);
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(`FAIL|app-runtime|${(error as Error).message}`);
		process.exit(1);
	}
}
