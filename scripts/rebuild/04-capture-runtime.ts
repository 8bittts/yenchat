// The runtime capture of one YEN app in a disposable guest clone
// (`_docs/16-rebuild.md` → Captures), run there by
// 102-guest-runtime-capture.ts.
//
// Launches the pushed verify copy (com.yenchat.yenverify) against a synthetic
// fixture home and records the process and what the fixture shell sees in the
// app's first window. It posts no key or mouse event and sends no Apple event:
// the window count is the copy's own dictionary answer, asked from the probe
// pane (`lib/guest-capture.ts`).
// It acts only on the pid it launched, restores the copy's preference domain,
// and fails when the guest's YEN state changed or a process is left behind.
// Every run goes through the run guards (`lib/run-guard.ts`): the plan check
// and the write guard's snapshots before the launch, the target guard before
// every request and signal, and the write and leftover comparison after it.
// The sanitized capture.json stays in the work directory; 102 pulls it and
// writes the record.
//
// Usage: bun scripts/rebuild/04-capture-runtime.ts --guest --role reference|candidate
//          --copy <YENVerify.app> --work <scratch dir> [--sessions on] [--entry-shell bash]

import {
	appendFileSync,
	existsSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { unregisterUnder } from "./lib/app-registration";
import {
	CleanupRegistry,
	type CleanupStep,
	captureExecutors,
	endLeftovers,
	type FixtureHomeData,
	type RecordedProc,
	recordProc,
	removeFixtureHome,
	superviseCleanup,
} from "./lib/capture-cleanup";
import { withFactsDigest } from "./lib/capture-digest";
import {
	appSource,
	type CaptureSource,
	guardedOpen,
} from "./lib/capture-input";
import {
	captureWorkRefusal,
	exportDomainState,
	MadeDirs,
	onlyCopyRefusal,
	procIdentity,
	restoreVerifyDomain,
	sameProcess,
	stopRecorded,
	VERIFY_DOMAIN,
} from "./lib/capture-safety";
import {
	FIXTURE_CONFIG,
	type Fixture,
	type FixtureEntryShell,
	fixtureConfigLines,
	makeFixture,
} from "./lib/fixture-shell";
import {
	type CaptureRole,
	captureArgsRefusal,
	guestCaptureBlock,
	guestCapturePath,
	parseRelayAnswer,
	RELAY_ANSWER,
	RELAY_REQUEST,
	withChangedPaths,
} from "./lib/guest-capture";
import { argValue, checkWorkDir, mustRun, REPO_ROOT, run } from "./lib/host";
import {
	injectedLaunchNames,
	isolatedOpenEnv,
	sharedMacTemplate,
} from "./lib/isolated-launch";
import {
	diffSnapshots,
	type Snapshot,
	snapshotDigest,
	snapshotOperatorState,
} from "./lib/operator-state";
import { requireUnchangedSince } from "./lib/pre-quiet";
import {
	type AfterReport,
	afterReceipt,
	afterRun,
	beforeReceipt,
	beforeRun,
	type GuardSession,
	recordStarted,
	singleBackendPlan,
} from "./lib/run-guard";
import { TOKEN_VARIABLE } from "./lib/run-guard-leftover";
import type { RunPlan } from "./lib/run-guard-plan";
import { appWindowCountScript } from "./lib/run-guard-script";
import {
	guardTarget,
	recordTarget,
	type TargetIdentity,
} from "./lib/run-guard-target";
import { sudoCalls } from "./lib/sudo-stub";
import { timedWait } from "./lib/timed-wait";

const PERSISTENT_SESSIONS_KEY = "com.yenchat.yen.persistentSessions";
// The canary is set in the harness only; the fixture shell must not see it.
const CANARY = "YEN_P1_HARNESS_CANARY";
const CLEAN_ENV = [
	`HOME=${homedir()}`,
	`USER=${userInfo().username}`,
	`LOGNAME=${userInfo().username}`,
	"SHELL=/bin/zsh",
	"PATH=/usr/bin:/bin:/usr/sbin:/sbin",
	"LANG=en_US.UTF-8",
	`TMPDIR=${process.env.TMPDIR ?? "/tmp"}`,
];
const CREDENTIAL_NAME = /(?:API_KEY|_TOKEN|_SECRET|SECRET_KEY|_PASSWORD)/;
// A shared Mac: the target guard refuses the release identifier.
const TARGET_OPTIONS = { sharedMac: true };
const IDENTITY_VARS = [
	"COLORTERM",
	"TERM",
	"TERMINFO",
	"TERM_PROGRAM",
	"TERM_PROGRAM_VERSION",
];

type Json = Record<string, unknown>;

/**
 * The cleanup plan this run shares with its supervisor
 * (`lib/capture-cleanup.ts`); null outside a supervised capture.
 */
let cleanupRegistry: CleanupRegistry | null = null;
/** The folders this run made under --work, the only ones it unregisters. */
const madeDirs = new MadeDirs();
/** The argument that starts the capture as the supervisor's child. */
const CHILD_FLAG = "--supervised-child";
/** The supervisor's own files in --work. */
const PLAN_FILE = "cleanup-plan.json";
const CLEANUP_LOG = "cleanup.log";

function registry(): CleanupRegistry {
	if (!cleanupRegistry)
		throw new Error("the capture runs only under its supervisor");
	return cleanupRegistry;
}

/** A new folder under --work, recorded for the unregister step. */
function madeDir(work: string, label: string): string {
	const dir = madeDirs.fresh(work, label);
	cleanupRegistry?.register("unregister", { dirs: madeDirs.list() });
	return dir;
}

function sleep(ms: number): void {
	Bun.sleepSync(ms);
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

const PROBE_ENV_MARKER = "probe-env";
/** Written once the tree is read; the zsh probe waits for it, bounded. */
const SNAPSHOT_ACK = "tree-snapshot";

/** Wait for the fixture probe; snapshot descendants while zsh is still running. */
function waitForProbe(
	fixture: Fixture,
	rootPid: number,
	timeoutMs: number,
	probeState: RunState | null = null,
): { done: boolean; tree: { pid: number; ppid: number; comm: string }[] } {
	const out = fixture.out;
	const deadline = Date.now() + timeoutMs;
	let tree: { pid: number; ppid: number; comm: string }[] = [];
	let snapshotted = false;
	let done = false;
	while (Date.now() < deadline) {
		if (existsSync(join(out, PROBE_ENV_MARKER)) && !snapshotted) {
			tree = descendants(rootPid);
			// Identities are read before the ack, while the probe shell waits.
			if (probeState) recordLaunchTree(probeState, tree);
			snapshotted = true;
			writeFileSync(join(out, SNAPSHOT_ACK), "");
		}
		if (existsSync(join(out, "done"))) {
			done = true;
			if (!snapshotted) tree = descendants(rootPid);
			break;
		}
		sleep(50);
	}
	console.log(
		`RAN|runtime-wait|label=probe-completion limit_ms=${timeoutMs} elapsed_ms=${Date.now() - (deadline - timeoutMs)} met=${done}`,
	);
	return { done, tree };
}

function waitFor(check: () => boolean, ms: number, label = "wait"): boolean {
	const result = timedWait(label, check, ms, () => sleep(250));
	console.log(result.line);
	return result.met;
}

function verifyPids(): number[] {
	const result = run("/usr/bin/pgrep", ["-x", "yenverify"]);
	if (result.status === 1) return [];
	if (result.status !== 0)
		throw new Error("pgrep could not list yenverify processes");
	return result.stdout.trim().split("\n").map(Number);
}

/**
 * Ask the copy one dictionary question, only while exactly one yenverify runs
 * and it is the recorded pid. The probe pane, the copy's first, runs the
 * script from relay-req before its go and answers in relay-ans
 * (lib/fixture-shell.ts); the harness itself sends no Apple event.
 */
function askCopy(
	pid: number,
	out: string,
	script: string,
): { status: number | null; stdout: string } {
	const refused = onlyCopyRefusal(pid, verifyPids());
	if (refused) throw new Error(refused);
	const request = join(out, RELAY_REQUEST);
	const answer = join(out, RELAY_ANSWER);
	writeFileSync(`${request}.part`, `${script}\n`);
	renameSync(`${request}.part`, request);
	const answered = waitFor(() => existsSync(answer), 60000, "relay-answer");
	const text = answered ? readFileSync(answer, "utf8") : "";
	unlinkSync(request);
	if (answered) unlinkSync(answer);
	return parseRelayAnswer(text);
}

function preflight(): void {
	const lock = run("/usr/sbin/ioreg", ["-n", "Root", "-d1", "-a"]).stdout;
	if (/CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(lock)) {
		throw new Error(
			"the screen is locked; a launched copy would create no window",
		);
	}
	const running = verifyPids();
	if (running.length > 0) {
		throw new Error(
			`a yenverify copy is already running (pid ${running.join(", ")}); wait for its session`,
		);
	}
}

/** The verify copy that 18-make-verify-copy.sh made on the host; only its own bundle names its source. */
function pushedCopy(): string {
	const app = realpathSync(argValue("--copy") ?? "");
	if (!existsSync(join(app, "Contents/MacOS/yenverify")))
		throw new Error("--copy has no yenverify executable");
	return app;
}

function captureRole(): CaptureRole {
	return argValue("--role") === "candidate" ? "candidate" : "reference";
}

/**
 * Export the verify domain before the run changes it. A failed export
 * refuses the start; "absent" needs an export that exits 0 with an empty
 * dictionary.
 */
function exportDomainBeforeRun(path: string): "present" | "absent" {
	const state = exportDomainState(path);
	if (state === "failed")
		throw new Error(
			`DOMAIN-EXPORT: defaults export ${VERIFY_DOMAIN} failed; the run would have no backup to restore`,
		);
	return state;
}

function persistentSessionsOn(): boolean {
	const raw = argValue("--sessions");
	if (raw === undefined || raw === "off") return false;
	if (raw === "on") return true;
	throw new Error("--sessions must be on or off");
}

function entryShellMode(): FixtureEntryShell {
	const raw = argValue("--entry-shell");
	if (raw === undefined) return "zsh";
	if (raw === "zsh" || raw === "bash") return raw;
	throw new Error("--entry-shell must be zsh or bash");
}

function setPersistentSessionsPreference(on: boolean): void {
	if (!on) return;
	mustRun("defaults", [
		"write",
		VERIFY_DOMAIN,
		PERSISTENT_SESSIONS_KEY,
		"-bool",
		"true",
	]);
}

/**
 * The run plan of a capture: one backend, the verify copy, on the fixture
 * home with every shared-Mac redirect and the config keys the isolation
 * record requires.
 */
function capturePlan(app: string, fixture: Fixture): RunPlan {
	return singleBackendPlan(
		REPO_ROOT,
		captureRole(),
		app,
		fixture.home,
		homedir(),
	);
}

/** Launch the copy; needs the session `beforeRun` returned. */
function launch(
	session: GuardSession,
	app: string,
	fixture: Fixture,
	runDir: string,
): number {
	const token = session.token;
	// open passes its own environment to the app, so it starts from an empty
	// one: a variable of the harness's shell must never reach the fixture shell.
	// The app gets every shared-Mac redirect of the isolation record, and the
	// launch is refused unless each points inside the fixture home
	// (_docs/16-rebuild.md → State isolation).
	const launchExtra: Record<string, string> = {
		P1_OUT: fixture.out,
		[TOKEN_VARIABLE]: token,
		YEN_P1_RUN: token,
		ZDOTDIR: fixture.zdotdir,
	};
	const redirects = isolatedOpenEnv(
		sharedMacTemplate(REPO_ROOT),
		fixture.home,
		launchExtra,
	);
	guardedOpen(
		app,
		[
			"/usr/bin/env",
			"-i",
			...CLEAN_ENV,
			"/usr/bin/open",
			"-n",
			"-a",
			app,
			...redirects,
			"--stdout",
			join(runDir, "app-stdout.log"),
			"--stderr",
			join(runDir, "app-stderr.log"),
		],
		(argv) => {
			mustRun(argv[0] as string, argv.slice(1));
		},
	);
	let pid = 0;
	waitFor(
		() => {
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
		},
		30000,
		"launch-pid",
	);
	if (!pid)
		throw new Error("the launched copy never appeared with this run's token");
	console.log(`RAN|runtime-launch|pid=${pid}`);
	return pid;
}

function processTable(): { pid: number; ppid: number; comm: string }[] {
	return mustRun("ps", ["-A", "-o", "pid=,ppid=,comm="])
		.split("\n")
		.map((line) => /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line))
		.filter((m): m is RegExpExecArray => m !== null)
		.map((m) => ({
			pid: Number(m[1]),
			ppid: Number(m[2]),
			comm: String(m[3]),
		}));
}

function descendants(
	root: number,
): { pid: number; ppid: number; comm: string }[] {
	const table = processTable();
	const found: { pid: number; ppid: number; comm: string }[] = [];
	let frontier = [root];
	while (frontier.length > 0) {
		const next = table.filter((p) => frontier.includes(p.ppid));
		found.push(...next);
		frontier = next.map((p) => p.pid);
	}
	return found;
}

/** The target guard's refusal, or null when the pid is still the recorded copy. */
function refusal(state: RunState): string | null {
	if (!state.target) return "no recorded target";
	try {
		guardTarget(state.target, state.app, TARGET_OPTIONS);
		return null;
	} catch (error) {
		return (error as Error).message;
	}
}

/**
 * End the recorded pid by SIGTERM once the target guard passes. The process
 * tree is recorded before the signal, so `descendants_left` and the session
 * stop cover it.
 */
function stopCopy(state: RunState): string {
	const pid = state.pid;
	const first = refusal(state);
	if (first || !state.target) return `refused: ${first}`;
	recordLaunchTree(state, descendants(pid));
	const second = refusal(state);
	if (second) return `refused: ${second}`;
	process.kill(pid, "SIGTERM");
	if (waitFor(() => !alive(pid), 10000, "terminate")) {
		afterCopyEnded(state);
		return "sigterm";
	}
	return "still-running";
}

/**
 * Once a launch's copy has ended: stop persistent sessions, count what the
 * launch left running, then end those by their recorded pids, so no probe
 * shell outlives the run, also one that never got its probe-go.
 */
function afterCopyEnded(state: RunState): void {
	stopPersistentSessionPids(state);
	const result = endLeftovers(
		state.allTrees.filter((e) => e.pid !== state.pid),
		5000,
		15000,
	);
	state.descendantsLeftCount += result.leftAfterGrace;
	console.log(
		`RAN|runtime-leftovers|left_after_grace=${result.leftAfterGrace} still_running=${result.stillRunning.length}`,
	);
	if (result.stillRunning.length > 0)
		throw new Error(
			`descendant pids ${result.stillRunning.map((e) => e.pid).join(", ")} still ran after SIGTERM`,
		);
}

/** Add a launch's descendants, each with its identity now, to the run's trees. */
function recordLaunchTree(
	state: RunState,
	tree: { pid: number; ppid: number; comm: string }[],
): void {
	for (const p of tree) {
		if (state.allTrees.some((e) => e.pid === p.pid)) continue;
		const entry = recordProc(p.pid);
		if (entry) state.allTrees.push(entry);
	}
	cleanupRegistry?.register("stop-copy", {
		copy: recordProc(state.pid),
		trees: state.allTrees,
	});
}

/**
 * Persistent panes can leave zmx and the shell running after the app exits.
 * Each recorded process is signaled only while it is still the process
 * recorded; one that exited or whose pid was reused is left out.
 */
function stopPersistentSessionPids(state: RunState): void {
	if (!state.persistentSessions) return;
	stopRecorded(
		state.allTrees.filter((e) => e.pid !== state.pid),
		{ identity: procIdentity, term: (pid) => process.kill(pid, "SIGTERM") },
	);
	waitFor(() => descendantsLeft(state) === 0, 15000, "descendants-end");
}

/** How many recorded descendants of any launch still run as recorded. */
function descendantsLeft(state: RunState): number {
	return state.allTrees.filter((e) => sameProcess(e, procIdentity(e.pid)))
		.length;
}

function readKeyValues(path: string): Record<string, string> {
	const out: Record<string, string> = {};
	if (!existsSync(path)) return out;
	for (const line of readFileSync(path, "utf8").split("\n")) {
		const at = line.indexOf("=");
		if (at > 0) out[line.slice(0, at)] = line.slice(at + 1);
	}
	return out;
}

function hexToText(hex: string): string {
	const bytes =
		hex.match(/../g)?.map((pair) => Number.parseInt(pair, 16)) ?? [];
	return bytes
		.map((b) =>
			b >= 0x20 && b < 0x7f
				? String.fromCharCode(b)
				: `\\x${b.toString(16).padStart(2, "0")}`,
		)
		.join("");
}

type Sanitizer = (value: string) => string;

function makeSanitizer(pairs: [string, string][]): Sanitizer {
	const sorted = pairs
		.filter(([from]) => from.length > 0)
		.sort((a, b) => b[0].length - a[0].length);
	return (value: string) => {
		let out = value;
		for (const [from, to] of sorted) out = out.split(from).join(to);
		return out
			.replace(/\/dev\/ttys\d+/g, "/dev/ttys<N>")
			.replace(
				/[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}/gi,
				"<uuid>",
			);
	};
}

/** Names the capture itself puts on the launch, besides the isolation record. */
const CAPTURE_EXTRA = [
	TOKEN_VARIABLE,
	"YEN_P1_RUN",
	"P1_OUT",
	"ZDOTDIR",
] as const;

function shellIdentityFacts(
	env: Record<string, string>,
	clean: Sanitizer,
): Json {
	const identity: Json = {};
	for (const name of IDENTITY_VARS)
		identity[name] = name in env ? clean(String(env[name])) : null;
	return identity;
}

function shellYenVariables(
	env: Record<string, string>,
	injected: Set<string>,
	clean: Sanitizer,
): Json {
	const yenVars: Json = {};
	for (const name of Object.keys(env)
		.filter((n) => n.startsWith("YEN_") && !injected.has(n))
		.sort()) {
		yenVars[name] = clean(String(env[name]));
	}
	return yenVars;
}

function shellReplyFacts(replies: Record<string, string>): Json {
	const replyText: Json = {};
	for (const [name, hex] of Object.entries(replies))
		replyText[name] = hexToText(hex);
	return replyText;
}

function fixtureProbeText(fixture: Fixture, name: string): string {
	const path = join(fixture.out, name);
	return existsSync(path) ? readFileSync(path, "utf8") : "";
}

function fixtureProbeBytes(fixture: Fixture, name: string): Buffer {
	const path = join(fixture.out, name);
	return existsSync(path) ? readFileSync(path) : Buffer.alloc(0);
}

function bufferHasOsc(buf: Buffer, body: string): boolean {
	return buf.includes(Buffer.from(`\x1b]${body}\x07`));
}

function shellHookOscProbeFacts(
	fixture: Fixture,
	shell: Record<string, string>,
	clean: Sanitizer,
): Json {
	const osc133 = fixtureProbeBytes(fixture, "osc133-hook.txt");
	const osc7 = fixtureProbeBytes(fixture, "osc7-spaced.txt");
	const spacedPwd =
		shell.yen_cd_spaced_pwd !== undefined && shell.yen_cd_spaced_pwd.length > 0
			? clean(String(shell.yen_cd_spaced_pwd))
			: null;
	return {
		// The integration puts A into PS1 once _yen_precmd runs last; the replay
		// stream gets A only from a call that is not last, which ran earlier.
		yen_osc133_ps1_has_a: shell.yen_ps1_osc133_a === "1",
		yen_osc133_has_c: bufferHasOsc(osc133, "133;C"),
		yen_osc133_has_d0: bufferHasOsc(osc133, "133;D;0"),
		yen_osc133_has_d1: bufferHasOsc(osc133, "133;D;1"),
		yen_osc7_spaced_unescaped:
			osc7.includes(Buffer.from("kitty-shell-cwd://")) &&
			osc7.includes(Buffer.from("tree/a b")),
		yen_cd_spaced_pwd: spacedPwd,
	};
}

function shellExtraProbeFacts(
	fixture: Fixture,
	shell: Record<string, string>,
	clean: Sanitizer,
): Json {
	const sudoLogPath = join(fixture.out, "sudo-stub.log");
	const sudoLog = existsSync(sudoLogPath)
		? readFileSync(sudoLogPath, "utf8")
		: "";
	return {
		yen_sudo_function_loaded: shell.yen_sudo_fn === "1",
		yen_sudo_stub_calls: sudoCalls(sudoLog),
		yen_y_function_loaded: shell.yen_y_fn === "1",
		yen_browse_function_loaded: shell.yen_browse_fn === "1",
		yen_y_cd_pwd:
			shell.yen_y_cd_pwd !== undefined && shell.yen_y_cd_pwd.length > 0
				? clean(String(shell.yen_y_cd_pwd))
				: null,
	};
}

function shellPathProbeFacts(
	env: Record<string, string>,
	shell: Record<string, string>,
	clean: Sanitizer,
): Pick<
	Json,
	| "yen_cli_exit"
	| "yen_cli_version"
	| "yen_which"
	| "path_yen_bin_dir_entries"
	| "zmx_dir_mode"
	| "surface_id_matches_zmx_session"
	| "yen_bin_dir_seen"
> {
	const yenBinDir = env.YEN_BIN_DIR;
	const yenBinDirRaw = yenBinDir ?? "";
	const pathRaw = env.PATH ?? "";
	const pathYenBinDirEntries = yenBinDirRaw
		? pathRaw.split(":").filter((part) => part === yenBinDirRaw).length
		: 0;
	const yenWhich =
		shell.yen_which !== undefined && shell.yen_which.length > 0
			? clean(String(shell.yen_which))
			: null;
	const surfaceId = env.YEN_SURFACE_ID ?? "";
	const zmxSession = env.ZMX_SESSION ?? "";
	return {
		yen_bin_dir_seen: yenBinDir !== undefined,
		yen_cli_exit:
			shell.yen_cli_exit !== undefined ? Number(shell.yen_cli_exit) : null,
		yen_cli_version:
			shell.yen_cli_version !== undefined && shell.yen_cli_version.length > 0
				? clean(String(shell.yen_cli_version))
				: null,
		yen_which: yenWhich,
		path_yen_bin_dir_entries: pathYenBinDirEntries,
		zmx_dir_mode: env.ZMX_DIR_MODE ?? null,
		surface_id_matches_zmx_session:
			surfaceId.length > 0 && zmxSession.length > 0 && surfaceId === zmxSession,
	};
}

function shellBashEntryFacts(shell: Record<string, string>): Json {
	return {
		bash_version: shell.bash_version ?? null,
		bash_rcfile_marker:
			shell.bash_rcfile_marker === "1"
				? "1"
				: (shell.bash_rcfile_marker ?? null),
		histfile_exported: shell.histfile_exported === "1",
		yen_bash_integration_loaded: shell.yen_y_fn === "function",
	};
}

function shellFacts(fixture: Fixture, clean: Sanitizer): Json {
	const shell = readKeyValues(join(fixture.out, "shell.txt"));
	const env = readKeyValues(join(fixture.out, "env.txt"));
	const replies = readKeyValues(join(fixture.out, "replies.txt"));
	const injected = injectedLaunchNames(
		sharedMacTemplate(REPO_ROOT),
		CAPTURE_EXTRA,
	);
	const pathProbe = shellPathProbeFacts(env, shell, clean);
	const base = {
		credential_names_seen: Object.keys(env).filter(
			(n) => CREDENTIAL_NAME.test(n) && !injected.has(n),
		).length,
		environment_names: Object.keys(env).sort(),
		harness_canary_seen: CANARY in env,
		identity: shellIdentityFacts(env, clean),
		interactive: shell.interactive === "1",
		login: shell.login === "1",
		replies: shellReplyFacts(replies),
		size: { columns: Number(shell.columns), lines: Number(shell.lines) },
		tty: clean(String(shell.tty ?? "")),
		yen_variables: shellYenVariables(env, injected, clean),
		...pathProbe,
	};
	if (fixture.entryShell === "bash") {
		return {
			...base,
			...shellBashEntryFacts(shell),
			yen_precmd_loaded: false,
		};
	}
	const hookOscProbe = shellHookOscProbeFacts(fixture, shell, clean);
	const extraProbe = shellExtraProbeFacts(fixture, shell, clean);
	const zshBase = {
		...base,
		yen_precmd_loaded: shell.yen_precmd === "1",
		yen_preexec_loaded: shell.yen_preexec === "1",
		yen_chpwd_loaded: shell.yen_chpwd === "1",
		yen_deferred_init_gone: shell.yen_deferred_init === "0",
		zsh_version: shell.zsh_version ?? null,
	};
	return {
		...zshBase,
		...hookOscProbe,
		...extraProbe,
		...shellReloadFacts(fixture, shell),
	};
}

/** `yen reload` as another terminal and from the probe pane, and `yen pane cwd`. */
function shellReloadFacts(
	fixture: Fixture,
	shell: Record<string, string>,
): Json {
	const own = fixtureProbeText(fixture, "reload-own.txt");
	const exit = (key: string) =>
		shell[key] !== undefined ? Number(shell[key]) : null;
	return {
		yen_pane_cwd_exit: exit("yen_pane_cwd_exit"),
		yen_reload_other_exit: exit("yen_reload_other_exit"),
		yen_reload_other_not_running: fixtureProbeText(
			fixture,
			"reload-other.txt",
		).includes("YEN Terminal is not running"),
		yen_reload_own_exit: exit("yen_reload_own_exit"),
		yen_reload_own_reloaded: own.includes("Configuration reloaded"),
		yen_reload_own_not_found: own.includes("Could not find YEN process"),
	};
}

function rawManifest(dirs: string[]): Json[] {
	const rows: Json[] = [];
	for (const dir of dirs) {
		if (!existsSync(dir)) continue;
		for (const name of readdirSync(dir).sort()) {
			const path = join(dir, name);
			if (statSync(path).isDirectory()) continue;
			const data = readFileSync(path);
			rows.push({ name, bytes: data.length, sha256: sha256(data) });
		}
	}
	return rows;
}

interface RunState {
	before: Snapshot;
	pid: number;
	target: TargetIdentity | null;
	fixture: Fixture;
	app: string;
	runDir: string;
	probeDone: boolean;
	tree: { pid: number; ppid: number; comm: string }[];
	executableInCopy: boolean;
	stoppedBy: string;
	prefsRestored: boolean;
	persistentSessions: boolean;
	entryShell: FixtureEntryShell;
	source: CaptureSource;
	/** Every launch's descendants, each with its identity when recorded. */
	allTrees: RecordedProc[];
	/** Descendants each launch left running after its copy ended, summed. */
	descendantsLeftCount: number;
	/** Terminal windows the copy's dictionary counted before the probe. */
	windowCount: number;
}

const METHOD =
	"open -n -a <verify-copy> --env ... in a disposable guest clone with no other YEN; the probe shell in the app's first window, counted as one by the copy's own dictionary asked from that pane; no Apple event from the harness; the copy ended by SIGTERM to its recorded pid";

function captureRecord(
	state: RunState,
	changed: string[],
	after: Snapshot,
): Json {
	const clean = makeSanitizer([
		[realpathSync(state.app), "<verify-copy>"],
		[state.app, "<verify-copy>"],
		[state.fixture.home, "<fixture-home>"],
		[state.runDir, "<run-dir>"],
		[homedir(), "$HOME"],
		[userInfo().username, "<user>"],
		[hostname(), "<host>"],
	]);
	const names = (pids: { comm: string }[]) =>
		pids.map((p) => clean(p.comm).split("/").pop() ?? "");
	return {
		cleanup: {
			descendants_left: state.descendantsLeftCount + descendantsLeft(state),
			preferences_restored: state.prefsRestored,
			stopped_by: state.stoppedBy,
			yenverify_left: verifyPids().length,
		},
		copy: {
			bundle_identifier: VERIFY_DOMAIN,
			built_by:
				"scripts/manual/18-make-verify-copy.sh on the host, pushed to the guest clone",
			executable: "yenverify",
			source: state.source,
		},
		fixture: {
			config: fixtureConfigLines(
				readFileSync(join(state.fixture.home, FIXTURE_CONFIG), "utf8"),
				clean,
			),
			entry_shell:
				state.entryShell === "bash"
					? "bash: command = /bin/bash with a synthetic $HOME/.bashrc probe"
					: "zsh: passwd login shell with ZDOTDIR probe .zshrc",
			home: "CFFIXED_USER_HOME=<fixture-home> (synthetic, short path under /tmp), with every shared-Mac redirect of rebuild/isolation/state-isolation.json",
			persistent_sessions: state.persistentSessions
				? "on: defaults write com.yenchat.yenverify com.yenchat.yen.persistentSessions true before launch"
				: "off: the verify copy keeps sessions only when its preference is set, and this run sets none",
			zdotdir:
				state.entryShell === "bash"
					? "ZDOTDIR=<fixture-home>/zdot (redirected; the pane runs bash, not zsh)"
					: "ZDOTDIR=<fixture-home>/zdot with a probe-only .zshrc",
			...(state.entryShell === "bash"
				? {
						bash_rcfile:
							"command passes --rcfile <fixture-home>/.bashrc (login keeps passwd HOME)",
					}
				: {}),
		},
		launch: launchFacts(state, clean),
		operator_state: {
			changed_paths: changed.length,
			digest_after: snapshotDigest(after),
			digest_before: snapshotDigest(state.before),
			entries: state.before.size,
			roots: "rebuild/lib operator-state OPERATOR_ROOTS",
			unchanged: changed.length === 0,
		},
		process: {
			descendants: names(state.tree),
			name: "yenverify",
		},
		raw_manifest: rawManifest([state.runDir, state.fixture.out]),
		shell: shellFacts(state.fixture, clean),
	};
}

function launchFacts(state: RunState, clean: Sanitizer): Json {
	return {
		copy_executable: clean(
			realpathSync(join(state.app, "Contents/MacOS/yenverify")),
		),
		executable_in_copy: state.executableInCopy,
		launched: state.pid > 0,
		method: METHOD,
		probe_completed: state.probeDone,
		window_count: state.windowCount,
	};
}

/** The copy's terminal windows through its own dictionary; -1 when unread. */
function copyWindowCount(state: RunState): number {
	if (!state.target) return -1;
	const result = askCopy(
		state.target.pid,
		state.fixture.out,
		appWindowCountScript({
			pid: state.target.pid,
			bundle: state.target.bundle,
		}),
	);
	const n = Number(result.stdout.trim());
	return result.status === 0 && Number.isInteger(n) ? n : -1;
}

/** Let the one probe shell start. */
function giveProbeGo(state: RunState): void {
	writeFileSync(join(state.fixture.out, "probe-go"), "probe\n");
}

/**
 * The probe shell is in the app's first window and waits for its go, so two
 * probes can never run together; it gets the go only when the copy counts
 * exactly one terminal window.
 */
function operate(state: RunState): void {
	const lsof = run("lsof", ["-p", String(state.pid), "-Fn"]).stdout;
	state.executableInCopy = lsof.includes(
		`${state.app}/Contents/MacOS/yenverify`,
	);
	const refused = refusal(state);
	if (refused || !state.target)
		throw new Error(`the target guard refused the window step: ${refused}`);
	const countStart = Date.now();
	state.windowCount = copyWindowCount(state);
	console.log(
		`RAN|runtime-wait|label=window-count limit_ms=60000 elapsed_ms=${Date.now() - countStart} met=${state.windowCount === 1}`,
	);
	if (state.windowCount !== 1)
		throw new Error(
			`WINDOW-COUNT: the copy has ${state.windowCount} terminal windows after its launch, not 1; no probe ran`,
		);
	giveProbeGo(state);
	const probe = waitForProbe(state.fixture, state.pid, 120000, state);
	state.probeDone = probe.done;
	state.tree = probe.tree;
}

function descendantNames(record: Json): string[] {
	const list = (record.process as { descendants?: string[] }).descendants;
	return Array.isArray(list) ? list : [];
}

function treeNames(tree: string[], needle: string): boolean {
	return tree.some(
		(name) =>
			name === needle || name.includes(needle) || name.includes(`(${needle})`),
	);
}

function fixtureHookOscProbeProblems(shell: Json): [boolean, string][] {
	if (shell.yen_bin_dir_seen !== true) return [];
	const osc133Ok =
		shell.yen_osc133_has_c === true &&
		shell.yen_osc133_has_d0 === true &&
		shell.yen_osc133_has_d1 === true;
	const osc7Ok =
		shell.yen_osc7_spaced_unescaped === true &&
		shell.yen_cd_spaced_pwd === "<fixture-home>/out/tree/a b";
	return [
		[
			osc133Ok,
			"true and false did not emit OSC 133 C and D status sequences in the fixture shell",
		],
		[
			osc7Ok,
			"cd into a spaced path did not emit kitty-shell-cwd OSC 7 in the fixture shell",
		],
	];
}

function fixtureCliProbeProblems(shell: Json): [boolean, string][] {
	const yenBinOk =
		shell.yen_bin_dir_seen !== true ||
		(shell.yen_cli_exit === 0 &&
			typeof shell.yen_cli_version === "string" &&
			shell.yen_cli_version.length > 0);
	const reloadOtherOk =
		shell.yen_bin_dir_seen !== true ||
		(shell.yen_reload_other_exit === 1 &&
			shell.yen_reload_other_not_running === true);
	const sudoStubOk =
		shell.yen_bin_dir_seen !== true ||
		(shell.yen_sudo_function_loaded === true &&
			Array.isArray(shell.yen_sudo_stub_calls) &&
			shell.yen_sudo_stub_calls.length === 3);
	const paneCwdOk =
		shell.yen_bin_dir_seen !== true || shell.yen_pane_cwd_exit === 0;
	const yCdOk =
		shell.yen_bin_dir_seen !== true ||
		(shell.yen_y_function_loaded === true &&
			shell.yen_y_cd_pwd === "<fixture-home>/out/tree/a/b");
	return [
		[yenBinOk, "$YEN_BIN_DIR/yen version did not succeed in the fixture shell"],
		[
			reloadOtherOk,
			"TERM_PROGRAM=other yen reload did not exit 1 in the fixture shell",
		],
		[sudoStubOk, "the fixture sudo stub did not record three invocations"],
		[
			paneCwdOk,
			"$YEN_BIN_DIR/yen pane cwd did not succeed in the fixture shell",
		],
		[
			yCdOk,
			"y did not cd to the stub browse quit directory in the fixture shell",
		],
		...fixtureHookOscProbeProblems(shell),
	];
}

function runProblemsBash(shell: Json, tree: string[]): [boolean, string][] {
	return [
		[shell.interactive === true, "the fixture bash shell was not interactive"],
		[
			shell.bash_rcfile_marker === "1",
			"the synthetic .bashrc marker was not written once",
		],
		[
			shell.yen_bash_integration_loaded === true,
			"bash shell integration did not load",
		],
		[
			treeNames(tree, "login") &&
				(treeNames(tree, "bash") || treeNames(tree, "sleep")),
			"the process tree did not show login and bash (or sleep after the probe) under the app",
		],
		[
			!treeNames(tree, "zmx"),
			"the process tree listed zmx with persistent sessions off",
		],
	];
}

/** Every reason this run cannot stand as evidence; empty means it passed. */
function runProblems(
	record: Json,
	changed: string[],
	guard: AfterReport,
	persistentSessions: boolean,
	entryShell: FixtureEntryShell,
): string[] {
	const launch = record.launch as Json;
	const cleanup = record.cleanup as Json;
	const shell = record.shell as Json;
	const tree = descendantNames(record);
	const bashRun = entryShell === "bash";
	const shared: [boolean, string][] = [
		[changed.length === 0, `operator state changed: ${changed.join(", ")}`],
		[
			launch.executable_in_copy === true,
			"the pid did not map the copy's executable",
		],
		[launch.probe_completed === true, "the fixture shell probe did not finish"],
		[cleanup.descendants_left === 0, "child processes were left running"],
		[cleanup.yenverify_left === 0, "a yenverify process was left running"],
		[
			cleanup.preferences_restored === true,
			"the copy's preference domain was not restored",
		],
		[
			shell.harness_canary_seen === false,
			"the fixture shell inherited the harness environment",
		],
		[
			shell.credential_names_seen === 0,
			"the fixture shell saw credential-shaped variables",
		],
	];
	const checks: [boolean, string][] = bashRun
		? [...shared, ...runProblemsBash(shell, tree)]
		: [
				...shared,
				...fixtureCliProbeProblems(shell),
				[
					shell.login === true && shell.interactive === true,
					"the fixture shell was not login and interactive",
				],
				[
					shell.yen_precmd_loaded === true &&
						shell.yen_preexec_loaded === true &&
						shell.yen_chpwd_loaded === true &&
						shell.yen_deferred_init_gone === true,
					"shell integration hooks did not finish loading in the fixture shell",
				],
				[
					persistentSessions
						? treeNames(tree, "zmx") &&
							shell.login === true &&
							shell.interactive === true
						: treeNames(tree, "login") && treeNames(tree, "zsh"),
					persistentSessions
						? "sessions on: the tree did not show zmx or the fixture shell was not login and interactive"
						: "the process tree did not show login and zsh under the app",
				],
				[
					!persistentSessions || treeNames(tree, "zmx"),
					"the process tree did not show zmx with persistent sessions on",
				],
				[
					persistentSessions || !treeNames(tree, "zmx"),
					"the process tree listed zmx with persistent sessions off",
				],
			];
	return [
		...checks.filter(([ok]) => !ok).map(([, problem]) => problem),
		...guard.problems.map((problem) => `run guard: ${problem}`),
	];
}

/**
 * Write capture.json in --work, also when a run problem stands: the record
 * then lists its problems and stays provisional. It never writes a committed
 * record; 102-guest-runtime-capture.ts does.
 */
function writeCapture(
	state: RunState,
	changed: string[],
	guard: AfterReport,
	after: Snapshot,
): void {
	const record = captureRecord(state, changed, after);
	const problems = runProblems(
		record,
		changed,
		guard,
		state.persistentSessions,
		state.entryShell,
	);
	const removed = registry().run("remove-fixture-home", () =>
		removeFixtureHome({
			home: state.fixture.home,
			out: state.fixture.out,
			runDir: state.runDir,
		}),
	);
	const text = canonicalJson(
		withFactsDigest({
			...withChangedPaths(record, changed),
			capture: guestCaptureBlock(problems, captureRole()),
		}),
	);
	writeFileSync(join(state.runDir, "capture.json"), text);
	writeFileSync(join(dirname(state.runDir), "capture.json"), text);
	console.log(afterReceipt(guard));
	if (removed) throw new Error(`FAIL|runtime-capture|${removed}`);
	if (problems.length > 0)
		throw new Error(
			`FAIL|runtime-capture|${problems.join("; ")} raw=${state.runDir}`,
		);
	console.log(
		`RAN|runtime-capture|pid=${state.pid} probe=1 sessions=${state.persistentSessions ? "on" : "off"} shell=${state.entryShell} guest=1 problems=0`,
	);
}

/** Launch, operate and stop the copy; returns the error that ended it, if any. */
function launchAndOperate(state: RunState, session: GuardSession): unknown {
	let failure: unknown = null;
	try {
		process.env[CANARY] = "1";
		state.pid = launch(session, state.app, state.fixture, state.runDir);
		recordLaunchTree(state, []);
		recordStarted(session, state.pid);
		state.target = recordTarget(state.pid, state.app, TARGET_OPTIONS);
		operate(state);
	} catch (error) {
		failure = error;
	} finally {
		// The first failure of the run is kept.
		const errors = registry().runEach([
			[
				"stop-copy",
				() => {
					if (!state.pid) return;
					state.stoppedBy = stopCopy(state);
					if (state.stoppedBy !== "sigterm")
						throw new Error(`the copy was not stopped: ${state.stoppedBy}`);
				},
			],
		]);
		if (!failure && errors.length > 0) failure = new Error(errors.join("; "));
		sleep(1000);
	}
	return failure;
}

function captureRun(work: string): void {
	const persistentSessions = persistentSessionsOn();
	const entryShell = entryShellMode();
	guestCapturePath(captureRole(), persistentSessions, entryShell);
	preflight();
	const runDir = madeDir(work, "runtime-run");
	const before = snapshotOperatorState();
	const app = pushedCopy();
	const source = appSource(app);
	const backup = join(work, `${VERIFY_DOMAIN}-${Date.now()}.plist`);
	const existed = exportDomainBeforeRun(backup);
	registry().register("restore-domain", { backup, existed });
	const fixture = makeFixture({ entryShell });
	const fixtureHome: FixtureHomeData = {
		home: fixture.home,
		out: fixture.out,
		runDir,
	};
	registry().register("remove-fixture-home", fixtureHome);
	registry().register("stop-copy", { copy: null, trees: [] });
	let state: RunState | null = null;
	let failure: unknown = null;
	let session: GuardSession | null = null;
	let prefsRestored = false;
	try {
		setPersistentSessionsPreference(persistentSessions);
		requireUnchangedSince(before);
		session = beforeRun(REPO_ROOT, capturePlan(app, fixture), {
			harnessPid: process.pid,
		});
		console.log(beforeReceipt(session));
		state = {
			before,
			pid: 0,
			target: null,
			fixture,
			app,
			runDir,
			probeDone: false,
			tree: [],
			executableInCopy: false,
			stoppedBy: "not-launched",
			prefsRestored: false,
			persistentSessions,
			entryShell,
			source,
			allTrees: [],
			descendantsLeftCount: 0,
			windowCount: 0,
		};
		failure = launchAndOperate(state, session);
	} finally {
		const errors = registry().runEach([
			[
				"restore-domain",
				() => {
					prefsRestored = restoreVerifyDomain(backup, existed);
					if (!prefsRestored)
						throw new Error("the verify domain does not match its backup");
				},
			],
			...((!state || failure
				? [["remove-fixture-home", () => removeFixtureHome(fixtureHome)]]
				: []) as [CleanupStep, () => void][]),
		]);
		if (!failure && errors.length > 0) failure = new Error(errors.join("; "));
	}
	if (!state || !session)
		throw new Error("the capture never reached its launch");
	state.prefsRestored = prefsRestored;
	const after = snapshotOperatorState();
	const changed = diffSnapshots(before, after);
	const guard = afterRun(session);
	if (failure)
		throw new Error(
			`FAIL|runtime-capture|${(failure as Error).message}; operator_changed=${changed.length} ${changed.join(", ")}; run guard: ${guard.problems.join("; ") || "passed"}; preferences_restored=${prefsRestored} raw=${runDir}`,
		);
	writeCapture(state, changed, guard, after);
}

/** The capture's work folder: outside the repository, and empty but for the supervisor's files. */
function captureWork(raw: string | undefined, own: string[]): string {
	const work = checkWorkDir(raw);
	const entries = readdirSync(work).filter((e) => !own.includes(e));
	const refused = captureWorkRefusal(work, homedir(), entries);
	if (refused) throw new Error(refused);
	return work;
}

/** The capture itself, as the supervisor's child. */
function supervisedChild(planPath: string): void {
	const work = captureWork(argValue("--work"), [
		PLAN_FILE,
		`${PLAN_FILE}.tmp`,
		CLEANUP_LOG,
	]);
	cleanupRegistry = new CleanupRegistry(planPath, captureExecutors());
	try {
		captureRun(work);
	} catch (error) {
		console.error((error as Error).message);
		process.exitCode = 1;
	} finally {
		let unregistered = 0;
		const error = registry().run("unregister", () => {
			for (const dir of madeDirs.list())
				unregistered += unregisterUnder(dir).length;
		});
		console.log(
			`RAN|runtime-unregister|folders=${madeDirs.list().length} unregistered=${unregistered} error=${error ?? "none"}`,
		);
		if (error) process.exitCode = 1;
	}
}

/**
 * Check --work, then run the capture as a child and clean up after it on
 * SIGINT, SIGTERM or SIGHUP, or when it ends without finishing
 * (`lib/capture-cleanup.ts`).
 */
async function supervise(): Promise<void> {
	const work = captureWork(argValue("--work"), []);
	const plan = join(work, PLAN_FILE);
	const logPath = join(work, CLEANUP_LOG);
	const code = await superviseCleanup({
		argv: [process.execPath, ...process.argv.slice(1), CHILD_FLAG, plan],
		plan,
		executors: captureExecutors(),
		log: (line) => {
			appendFileSync(logPath, `${line}\n`);
			try {
				console.log(line);
			} catch {
				// The terminal may be gone after SIGHUP; the log file has the line.
			}
		},
	});
	process.exit(code);
}

function main(): void {
	const refused = captureArgsRefusal(process.argv.slice(2));
	if (refused) {
		console.error(`FAIL|runtime-capture|${refused}`);
		process.exit(1);
	}
	const plan = argValue(CHILD_FLAG);
	if (plan) {
		supervisedChild(plan);
		return;
	}
	supervise().catch((error) => {
		console.error((error as Error).message);
		process.exit(1);
	});
}

main();
