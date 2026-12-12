// Provisional runtime capture of the reference app (`_docs/16-rebuild.md`).
//
// Builds the signed verify copy (com.yenchat.yenverify) from the verified
// release DMG with scripts/manual/18-make-verify-copy.sh in its own
// YEN_VERIFY_DIR, launches it in the background against a synthetic fixture
// home, opens one window by Apple Event to that copy's path, and records the
// process and what the fixture shell sees. It posts no key or mouse events,
// except YEN AppleScript `click hyperlink cell` on terminal 1 during the
// terminal-link fixture phase.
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
//        bun scripts/rebuild/04-capture-runtime.ts --work <scratch dir> --app <YEN.app>
//          (candidate-runtime.json, or candidate-runtime-sessions-on.json with --sessions on)
//        bun scripts/rebuild/04-capture-runtime.ts --control <seconds>
//          (hash the operator state twice, launch nothing)
//        --quiet <seconds> refuses to start unless the operator roots stay
//          unchanged for that long first

import {
	existsSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { join } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
	privacyFindings,
	sha256,
} from "../lib/rebuild-data";
import {
	type Fixture,
	type FixtureEntryShell,
	makeFixture,
} from "./lib/fixture-shell";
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
	appTerminalLinkCellClickScript,
	jxaQuitScript,
	type ScriptTarget,
} from "./lib/run-guard-script";
import {
	guardTarget,
	recordTarget,
	type TargetIdentity,
} from "./lib/run-guard-target";

const OUTPUT = "rebuild/captures/reference-runtime.json";
const CANDIDATE_OUTPUT = "rebuild/captures/candidate-runtime.json";
const CANDIDATE_SESSIONS_ON_OUTPUT =
	"rebuild/captures/candidate-runtime-sessions-on.json";
const CANDIDATE_BASH_OUTPUT = "rebuild/captures/candidate-runtime-bash.json";
const VERIFY_DOMAIN = "com.yenchat.yenverify";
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

/** Wait for the fixture probe; snapshot descendants while zsh is still running. */
function waitForProbe(
	fixture: Fixture,
	rootPid: number,
	timeoutMs: number,
): { done: boolean; tree: { pid: number; ppid: number; comm: string }[] } {
	const out = fixture.out;
	const deadline = Date.now() + timeoutMs;
	let tree: { pid: number; ppid: number; comm: string }[] = [];
	let snapshotted = false;
	let done = false;
	while (Date.now() < deadline) {
		if (existsSync(join(out, PROBE_ENV_MARKER)) && !snapshotted) {
			tree = descendants(rootPid);
			snapshotted = true;
		}
		if (existsSync(join(out, "done"))) {
			done = true;
			if (!snapshotted) tree = descendants(rootPid);
			break;
		}
		sleep(50);
	}
	return { done, tree };
}

function waitFor(check: () => boolean, ms: number): boolean {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (check()) return true;
		sleep(250);
	}
	return check();
}

function verifyPids(): number[] {
	const result = run("/usr/bin/pgrep", ["-x", "yenverify"]);
	if (result.status === 1) return [];
	if (result.status !== 0)
		throw new Error("pgrep could not list yenverify processes");
	return result.stdout.trim().split("\n").map(Number);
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
function stageReleaseApp(work: string): {
	zigOutApp: string;
	dmgSha256: string;
} {
	const reference = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as {
		release: { url: string; sha256: string };
	};
	const dmg = download(
		reference.release.url,
		work,
		"runtime-dmg",
		reference.release.sha256,
	);
	const mount = freshDir(work, "runtime-mnt");
	const build = freshDir(work, "ref-build");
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
	const verifyDir = freshDir(work, "verify");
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

function exportDomain(path: string): boolean {
	return run("defaults", ["export", VERIFY_DOMAIN, path]).status === 0;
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

function defaultsBool(domain: string, key: string): boolean | null {
	const result = run("defaults", ["read", domain, key]);
	if (result.status !== 0) return null;
	const text = result.stdout.trim();
	if (text === "1") return true;
	if (text === "0") return false;
	return null;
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

function yenCli(
	app: string,
	args: string[],
): { status: number; stdout: string } {
	const bin = join(app, "Contents/Resources/bin/yen");
	const result = run(bin, args);
	return { status: result.status ?? 1, stdout: result.stdout };
}

function webStatusTokens(app: string): {
	window: string;
	split: string;
	exit: number;
} {
	const result = yenCli(app, ["web", "status"]);
	const parsed = parseKeyValueTokens(result.stdout);
	return {
		exit: result.status,
		window: parsed.window ?? "missing",
		split: parsed.split ?? "missing",
	};
}

function closeBrowserSurfaces(app: string): void {
	yenCli(app, ["web", "close", "--automatic"]);
	yenCli(app, ["web", "close", "--split"]);
	yenCli(app, ["web", "close", "--window"]);
	if (
		!waitFor(() => {
			const status = webStatusTokens(app);
			return (
				status.exit === 0 &&
				status.window === "closed" &&
				status.split === "closed"
			);
		}, 8000)
	) {
		const status = webStatusTokens(app);
		throw new Error(
			`browser surfaces stayed open: window=${status.window} split=${status.split}`,
		);
	}
}

function activateTerminal(target: ScriptTarget): void {
	mustRun("osascript", ["-e", appCommandScript(target, "activate")]);
}

function waitLinkLinesPrinted(fixture: Fixture, timeoutMs: number): void {
	const marker = join(fixture.out, "link-lines-printed");
	if (!waitFor(() => existsSync(marker), timeoutMs)) {
		throw new Error("the fixture shell did not print terminal link lines");
	}
}

/** Quit and relaunch so UserDefaults reads the prefs just written on disk. */
function relaunchCopyForLinks(state: RunState, session: GuardSession): void {
	const stopped = stopCopy(state);
	if (stopped === "still-running") {
		throw new Error(`terminal link relaunch: ${stopped}`);
	}
	state.pid = launch(session, state.app, state.fixture, state.runDir);
	recordStarted(session, state.pid);
	state.target = recordTarget(state.pid, state.app, TARGET_OPTIONS);
	const refused = refusal(state);
	if (refused || !state.target) {
		throw new Error(`terminal link relaunch refused target: ${refused}`);
	}
	for (const name of ["link-lines-printed"]) {
		const path = join(state.fixture.out, name);
		if (existsSync(path)) unlinkSync(path);
	}
	const window = run("osascript", [
		"-e",
		appCommandScript(scriptTarget(state.target), "new window"),
	]);
	if (window.status !== 0) {
		throw new Error("terminal link relaunch could not open a window");
	}
	waitLinkLinesPrinted(state.fixture, 45000);
}

type LinkTermGrid = { columns: number; lines: number };

function readLinkTermGrid(fixture: Fixture): LinkTermGrid {
	const path = join(fixture.out, "link-term-size.txt");
	const kv = existsSync(path) ? readKeyValues(path) : {};
	const columns = Number(kv.columns);
	const lines = Number(kv.lines);
	return {
		columns: Number.isFinite(columns) && columns > 8 ? columns : 80,
		lines: Number.isFinite(lines) && lines > 2 ? lines : 24,
	};
}

/** Candidate columns on the fixture link lines (https then mailto below the prompt). */
function linkClickColumns(grid: LinkTermGrid): number[] {
	const cols = Array.from({ length: 32 }, (_, i) => i);
	return cols.filter((col) => col < grid.columns);
}

function linkClickRows(grid: LinkTermGrid, primary: number): number[] {
	const rows = [primary, primary + 1, primary + 2, primary - 1, 0, 1, 2, 3];
	return [...new Set(rows.filter((row) => row >= 0 && row < grid.lines))];
}

function sendTerminalLinkCellClick(
	target: ScriptTarget,
	row: number,
	column: number,
	command: boolean,
): void {
	mustRun("osascript", [
		"-e",
		appTerminalLinkCellClickScript(target, row, column, command),
	]);
}

function terminalLinkCellClickUntilWebStatus(
	target: ScriptTarget,
	app: string,
	grid: LinkTermGrid,
	row: number,
	wantOpen: boolean,
): { window: string; split: string } {
	const columns = linkClickColumns(grid);
	for (const column of columns) {
		sendTerminalLinkCellClick(target, row, column, true);
		sleep(1000);
		const status = webStatusTokens(app);
		if (status.exit !== 0) {
			throw new Error("yen web status failed during terminal link cmd-click");
		}
		const open = status.window === "open" || status.split === "open";
		if (open === wantOpen) return status;
	}
	return webStatusTokens(app);
}

type LinkScenario = {
	name: string;
	capture: boolean;
	split: boolean;
	row: number;
	expect: { window: string; split: string };
	wantOpen: boolean;
};

function runLinkScenario(
	state: RunState,
	target: ScriptTarget,
	scenario: LinkScenario,
): { window: string; split: string } {
	const grid = readLinkTermGrid(state.fixture);
	closeBrowserSurfaces(state.app);
	sleep(400);
	activateTerminal(target);
	sleep(300);
	if (scenario.wantOpen) {
		for (const row of linkClickRows(grid, scenario.row)) {
			const status = terminalLinkCellClickUntilWebStatus(
				target,
				state.app,
				grid,
				row,
				true,
			);
			if (status.window === "open" || status.split === "open") return status;
		}
		return webStatusTokens(state.app);
	}
	const pre = webStatusTokens(state.app);
	if (pre.split !== "closed" || pre.window !== "closed") {
		throw new Error(
			`before ${scenario.name} cmd-click, browser surfaces were window=${pre.window} split=${pre.split}`,
		);
	}
	// One cmd-click on the fixture mailto line; a column sweep can bleed into
	// the OSC 8 https line on the row above.
	sendTerminalLinkCellClick(target, scenario.row, 0, true);
	sleep(1000);
	return webStatusTokens(state.app);
}

function linkPrefsEqual(
	a: { capture: boolean; split: boolean },
	b: { capture: boolean; split: boolean },
): boolean {
	return a.capture === b.capture && a.split === b.split;
}

function ensureLinkPrefsForScenario(
	state: RunState,
	session: GuardSession,
	scenario: LinkScenario,
	activePrefs: { capture: boolean; split: boolean },
): { capture: boolean; split: boolean } {
	const want = { capture: scenario.capture, split: scenario.split };
	if (linkPrefsEqual(want, activePrefs)) return activePrefs;
	setBrowserLinkPrefs(scenario.capture, scenario.split);
	if (
		defaultsBool(VERIFY_DOMAIN, TERMINAL_LINK_CAPTURE_KEY) !==
			scenario.capture ||
		defaultsBool(VERIFY_DOMAIN, TERMINAL_LINK_SPLIT_KEY) !== scenario.split
	) {
		throw new Error(`terminal link prefs did not stick for ${scenario.name}`);
	}
	relaunchCopyForLinks(state, session);
	return want;
}

/** Cmd-click fixture links and record yen web status for each preference combo. */
function runTerminalLinkHarness(state: RunState, session: GuardSession): void {
	const refused = refusal(state);
	if (refused || !state.target)
		throw new Error(`the target guard refused the link harness: ${refused}`);
	setBrowserLinkPrefs(false, false);
	const out = state.fixture.out;
	for (const name of [
		"link-tests-done",
		"link-lines-printed",
		"link-harness.txt",
	]) {
		const path = join(out, name);
		if (existsSync(path)) unlinkSync(path);
	}
	relaunchCopyForLinks(state, session);
	let activePrefs = { capture: false, split: false };
	const captureDefault = defaultsBool(VERIFY_DOMAIN, TERMINAL_LINK_CAPTURE_KEY);
	const splitDefault = defaultsBool(VERIFY_DOMAIN, TERMINAL_LINK_SPLIT_KEY);
	const lines = [
		`defaults_capture=${captureDefault === true ? 1 : 0}`,
		`defaults_split=${splitDefault === true ? 1 : 0}`,
	];
	const scenarios = [
		{
			name: "off",
			capture: false,
			split: false,
			row: 0,
			expect: { window: "closed", split: "closed" },
			wantOpen: false,
		},
		{
			name: "capture",
			capture: true,
			split: false,
			row: 0,
			expect: { window: "open", split: "closed" },
			wantOpen: true,
		},
		{
			name: "split",
			capture: true,
			split: true,
			row: 0,
			expect: { window: "closed", split: "open" },
			wantOpen: true,
		},
		{
			name: "mailto",
			capture: true,
			split: true,
			row: 2,
			expect: { window: "closed", split: "closed" },
			wantOpen: false,
		},
	] as const;
	for (const scenario of scenarios) {
		activePrefs = ensureLinkPrefsForScenario(
			state,
			session,
			scenario,
			activePrefs,
		);
		const target = scriptTarget(state.target);
		mustRun("osascript", ["-e", appCommandScript(target, "activate")]);
		sleep(300);
		const status = runLinkScenario(state, target, scenario);
		lines.push(
			`${scenario.name}_window=${status.window}`,
			`${scenario.name}_split=${status.split}`,
		);
		if (
			status.window !== scenario.expect.window ||
			status.split !== scenario.expect.split
		) {
			writeFileSync(join(out, "link-harness.txt"), `${lines.join("\n")}\n`);
			throw new Error(
				`terminal link ${scenario.name}: window=${status.window} split=${status.split}, expected ${scenario.expect.window}/${scenario.expect.split}`,
			);
		}
		if (scenario.name === "split") {
			closeBrowserSurfaces(state.app);
			sleep(500);
		}
	}
	setBrowserLinkPrefs(false, false);
	closeBrowserSurfaces(state.app);
	writeFileSync(join(out, "link-harness.txt"), `${lines.join("\n")}\n`);
	writeFileSync(join(out, "link-tests-done"), "1\n");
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

/**
 * The run plan of a capture: one backend, the verify copy, on the fixture
 * home with every shared-Mac redirect and the config keys the isolation
 * record requires.
 */
function capturePlan(app: string, fixture: Fixture): RunPlan {
	return singleBackendPlan(
		REPO_ROOT,
		process.argv.includes("--app") ? "candidate" : "reference",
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
	// open passes its own environment to the app, so start it from an empty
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
	mustRun("/usr/bin/env", [
		"-i",
		...CLEAN_ENV,
		"/usr/bin/open",
		"-g",
		"-n",
		"-a",
		app,
		...redirects,
		"--stdout",
		join(runDir, "app-stdout.log"),
		"--stderr",
		join(runDir, "app-stderr.log"),
	]);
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

function frontApp(): string {
	const front = run("lsappinfo", ["front"]).stdout.trim();
	const info = run("lsappinfo", ["info", "-only", "bundleid", front]).stdout;
	return (
		/"CFBundleIdentifier"="([^"]*)"/.exec(info)?.[1] ??
		/bundleid="?([^"\s]*)/i.exec(info)?.[1] ??
		"unknown"
	);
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

/** Quit the recorded pid by JXA, then SIGTERM it; each step passes the target guard first. */
function stopCopy(state: RunState): string {
	const pid = state.pid;
	const first = refusal(state);
	if (first || !state.target) return `refused: ${first}`;
	run("osascript", [
		"-l",
		"JavaScript",
		"-e",
		jxaQuitScript(scriptTarget(state.target)),
	]);
	if (waitFor(() => !alive(pid), 20000)) {
		stopPersistentSessionPids(state);
		return "jxa-quit-by-pid";
	}
	const second = refusal(state);
	if (second) return `refused: ${second}`;
	process.kill(pid, "SIGTERM");
	if (waitFor(() => !alive(pid), 10000)) {
		stopPersistentSessionPids(state);
		return "sigterm";
	}
	return "still-running";
}

/** Persistent panes can leave zmx and the shell running after the app exits. */
function stopPersistentSessionPids(state: RunState): void {
	if (!state.persistentSessions) return;
	for (const proc of state.tree) {
		if (proc.pid === state.pid || !alive(proc.pid)) continue;
		try {
			process.kill(proc.pid, "SIGTERM");
		} catch {
			// already exited
		}
	}
	waitFor(
		() => state.tree.every((p) => p.pid === state.pid || !alive(p.pid)),
		15000,
	);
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

function parseKeyValueTokens(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of text.split("\n")) {
		for (const token of line.trim().split(/\s+/)) {
			const at = token.indexOf("=");
			if (at > 0) out[token.slice(0, at)] = token.slice(at + 1);
		}
	}
	return out;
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
		yen_osc133_has_a: bufferHasOsc(osc133, "133;A") || osc133.includes("133;A"),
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
	const sudoLines = existsSync(sudoLogPath)
		? readFileSync(sudoLogPath, "utf8")
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => line.length > 0)
		: [];
	return {
		yen_sudo_function_loaded: shell.yen_sudo_fn === "1",
		yen_sudo_stub_argv: sudoLines,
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
	const text = fixtureProbeText(fixture, "link-harness.txt");
	if (!text.trim()) {
		return { yen_terminal_link_harness_recorded: false };
	}
	const tokens = parseKeyValueTokens(text);
	const boolToken = (key: string, value: string) => tokens[key] === value;
	return {
		yen_terminal_link_harness_recorded: true,
		yen_terminal_link_defaults_off:
			boolToken("defaults_capture", "0") && boolToken("defaults_split", "0"),
		yen_terminal_link_off_window_closed: boolToken("off_window", "closed"),
		yen_terminal_link_off_split_closed: boolToken("off_split", "closed"),
		yen_terminal_link_capture_window_open: boolToken("capture_window", "open"),
		yen_terminal_link_capture_split_closed: boolToken(
			"capture_split",
			"closed",
		),
		yen_terminal_link_split_both_open:
			boolToken("split_window", "closed") && boolToken("split_split", "open"),
		yen_terminal_link_mailto_window_closed: boolToken(
			"mailto_window",
			"closed",
		),
		yen_terminal_link_mailto_split_closed: boolToken("mailto_split", "closed"),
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
	const webProbe = shellWebProbeFacts(fixture, shell, clean);
	const webStatefulProbe = shellWebStatefulProbeFacts(fixture, shell);
	const hookOscProbe = shellHookOscProbeFacts(fixture, shell, clean);
	const extraProbe = shellExtraProbeFacts(fixture, shell, clean);
	const terminalLinkProbe = shellTerminalLinkFacts(fixture);
	return {
		...base,
		yen_precmd_loaded: shell.yen_precmd === "1",
		yen_preexec_loaded: shell.yen_preexec === "1",
		yen_chpwd_loaded: shell.yen_chpwd === "1",
		yen_deferred_init_gone: shell.yen_deferred_init === "0",
		zsh_version: shell.zsh_version ?? null,
		...webProbe,
		...webStatefulProbe,
		...hookOscProbe,
		...extraProbe,
		...terminalLinkProbe,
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
}

function captureRecord(
	state: RunState,
	changed: string[],
	after: Snapshot,
): Json {
	const clean = makeSanitizer([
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
			descendants_left: state.tree.filter((p) => alive(p.pid)).length,
			preferences_restored: state.prefsRestored,
			stopped_by: state.stoppedBy,
			yenverify_left: verifyPids().length,
		},
		copy: {
			bundle_identifier: VERIFY_DOMAIN,
			built_by: "scripts/manual/18-make-verify-copy.sh",
			executable: "yenverify",
			source_dmg_sha256: state.dmgSha256 || null,
		},
		fixture: {
			config:
				state.entryShell === "bash"
					? [
							"auto-update = off",
							"confirm-close-surface = false",
							"window-save-state = never",
							"macos-dock-drop-behavior = new-window",
							"command = direct:/bin/bash --rcfile <fixture-home>/.bashrc",
							"shell-integration-features = cursor:blink,path,title,sudo",
						]
					: [
							"auto-update = off",
							"confirm-close-surface = false",
							"window-save-state = never",
						],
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
		launch: {
			executable_in_copy: state.executableInCopy,
			front_app_after: state.frontAfter,
			front_app_before: state.frontBefore,
			launched: state.pid > 0,
			method:
				"open -g -n -a <verify-copy> --env ...; window by AppleScript new window to the copy's path",
			probe_completed: state.probeDone,
			window_created: state.windowCreated,
		},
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

function operate(state: RunState, session: GuardSession): void {
	const lsof = run("lsof", ["-p", String(state.pid), "-Fn"]).stdout;
	state.executableInCopy = lsof.includes(
		`${state.app}/Contents/MacOS/yenverify`,
	);
	const refused = refusal(state);
	if (refused || !state.target)
		throw new Error(`the target guard refused the window step: ${refused}`);
	const window = run("osascript", [
		"-e",
		appCommandScript(scriptTarget(state.target), "new window"),
	]);
	state.windowCreated = window.status === 0;
	const probe = waitForProbe(state.fixture, state.pid, 120000);
	state.probeDone = probe.done;
	// Keep the probe-time descendant snapshot: the link harness relaunches the
	// copy and replaces state.pid, but row judges need the tree from the probe.
	state.tree = probe.tree;
	if (state.entryShell === "zsh") {
		closeBrowserSurfaces(state.app);
		runTerminalLinkHarness(state, session);
	}
	state.frontAfter = frontApp();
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

function fixtureWebSplitProbeProblems(shell: Json): [boolean, string][] {
	if (shell.yen_bin_dir_seen !== true) return [];
	const afterSplit = shell.yen_web_status_after_split as Json | undefined;
	const webSplitOpenOk =
		shell.yen_web_open_split_exit === 0 &&
		shell.yen_web_status_after_split_exit === 0 &&
		afterSplit?.split === "open" &&
		afterSplit?.window === "open";
	const webReloadSplitClosedOk =
		shell.yen_web_reload_split_closed_exit !== 0 &&
		shell.yen_web_reload_split_closed_rejects === true;
	const webBackSplitClosedOk =
		shell.yen_web_back_split_closed_exit !== 0 &&
		shell.yen_web_back_split_closed_rejects === true;
	const webBackSplitOpenOk =
		shell.yen_web_back_split_open_exit === 2 &&
		shell.yen_web_back_split_open_no_history === true;
	const webForwardSplitOpenOk =
		shell.yen_web_forward_split_open_exit === 2 &&
		shell.yen_web_forward_split_open_no_history === true;
	const webCloseSplitOk =
		shell.yen_web_close_split_exit === 0 &&
		shell.yen_web_close_split_ok === true;
	const webBackAutomaticOk =
		shell.yen_web_back_automatic_exit === 2 &&
		shell.yen_web_back_automatic_no_history === true;
	const webCloseAutomaticOk =
		shell.yen_web_close_automatic_exit === 0 &&
		shell.yen_web_close_automatic_window_ok === true;
	const webBackWindowClosedOk =
		shell.yen_web_back_window_closed_exit === 2 &&
		shell.yen_web_back_window_closed_rejects === true;
	return [
		[
			webSplitOpenOk,
			"$YEN_BIN_DIR/yen web open --split did not open a browser split in the fixture shell",
		],
		[
			webReloadSplitClosedOk,
			"yen web reload --target split did not fail closed before a split existed",
		],
		[
			shell.yen_web_reload_split_open_exit === 0,
			"yen web reload --target split did not succeed after the split opened",
		],
		[
			webBackSplitClosedOk,
			"yen web back --target split did not fail closed before a split existed",
		],
		[
			webBackSplitOpenOk,
			"yen web back --target split did not route to the split surface",
		],
		[
			webForwardSplitOpenOk,
			"yen web forward --target split did not route to the split surface",
		],
		[
			webCloseSplitOk,
			"yen web close --target split did not close the browser split",
		],
		[
			webBackAutomaticOk,
			"yen web back --automatic did not route to the browser window after the split closed",
		],
		[
			webCloseAutomaticOk,
			"yen web close --automatic did not close the browser window",
		],
		[
			webBackWindowClosedOk,
			"yen web back --target window did not fail closed after the window closed",
		],
		[
			shell.yen_pane_cwd_exit === 0,
			"$YEN_BIN_DIR/yen pane cwd did not succeed in the fixture shell",
		],
	];
}

function fixtureCliProbeProblems(
	shell: Json,
	webStatus: Json | undefined,
): [boolean, string][] {
	const yenBinOk =
		shell.yen_bin_dir_seen !== true ||
		(shell.yen_cli_exit === 0 &&
			typeof shell.yen_cli_version === "string" &&
			shell.yen_cli_version.length > 0);
	const webOk =
		shell.yen_bin_dir_seen !== true ||
		(shell.yen_web_status_exit === 0 &&
			webStatus?.window === "open" &&
			webStatus?.split === "closed" &&
			(webStatus?.focused === "window" ||
				webStatus?.focused === "none" ||
				webStatus?.focused == null) &&
			typeof webStatus?.acknowledged_executable === "string" &&
			String(webStatus.acknowledged_executable).length > 0);
	const reloadOtherOk =
		shell.yen_bin_dir_seen !== true ||
		(shell.yen_reload_other_exit === 1 &&
			shell.yen_reload_other_not_running === true);
	const sudoStubOk =
		shell.yen_bin_dir_seen !== true ||
		(shell.yen_sudo_function_loaded === true &&
			Array.isArray(shell.yen_sudo_stub_argv) &&
			shell.yen_sudo_stub_argv.length === 3);
	const welcomeNestedOk =
		shell.yen_bin_dir_seen !== true || shell.yen_welcome_nested === "1";
	const webOpenOk =
		shell.yen_bin_dir_seen !== true || shell.yen_web_open_exit === 0;
	const yCdOk =
		shell.yen_bin_dir_seen !== true ||
		(shell.yen_y_function_loaded === true &&
			shell.yen_y_cd_pwd === "<fixture-home>/out/tree/a/b");
	return [
		[yenBinOk, "$YEN_BIN_DIR/yen version did not succeed in the fixture shell"],
		[
			webOk,
			"$YEN_BIN_DIR/yen web status did not report an open window in the fixture shell",
		],
		[
			reloadOtherOk,
			"TERM_PROGRAM=other yen reload did not exit 1 in the fixture shell",
		],
		[sudoStubOk, "the fixture sudo stub did not record three invocations"],
		[welcomeNestedOk, "nested zsh did not inherit YEN_WELCOME_SHOWN=1"],
		[
			webOpenOk,
			"$YEN_BIN_DIR/yen web open did not succeed in the fixture shell",
		],
		[
			yCdOk,
			"y did not cd to the stub browse quit directory in the fixture shell",
		],
		...fixtureHookOscProbeProblems(shell),
		...fixtureWebSplitProbeProblems(shell),
		...fixtureTerminalLinkProblems(shell),
	];
}

function fixtureTerminalLinkProblems(shell: Json): [boolean, string][] {
	if (shell.yen_terminal_link_harness_recorded !== true) return [];
	return [
		[
			shell.yen_terminal_link_defaults_off === true,
			"terminal link defaults were not both off before the harness",
		],
		[
			shell.yen_terminal_link_off_window_closed === true &&
				shell.yen_terminal_link_off_split_closed === true,
			"cmd-click on the https link with capture off did not leave YEN browser surfaces closed",
		],
		[
			shell.yen_terminal_link_capture_window_open === true &&
				shell.yen_terminal_link_capture_split_closed === true,
			"cmd-click with capture on did not open the browser window only",
		],
		[
			shell.yen_terminal_link_split_both_open === true,
			"cmd-click with capture and split on did not open the browser split",
		],
		[
			shell.yen_terminal_link_mailto_window_closed === true &&
				shell.yen_terminal_link_mailto_split_closed === true,
			"cmd-click on mailto opened YEN browser surfaces",
		],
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
	const webStatus = shell.yen_web_status as Json | undefined;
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
				...fixtureCliProbeProblems(shell, webStatus),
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
	if (process.argv.includes("--app")) {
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

function resolveCandidateApp(work: string): {
	zigOutApp: string;
	dmgSha256: string;
} {
	const givenApp = argValue("--app");
	if (!givenApp) return stageReleaseApp(work);
	const resolved = realpathSync(givenApp);
	if (resolved === "/Applications/YEN.app")
		throw new Error("--app must not be the installed app");
	const macos = join(resolved, "Contents/MacOS");
	if (
		!existsSync(join(macos, "yen")) &&
		!existsSync(join(macos, "yenverify"))
	) {
		throw new Error("--app has no yen executable");
	}
	return { zigOutApp: resolved, dmgSha256: "" };
}

function commitCaptureRun(
	state: RunState,
	fixture: Fixture,
	changed: string[],
	guard: AfterReport,
	after: Snapshot,
): void {
	const record = captureRecord(state, changed, after);
	mustRun("/usr/bin/ditto", [fixture.out, join(state.runDir, "fixture-out")]);
	rmSync(fixture.home, { recursive: true, force: true });
	const text = canonicalJson(record);
	const output = process.argv.includes("--app")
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
		console.error(
			`FAIL|runtime-capture|${problems.join("; ")} raw=${state.runDir}`,
		);
		process.exit(1);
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

function main(): void {
	const controlSeconds = argValue("--control");
	if (controlSeconds) {
		control(Number(controlSeconds));
		return;
	}
	const work = checkWorkDir(argValue("--work"));
	const persistentSessions = persistentSessionsOn();
	const entryShell = entryShellMode();
	if (persistentSessions && !process.argv.includes("--app")) {
		throw new Error(
			"--sessions on is supported only with --app (candidate capture)",
		);
	}
	if (entryShell === "bash" && !process.argv.includes("--app")) {
		throw new Error("--entry-shell bash requires --app (candidate capture)");
	}
	if (entryShell === "bash" && persistentSessions) {
		throw new Error("--entry-shell bash does not support --sessions on");
	}
	preflight();
	const runDir = freshDir(work, "runtime-run");
	const before = snapshotOperatorState();
	const { zigOutApp, dmgSha256 } = resolveCandidateApp(work);
	const app = argValue("--app")
		? realpathSync(zigOutApp)
		: makeVerifyCopy(work, zigOutApp, join(runDir, "verify-copy.log"));
	const backup = join(work, `${VERIFY_DOMAIN}-${Date.now()}.plist`);
	const existed = exportDomain(backup);
	setPersistentSessionsPreference(persistentSessions);
	if (entryShell === "zsh") {
		setBrowserLinkPrefs(false, false);
	}
	const fixture = makeFixture({ entryShell });
	const quiet = argValue("--quiet");
	const session = beforeRun(REPO_ROOT, capturePlan(app, fixture), {
		harnessPid: process.pid,
		quietSeconds: quiet ? Number(quiet) : undefined,
	});
	console.log(beforeReceipt(session));
	const state: RunState = {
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
	};
	try {
		process.env[CANARY] = "1";
		state.frontBefore = frontApp();
		state.pid = launch(session, app, fixture, runDir);
		recordStarted(session, state.pid);
		state.target = recordTarget(state.pid, app, TARGET_OPTIONS);
		operate(state, session);
	} finally {
		if (state.pid) state.stoppedBy = stopCopy(state);
		sleep(1000);
		state.prefsRestored = restoreDomain(backup, existed);
	}
	const after = snapshotOperatorState();
	const changed = diffSnapshots(before, after);
	commitCaptureRun(state, fixture, changed, afterRun(session), after);
}

main();
