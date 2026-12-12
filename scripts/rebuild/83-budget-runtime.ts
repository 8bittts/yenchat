// Runtime budgets of the reference release (`_docs/16-rebuild.md` →
// Acceptance budgets): launch to the first window, a key-latency proxy,
// scrolling throughput, memory after the workload and idle CPU.
//
// It builds the signed verify copy (com.yenchat.yenverify) from the verified
// release DMG with scripts/manual/18-make-verify-copy.sh in its own
// YEN_VERIFY_DIR, as scripts/rebuild/04-capture-runtime.ts does, and launches
// it with open -g from an empty environment against a short synthetic fixture
// home. That launch creates no window, so after the target guard the run
// sends the same guarded `new window` event as 04-capture-runtime.ts. The
// fixture zsh prints a fixed file 8 times, then reads keys that a compiled
// NSAppleScript sends to the copy's path with `send key`, then sleeps. Nothing
// posts key or mouse events to the desktop, and only the recorded pid is ever
// signaled. The operator's YEN state is hashed before and after every run, and
// any difference, stranded process or unrestored preference domain fails.
//
// Usage: bun scripts/rebuild/83-budget-runtime.ts --work <scratch> [--dmg <yen-1313.dmg>] [--runs 5] [--smoke] [--max-load 2]
// Without --dmg it downloads release.url and requires release.sha256.
// Prints RAN|budget-runtime|runs=<n> probe=<0|1> operator_changed=0 stranded=0 errors=0, or FAIL and exit 1.

import { type ChildProcess, spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { sha256 } from "../lib/rebuild-data";
import {
	finishRun,
	limiterFrom,
	newRun,
	nowMs,
	type Options,
	onlyTestWrittenPaths,
	parseOptions,
	requireQuietHost,
	type Sampler,
	type SamplerSummary,
	startSampler,
	waitForQuiet,
	writeRunFile,
} from "./lib/budget-host";
import { type BudgetRun, type Limiter, median } from "./lib/budget-model";
import { type Fixture, makeFixture } from "./lib/fixture-shell";
import {
	argValue,
	checkWorkDir,
	download,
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
} from "./lib/run-guard-script";
import {
	guardTarget,
	recordTarget,
	type TargetIdentity,
} from "./lib/run-guard-target";

const SCRIPT = "scripts/rebuild/83-budget-runtime.ts";
const VERIFY_DOMAIN = "com.yenchat.yenverify";
const KEYS = 40;
const KEY_INTERVAL_MS = 100;
const SCROLL_MIB = 32;
const PROBE_SCROLL_REPEAT = 8;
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

// Runs once at the first prompt and writes only under $BUD_OUT: the print,
// then one timestamp per key read, then a sleep, so a stray key runs nothing.
const ZSHRC = `zmodload zsh/datetime
HISTFILE="$ZDOTDIR/.zsh_history"
_bud_run() {
  [[ -e "$BUD_OUT/started" ]] && return
  : > "$BUD_OUT/started"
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

interface Ctx {
	opts: Options;
	work: string;
	app: string;
	probe: string;
	backup: string;
	domainExisted: boolean;
}

/** The verify copy is never the release identity, so a shared Mac is assumed. */
const TARGET_OPTIONS = { sharedMac: true };

/** One run's guard session and the copy it started, once recorded. */
interface RunState {
	session: GuardSession;
	pid: number;
	target: TargetIdentity | null;
}

// ---------------------------------------------------------------- verify copy

function verifyPids(): number[] {
	const result = run("/usr/bin/pgrep", ["-x", "yenverify"]);
	if (result.status === 1) return [];
	if (result.status !== 0)
		throw new Error("pgrep could not list yenverify processes");
	return result.stdout.trim().split("\n").map(Number);
}

/**
 * The key sender addresses the copy by its path in this run's own work folder.
 * Whatever process that path resolves to, it can only be the recorded pid when
 * no other yenverify process runs; another session's copy fails the run.
 */
export function onlyCopyProblem(pid: number, running: number[]): string {
	if (running.length === 1 && running[0] === pid) return "";
	return `expected only the launched copy ${pid}, found yenverify pids ${running.join(", ") || "none"}`;
}

function onlyCopy(pid: number, when: string): void {
	const problem = onlyCopyProblem(pid, verifyPids());
	if (problem) throw new Error(`${when}: ${problem}`);
}

function preflight(): void {
	const lock = run("/usr/sbin/ioreg", ["-n", "Root", "-d1", "-a"]).stdout;
	if (/CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(lock))
		throw new Error(
			"the screen is locked; a launched copy would create no window",
		);
	const running = verifyPids();
	if (running.length > 0)
		throw new Error(
			`a yenverify copy is already running (pid ${running.join(", ")}); wait for its session`,
		);
}

/** The verified release app in a zig-out layout with its release entitlements, as 04 stages it. */
function stageReleaseApp(work: string, dmg: string): string {
	const mount = freshDir(work, "runtime-mnt");
	const build = freshDir(work, "ref-build");
	mustRun("hdiutil", [
		"attach",
		"-readonly",
		"-nobrowse",
		"-noautoopen",
		"-mountpoint",
		mount,
		dmg,
	]);
	try {
		const zigOutApp = join(build, "zig-out/YEN.app");
		mustRun("/usr/bin/ditto", [join(mount, "YEN.app"), zigOutApp]);
		mkdirSync(join(build, "macos"), { recursive: true });
		const xml = mustRun("codesign", [
			"-d",
			"--entitlements",
			"-",
			"--xml",
			zigOutApp,
		]);
		writeFileSync(join(build, "macos/YEN.entitlements"), xml);
		return zigOutApp;
	} finally {
		mustRun("hdiutil", ["detach", mount]);
	}
}

function makeVerifyCopy(work: string, zigOutApp: string): string {
	const verifyDir = freshDir(work, "verify");
	const result = run(
		"bash",
		[
			join(REPO_ROOT, "scripts/manual/18-make-verify-copy.sh"),
			"--app",
			zigOutApp,
		],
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

function exportDomain(path: string): boolean {
	return run("defaults", ["export", VERIFY_DOMAIN, path]).status === 0;
}

function restoreDomain(backup: string, existed: boolean): boolean {
	run("defaults", ["delete", VERIFY_DOMAIN]);
	if (existed) mustRun("defaults", ["import", VERIFY_DOMAIN, backup]);
	const check = `${backup}.after`;
	const now = exportDomain(check);
	if (!existed) return !now || readFileSync(check, "utf8").includes("<dict/>");
	const normalize = (p: string) =>
		mustRun("plutil", ["-convert", "xml1", "-o", "-", p]);
	return now && normalize(backup) === normalize(check);
}

function compileProbe(work: string): string {
	const out = join(work, "budget-probe");
	mustRun("swiftc", [
		"-O",
		"-o",
		out,
		join(REPO_ROOT, "scripts/rebuild/lib/budget-probe.swift"),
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
 * The verify copy's config: the file the shared-Mac isolation record names
 * (YEN_CONFIG_PATH inside the fixture home), with no automatic update check.
 * Without YEN_CONFIG_PATH the engine and Settings use the fixed folder
 * `Application Support/com.yenchat.yen`, which is the operator's own whatever
 * the bundle identifier.
 */
export const RUNTIME_CONFIG = `# Synthetic budget-runtime config.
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

/** Write the runtime config where the isolation record's YEN_CONFIG_PATH points. */
function writeRuntimeConfig(template: Record<string, string>, home: string) {
	const path = fixtureEnvironment(template, home).YEN_CONFIG_PATH;
	if (!path) throw new Error("the isolation record names no YEN_CONFIG_PATH");
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, RUNTIME_CONFIG);
}

/** Launch the copy; needs the session `beforeRun` returned. */
function launch(
	session: GuardSession,
	ctx: Ctx,
	fixture: Fixture,
	token: string,
	repeat: number,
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
			BUD_SCROLL_REPEAT: String(repeat),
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

function pidForToken(token: string): number {
	let pid = 0;
	waitFor(() => {
		for (const candidate of verifyPids()) {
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
	repeat: number,
	sample: boolean,
): Promise<Observed & { pid: number; tree: number[] }> {
	const token = sha256(`${runDir}${Date.now()}`).slice(0, 16);
	const probe = startWindowProbe(ctx);
	await settle(probe.child, 300);
	const sampler: Sampler | null = sample
		? startSampler(runDir, "launch-scroll")
		: null;
	const openMs = nowMs();
	launch(state.session, ctx, fixture, token, repeat, runDir);
	const pid = pidForToken(token);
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
	onlyCopy(pid, "before the keys");
	const refused = refusal(state, ctx.app);
	if (refused || !state.target)
		throw new Error(`target guard before the keys: ${refused}`);
	const sender = mustRun(ctx.probe, [
		"keys",
		keyScript(scriptTarget(state.target)),
		String(KEYS),
		String(KEY_INTERVAL_MS),
	]);
	onlyCopy(pid, "after the keys");
	if (!waitFor(() => existsSync(join(fixture.out, "done")), 30000))
		throw new Error("the fixture shell never finished the keys");
	const keys = keysSampler?.stop() ?? null;
	const memory = footprintMiB(pid);
	sleep(IDLE_SETTLE_S * 1000);
	const idleSampler = sample ? startSampler(runDir, "idle") : null;
	const cpu0 = cpuSeconds(pid);
	sleep(IDLE_WINDOW_S * 1000);
	const idleCpu = ((cpuSeconds(pid) - cpu0) / IDLE_WINDOW_S) * 100;
	const idle = idleSampler?.stop() ?? null;
	const scroll = keyValues(join(fixture.out, "scroll.txt"));
	const seconds = Number(scroll.end) - Number(scroll.start);
	const { latencies, roundTrips } = keyLatencies(fixture, sender);
	writeFileSync(join(runDir, "keys-sent.txt"), sender);
	const values = {
		"launch-first-window":
			(Number(win.window_us) - Number(win.start_us)) / 1000,
		"launch-open-to-window": Number(win.window_us) / 1000 - openMs,
		"key-latency-send-key": median(latencies),
		"scroll-throughput": (SCROLL_MIB * repeat) / seconds,
		"memory-after-workload": memory,
		"idle-cpu": idleCpu,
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
	run: BudgetRun;
	summaries: Record<string, SamplerSummary | null>;
	inconclusive: boolean;
}> {
	if (reported) waitForQuiet(ctx.opts);
	preflight();
	const runDir = freshDir(ctx.work, `runtime-${i}`);
	const before = snapshotOperatorState();
	const r = newRun(i, reported);
	const fixture = makeFixture();
	writeFileSync(join(fixture.zdotdir, ".zshrc"), ZSHRC);
	writeFileSync(join(fixture.home, "s.txt"), scrollText(SCROLL_MIB));
	// One print lasts about 0.14 s, and a single scheduling gap then exceeds the
	// 20% regression the row is allowed to call noise. Eight prints are the
	// same file and the same rate over about a second.
	const repeat = PROBE_SCROLL_REPEAT;
	writeRuntimeConfig(sharedMacTemplate(REPO_ROOT), fixture.home);
	const session = beforeRun(
		REPO_ROOT,
		singleBackendPlan(REPO_ROOT, "reference", ctx.app, fixture.home, homedir()),
		{ harnessPid: process.pid },
	);
	console.log(beforeReceipt(session));
	const state: RunState = { session, pid: 0, target: null };
	let observed: Awaited<ReturnType<typeof observe>> | null = null;
	let failure: unknown = null;
	try {
		observed = await observe(ctx, state, fixture, runDir, repeat, sample);
	} catch (error) {
		failure = error;
	}
	if (!state.target) adoptLaunched(state, ctx.app);
	const stoppedBy = state.pid ? stopCopy(state, ctx.app) : "not-launched";
	sleep(1000);
	const restored = restoreDomain(ctx.backup, ctx.domainExisted);
	mustRun("/usr/bin/ditto", [fixture.out, join(runDir, "fixture-out")]);
	const guard = guardAfterRun(session);
	rmSync(fixture.home, { recursive: true, force: true });
	if (failure || !observed)
		throw failure ?? new Error("the run observed nothing");
	if (!restored)
		throw new Error("the copy's preference domain was not restored");
	const after = afterRun(before, observed.tree, stoppedBy);
	const problems = [...after.problems, ...guardProblems(guard)];
	r.values = observed.values;
	// An inconclusive run keeps its values for the record but is not counted.
	r.errors = problems.length + (after.testWritten ? 1 : 0);
	finishRun(
		r,
		`RAN|budget-runtime-run|index=${i} reported=${reported} scroll_repeat=${repeat} ${observed.receipt} stopped_by=${stoppedBy} ${after.receipt}`,
	);
	if (problems.length > 0) throw new Error(`run ${i}: ${problems.join("; ")}`);
	console.log(afterReceipt(guard));
	return {
		run: r,
		summaries: observed.summaries,
		inconclusive: after.testWritten,
	};
}

/**
 * Record a copy that started but failed before observe recorded it. The
 * preflight refused to start while any yenverify ran, so the only one now is
 * this run's; the target guard still checks it is inside the copy.
 */
function adoptLaunched(state: RunState, app: string): void {
	const pid = state.pid || (verifyPids()[0] ?? 0);
	if (!pid) return;
	state.pid = pid;
	try {
		if (!state.session.started.some((s) => s.pid === pid))
			recordStarted(state.session, pid);
		state.target = recordTarget(pid, app, TARGET_OPTIONS);
	} catch {
		// stopCopy then refuses with "no recorded target" and names it.
	}
}

const OPERATOR_CHANGE = "operator root changed: $HOME/";

/**
 * The run guard's problems, each marked as the guard's. An operator path the
 * IDE tests write is left to the inconclusive rule of `afterRun` below, which
 * sees the same change.
 */
export function guardProblems(guard: AfterReport): string[] {
	return guard.problems
		.filter(
			(p) =>
				!(
					p.startsWith(OPERATOR_CHANGE) &&
					onlyTestWrittenPaths([p.slice(OPERATOR_CHANGE.length)])
				),
		)
		.map((p) => `run guard: ${p}`);
}

/**
 * The checks after a run: the operator's state, stranded processes and the
 * quit. Changed paths are listed, never their content.
 */
function afterRun(
	before: ReturnType<typeof snapshotOperatorState>,
	tree: number[],
	stoppedBy: string,
): { problems: string[]; testWritten: boolean; receipt: string } {
	const after = snapshotOperatorState();
	const changed = diffSnapshots(before, after);
	const stranded = tree.filter(alive).length + verifyPids().length;
	const testWritten = onlyTestWrittenPaths(changed);
	const problems = [
		changed.length > 0 && !testWritten
			? `operator state changed: ${changed.join(", ")}`
			: "",
		stranded > 0 ? `${stranded} processes left running` : "",
		stoppedBy === "still-running" ? "the copy did not quit" : "",
	].filter(Boolean);
	const paths = testWritten
		? ` inconclusive=test-written-paths paths=${changed.join(",")}`
		: "";
	return {
		problems,
		testWritten,
		receipt: `operator_before=${snapshotDigest(before).slice(0, 16)} operator_after=${snapshotDigest(after).slice(0, 16)} operator_changed=${changed.length} stranded=${stranded}${paths}`,
	};
}

function limiters(
	summaries: Record<string, SamplerSummary | null>,
): Record<string, Limiter> {
	const out: Record<string, Limiter> = {};
	const focus = ["yenverify", "zsh", "cat"];
	if (summaries.launchScroll) {
		const l = limiterFrom(summaries.launchScroll, focus);
		const note = `probe run printed the file ${PROBE_SCROLL_REPEAT} times so the sampler spans it; `;
		for (const key of [
			"launch-first-window",
			"launch-open-to-window",
			"scroll-throughput",
		])
			out[key] = { limiter: l.limiter, evidence: note + l.evidence };
	}
	if (summaries.keys)
		out["key-latency-send-key"] = limiterFrom(summaries.keys, [
			"yenverify",
			"budget-probe",
			"zsh",
		]);
	if (summaries.idle) {
		const l = limiterFrom(summaries.idle, ["yenverify"]);
		out["idle-cpu"] = l;
		out["memory-after-workload"] = {
			limiter: "none: a footprint reading after a fixed workload, not a timing",
			evidence: `read with footprint once per run after the print and the keys; ${l.evidence}`,
		};
	}
	return out;
}

/** At most this many reruns of inconclusive runs before the family stops. */
const MAX_RERUNS = 3;

/**
 * The probe run (unreported, sampled), then the reported runs. A run met by
 * another session's test writes is kept as inconclusive and run again.
 */
async function allRuns(
	ctx: Ctx,
	probe: boolean,
): Promise<{
	runs: BudgetRun[];
	summaries: Record<string, SamplerSummary | null>;
	reruns: number;
}> {
	const runs: BudgetRun[] = [];
	let summaries: Record<string, SamplerSummary | null> = {};
	let reruns = 0;
	let counted = 0;
	const wanted = ctx.opts.runs + (probe ? 1 : 0);
	for (let i = 0; counted < wanted; i++) {
		const reported = !(probe && counted === 0);
		const sample = !reported || ctx.opts.smoke;
		const result = await oneRun(ctx, i, reported, sample);
		runs.push(result.run);
		if (result.inconclusive) {
			reruns++;
			if (reruns > MAX_RERUNS)
				throw new Error(
					`${reruns} runs were inconclusive from test-written paths; wait for the test-isolation fix`,
				);
			continue;
		}
		if (sample) summaries = result.summaries;
		counted++;
	}
	return { runs, summaries, reruns };
}

async function main(): Promise<void> {
	const work = checkWorkDir(argValue("--work"));
	const opts = parseOptions(process.argv, work);
	const reference = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as { release: { sha256: string; url: string } };
	// Without --dmg, download the release DMG and require its pinned digest.
	const dmg =
		argValue("--dmg") ??
		download(reference.release.url, work, "dmg", reference.release.sha256).path;
	if (sha256(readFileSync(dmg)) !== reference.release.sha256)
		throw new Error("--dmg digest does not match release.sha256");
	requireQuietHost(opts);
	preflight();
	const startState = snapshotOperatorState();
	const app = makeVerifyCopy(work, stageReleaseApp(work, dmg));
	const backup = join(work, `${VERIFY_DOMAIN}-${Date.now()}.plist`);
	const ctx: Ctx = {
		opts,
		work,
		app,
		probe: compileProbe(work),
		backup,
		domainExisted: exportDomain(backup),
	};
	const probe = !opts.smoke;
	const { runs, summaries, reruns } = await allRuns(ctx, probe);
	const endState = snapshotOperatorState();
	const changedPaths = diffSnapshots(startState, endState);
	if (changedPaths.length > 0 && !onlyTestWrittenPaths(changedPaths))
		throw new Error(
			`operator state changed across the family: ${changedPaths.join(", ")}`,
		);
	const notes = [
		...(changedPaths.length > 0
			? [
					`Across the family only paths the IDE tests once wrote under .config/yen/ide changed, so another process wrote them, not this copy: ${changedPaths.join(", ")}.`,
				]
			: []),
		...(reruns > 0
			? [
					`${reruns} runs were inconclusive because only test-written paths changed during them; they stay in the file with errors=1 and were run again.`,
				]
			: []),
		`Operator state digest before ${snapshotDigest(startState)} and after ${snapshotDigest(endState)}, ${startState.size} entries.`,
		`Every run prints the ${SCROLL_MIB} MiB file ${PROBE_SCROLL_REPEAT} times, so one scheduling gap stays inside the tolerated regression.`,
		"Persistent sessions are off in the verify copy, so no zmx daemon runs and the runtime rows cover the engine and app only.",
		"The key proxy leaves out the HID path, the window server, the NSEvent route and drawing the echo.",
	];
	const path = writeRunFile(
		"runtime",
		SCRIPT,
		opts,
		runs,
		limiters(summaries),
		{},
		notes,
	);
	console.log(
		`RAN|budget-runtime|runs=${runs.filter((r) => r.reported).length} probe=${probe ? 1 : 0} operator_changed=0 stranded=0 errors=0 out=${path.startsWith("rebuild/") ? path : "<work>"}`,
	);
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(`FAIL|budget-runtime|${(error as Error).message}`);
		process.exit(1);
	}
}
