// Provisional runtime capture of the reference app (`_docs/16-rebuild.md`).
//
// Builds the signed verify copy (com.yenchat.yenverify) from the verified
// release DMG with scripts/manual/18-make-verify-copy.sh in its own
// YEN_VERIFY_DIR, launches it in the background against a synthetic fixture
// home, opens one window by Apple Event to that copy's path, and records the
// process and what the fixture shell sees. It posts no key or mouse events,
// except the dictionary's `send mouse position` and `send mouse button` on
// terminal 1 during the terminal-link fixture phase.
// It acts only on the pid it launched, restores the copy's preference domain,
// and fails when the operator's YEN state changed or a process is left behind.
// Every run goes through the run guards (`lib/run-guard.ts`): the plan check
// and the write guard's snapshots before the launch, the target guard before
// every Apple Event and signal, and the write and leftover comparison before
// the capture may be written.
// Raw output stays in the scratch work directory; the committed capture is
// sanitized and marked provisional until the Phase 2 isolation proof.
//
// Usage: bun scripts/rebuild/04-capture-runtime.ts --work <scratch dir>
//        bun scripts/rebuild/04-capture-runtime.ts --work <scratch dir> --tar <dir>/YEN-signed.tar
//          (the candidate's signed copy, checked against rebuild/build/candidate/signed.json)
//        bun scripts/rebuild/04-capture-runtime.ts --work <scratch dir> --app <YEN.app>
//          (a local app; either writes candidate-runtime.json, or
//          candidate-runtime-sessions-on.json with --sessions on)
//        Every run makes its verify copy with 18-make-verify-copy.sh, launches
//        only that copy, and unregisters its work folder from LaunchServices.
//        bun scripts/rebuild/04-capture-runtime.ts --control <seconds>
//          (hash the operator state twice, launch nothing)
//        --quiet <seconds> refuses to start unless the operator roots stay
//          unchanged for that long first
//        bun scripts/rebuild/04-capture-runtime.ts --guest --role reference|candidate
//          --copy <YENVerify.app> --work <scratch dir> [--sessions on] [--entry-shell bash]
//          (only inside a disposable guest clone, run by 102-guest-runtime-capture.ts:
//          a verify copy made on the host, the app's first window, the window
//          count through the probe pane's relay, no web, split or link phase,
//          SIGTERM to the recorded pid; writes capture.json in --work, never
//          a record; lib/guest-capture.ts)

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
import {
	canonicalJson,
	machinePrivacyContext,
	privacyFindings,
	sha256,
} from "../lib/rebuild-data";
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
	stageForVerifyCopy,
	unpackSignedTar,
} from "./lib/capture-input";
import {
	captureWorkRefusal,
	exportDomainState,
	MadeDirs,
	onlyCopyRefusal,
	ownedByEnvironment,
	procIdentity,
	readEnvironment,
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
import { frontMsTotal, publicFrontApp } from "./lib/front-sampler";
import {
	type CaptureRole,
	guestArgsRefusal,
	guestCaptureBlock,
	parseRelayAnswer,
	RELAY_ANSWER,
	RELAY_REQUEST,
	withoutWebFacts,
} from "./lib/guest-capture";
import {
	appsOf,
	classifyHolders,
	endHandoffs,
	outermostApp,
} from "./lib/handoff-processes";
import {
	argValue,
	checkWorkDir,
	download,
	mustRun,
	REPO_ROOT,
	run,
} from "./lib/host";
import { hostInputs } from "./lib/host-inputs";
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
import {
	appCommandScript,
	appTerminalFocusScript,
	appTerminalLinkClickScripts,
	appWindowCountScript,
	jxaQuitScript,
	type ScriptTarget,
} from "./lib/run-guard-script";
import {
	guardTarget,
	recordTarget,
	type TargetIdentity,
} from "./lib/run-guard-target";
import {
	type RuntimeCapture,
	webContractFindings,
} from "./lib/runtime-capture-judges";
import { signedCandidate } from "./lib/signed-candidate";
import { sudoCalls } from "./lib/sudo-stub";
import {
	handoffFacts,
	linkPhaseApplies,
	parseKeyValueTokens,
	terminalLinkFacts,
	terminalLinkRunProblems,
} from "./lib/terminal-link-facts";
import { timedWait } from "./lib/timed-wait";
import {
	changesWebState,
	copyAcknowledgedRefusal,
	isYenExecutable,
	readCliLib,
	shellWebGatePasses,
	staticWebTarget,
	untargetedRefusal,
} from "./lib/web-target";
import { listWindows, windowListSummary } from "./lib/window-list";

const OUTPUT = "rebuild/captures/reference-runtime.json";
const CANDIDATE_OUTPUT = "rebuild/captures/candidate-runtime.json";
const CANDIDATE_SESSIONS_ON_OUTPUT =
	"rebuild/captures/candidate-runtime-sessions-on.json";
const CANDIDATE_BASH_OUTPUT = "rebuild/captures/candidate-runtime-bash.json";
/** Declared diagnostic launches; each writes no record and no rows. */
const DIAGNOSTICS = ["P1", "P2", "P3", "D1", "D3"] as const;
type Diagnostic = (typeof DIAGNOSTICS)[number];

function diagnosticMode(): Diagnostic | null {
	const value = argValue("--diagnose");
	if (value === undefined) return null;
	const found = DIAGNOSTICS.find((d) => d === value);
	if (!found) throw new Error(`--diagnose takes ${DIAGNOSTICS.join(", ")}`);
	return found;
}
/** A capture inside a disposable guest clone (`--guest`, lib/guest-capture.ts). */
function guestMode(): boolean {
	return process.argv.includes("--guest");
}

const PERSISTENT_SESSIONS_KEY = "com.yenchat.yen.persistentSessions";
const TERMINAL_LINK_CAPTURE_KEY =
	"com.yenchat.yen.browser.terminalLinkCaptureEnabled";
const TERMINAL_LINK_SPLIT_KEY = "com.yenchat.yen.browser.splitEnabled";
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

/** Gone or a zombie: a sync loop never reaps a child, so kill(pid, 0) still succeeds. */
function processEnded(pid: number): boolean {
	const stat = run("ps", ["-o", "stat=", "-p", String(pid)]).stdout.trim();
	return stat === "" || stat.startsWith("Z");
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
 * Send one Apple Event script to the copy, only while exactly one yenverify
 * runs and it is the recorded pid; refuse otherwise, before osascript runs.
 */
function pathTell(
	target: ScriptTarget,
	script: string,
	options: { javascript?: boolean; must?: boolean; relay?: string } = {},
): { status: number | null; stdout: string } {
	const refused = onlyCopyRefusal(target.pid, verifyPids());
	if (refused) throw new Error(refused);
	if (options.relay) return relayTell(options.relay, script);
	const args = options.javascript
		? ["-l", "JavaScript", "-e", script]
		: ["-e", script];
	if (options.must) return { status: 0, stdout: mustRun("osascript", args) };
	const result = run("osascript", args);
	return { status: result.status, stdout: result.stdout };
}

/**
 * A guest run's Apple Event: the probe pane, the copy's first, runs the
 * script from relay-req before its go and answers in relay-ans
 * (lib/fixture-shell.ts); the harness itself sends none.
 */
function relayTell(
	out: string,
	script: string,
): { status: number | null; stdout: string } {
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

/** Copy the verified release app into a zig-out layout with its release entitlements. */
/** A local copy of the recorded DMG, copied into the work folder. */
function keptDmg(path: string, work: string): { path: string; sha256: string } {
	const copy = join(madeDir(work, "runtime-dmg"), "reference.dmg");
	mustRun("/usr/bin/ditto", [realpathSync(path), copy]);
	return { path: copy, sha256: sha256(readFileSync(copy)) };
}

function stageReleaseApp(work: string): {
	zigOutApp: string;
	dmgSha256: string;
} {
	const reference = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as {
		release: { url: string; sha256: string };
	};
	const kept = argValue("--dmg");
	const dmg = kept
		? keptDmg(kept, work)
		: download(
				reference.release.url,
				work,
				"runtime-dmg",
				reference.release.sha256,
			);
	if (dmg.sha256 !== reference.release.sha256)
		throw new Error(
			`the reference DMG sha256 ${dmg.sha256} is not the recorded one`,
		);
	const mount = madeDir(work, "runtime-mnt");
	const build = madeDir(work, "ref-build");
	mustRun("hdiutil", [
		"attach",
		"-readonly",
		"-nobrowse",
		"-noautoopen",
		"-mountpoint",
		mount,
		dmg.path,
	]);
	try {
		const zigOutApp = join(build, "zig-out/YEN.app");
		mustRun("/usr/bin/ditto", [join(mount, "YEN.app"), zigOutApp]);
		mustRun("/bin/mkdir", ["-p", join(build, "macos")]);
		const xml = mustRun("codesign", [
			"-d",
			"--entitlements",
			"-",
			"--xml",
			zigOutApp,
		]);
		writeFileSync(join(build, "macos/YEN.entitlements"), xml);
		return { zigOutApp, dmgSha256: dmg.sha256 };
	} finally {
		mustRun("hdiutil", ["detach", mount]);
	}
}

function makeVerifyCopy(work: string, zigOutApp: string, log: string): string {
	const verifyDir = madeDir(work, "verify");
	const result = run(
		"bash",
		[
			join(REPO_ROOT, "scripts/manual/18-make-verify-copy.sh"),
			"--app",
			zigOutApp,
		],
		{
			env: { ...process.env, YEN_VERIFY_DIR: verifyDir },
		},
	);
	writeFileSync(log, result.stdout + result.stderr);
	const app = /^YEN_VERIFY_APP=(.+)$/m.exec(result.stdout)?.[1];
	if (
		result.status !== 0 ||
		!app ||
		!result.stdout.includes("RAN|verify-copy|")
	) {
		throw new Error(
			`18-make-verify-copy.sh failed (exit ${result.status}); see ${log}`,
		);
	}
	return app;
}

/** A candidate capture: the signed copy (`--tar`) or a local app (`--app`). */
function isCandidate(): boolean {
	return (
		process.argv.includes("--tar") ||
		process.argv.includes("--app") ||
		argValue("--role") === "candidate"
	);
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

function candidateCapturePath(
	persistentSessions: boolean,
	entryShell: FixtureEntryShell,
): string {
	if (persistentSessions) return CANDIDATE_SESSIONS_ON_OUTPUT;
	if (entryShell === "bash") return CANDIDATE_BASH_OUTPUT;
	return CANDIDATE_OUTPUT;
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

function setBrowserLinkPrefs(capture: boolean, split: boolean): void {
	mustRun("defaults", [
		"write",
		VERIFY_DOMAIN,
		TERMINAL_LINK_CAPTURE_KEY,
		"-bool",
		capture ? "true" : "false",
	]);
	mustRun("defaults", [
		"write",
		VERIFY_DOMAIN,
		TERMINAL_LINK_SPLIT_KEY,
		"-bool",
		split ? "true" : "false",
	]);
}

/** The verify copy's own executable, the only target of a web command. */
function copyExecutable(app: string): string {
	return realpathSync(join(app, "Contents/MacOS/yenverify"));
}

/** A path the app acknowledged, resolved like copyExecutable; "" when absent. */
function ackPath(value: string | undefined): string {
	if (!value) return "";
	try {
		return realpathSync(value);
	} catch {
		return value;
	}
}

/** Give the fixture shell the copy's executable as its web command target. */
function writeWebTarget(fixture: Fixture, app: string): void {
	writeFileSync(join(fixture.out, "web-target"), `${copyExecutable(app)}\n`);
}

let harnessGateOk = 0;

/** Send no state-changing web command unless a status names this copy. */
function requireCopyAcknowledged(app: string): void {
	const refused = copyAcknowledgedRefusal(
		webStatusTokens(app).acknowledged,
		copyExecutable(app),
	);
	if (refused) throw new Error(refused);
	harnessGateOk += 1;
}

function yenCli(
	app: string,
	args: string[],
): { status: number; stdout: string } {
	if (changesWebState(args)) requireCopyAcknowledged(app);
	const bin = join(app, "Contents/Resources/bin/yen");
	const result = run(bin, args, {
		env: {
			...process.env,
			YEN_WEB_ALLOW_TARGET_EXECUTABLE_PATH: "1",
			YEN_WEB_TARGET_EXECUTABLE_PATH: copyExecutable(app),
		},
	});
	return { status: result.status ?? 1, stdout: result.stdout };
}

/** Fail the run when the fixture shell's gate refused; count its passes. */
function requireShellWebGate(fixture: Fixture): number {
	const path = join(fixture.out, "web-gate.txt");
	return shellWebGatePasses(existsSync(path) ? readFileSync(path, "utf8") : "");
}

function webStatusTokens(app: string): {
	window: string;
	split: string;
	exit: number;
	acknowledged: string;
} {
	const result = yenCli(app, ["web", "status"]);
	const parsed = parseKeyValueTokens(result.stdout);
	return {
		exit: result.status,
		window: parsed.window ?? "missing",
		split: parsed.split ?? "missing",
		acknowledged: ackPath(parsed.acknowledged_executable),
	};
}

function closeBrowserSurfaces(app: string): void {
	yenCli(app, ["web", "close", "--automatic"]);
	yenCli(app, ["web", "close", "--split"]);
	yenCli(app, ["web", "close", "--window"]);
	if (
		!waitFor(
			() => {
				const status = webStatusTokens(app);
				return (
					status.exit === 0 &&
					status.acknowledged === copyExecutable(app) &&
					status.window === "closed" &&
					status.split === "closed"
				);
			},
			8000,
			"browser-closed",
		)
	) {
		const status = webStatusTokens(app);
		throw new Error(
			`browser surfaces stayed open: window=${status.window} split=${status.split} from_copy=${status.acknowledged === copyExecutable(app)}`,
		);
	}
}

function activateTerminal(target: ScriptTarget): void {
	pathTell(target, appCommandScript(target, "activate"), { must: true });
}

function waitLinkLinesPrinted(fixture: Fixture, timeoutMs: number): void {
	const marker = join(fixture.out, "link-lines-printed");
	if (!waitFor(() => existsSync(marker), timeoutMs, "link-marker")) {
		throw new Error("the fixture shell did not print terminal link lines");
	}
}

/** Quit and relaunch so the new launch reads the prefs just written. */
function relaunchCopyForLinks(
	state: RunState,
	session: GuardSession,
	kind: LinkKind,
): void {
	// Written before the launch, so the first window's shell prints this link too.
	writeFileSync(join(state.fixture.out, "link-kind"), `${kind}\n`);
	const stopped = stopCopy(state);
	if (stopped === "still-running" || stopped.startsWith("refused")) {
		throw new Error(`terminal link relaunch: ${stopped}`);
	}
	state.pid = launch(session, state.app, state.fixture, state.runDir);
	recordLaunchTree(state, []);
	recordStarted(session, state.pid);
	state.target = recordTarget(state.pid, state.app, TARGET_OPTIONS);
	showLinkKind(state, kind);
	const windows = copyWindowCount(state);
	if (windows !== 1)
		throw new Error(
			`WINDOW-COUNT: the relaunched copy has ${windows} terminal windows, not 1`,
		);
}

type LinkKind = "https" | "mailto";

/**
 * Points in terminal 1's view for the upstream `send mouse position` command.
 * The upstream dictionary gives no grid or view size, so the fixture prints
 * the scenario's link on the top four rows from column 0, and each point lies
 * inside those cells for any cell at least 2 points wide and 6 points tall
 * with at most 10 points of padding. Whether a click hit is read only from
 * `yen web status`, never assumed.
 */
const LINK_CLICK_POINTS = [
	[12, 12],
	[16, 24],
] as const;

/** Open a new window whose fixture shell prints only the given link. */
function showLinkKind(state: RunState, kind: LinkKind): void {
	const refused = refusal(state);
	if (refused || !state.target) {
		throw new Error(`terminal link window refused target: ${refused}`);
	}
	writeFileSync(join(state.fixture.out, "link-kind"), `${kind}\n`);
	const marker = join(state.fixture.out, "link-lines-printed");
	if (existsSync(marker)) unlinkSync(marker);
	const window = pathTell(
		scriptTarget(state.target),
		appCommandScript(scriptTarget(state.target), "new window"),
	);
	if (window.status !== 0) {
		throw new Error("terminal link phase could not open a window");
	}
	waitLinkLinesPrinted(state.fixture, 45000);
	const shown = readFileSync(marker, "utf8").trim();
	if (shown !== kind) {
		throw new Error(`the fixture shell printed ${shown} links, not ${kind}`);
	}
}

/** The grid of the window that printed the link last, as columns x lines. */
function linkGrid(fixture: Fixture): string {
	const size = readKeyValues(join(fixture.out, "link-term-size.txt"));
	const grid = `${size.columns}x${size.lines}`;
	return /^\d+x\d+$/.test(grid) ? grid : "unknown";
}

/** Focus terminal 1, then move, press and release with the command key. */
function sendTerminalLinkClick(
	target: ScriptTarget,
	point: readonly [number, number],
): void {
	pathTell(target, appTerminalFocusScript(target), { must: true });
	sleep(200);
	for (const script of appTerminalLinkClickScripts(
		target,
		point[0],
		point[1],
		true,
	)) {
		pathTell(target, script, { must: true });
		sleep(80);
	}
}

/** Close every browser surface and bring the guarded copy to the front. */
function prepareLinkClick(state: RunState): ScriptTarget {
	closeBrowserSurfaces(state.app);
	sleep(400);
	const refused = refusal(state);
	if (refused || !state.target)
		throw new Error(`the target guard refused the link click: ${refused}`);
	const target = scriptTarget(state.target);
	activateTerminal(target);
	sleep(300);
	return target;
}

/** One cmd-click on a point, then what `yen web status` reports. */
function clickLink(
	state: RunState,
	pointIndex: number,
): { window: string; split: string } {
	const target = prepareLinkClick(state);
	const point = LINK_CLICK_POINTS[pointIndex];
	if (!point) throw new Error(`no link click point ${pointIndex}`);
	sendTerminalLinkClick(target, point);
	sleep(1000);
	const status = webStatusTokens(state.app);
	if (status.exit !== 0)
		throw new Error("yen web status failed during terminal link cmd-click");
	return { window: status.window, split: status.split };
}

/** Write a link pref, or delete its key for null. */
function writeLinkPref(key: string, value: boolean | null): void {
	if (value === null) {
		run("defaults", ["delete", VERIFY_DOMAIN, key]);
		if (linkPrefState(key) !== "absent")
			throw new Error(`terminal link pref ${key} could not be deleted`);
		return;
	}
	mustRun("defaults", [
		"write",
		VERIFY_DOMAIN,
		key,
		"-bool",
		value ? "true" : "false",
	]);
	if (linkPrefState(key) !== (value ? "1" : "0"))
		throw new Error(`terminal link pref ${key} did not stick`);
}

/** The key as `defaults` reads it: absent, 1, 0 or other. */
function linkPrefState(key: string): string {
	const result = run("defaults", ["read", VERIFY_DOMAIN, key]);
	if (result.status !== 0) return "absent";
	const text = result.stdout.trim();
	return text === "1" || text === "0" ? text : "other";
}

function setLinkPrefsLive(
	capture: boolean | null,
	split: boolean | null,
): void {
	writeLinkPref(TERMINAL_LINK_CAPTURE_KEY, capture);
	writeLinkPref(TERMINAL_LINK_SPLIT_KEY, split);
	// The app reads both keys at each click; let the write reach its process.
	sleep(1500);
}

type HandoffScheme = "https" | "mailto";

/** How long a hand-off gets to exit after SIGTERM; a mail handler took 11 s. */
const HANDOFF_EXIT_MS = 30000;

/** The fixture targets each hand-off click opens outside YEN. */
const HANDOFF_URLS: Record<HandoffScheme, string> = {
	https: "https://link-fixture.invalid/",
	mailto: "mailto:fixture@link-fixture.invalid",
};

interface HandoffRun {
	/** Every pid that ran before the first click. */
	before: Set<number>;
	/** The `.app` bundles that had a process before the first click. */
	runningApps: Set<string>;
	/** The default handler of each scheme, in memory only, never recorded. */
	handler: Record<HandoffScheme, string | null>;
	/** Each owned hand-off: the click it followed and its identity when found. */
	found: Map<number, { after: string } & RecordedProc>;
	/** New holders of fixture files without proof of this run: never signaled. */
	foreign: Map<number, RecordedProc>;
	/** The hand-off clicks that ran: off, mailto. */
	clicked: Set<string>;
}

/** The app LaunchServices names as the default handler of the URL. */
function defaultHandler(url: string): string | null {
	const script = `ObjC.import("AppKit");
var u = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString(${JSON.stringify(url)}));
u.isNil() ? "" : u.path.js;`;
	const result = run("osascript", ["-l", "JavaScript", "-e", script]);
	const path = result.status === 0 ? result.stdout.trim() : "";
	return path.length > 0 ? path : null;
}

/** The pids and apps that run before the clicks, and each scheme's handler. */
function handoffSnapshot(): HandoffRun {
	const table = processTable();
	const before = new Set(table.map((p) => p.pid));
	return {
		before,
		runningApps: appsOf(before, table),
		handler: {
			https: defaultHandler(HANDOFF_URLS.https),
			mailto: defaultHandler(HANDOFF_URLS.mailto),
		},
		found: new Map(),
		foreign: new Map(),
		clicked: new Set(),
	};
}

/** Whether the pid runs and holds a file or folder under the fixture home. */
function holdsFixtureFile(pid: number, fixture: Fixture): boolean {
	if (!alive(pid)) return false;
	const roots = [fixture.home, realpathSync(fixture.home)].map((r) => `${r}/`);
	return run("lsof", ["-p", String(pid), "-Fn"])
		.stdout.split("\n")
		.some(
			(line) =>
				line.startsWith("n") && roots.some((r) => line.slice(1).startsWith(r)),
		);
}

/**
 * One pass over the new processes that hold fixture files. One is owned, and
 * later ended, only when its own environment holds this run's fixture home;
 * every other one is recorded as an unowned holder and never signaled.
 */
function sweepOnce(state: RunState, after: string): number {
	const handoff = state.handoff;
	if (!handoff) return 0;
	const table = processTable();
	const homes = [state.fixture.home, realpathSync(state.fixture.home)];
	// A detached helper of the copy itself (zmx with sessions on) is not a hand-off.
	const copyPaths = [state.app, realpathSync(state.app)].map((a) => `${a}/`);
	const holders = classifyHolders({
		table,
		before: handoff.before,
		copyPid: state.pid,
		copyPaths,
		holds: (pid) => holdsFixtureFile(pid, state.fixture),
		owned: (pid) => ownedByEnvironment(readEnvironment(pid), homes),
	});
	let added = 0;
	for (const pid of holders.owned) {
		const entry = handoff.found.has(pid) ? null : recordProc(pid);
		if (!entry) continue;
		handoff.found.set(pid, { after, ...entry });
		added++;
	}
	for (const pid of holders.unowned) {
		const entry = handoff.foreign.has(pid) ? null : recordProc(pid);
		if (entry) handoff.foreign.set(pid, entry);
	}
	cleanupRegistry?.register("end-handoffs", {
		owned: [...handoff.found.values()].map(({ pid, start, comm }) => ({
			pid,
			start,
			comm,
		})),
	});
	return added;
}

/** Look for the processes a hand-off click started, for up to 3 seconds. */
function sweepHandoffs(state: RunState, after: string): void {
	waitFor(() => sweepOnce(state, after) > 0, 3000, "handoff-sweep");
}

/**
 * End every hand-off process by its pid and write the sanitized facts to
 * `handoff.txt`: counts, the click each followed, whether its app is the
 * scheme's default handler, and whether that handler ran before the clicks.
 * Returns why the run fails, or null.
 */
function endRunHandoffs(state: RunState): string | null {
	const handoff = state.handoff;
	if (!handoff) return null;
	sweepOnce(state, "late");
	const pids = [...handoff.found.keys()];
	const same = (pid: number) =>
		sameProcess(handoff.found.get(pid) ?? null, procIdentity(pid));
	const result = endHandoffs(
		pids,
		processTable(),
		{
			alive,
			same,
			term: (pid) => process.kill(pid, "SIGTERM"),
			sleep,
			now: () => Date.now(),
		},
		HANDOFF_EXIT_MS,
	);
	const unownedRunning = [...handoff.foreign.values()]
		.filter((e) => sameProcess(e, procIdentity(e.pid)))
		.map((e) => e.pid);
	const runningBefore = (scheme: HandoffScheme) => {
		const app = handoff.handler[scheme];
		return app === null ? "unknown" : handoff.runningApps.has(app) ? "1" : "0";
	};
	const lines = [
		`https_handler_running_before=${runningBefore("https")} mailto_handler_running_before=${runningBefore("mailto")} off_clicked=${handoff.clicked.has("off") ? 1 : 0} mailto_clicked=${handoff.clicked.has("mailto") ? 1 : 0}`,
		`handoff_count=${pids.length} handoff_ended=${result.ended.length} handoff_stuck=${result.stuck.length} handoff_foreign_holders=${handoff.foreign.size} handoff_foreign_running=${unownedRunning.length}`,
	];
	pids.forEach((pid, i) => {
		const entry = handoff.found.get(pid);
		const scheme: HandoffScheme =
			entry?.after === "mailto" ? "mailto" : "https";
		const app = outermostApp(entry?.comm ?? "");
		// A process found only by the last sweep may follow either click.
		const schemes: HandoffScheme[] =
			entry?.after === "late" ? ["https", "mailto"] : [scheme];
		const isDefault =
			app !== null && schemes.some((s) => app === handoff.handler[s]);
		lines.push(
			`handoff_${i + 1}_after=${entry?.after ?? "unknown"} handoff_${i + 1}_default_handler=${isDefault ? 1 : 0}`,
		);
	});
	writeFileSync(
		join(state.fixture.out, "handoff.txt"),
		`${lines.join("\n")}\n`,
	);
	console.log(
		`RAN|runtime-handoff|count=${pids.length} ended=${result.ended.length} stuck=${result.stuck.length} foreign_holders=${handoff.foreign.size} foreign_running=${unownedRunning.length}`,
	);
	const problems: string[] = [];
	if (result.stuck.length > 0)
		problems.push(
			`hand-off pids ${result.stuck.join(", ")} still ran ${HANDOFF_EXIT_MS / 1000} s after SIGTERM`,
		);
	if (unownedRunning.length > 0) {
		// Never signaled; the fixture home stays for the operator to look at.
		state.keepFixtureHome = true;
		problems.push(
			`pids ${unownedRunning.join(", ")} hold fixture files without this run's fixture home in their environment and still run; the fixture home is kept`,
		);
	}
	return problems.length > 0 ? problems.join("; ") : null;
}

/**
 * Cmd-click the fixture link and record `yen web status`. Every click that
 * expects nothing to open has a positive control on the same point in the
 * same launch (`lib/terminal-link-facts.ts`):
 * 1. capture on, split off: try each point, keep the first that opens the window;
 * 2. both keys deleted: the capture-off click on that point;
 * 3. capture on again: the control click on that point;
 * 4. capture and split on: the split click on that point;
 * 5. split off, a new window with the https link: the mailto control click;
 * 6. a new window with the mailto link: the mailto click on that point.
 * The off and mailto clicks hand off outside YEN; the harness records and
 * later ends what they start (`endRunHandoffs`).
 * The https and mailto targets are under the reserved .invalid name.
 */
function runTerminalLinkHarness(state: RunState, session: GuardSession): void {
	const refused = refusal(state);
	if (refused || !state.target)
		throw new Error(`the target guard refused the link harness: ${refused}`);
	const out = state.fixture.out;
	for (const name of [
		"link-tests-done",
		"link-lines-printed",
		"link-kind",
		"link-harness.txt",
	]) {
		const path = join(out, name);
		if (existsSync(path)) unlinkSync(path);
	}
	const lines: string[] = [];
	const save = () =>
		writeFileSync(join(out, "link-harness.txt"), `${lines.join("\n")}\n`);
	const started = Date.now();
	writeLinkPref(TERMINAL_LINK_CAPTURE_KEY, true);
	writeLinkPref(TERMINAL_LINK_SPLIT_KEY, false);
	state.handoff = handoffSnapshot();
	relaunchCopyForLinks(state, session, "https");
	const gridA = linkGrid(state.fixture);
	let point = -1;
	let status = { window: "missing", split: "missing" };
	for (let i = 0; i < LINK_CLICK_POINTS.length; i++) {
		status = clickLink(state, i);
		if (status.window === "open" || status.split === "open") {
			point = i;
			break;
		}
	}
	lines.push(
		`capture_point=${point < 0 ? "none" : point} capture_grid=${gridA} capture_window=${status.window} capture_split=${status.split}`,
	);
	if (point < 0) {
		// Without a point that hit, a click that expects nothing proves nothing.
		lines.push(`link_phase_ms=${Date.now() - started}`);
		save();
		return;
	}
	closeBrowserSurfaces(state.app);
	setLinkPrefsLive(null, null);
	lines.push(
		`defaults_capture=${linkPrefState(TERMINAL_LINK_CAPTURE_KEY)} defaults_split=${linkPrefState(TERMINAL_LINK_SPLIT_KEY)}`,
	);
	status = clickLink(state, point);
	lines.push(
		`off_point=${point} off_grid=${linkGrid(state.fixture)} off_window=${status.window} off_split=${status.split}`,
	);
	// With capture off the https link goes to the default browser.
	state.handoff.clicked.add("off");
	sweepHandoffs(state, "off");
	closeBrowserSurfaces(state.app);
	setLinkPrefsLive(true, null);
	status = clickLink(state, point);
	lines.push(
		`off_control_point=${point} off_control_window=${status.window} off_control_split=${status.split}`,
	);
	closeBrowserSurfaces(state.app);
	setLinkPrefsLive(true, true);
	status = clickLink(state, point);
	lines.push(
		`split_point=${point} split_grid=${linkGrid(state.fixture)} split_window=${status.window} split_split=${status.split}`,
	);
	closeBrowserSurfaces(state.app);
	setLinkPrefsLive(true, false);
	// The mailto control: an https click on that point in a new window of the
	// same kind, so its grid matches the mailto window that follows.
	showLinkKind(state, "https");
	status = clickLink(state, point);
	lines.push(
		`mailto_control_point=${point} mailto_control_grid=${linkGrid(state.fixture)} mailto_control_window=${status.window} mailto_control_split=${status.split}`,
	);
	closeBrowserSurfaces(state.app);
	showLinkKind(state, "mailto");
	status = clickLink(state, point);
	state.handoff.clicked.add("mailto");
	sweepHandoffs(state, "mailto");
	lines.push(
		`mailto_point=${point} mailto_grid=${linkGrid(state.fixture)} mailto_window=${status.window} mailto_split=${status.split}`,
	);
	closeBrowserSurfaces(state.app);
	lines.push(`link_phase_ms=${Date.now() - started}`);
	save();
	writeFileSync(join(out, "link-tests-done"), "1\n");
}

/**
 * The run plan of a capture: one backend, the verify copy, on the fixture
 * home with every shared-Mac redirect and the config keys the isolation
 * record requires.
 */
function capturePlan(app: string, fixture: Fixture): RunPlan {
	return singleBackendPlan(
		REPO_ROOT,
		isCandidate() ? "candidate" : "reference",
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
	// open without -g brings the copy to the front: the probe's
	// `yen web open --split` needs a key or main window, and macOS ignores an
	// activation request from a background process. open passes its own
	// environment to the app, so start it from an empty
	// one: the harness runs inside an agent shell whose variables (credentials,
	// another YEN's TERMINFO and ZMX_DIR) must never reach the fixture shell.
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

function frontApp(): string {
	const front = run("lsappinfo", ["front"]).stdout.trim();
	const info = run("lsappinfo", ["info", "-only", "bundleid", front]).stdout;
	return (
		/"CFBundleIdentifier"="([^"]*)"/.exec(info)?.[1] ??
		/bundleid="?([^"\s]*)/i.exec(info)?.[1] ??
		"unknown"
	);
}

/** Whether the copy becomes frontmost within 5 seconds; it only reads. */
function copyInFront(): boolean {
	return waitFor(() => frontApp() === VERIFY_DOMAIN, 5000, "front-check");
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

function scriptTarget(target: TargetIdentity): ScriptTarget {
	return { pid: target.pid, bundle: target.bundle };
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
 * Quit the recorded pid by JXA, then SIGTERM it; each step passes the target
 * guard first. The launch's process tree is recorded before the quit, so
 * `descendants_left` and the session stop cover every launch of the run.
 */
function stopCopy(state: RunState): string {
	const pid = state.pid;
	const first = refusal(state);
	if (first || !state.target) return `refused: ${first}`;
	recordLaunchTree(state, descendants(pid));
	// A guest run sends no Apple event from the harness: SIGTERM only.
	if (!guestMode()) {
		const quit = quitByJxa(state, state.target);
		if (quit) return quit;
	}
	const second = refusal(state);
	if (second) return `refused: ${second}`;
	process.kill(pid, "SIGTERM");
	if (waitFor(() => !alive(pid), 10000, "terminate")) {
		afterCopyEnded(state);
		return "sigterm";
	}
	return "still-running";
}

/** Quit the recorded pid by JXA; the result when it ended or was refused, null to go on to SIGTERM. */
function quitByJxa(state: RunState, target: TargetIdentity): string | null {
	try {
		pathTell(target, jxaQuitScript(scriptTarget(target)), {
			javascript: true,
		});
	} catch (error) {
		return `refused: ${(error as Error).message}`;
	}
	if (!waitFor(() => !alive(state.pid), 20000, "quit")) return null;
	afterCopyEnded(state);
	return "jxa-quit-by-pid";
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

function webStatusFacts(text: string, clean: Sanitizer): Json {
	const web = parseKeyValueTokens(text);
	return {
		window: web.window !== undefined ? clean(web.window) : null,
		split: web.split !== undefined ? clean(web.split) : null,
		focused: web.focused !== undefined ? clean(web.focused) : null,
		acknowledged_executable:
			web.acknowledged_executable !== undefined
				? clean(web.acknowledged_executable)
				: null,
	};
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

function shellNum(shell: Record<string, string>, key: string): number | null {
	return shell[key] !== undefined ? Number(shell[key]) : null;
}

function shellWebStatefulProbeFacts(
	fixture: Fixture,
	shell: Record<string, string>,
): Json {
	const backSplitClosed = fixtureProbeText(
		fixture,
		"web-back-split-closed.txt",
	);
	const backSplitOpen = fixtureProbeText(fixture, "web-back-split-open.txt");
	const forwardSplitOpen = fixtureProbeText(
		fixture,
		"web-forward-split-open.txt",
	);
	const closeSplit = fixtureProbeText(fixture, "web-close-split.txt");
	const backAutomatic = fixtureProbeText(fixture, "web-back-automatic.txt");
	const closeAutomatic = fixtureProbeText(fixture, "web-close-automatic.txt");
	const backWindowClosed = fixtureProbeText(
		fixture,
		"web-back-window-closed.txt",
	);
	return {
		yen_web_back_split_closed_exit: shellNum(
			shell,
			"yen_web_back_split_closed_exit",
		),
		yen_web_back_split_closed_rejects: backSplitClosed.includes(
			"No browser split is open for back",
		),
		yen_web_back_split_open_exit: shellNum(
			shell,
			"yen_web_back_split_open_exit",
		),
		yen_web_back_split_open_no_history: backSplitOpen.includes(
			"Browser cannot go back",
		),
		yen_web_forward_split_open_exit: shellNum(
			shell,
			"yen_web_forward_split_open_exit",
		),
		yen_web_forward_split_open_no_history: forwardSplitOpen.includes(
			"Browser cannot go forward",
		),
		yen_web_close_split_exit: shellNum(shell, "yen_web_close_split_exit"),
		yen_web_close_split_ok: closeSplit.includes("Browser split closed."),
		yen_web_back_automatic_exit: shellNum(shell, "yen_web_back_automatic_exit"),
		yen_web_back_automatic_no_history: backAutomatic.includes(
			"Browser cannot go back",
		),
		yen_web_close_automatic_exit: shellNum(
			shell,
			"yen_web_close_automatic_exit",
		),
		yen_web_close_automatic_window_ok: closeAutomatic.includes(
			"Browser window closed.",
		),
		yen_web_back_window_closed_exit: shellNum(
			shell,
			"yen_web_back_window_closed_exit",
		),
		yen_web_back_window_closed_rejects: backWindowClosed.includes(
			"No browser window is open for back",
		),
	};
}

function shellWebProbeFacts(
	fixture: Fixture,
	shell: Record<string, string>,
	clean: Sanitizer,
): Json {
	const webPath = join(fixture.out, "web-status.txt");
	const afterSplitPath = join(fixture.out, "web-status-after-split.txt");
	const reloadPath = join(fixture.out, "reload-other.txt");
	const reloadSplitClosedPath = join(
		fixture.out,
		"web-reload-split-closed.txt",
	);
	const webText = existsSync(webPath) ? readFileSync(webPath, "utf8") : "";
	const afterSplitText = existsSync(afterSplitPath)
		? readFileSync(afterSplitPath, "utf8")
		: "";
	const reloadText = existsSync(reloadPath)
		? readFileSync(reloadPath, "utf8")
		: "";
	const reloadSplitClosedText = existsSync(reloadSplitClosedPath)
		? readFileSync(reloadSplitClosedPath, "utf8")
		: "";
	return {
		yen_web_status_exit:
			shell.yen_web_status_exit !== undefined
				? Number(shell.yen_web_status_exit)
				: null,
		yen_web_status: webStatusFacts(webText, clean),
		yen_reload_other_exit:
			shell.yen_reload_other_exit !== undefined
				? Number(shell.yen_reload_other_exit)
				: null,
		yen_reload_other_not_running: reloadText.includes(
			"YEN Terminal is not running",
		),
		yen_web_open_exit:
			shell.yen_web_open_exit !== undefined
				? Number(shell.yen_web_open_exit)
				: null,
		yen_web_open_split_exit:
			shell.yen_web_open_split_exit !== undefined
				? Number(shell.yen_web_open_split_exit)
				: null,
		yen_web_status_after_split_exit:
			shell.yen_web_status_after_split_exit !== undefined
				? Number(shell.yen_web_status_after_split_exit)
				: null,
		yen_web_status_after_split: webStatusFacts(afterSplitText, clean),
		yen_web_reload_split_closed_exit:
			shell.yen_web_reload_split_closed_exit !== undefined
				? Number(shell.yen_web_reload_split_closed_exit)
				: null,
		yen_web_reload_split_closed_rejects: reloadSplitClosedText.includes(
			"No browser split is open",
		),
		yen_web_reload_split_open_exit:
			shell.yen_web_reload_split_open_exit !== undefined
				? Number(shell.yen_web_reload_split_open_exit)
				: null,
		yen_pane_cwd_exit:
			shell.yen_pane_cwd_exit !== undefined
				? Number(shell.yen_pane_cwd_exit)
				: null,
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
		yen_welcome_nested:
			shell.yen_welcome_nested !== undefined &&
			shell.yen_welcome_nested.length > 0
				? shell.yen_welcome_nested
				: null,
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

function shellTerminalLinkFacts(fixture: Fixture): Json {
	return {
		...terminalLinkFacts(fixtureProbeText(fixture, "link-harness.txt")),
		...handoffFacts(fixtureProbeText(fixture, "handoff.txt")),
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
	if (guestMode())
		return {
			...zshBase,
			...withoutWebFacts(shellWebProbeFacts(fixture, shell, clean)),
			...hookOscProbe,
			...extraProbe,
			...shellReloadOwnFacts(fixture, shell),
		};
	const webProbe = shellWebProbeFacts(fixture, shell, clean);
	const webStatefulProbe = shellWebStatefulProbeFacts(fixture, shell);
	const terminalLinkProbe = shellTerminalLinkFacts(fixture);
	return {
		...zshBase,
		...webProbe,
		...webStatefulProbe,
		...hookOscProbe,
		...extraProbe,
		...terminalLinkProbe,
	};
}

/** `yen reload` from the probe pane, run only in a guest clone (lib/fixture-shell.ts). */
function shellReloadOwnFacts(
	fixture: Fixture,
	shell: Record<string, string>,
): Json {
	const text = fixtureProbeText(fixture, "reload-own.txt");
	return {
		yen_reload_own_exit:
			shell.yen_reload_own_exit !== undefined
				? Number(shell.yen_reload_own_exit)
				: null,
		yen_reload_own_reloaded: text.includes("Configuration reloaded"),
		yen_reload_own_not_found: text.includes("Could not find YEN process"),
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
	dmgSha256: string;
	frontBefore: string;
	frontAfter: string;
	windowCreated: boolean;
	probeDone: boolean;
	tree: { pid: number; ppid: number; comm: string }[];
	executableInCopy: boolean;
	stoppedBy: string;
	prefsRestored: boolean;
	persistentSessions: boolean;
	entryShell: FixtureEntryShell;
	source: CaptureSource | null;
	/** The processes the link clicks hand off to; null before the link phase. */
	handoff: HandoffRun | null;
	/** Every launch's descendants, each with its identity when recorded. */
	allTrees: RecordedProc[];
	/** Set when an unowned holder still runs: the fixture home stays. */
	keepFixtureHome: boolean;
	/** Descendants each launch left running after its copy ended, summed. */
	descendantsLeftCount: number;
	/** Whether the copy was frontmost after its launch, before the probe window. */
	launchedToFront: boolean;
	/** Milliseconds the copy was frontmost while the run sampled the front. */
	frontMs: number;
	/** Terminal windows the dictionary counted after the probe window opened. */
	windowCount: number;
	/** A declared diagnostic launch, or null for a capture. */
	diagnostic: Diagnostic | null;
	/** What a diagnostic saw, printed after the run guard. */
	diagLines: string[];
}

const HOST_METHOD =
	"open -n -a <verify-copy> --env ... (to the front, checked before the probe); window by AppleScript new window to the copy's path, counted as one; web commands judged after the dictionary's activate and focus terminal 1, each targeted at the copy's executable and sent only after a status named the copy";
const GUEST_METHOD =
	"open -n -a <verify-copy> --env ... in a disposable guest clone with no other YEN; the probe shell in the app's first window, counted as one by the copy's own dictionary sent from that pane; no front app read; no focus, web, split or link step and no Apple event from the harness; the copy ended by SIGTERM to its recorded pid";

/**
 * The launch block. A guest run reads no front app: lsappinfo answers nothing
 * over SSH, and the harness sends no Apple event to ask.
 */
function launchFacts(state: RunState, clean: Sanitizer): Json {
	const facts = {
		copy_executable: clean(copyExecutable(state.app)),
		executable_in_copy: state.executableInCopy,
		copy_front_ms: state.frontMs,
		copy_launched_to_front: state.launchedToFront,
		front_app_after: publicFrontApp(state.frontAfter),
		front_app_before: publicFrontApp(state.frontBefore),
		launched: state.pid > 0,
		method: HOST_METHOD,
		probe_completed: state.probeDone,
		window_count: state.windowCount,
		window_created: state.windowCreated,
	};
	if (!guestMode()) return facts;
	return {
		...facts,
		copy_front_ms: null,
		copy_launched_to_front: null,
		front_app_after: null,
		front_app_before: null,
		method: GUEST_METHOD,
	};
}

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
		capture: {
			evidence: "executed",
			isolation_proof:
				"pending: Phase 2 has not run, so this capture is provisional",
			kind: "runtime",
			provisional: true,
			script: "scripts/rebuild/04-capture-runtime.ts",
		},
		cleanup: {
			descendants_left: state.descendantsLeftCount + descendantsLeft(state),
			preferences_restored: state.prefsRestored,
			stopped_by: state.stoppedBy,
			yenverify_left: verifyPids().length,
		},
		copy: {
			bundle_identifier: VERIFY_DOMAIN,
			built_by: guestMode()
				? "scripts/manual/18-make-verify-copy.sh on the host, pushed to the guest clone"
				: "scripts/manual/18-make-verify-copy.sh",
			executable: "yenverify",
			source_dmg_sha256: state.dmgSha256 || null,
			...(state.source ? { source: state.source } : {}),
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

/**
 * The CLI split resolves its window from the key window, then the main
 * window, and a fresh launch has neither on a terminal until the terminal
 * is focused; so the probe starts only after the dictionary's activate and
 * focus terminal 1.
 */
function focusProbeTerminal(state: RunState): void {
	if (!state.target) throw new Error("no recorded target to focus");
	const target = scriptTarget(state.target);
	activateTerminal(target);
	pathTell(target, appTerminalFocusScript(target), { must: true });
	sleep(500);
}

/** Refuse a copy whose own CLI would post web commands with no target while another YEN runs. */
function refuseUntargetedCopy(app: string): void {
	const cli = readFileSync(
		join(app, "Contents/Resources/commands/core/web"),
		"utf8",
	);
	const target = staticWebTarget(
		cli,
		realpathSync(join(app, "Contents/Resources")),
		readCliLib(join(app, "Contents/Resources")),
	);
	const others = run("ps", ["-A", "-o", "comm="])
		.stdout.split("\n")
		.filter((line) => isYenExecutable(line.trim())).length;
	const refusal = untargetedRefusal(target, copyExecutable(app), others);
	if (refusal) throw new Error(refusal);
	console.log(
		`RAN|runtime-web-target|copy_cli_names_copy=${target === copyExecutable(app)} other_yen_processes=${others}`,
	);
}

/** The copy's terminal windows through its own dictionary; -1 when unread. */
function copyWindowCount(state: RunState): number {
	if (!state.target) return -1;
	const result = pathTell(
		scriptTarget(state.target),
		appWindowCountScript(scriptTarget(state.target)),
		guestMode() ? { relay: state.fixture.out } : {},
	);
	const n = Number(result.stdout.trim());
	return result.status === 0 && Number.isInteger(n) ? n : -1;
}

/** Let the one probe shell start: `probe` or a declared diagnostic. */
function giveProbeGo(state: RunState, token: string): void {
	writeFileSync(join(state.fixture.out, "probe-go"), `${token}\n`);
}

/**
 * A declared diagnostic (`--diagnose P1|P2|P3`, s7 run rule): no capture
 * record, no rows, no hand-off click. P1 and P3 run their `yen web` steps
 * from the one window's shell; P2 relaunches as the link phase does and
 * makes only the capture-on click on each point.
 */
function runDiagnostic(
	state: RunState,
	session: GuardSession,
	which: Diagnostic,
): void {
	const out = state.fixture.out;
	const lines = state.diagLines;
	if (which === "D1") {
		diagnoseKeyWindow(state);
		return;
	}
	if (which === "D3") {
		diagnoseOrders(state);
		return;
	}
	lines.push(windowLine(state, "before_split"));
	giveProbeGo(state, `diag-${which.toLowerCase()}`);
	if (!waitFor(() => existsSync(join(out, "done")), 45000, "diag-step"))
		throw new Error(`diagnostic ${which}: the shell did not finish its step`);
	lines.push(`front_after_step=${publicFrontApp(frontApp())}`);
	if (which === "P2") {
		diagnoseClicks(state, session);
		return;
	}
	pushDiagFiles(state, [
		"diag.txt",
		"diag-open.txt",
		"diag-status-open.txt",
		"diag-close.txt",
		"diag-open-split.txt",
		"diag-status.txt",
	]);
}

/** The copy's windows from the window server, beside the dictionary's count. */
function windowLine(state: RunState, label: string): string {
	return `${label}: dictionary_count=${copyWindowCount(state)} front=${publicFrontApp(frontApp())} ${windowListSummary(listWindows(state.pid))}`;
}

/** The shell's step output files, one DIAG line each. */
function pushDiagFiles(state: RunState, names: string[]): void {
	for (const name of names) {
		const path = join(state.fixture.out, name);
		if (!existsSync(path)) continue;
		const text = readFileSync(path, "utf8")
			.trim()
			.replaceAll(realpathSync(state.app), "<verify-copy>")
			.replaceAll(state.app, "<verify-copy>");
		state.diagLines.push(`${name}: ${text.replaceAll("\n", " | ")}`);
	}
}

/**
 * D1: the window list before the CLI split, the split and status, then the
 * link phase's own dictionary steps (activate, focus terminal 1), the list
 * again, and the split and status again.
 */
function diagnoseKeyWindow(state: RunState): void {
	const out = state.fixture.out;
	if (!state.target) throw new Error("diagnostic D1: no recorded target");
	const target = scriptTarget(state.target);
	state.diagLines.push(windowLine(state, "before_split_1"));
	giveProbeGo(state, "diag-d1");
	if (!waitFor(() => existsSync(join(out, "step1-done")), 30000, "diag-step"))
		throw new Error("diagnostic D1: the shell did not finish its first step");
	pushDiagFiles(state, ["diag-open-split-1.txt", "diag-status-1.txt"]);
	activateTerminal(target);
	pathTell(target, appTerminalFocusScript(target), { must: true });
	sleep(500);
	state.diagLines.push(windowLine(state, "before_split_2"));
	writeFileSync(join(out, "probe-go2"), "go\n");
	if (!waitFor(() => existsSync(join(out, "done")), 30000, "diag-step"))
		throw new Error("diagnostic D1: the shell did not finish its second step");
	pushDiagFiles(state, [
		"diag.txt",
		"diag-open-split-2.txt",
		"diag-status-2.txt",
	]);
	flushDiagLines(state);
	closeBrowserSurfaces(state.app);
}

/** Wait for one D3 shell step's marker file. */
function waitD3Step(out: string, marker: string, ms: number): void {
	if (!waitFor(() => existsSync(join(out, marker)), ms, `d3-${marker}`))
		throw new Error(`diagnostic D3: the shell did not write ${marker}`);
}

const D3_SEQUENCE_FILES = [
	"d3/exits.txt",
	"d3/web-reload-split-closed.txt",
	"d3/web-back-split-closed.txt",
	"d3/web-open-split.txt",
	"d3/web-status-after-split.txt",
	"d3/web-reload-split-open.txt",
	"d3/web-back-split-open.txt",
	"d3/web-forward-split-open.txt",
	"d3/web-close-split.txt",
	"d3/web-back-automatic.txt",
	"d3/web-open.txt",
	"d3/web-status.txt",
	"d3/web-close-automatic.txt",
	"d3/web-back-window-closed.txt",
];

/**
 * D3: part 1 is the old order after one focus (open, status, close
 * --automatic, the window list, open --split and status), then the
 * dictionary focus again, the list, and open --split and status. Part 2
 * closes everything, focuses, and runs the probe's own web sequence, then
 * prints each answer and every difference from the documented contract.
 */
function diagnoseOrders(state: RunState): void {
	const out = state.fixture.out;
	const lines = state.diagLines;
	focusProbeTerminal(state);
	lines.push(windowLine(state, "after_focus"));
	giveProbeGo(state, "diag-d3");
	waitD3Step(out, "step1-done", 45000);
	pushDiagFiles(state, [
		"diag-d3-open.txt",
		"diag-d3-status-open.txt",
		"diag-d3-close.txt",
	]);
	lines.push(windowLine(state, "after_window_closed"));
	writeFileSync(join(out, "probe-go2"), "go\n");
	waitD3Step(out, "step2-done", 45000);
	pushDiagFiles(state, ["diag-d3-open-split-1.txt", "diag-d3-status-1.txt"]);
	focusProbeTerminal(state);
	lines.push(windowLine(state, "after_second_focus"));
	writeFileSync(join(out, "probe-go3"), "go\n");
	waitD3Step(out, "step3-done", 45000);
	pushDiagFiles(state, [
		"diag.txt",
		"diag-d3-open-split-2.txt",
		"diag-d3-status-2.txt",
	]);
	flushDiagLines(state);
	closeBrowserSurfaces(state.app);
	focusProbeTerminal(state);
	lines.push(windowLine(state, "before_new_order"));
	writeFileSync(join(out, "probe-go4"), "go\n");
	waitD3Step(out, "done", 90000);
	pushDiagFiles(state, D3_SEQUENCE_FILES);
	const d3 = { ...state.fixture, out: join(out, "d3") };
	const exits = readKeyValues(join(d3.out, "exits.txt"));
	const clean = makeSanitizer([
		[realpathSync(state.app), "<verify-copy>"],
		[state.app, "<verify-copy>"],
	]);
	const facts = {
		...shellWebProbeFacts(d3, exits, clean),
		...shellWebStatefulProbeFacts(d3, exits),
	} as unknown as RuntimeCapture["shell"];
	const found = webContractFindings(facts, clean(copyExecutable(state.app)));
	const all = [
		...found.split,
		...found.open,
		...found.status,
		...found.stateful,
	];
	lines.push(`new_order_contract_differences=${all.length}`);
	for (const finding of all) lines.push(`contract_difference: ${finding}`);
	flushDiagLines(state);
	closeBrowserSurfaces(state.app);
}

/** P2: relaunch with capture on and split off, then click each point once. */
function diagnoseClicks(state: RunState, session: GuardSession): void {
	writeLinkPref(TERMINAL_LINK_CAPTURE_KEY, true);
	writeLinkPref(TERMINAL_LINK_SPLIT_KEY, false);
	relaunchCopyForLinks(state, session, "https");
	state.diagLines.push(
		`grid=${linkGrid(state.fixture)} window_count=${copyWindowCount(state)} front=${publicFrontApp(frontApp())}`,
	);
	LINK_CLICK_POINTS.forEach((point, i) => {
		const status = clickLink(state, i);
		state.diagLines.push(
			`point_${i}=${point[0]},${point[1]} window=${status.window} split=${status.split}`,
		);
	});
	flushDiagLines(state);
	closeBrowserSurfaces(state.app);
}

function operate(state: RunState, session: GuardSession): void {
	const lsof = run("lsof", ["-p", String(state.pid), "-Fn"]).stdout;
	state.executableInCopy = lsof.includes(
		`${state.app}/Contents/MacOS/yenverify`,
	);
	const refused = refusal(state);
	if (refused || !state.target)
		throw new Error(`the target guard refused the window step: ${refused}`);
	if (guestMode()) {
		operateInGuest(state);
		return;
	}
	state.launchedToFront = copyInFront();
	if (!state.launchedToFront)
		throw new Error(
			`FRONT-CHECK: the copy was not frontmost after its launch (front: ${publicFrontApp(frontApp())}); no probe ran`,
		);
	const window = pathTell(
		scriptTarget(state.target),
		appCommandScript(scriptTarget(state.target), "new window"),
	);
	state.windowCreated = window.status === 0;
	// The probe shell waits for the go, so two probes can never run together.
	const countStart = Date.now();
	state.windowCount = copyWindowCount(state);
	console.log(
		`RAN|runtime-wait|label=window-count limit_ms=none elapsed_ms=${Date.now() - countStart} met=${state.windowCount === 1}`,
	);
	if (state.windowCount !== 1)
		throw new Error(
			`WINDOW-COUNT: the copy has ${state.windowCount} terminal windows after new window, not 1; no probe ran`,
		);
	if (state.diagnostic) {
		runDiagnostic(state, session, state.diagnostic);
		state.frontAfter = frontApp();
		return;
	}
	focusProbeTerminal(state);
	giveProbeGo(state, "probe");
	const probe = waitForProbe(state.fixture, state.pid, 120000, state);
	state.probeDone = probe.done;
	const shellGates = requireShellWebGate(state.fixture);
	console.log(
		`RAN|runtime-web-gate|shell_named_copy=${shellGates} harness_named_copy=${harnessGateOk}`,
	);
	// Keep the probe-time descendant snapshot: the link harness relaunches the
	// copy and replaces state.pid, but row judges need the tree from the probe.
	state.tree = probe.tree;
	if (linkPhaseApplies(linkPhaseInputs(state))) {
		closeBrowserSurfaces(state.app);
		runTerminalLinkHarness(state, session);
	}
	state.frontAfter = frontApp();
}

/**
 * The guest run: the probe shell is in the app's first window, so no Apple
 * event creates one; the window count goes through the pane's relay; the
 * probe runs without focus, web, split or link steps.
 */
function operateInGuest(state: RunState): void {
	const countStart = Date.now();
	state.windowCount = copyWindowCount(state);
	state.windowCreated = state.windowCount === 1;
	console.log(
		`RAN|runtime-wait|label=window-count limit_ms=60000 elapsed_ms=${Date.now() - countStart} met=${state.windowCount === 1}`,
	);
	if (state.windowCount !== 1)
		throw new Error(
			`WINDOW-COUNT: the copy has ${state.windowCount} terminal windows after its launch, not 1; no probe ran`,
		);
	giveProbeGo(state, "probe");
	const probe = waitForProbe(state.fixture, state.pid, 120000, state);
	state.probeDone = probe.done;
	state.tree = probe.tree;
}

/** The facts that decide whether this capture runs the link phase. */
function linkPhaseInputs(state: {
	entryShell: FixtureEntryShell;
	persistentSessions: boolean;
}): { entryShell: string; persistentSessions: boolean; candidate: boolean } {
	return {
		entryShell: state.entryShell,
		persistentSessions: state.persistentSessions,
		candidate: isCandidate(),
	};
}

/** Every reason this run cannot stand as evidence; empty means it passed. */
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

/**
 * The probe's web steps; a guest run sends none (lib/guest-capture.ts), so
 * its record holds no web fact and these problems do not apply to it.
 */
function fixtureWebProbeProblems(
	shell: Json,
	copyExecutable: string | undefined,
): [boolean, string][] {
	if (shell.yen_bin_dir_seen !== true) return [];
	// The documented contract only (_docs/15-browser.md → yen web), the same
	// one the rows judge; exit values, texts and history answers stay facts.
	const found = webContractFindings(
		shell as unknown as RuntimeCapture["shell"],
		copyExecutable,
	);
	return [
		[
			found.status.length === 0,
			`$YEN_BIN_DIR/yen web status after open: ${found.status.join("; ")}`,
		],
		[
			found.open.length === 0,
			"$YEN_BIN_DIR/yen web open did not succeed in the fixture shell",
		],
		...[...found.split, ...found.stateful].map((finding): [boolean, string] => [
			false,
			`yen web: ${finding}`,
		]),
	];
}

function fixtureCliProbeProblems(
	shell: Json,
	copyExecutable: string | undefined,
	linkPhase: boolean,
): [boolean, string][] {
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
	const welcomeNestedOk =
		shell.yen_bin_dir_seen !== true || shell.yen_welcome_nested === "1";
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
		[welcomeNestedOk, "nested zsh did not inherit YEN_WELCOME_SHOWN=1"],
		[
			paneCwdOk,
			"$YEN_BIN_DIR/yen pane cwd did not succeed in the fixture shell",
		],
		[
			yCdOk,
			"y did not cd to the stub browse quit directory in the fixture shell",
		],
		...fixtureHookOscProbeProblems(shell),
		...(guestMode() ? [] : fixtureWebProbeProblems(shell, copyExecutable)),
		...(linkPhase ? terminalLinkRunProblems(shell) : []),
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
				...fixtureCliProbeProblems(
					shell,
					launch.copy_executable as string | undefined,
					!guestMode() &&
						linkPhaseApplies(
							linkPhaseInputs({ persistentSessions, entryShell }),
						),
				),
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

/** The only write of the capture: refused unless the run guard's after passed. */
function writeCapture(
	guard: AfterReport,
	problems: string[],
	text: string,
	persistentSessions: boolean,
	entryShell: FixtureEntryShell,
): void {
	if (!guard.passed || problems.length > 0)
		throw new Error("refusing to write the capture: the run did not pass");
	if (isCandidate()) {
		const path = candidateCapturePath(persistentSessions, entryShell);
		writeFileSync(join(REPO_ROOT, path), text);
		return;
	}
	writeFileSync(join(REPO_ROOT, OUTPUT), text);
}

function control(seconds: number): void {
	const before = snapshotOperatorState();
	sleep(seconds * 1000);
	const changed = diffSnapshots(before, snapshotOperatorState());
	console.log(
		`RAN|runtime-control|entries=${before.size} changed=${changed.length}`,
	);
	if (changed.length > 0) process.exit(1);
}

/**
 * The app the verify copy is made of, staged in the zig-out layout that
 * 18-make-verify-copy.sh reads: the signed copy (`--tar`), a local app
 * (`--app`), or the verified release DMG.
 */
function resolveCandidateApp(work: string): {
	zigOutApp: string;
	dmgSha256: string;
	source: CaptureSource | null;
} {
	const tar = argValue("--tar");
	const givenApp = argValue("--app");
	if (tar && givenApp) throw new Error("--tar and --app exclude each other");
	if (tar) {
		const unpacked = unpackSignedTar(
			realpathSync(tar),
			madeDir(work, "unpack"),
			signedCandidate(REPO_ROOT),
			hostInputs(REPO_ROOT),
		);
		const zigOutApp = stageForVerifyCopy(unpacked.app, madeDir(work, "stage"));
		return { zigOutApp, dmgSha256: "", source: unpacked.source };
	}
	if (!givenApp) return { ...stageReleaseApp(work), source: null };
	const resolved = realpathSync(givenApp);
	if (resolved === "/Applications/YEN.app")
		throw new Error("--app must not be the installed app");
	if (!existsSync(join(resolved, "Contents/MacOS/yen")))
		throw new Error("--app has no yen executable");
	const zigOutApp = stageForVerifyCopy(resolved, madeDir(work, "stage"));
	return { zigOutApp, dmgSha256: "", source: appSource(resolved) };
}

function commitCaptureRun(
	state: RunState,
	fixture: Fixture,
	changed: string[],
	guard: AfterReport,
	after: Snapshot,
): void {
	const record = captureRecord(state, changed, after);
	if (guestMode()) {
		commitGuestCapture(state, record, changed, guard);
		return;
	}
	const removed = registry().run("remove-fixture-home", () =>
		removeFixtureHome({
			home: fixture.home,
			out: fixture.out,
			runDir: state.runDir,
			keep: state.keepFixtureHome,
		}),
	);
	if (removed) throw new Error(`FAIL|runtime-capture|${removed}`);
	const text = canonicalJson(withFactsDigest(record));
	const output = isCandidate()
		? candidateCapturePath(state.persistentSessions, state.entryShell)
		: OUTPUT;
	const findings = privacyFindings(text, output, machinePrivacyContext());
	if (findings.length > 0)
		throw new Error(
			`refusing to write ${output}: ${findings.map((f) => f.problem).join(", ")}`,
		);
	writeFileSync(join(state.runDir, "capture.json"), text);
	const problems = runProblems(
		record,
		changed,
		guard,
		state.persistentSessions,
		state.entryShell,
	);
	if (problems.length > 0) {
		throw new Error(
			`FAIL|runtime-capture|${problems.join("; ")} raw=${state.runDir}`,
		);
	}
	console.log(afterReceipt(guard));
	writeCapture(
		guard,
		problems,
		text,
		state.persistentSessions,
		state.entryShell,
	);
	console.log(
		`RAN|runtime-capture|pid=${state.pid} probe=1 sessions=${state.persistentSessions ? "on" : "off"} shell=${state.entryShell} operator_changed=0 stranded=0`,
	);
}

/**
 * A guest run writes capture.json in --work for 102-guest-runtime-capture.ts,
 * also when a run problem stands: a run that reached the guest stands, and the
 * record lists its problems and stays provisional. It never writes a record.
 */
function commitGuestCapture(
	state: RunState,
	record: Json,
	changed: string[],
	guard: AfterReport,
): void {
	const problems = runProblems(
		record,
		changed,
		guard,
		state.persistentSessions,
		state.entryShell,
	);
	const role: CaptureRole = isCandidate() ? "candidate" : "reference";
	const removed = registry().run("remove-fixture-home", () =>
		removeFixtureHome({
			home: state.fixture.home,
			out: state.fixture.out,
			runDir: state.runDir,
			keep: state.keepFixtureHome,
		}),
	);
	const text = canonicalJson(
		withFactsDigest({ ...record, capture: guestCaptureBlock(problems, role) }),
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

function checkModes(
	persistentSessions: boolean,
	entryShell: string,
	diagnostic: Diagnostic | null = null,
): void {
	if (diagnostic && (persistentSessions || entryShell !== "zsh"))
		throw new Error("--diagnose runs only with sessions off and the zsh entry");
	if (persistentSessions && !isCandidate()) {
		throw new Error(
			"--sessions on is supported only with --tar or --app (candidate capture)",
		);
	}
	if (entryShell === "bash" && !isCandidate()) {
		throw new Error(
			"--entry-shell bash requires --tar or --app (candidate capture)",
		);
	}
	if (entryShell === "bash" && persistentSessions) {
		throw new Error("--entry-shell bash does not support --sessions on");
	}
}

/** Launch, operate and stop the copy; returns the error that ended it, if any. */
/** The front sampler reads lsappinfo, which answers nothing over SSH, so a guest run starts none. */
function startFrontSampler(frontLog: string): { pid: number; kill(): void } {
	if (guestMode()) return { pid: 0, kill: () => undefined };
	const sampler = Bun.spawn(
		[
			"bun",
			join(REPO_ROOT, "scripts/rebuild/lib/front-sampler.ts"),
			frontLog,
			VERIFY_DOMAIN,
		],
		{ stdout: "ignore", stderr: "ignore" },
	);
	registry().register("end-sampler", { sampler: recordProc(sampler.pid) });
	return sampler;
}

function launchAndOperate(state: RunState, session: GuardSession): unknown {
	let failure: unknown = null;
	const frontLog = join(state.runDir, "front-samples.txt");
	const sampler = startFrontSampler(frontLog);
	try {
		process.env[CANARY] = "1";
		state.frontBefore = frontApp();
		state.pid = launch(session, state.app, state.fixture, state.runDir);
		recordLaunchTree(state, []);
		recordStarted(session, state.pid);
		state.target = recordTarget(state.pid, state.app, TARGET_OPTIONS);
		operate(state, session);
	} catch (error) {
		failure = error;
	} finally {
		// Each step runs on its own; the first failure of the run is kept.
		const errors = registry().runEach([
			[
				"end-handoffs",
				() => {
					const handoffFailure = endRunHandoffs(state);
					if (handoffFailure) throw new Error(handoffFailure);
				},
			],
			[
				"stop-copy",
				() => {
					if (!state.pid) return;
					state.stoppedBy = stopCopy(state);
					if (
						state.stoppedBy === "still-running" ||
						state.stoppedBy.startsWith("refused")
					)
						throw new Error(`the copy was not stopped: ${state.stoppedBy}`);
				},
			],
			[
				"end-sampler",
				() => {
					// The sampler is this run's own child; end it by its handle only.
					if (!sampler.pid) return;
					sampler.kill();
					if (!waitFor(() => processEnded(sampler.pid), 3000, "sampler-end"))
						throw new Error(`the sampler pid ${sampler.pid} did not end`);
				},
			],
		]);
		if (!failure && errors.length > 0) failure = new Error(errors.join("; "));
		state.frontMs = existsSync(frontLog)
			? frontMsTotal(readFileSync(frontLog, "utf8"))
			: 0;
		console.log(
			`RAN|runtime-front|launched_to_front=${state.launchedToFront} copy_front_ms=${state.frontMs} sampler_ended=${processEnded(sampler.pid)}`,
		);
		sleep(1000);
	}
	return failure;
}

/** Print a diagnostic's lines so far and clear them, before a step that may throw. */
function flushDiagLines(state: RunState): void {
	printDiagLines(state);
	state.diagLines.length = 0;
}

/** A diagnostic's lines, printed also when the run failed. */
function printDiagLines(state: RunState): void {
	if (!state.diagnostic) return;
	for (const line of state.diagLines)
		console.log(`DIAG|${state.diagnostic}|${line}`);
}

/** Print what a diagnostic saw; fail when it left any difference. */
function reportDiagnostic(
	diagnostic: Diagnostic,
	state: RunState,
	changed: string[],
	guard: AfterReport,
	runDir: string,
): void {
	printDiagLines(state);
	console.log(
		`DIAG|${diagnostic}|launched_to_front=${state.launchedToFront} copy_front_ms=${state.frontMs} operator_changed=${changed.length} ${changed.join(", ")} run_guard=${guard.passed ? "passed" : guard.problems.join("; ")} preferences_restored=${state.prefsRestored} raw=${runDir}`,
	);
	if (changed.length > 0 || !guard.passed || !state.prefsRestored)
		throw new Error(`FAIL|runtime-diagnostic|${diagnostic} left a difference`);
}

function captureRun(work: string): void {
	const persistentSessions = persistentSessionsOn();
	const entryShell = entryShellMode();
	const diagnostic = diagnosticMode();
	checkModes(persistentSessions, entryShell, diagnostic);
	preflight();
	const runDir = madeDir(work, "runtime-run");
	const before = snapshotOperatorState();
	const { app, dmgSha256, source } = guestMode()
		? guestCopy()
		: hostCopy(work, runDir);
	refuseUntargetedCopy(app);
	const backup = join(work, `${VERIFY_DOMAIN}-${Date.now()}.plist`);
	const existed = exportDomainBeforeRun(backup);
	registry().register("restore-domain", { backup, existed });
	const fixture = makeFixture({ entryShell, guest: guestMode() });
	const fixtureHome: FixtureHomeData = {
		home: fixture.home,
		out: fixture.out,
		runDir,
		keep: false,
	};
	registry().register("remove-fixture-home", fixtureHome);
	registry().register("end-handoffs", { owned: [] });
	registry().register("stop-copy", { copy: null, trees: [] });
	writeWebTarget(fixture, app);
	let state: RunState | null = null;
	let failure: unknown = null;
	let session: GuardSession | null = null;
	let prefsRestored = false;
	try {
		setPersistentSessionsPreference(persistentSessions);
		if (entryShell === "zsh") {
			setBrowserLinkPrefs(false, false);
		}
		const quiet = argValue("--quiet");
		requireUnchangedSince(before);
		session = beforeRun(REPO_ROOT, capturePlan(app, fixture), {
			harnessPid: process.pid,
			quietSeconds: quiet ? Number(quiet) : undefined,
		});
		console.log(beforeReceipt(session));
		state = {
			before,
			pid: 0,
			target: null,
			fixture,
			app,
			runDir,
			dmgSha256,
			frontBefore: "",
			frontAfter: "",
			windowCreated: false,
			probeDone: false,
			tree: [],
			executableInCopy: false,
			stoppedBy: "not-launched",
			prefsRestored: false,
			persistentSessions,
			entryShell,
			source,
			handoff: null,
			allTrees: [],
			keepFixtureHome: false,
			descendantsLeftCount: 0,
			launchedToFront: false,
			frontMs: 0,
			windowCount: 0,
			diagnostic,
			diagLines: [],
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
			...((!state || failure || diagnostic
				? [
						[
							"remove-fixture-home",
							() =>
								removeFixtureHome({
									...fixtureHome,
									keep: state?.keepFixtureHome ?? false,
								}),
						],
					]
				: []) as [CleanupStep, () => void][]),
		]);
		if (!failure && errors.length > 0) failure = new Error(errors.join("; "));
		if (state?.keepFixtureHome)
			registry().register("remove-fixture-home", {
				...fixtureHome,
				keep: true,
			});
	}
	if (!state || !session)
		throw new Error("the capture never reached its launch");
	state.prefsRestored = prefsRestored;
	const after = snapshotOperatorState();
	const changed = diffSnapshots(before, after);
	const guard = afterRun(session);
	if (failure) {
		printDiagLines(state);
		throw new Error(
			`FAIL|runtime-capture|${(failure as Error).message}; operator_changed=${changed.length} ${changed.join(", ")}; run guard: ${guard.problems.join("; ") || "passed"}; preferences_restored=${prefsRestored} raw=${runDir}`,
		);
	}
	if (diagnostic) {
		reportDiagnostic(diagnostic, state, changed, guard, runDir);
		return;
	}
	commitCaptureRun(state, fixture, changed, guard, after);
}

/** The host's verify copy: made by 18-make-verify-copy.sh from the DMG, the signed tar or a local app. */
function hostCopy(
	work: string,
	runDir: string,
): { app: string; dmgSha256: string; source: CaptureSource | null } {
	const { zigOutApp, dmgSha256, source } = resolveCandidateApp(work);
	const app = makeVerifyCopy(work, zigOutApp, join(runDir, "verify-copy.log"));
	return { app, dmgSha256, source };
}

/** The guest's verify copy: made on the host and pushed; only its own bundle names its source. */
function guestCopy(): {
	app: string;
	dmgSha256: string;
	source: CaptureSource | null;
} {
	const app = realpathSync(argValue("--copy") ?? "");
	if (!existsSync(join(app, "Contents/MacOS/yenverify")))
		throw new Error("--copy has no yenverify executable");
	return { app, dmgSha256: "", source: appSource(app) };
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
	const guestRefusal = guestArgsRefusal(process.argv.slice(2));
	if (guestRefusal) {
		console.error(`FAIL|runtime-capture|${guestRefusal}`);
		process.exit(1);
	}
	const controlSeconds = argValue("--control");
	if (controlSeconds) {
		control(Number(controlSeconds));
		return;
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
