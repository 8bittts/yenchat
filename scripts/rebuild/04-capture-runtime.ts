// Provisional runtime capture of the reference app (`_docs/16-rebuild.md`).
//
// Builds the signed verify copy (com.yenchat.yenverify) from the verified
// release DMG with scripts/manual/18-make-verify-copy.sh in its own
// YEN_VERIFY_DIR, launches it in the background against a synthetic fixture
// home, opens one window by Apple Event to that copy's path, and records the
// process and what the fixture shell sees. It posts no key or mouse events.
// It acts only on the pid it launched, restores the copy's preference domain,
// and fails when the operator's YEN state changed or a process is left behind.
// Raw output stays in the scratch work directory; the committed capture is
// sanitized and marked provisional until the Phase 2 isolation proof.
//
// Usage: bun scripts/rebuild/04-capture-runtime.ts --work <scratch dir>
//        bun scripts/rebuild/04-capture-runtime.ts --control <seconds>
//          (hash the operator state twice, launch nothing)

import {
	existsSync,
	readdirSync,
	readFileSync,
	rmSync,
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
import { isolatedOpenEnv, sharedMacTemplate } from "./lib/isolated-launch";
import {
	diffSnapshots,
	type Snapshot,
	snapshotDigest,
	snapshotOperatorState,
} from "./lib/operator-state";

const OUTPUT = "rebuild/captures/reference-runtime.json";
const VERIFY_DOMAIN = "com.yenchat.yenverify";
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

function launch(
	app: string,
	fixture: Fixture,
	token: string,
	runDir: string,
): number {
	// open passes its own environment to the app, so start it from an empty
	// one: the harness runs inside an agent shell whose variables (credentials,
	// another YEN's TERMINFO and ZMX_DIR) must never reach the fixture shell.
	// The app gets every shared-Mac redirect of the isolation record, and the
	// launch is refused unless each points inside the fixture home
	// (_docs/16-rebuild.md → State isolation).
	const redirects = isolatedOpenEnv(
		sharedMacTemplate(REPO_ROOT),
		fixture.home,
		{
			P1_OUT: fixture.out,
			YEN_P1_RUN: token,
			ZDOTDIR: fixture.zdotdir,
		},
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

function stopCopy(app: string, pid: number): string {
	run("osascript", ["-e", `tell application "${app}" to quit`]);
	if (waitFor(() => !alive(pid), 20000)) return "applescript-quit";
	process.kill(pid, "SIGTERM");
	if (waitFor(() => !alive(pid), 10000)) return "sigterm";
	return "still-running";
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

function shellFacts(fixture: Fixture, clean: Sanitizer): Json {
	const shell = readKeyValues(join(fixture.out, "shell.txt"));
	const env = readKeyValues(join(fixture.out, "env.txt"));
	const replies = readKeyValues(join(fixture.out, "replies.txt"));
	const identity: Json = {};
	for (const name of IDENTITY_VARS)
		identity[name] = name in env ? clean(String(env[name])) : null;
	const yenVars: Json = {};
	for (const name of Object.keys(env)
		.filter((n) => n.startsWith("YEN_") && n !== "YEN_P1_RUN")
		.sort()) {
		yenVars[name] = clean(String(env[name]));
	}
	const replyText: Json = {};
	for (const [name, hex] of Object.entries(replies))
		replyText[name] = hexToText(hex);
	return {
		credential_names_seen: Object.keys(env).filter((n) =>
			CREDENTIAL_NAME.test(n),
		).length,
		environment_names: Object.keys(env).sort(),
		harness_canary_seen: CANARY in env,
		identity,
		interactive: shell.interactive === "1",
		login: shell.login === "1",
		replies: replyText,
		size: { columns: Number(shell.columns), lines: Number(shell.lines) },
		tty: clean(String(shell.tty ?? "")),
		yen_precmd_loaded: shell.yen_precmd === "1",
		yen_variables: yenVars,
		zsh_version: shell.zsh_version ?? null,
	};
}

function rawManifest(dirs: string[]): Json[] {
	const rows: Json[] = [];
	for (const dir of dirs) {
		for (const name of readdirSync(dir).sort()) {
			const path = join(dir, name);
			const data = readFileSync(path);
			rows.push({ name, bytes: data.length, sha256: sha256(data) });
		}
	}
	return rows;
}

interface RunState {
	before: Snapshot;
	pid: number;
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
			source_dmg_sha256: state.dmgSha256,
		},
		fixture: {
			config: ["confirm-close-surface = false", "window-save-state = never"],
			home: "CFFIXED_USER_HOME=<fixture-home> (synthetic, short path under /tmp), with every shared-Mac redirect of rebuild/isolation/state-isolation.json",
			persistent_sessions:
				"off: the verify copy keeps sessions only when its preference is set, and this run sets none",
			zdotdir: "ZDOTDIR=<fixture-home>/zdot with a probe-only .zshrc",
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

function operate(state: RunState): void {
	const lsof = run("lsof", ["-p", String(state.pid), "-Fn"]).stdout;
	state.executableInCopy = lsof.includes(
		`${state.app}/Contents/MacOS/yenverify`,
	);
	const window = run("osascript", [
		"-e",
		`tell application "${state.app}" to new window`,
	]);
	state.windowCreated = window.status === 0;
	state.probeDone = waitFor(
		() => existsSync(join(state.fixture.out, "done")),
		45000,
	);
	state.frontAfter = frontApp();
	state.tree = descendants(state.pid);
}

/** Every reason this run cannot stand as evidence; empty means it passed. */
function runProblems(record: Json, changed: string[]): string[] {
	const launch = record.launch as Json;
	const cleanup = record.cleanup as Json;
	const shell = record.shell as Json;
	const checks: [boolean, string][] = [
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
	return checks.filter(([ok]) => !ok).map(([, problem]) => problem);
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

function main(): void {
	const controlSeconds = argValue("--control");
	if (controlSeconds) {
		control(Number(controlSeconds));
		return;
	}
	const work = checkWorkDir(argValue("--work"));
	preflight();
	const runDir = freshDir(work, "runtime-run");
	const before = snapshotOperatorState();
	const { zigOutApp, dmgSha256 } = stageReleaseApp(work);
	const app = makeVerifyCopy(work, zigOutApp, join(runDir, "verify-copy.log"));
	const backup = join(work, `${VERIFY_DOMAIN}-${Date.now()}.plist`);
	const existed = exportDomain(backup);
	const fixture = makeFixture();
	const state: RunState = {
		before,
		pid: 0,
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
	};
	try {
		process.env[CANARY] = "1";
		state.frontBefore = frontApp();
		state.pid = launch(
			app,
			fixture,
			sha256(`${runDir}${Date.now()}`).slice(0, 16),
			runDir,
		);
		operate(state);
	} finally {
		if (state.pid) state.stoppedBy = stopCopy(app, state.pid);
		sleep(1000);
		state.prefsRestored = restoreDomain(backup, existed);
	}
	const after = snapshotOperatorState();
	const changed = diffSnapshots(before, after);
	const record = captureRecord(state, changed, after);
	// Keep the raw fixture output with the run's other raw files, and leave
	// nothing behind under /tmp.
	mustRun("/usr/bin/ditto", [fixture.out, join(runDir, "fixture-out")]);
	rmSync(fixture.home, { recursive: true, force: true });
	const text = canonicalJson(record);
	const findings = privacyFindings(text, OUTPUT, machinePrivacyContext());
	if (findings.length > 0)
		throw new Error(
			`refusing to write ${OUTPUT}: ${findings.map((f) => f.problem).join(", ")}`,
		);
	writeFileSync(join(runDir, "capture.json"), text);
	const problems = runProblems(record, changed);
	if (problems.length > 0) {
		console.error(`FAIL|runtime-capture|${problems.join("; ")} raw=${runDir}`);
		process.exit(1);
	}
	writeFileSync(join(REPO_ROOT, OUTPUT), text);
	console.log(
		`RAN|runtime-capture|pid=${state.pid} probe=1 operator_changed=0 stranded=0`,
	);
}

main();
