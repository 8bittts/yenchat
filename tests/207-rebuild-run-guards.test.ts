import {
	afterAll,
	afterEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	closeSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { guardProblems, keyScript } from "../scripts/rebuild/83-app-runtime";
import {
	fixtureEnvironment,
	SHARED_MAC_ENV,
} from "../scripts/rebuild/lib/isolated-launch";
import { OPERATOR_ROOTS } from "../scripts/rebuild/lib/operator-state";
import { singleBackendPlan } from "../scripts/rebuild/lib/run-guard";
import {
	leftovers,
	TOKEN_VARIABLE,
} from "../scripts/rebuild/lib/run-guard-leftover";
import {
	type Backend,
	configWithRequiredKeys,
	planProblems,
	planRequirements,
	type RunPlan,
	resolveReal,
} from "../scripts/rebuild/lib/run-guard-plan";
import { pidPath, procInfo } from "../scripts/rebuild/lib/run-guard-proc";
import {
	appCommandScript,
	jxaQuitScript,
	lintJxa,
	lintScript,
} from "../scripts/rebuild/lib/run-guard-script";
import { compileStub, stubApp } from "../scripts/rebuild/lib/run-guard-stub";
import {
	guardTarget,
	recordTarget,
} from "../scripts/rebuild/lib/run-guard-target";
import {
	afterWrites,
	beforeWrites,
	mutateWatched,
	quietWindow,
	removeWatched,
	sharedPaths,
	type WriteState,
} from "../scripts/rebuild/lib/run-guard-writes";
import { checkedPid, pidIn } from "./fixtures/pid";

// The run guards every harness run goes through (_docs/16-rebuild.md → Run
// guards). Each guard is proven by a mistake it must catch: a real stub
// process in a decoy bundle, a byte written to a control copy or a canary, a
// file added under a stand-in operator home, a socket or daemon left behind,
// and a plan that shares a writer or reaches the operator's home. Expected
// messages come from the rule each guard implements. No test launches an app,
// opens a window, sends an Apple Event or reads the operator's real home;
// every stub is ended by its recorded pid and every folder is removed.

setDefaultTimeout(30000);

const root = process.cwd();
const base = mkdtempSync(join(tmpdir(), "rg-"));
let binary: string | null = null;

/** The stub binary, compiled once per file into the temporary folder. */
function stubBinary(): string {
	binary ??= compileStub(base);
	return binary;
}

const apps = new Map<string, { bundle: string; executable: string }>();
function app(name: string, identifier: string) {
	const key = `${name}:${identifier}`;
	const found = apps.get(key);
	if (found) return found;
	const made = stubApp(stubBinary(), base, name, identifier);
	apps.set(key, made);
	return made;
}

interface Started {
	pid: number;
	exited: Promise<number> | null;
}
const started: Started[] = [];

async function readUntil(
	stream: ReadableStream<Uint8Array>,
	done: (text: string) => boolean,
): Promise<string> {
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	let text = "";
	while (!done(text)) {
		const { value, done } = await reader.read();
		if (done) break;
		text += decoder.decode(value);
	}
	reader.releaseLock();
	return text;
}

const isReady = (text: string) => text.includes("ready\n");
// A daemon's parent prints the child's pid and the child prints "ready", in either order.
const isDaemonReady = (text: string) => isReady(text) && /^\d+$/m.test(text);

/** Start an executable by path, wait for its "ready" line, and record its pid. */
async function start(
	executable: string,
	args: string[] = [],
	env: Record<string, string> = {},
	done: (text: string) => boolean = isReady,
): Promise<{ pid: number; output: string }> {
	const proc = Bun.spawn([executable, ...args], {
		stdout: "pipe",
		stderr: "ignore",
		env: { PATH: "/usr/bin:/bin", NODE_ENV: "test", ...env },
	});
	started.push({ pid: proc.pid, exited: proc.exited });
	const output = await readUntil(proc.stdout, done);
	return { pid: proc.pid, output };
}

/** Record a pid this test did not spawn directly (a reparented daemon). */
function adopt(pid: number): void {
	started.push({ pid: checkedPid(pid), exited: null });
}

async function waitUntil(check: () => boolean, ms = 5000): Promise<boolean> {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (check()) return true;
		await Bun.sleep(25);
	}
	return check();
}

async function end(entry: Started): Promise<void> {
	try {
		process.kill(entry.pid, "SIGKILL");
	} catch {
		// already gone
	}
	if (entry.exited) await entry.exited;
	else await waitUntil(() => procInfo(entry.pid) === null);
}

afterEach(async () => {
	while (started.length > 0) await end(started.pop() as Started);
});

function folder(...parts: string[]): string {
	const path = join(base, ...parts);
	mkdirSync(path, { recursive: true });
	return path;
}

function cleanUp(path: string): void {
	rmSync(path, { recursive: true, force: true });
}

afterAll(() => cleanUp(base));

const shared = { sharedMac: true };

describe("the target guard refuses every process but the recorded copy", () => {
	test("accepts the stub it launched and records its bundle, identifier, signature and start time", async () => {
		const intended = app("Intended", "org.example.runguard.intended");
		const { pid } = await start(intended.executable);
		const record = recordTarget(pid, intended.bundle, shared);
		expect(record.bundle).toBe(realpathSync(intended.bundle));
		expect(record.executable).toBe(realpathSync(intended.executable));
		expect(record.bundle_identifier).toBe("org.example.runguard.intended");
		expect(record.signing).toEqual({
			identifier: "org.example.runguard.intended",
			team: null,
		});
		expect(record.start).toMatch(/^\d+\.\d{6}$/);
		expect(guardTarget(record, intended.bundle, shared)).toEqual(record);
	});

	test("refuses the installed app before it looks at a process", async () => {
		const intended = app("Intended", "org.example.runguard.intended");
		const { pid } = await start(intended.executable);
		const home = join(base, "operator-home");
		expect(() =>
			recordTarget(pid, "/Applications/YEN.app", { sharedMac: true, home }),
		).toThrow("refusing the installed app /Applications/YEN.app");
		expect(() =>
			recordTarget(pid, `${home}/Applications/YEN.app`, {
				sharedMac: false,
				home,
			}),
		).toThrow(`refusing the installed app ${home}/Applications/YEN.app`);
	});

	test("refuses the release identifier on a shared Mac and accepts it on a guest", async () => {
		const release = app("Release", "com.yenchat.yen");
		const { pid } = await start(release.executable);
		expect(() => recordTarget(pid, release.bundle, shared)).toThrow(
			"carries the release identifier com.yenchat.yen on a shared Mac",
		);
		expect(
			recordTarget(pid, release.bundle, { sharedMac: false }).bundle_identifier,
		).toBe("com.yenchat.yen");
	});

	test("refuses the pid of a decoy bundle with another identifier", async () => {
		const intended = app("Intended", "org.example.runguard.intended");
		const decoy = app("Decoy", "org.example.runguard.decoy");
		const real = await start(intended.executable);
		const fake = await start(decoy.executable);
		expect(() => recordTarget(fake.pid, intended.bundle, shared)).toThrow(
			`pid ${fake.pid} runs ${realpathSync(decoy.executable)}, not the main executable of ${realpathSync(intended.bundle)}`,
		);
		const record = recordTarget(real.pid, intended.bundle, shared);
		expect(() => guardTarget(record, decoy.bundle, shared)).toThrow(
			`the step names ${realpathSync(decoy.bundle)}, but the harness recorded ${record.bundle}`,
		);
	});

	test("refuses a pid that belongs to another process", async () => {
		const intended = app("Intended", "org.example.runguard.intended");
		const proc = Bun.spawn(["/bin/sleep", "30"], { stdout: "ignore" });
		started.push({ pid: proc.pid, exited: proc.exited });
		await waitUntil(() => pidPath(proc.pid) === "/bin/sleep");
		expect(() => recordTarget(proc.pid, intended.bundle, shared)).toThrow(
			`pid ${proc.pid} runs /bin/sleep, not the main executable of`,
		);
	});

	test("refuses a pid whose executable changed since it was recorded", async () => {
		const intended = app("Intended", "org.example.runguard.intended");
		const { pid } = await start(intended.executable);
		const record = recordTarget(pid, intended.bundle, shared);
		process.kill(pid, "SIGUSR1");
		expect(await waitUntil(() => pidPath(pid) === "/bin/sleep")).toBe(true);
		expect(procInfo(pid)?.start).toBe(record.start);
		expect(() => guardTarget(record, intended.bundle, shared)).toThrow(
			`pid ${pid} runs /bin/sleep, not the main executable of ${record.bundle}`,
		);
	});

	test("refuses a recorded pid whose start time differs", async () => {
		const intended = app("Intended", "org.example.runguard.intended");
		const { pid } = await start(intended.executable);
		const record = recordTarget(pid, intended.bundle, shared);
		expect(() =>
			guardTarget({ ...record, start: "1.000000" }, intended.bundle, shared),
		).toThrow(`pid ${pid} changed since it was recorded: start`);
	});

	test("refuses a bundle re-signed with another identifier", async () => {
		const bundle = app("Resigned", "org.example.runguard.resigned");
		const { pid } = await start(bundle.executable);
		const record = recordTarget(pid, bundle.bundle, shared);
		const sign = spawnSync("codesign", [
			"-s",
			"-",
			"-f",
			"-i",
			"org.example.runguard.other",
			bundle.bundle,
		]);
		expect(sign.status).toBe(0);
		expect(() => guardTarget(record, bundle.bundle, shared)).toThrow(
			/changed since it was recorded: .*signing/,
		);
	});

	test("refuses a pid that is not running", async () => {
		const intended = app("Intended", "org.example.runguard.intended");
		const { pid } = await start(intended.executable);
		const record = recordTarget(pid, intended.bundle, shared);
		await end(started.pop() as Started);
		expect(() => guardTarget(record, intended.bundle, shared)).toThrow(
			`pid ${pid} is not running`,
		);
	});
});

describe("scripts address only the recorded pid", () => {
	const target = { pid: 4242, bundle: "/Users/dev/verify/YENVerify.app" };
	const ref = "(first process whose unix id is 4242)";

	function refused(text: string, reason: string): void {
		expect(lintScript(text, target)).not.toEqual([]);
		expect(lintScript(text, target).join("; ")).toContain(reason);
	}

	test("every built script addresses the target alone and passes the lint", () => {
		expect(jxaQuitScript(target)).toBe("Application(4242).quit()");
		expect(lintJxa(jxaQuitScript(target), target)).toEqual([]);
		const quit = appCommandScript(target, "quit");
		expect(quit).toBe(
			`tell application "${target.bundle}" to if it is running then quit`,
		);
		expect(lintScript(quit, target)).toEqual([]);
		expect(
			lintScript(`-- process "yen" is never named\n${quit}`, target),
		).toEqual([]);
	});

	test("refuses a process addressed by name or by another filter", () => {
		const reason =
			"addresses a process by name or by a filter other than its unix id";
		refused(
			'tell application "System Events" to click button 1 of window 1 of process "yen"',
			reason,
		);
		refused(
			'tell application "System Events" to click button 1 of window 1 of application process "YEN"',
			reason,
		);
		refused(
			'tell application "System Events" to get every process whose name is "yen"',
			reason,
		);
		refused(
			'tell application "System Events" to get first process whose bundle identifier is "com.yenchat.yen"',
			reason,
		);
	});

	test("refuses an application addressed by name", () => {
		refused(
			'tell application "YEN" to quit',
			'addresses the application "YEN" by name',
		);
		refused(
			'tell app "yenverify" to quit',
			'addresses the application "yenverify" by name',
		);
	});

	test("refuses an application addressed by bundle identifier", () => {
		refused(
			'tell application id "com.yenchat.yenverify" to quit',
			"addresses an application by bundle identifier",
		);
	});

	test("refuses a process reference stored in a variable", () => {
		refused(
			`tell application "System Events"\n\tset p to ${ref}\n\tclick button 1 of window 1 of p\nend tell`,
			"stores a process reference in a variable with `set`",
		);
		refused(
			`tell application "System Events"\n\tcopy ${ref} to p\nend tell`,
			"stores a process reference in a variable with `copy`",
		);
		refused(
			`tell application "System Events"\n\tget a reference to window 1 of ${ref}\nend tell`,
			"stores a reference with `a reference to`",
		);
	});

	test("refuses a tell block on the process reference", () => {
		refused(
			`tell application "System Events"\n\ttell ${ref}\n\t\tclick button 1 of window 1\n\tend tell\nend tell`,
			"tells a process reference as a block",
		);
	});

	test("refuses a script that names another pid", () => {
		refused(
			'tell application "System Events" to click button 1 of window 1 of (first process whose unix id is 999)',
			"addresses pid 999, not the target pid 4242",
		);
	});

	test("refuses a process filter that also matches another process", () => {
		refused(
			'tell application "System Events" to click button 1 of window 1 of (first process whose unix id is 4242 or name is "yen")',
			"",
		);
	});

	test("refuses an application path other than the guarded bundle", () => {
		refused(
			'tell application "/Users/dev/other/YENVerify.app" to quit',
			"addresses the application at /Users/dev/other/YENVerify.app, not the guarded bundle",
		);
		refused(
			'tell application "/Applications/YEN.app" to quit',
			"addresses the application at /Applications/YEN.app, not the guarded bundle",
		);
	});

	test("refuses a JXA application addressed by name or identifier", () => {
		expect(lintJxa("Application(4242).quit()", target)).toEqual([]);
		expect(lintJxa("Application('YEN').quit()", target)).toEqual([
			"addresses Application('YEN'), not the target pid",
		]);
		expect(
			lintJxa('Application("com.yenchat.yenverify").quit()', target),
		).toEqual([
			'addresses Application("com.yenchat.yenverify"), not the target pid',
		]);
		expect(lintJxa("Application(999).quit()", target)).toEqual([
			"addresses Application(999), not the target pid",
		]);
	});
});

describe("the write guard names every changed path", () => {
	const roots = OPERATOR_ROOTS;

	function setup(name: string) {
		const fixture = folder(name, "fx");
		writeFileSync(join(fixture, "config.yen"), "auto-update = off\n");
		const home = folder(name, "home");
		mkdirSync(join(home, ".config/yen"), { recursive: true });
		writeFileSync(join(home, ".config/yen/config.yen"), "# stand-in\n");
		writeFileSync(join(home, ".zshrc"), "# stand-in\n");
		const control = join(base, name, "fx-control-tok");
		const canaryDirs = {
			"fixed-paths": folder(name, "tmp"),
			"temporary-files": folder(name, "T"),
		};
		const paths = sharedPaths(canaryDirs["temporary-files"]);
		const state = beforeWrites({
			fixtures: [{ home: fixture, control }],
			token: "tok",
			canaryDirs,
			sharedPaths: paths,
			operatorHome: home,
			operatorRoots: roots,
		});
		return { fixture, home, control, canaryDirs, state };
	}

	test("writes inside the run's own fixture pass, with every snapshot counted", () => {
		const { fixture, state } = setup("w-clean");
		writeFileSync(join(fixture, "config.yen"), "auto-update = off\nchanged\n");
		writeFileSync(join(fixture, "new-file"), "run output\n");
		const report = afterWrites(state);
		expect(report.problems).toEqual([]);
		expect(report.control_entries).toBe(2);
		expect(report.canary_entries).toBe(4);
		expect(report.operator_entries).toBeGreaterThanOrEqual(roots.length);
		removeWatched(state);
		expect(existsSync(state.controls[0]?.path as string)).toBe(false);
	});

	test("one byte written to the control fixture fails and names the file", () => {
		const { control, state } = setup("w-control");
		appendFileSync(join(control, "config.yen"), "!");
		expect(afterWrites(state).problems).toEqual([
			`control fixture changed: ${join(control, "config.yen")}`,
		]);
	});

	test("one byte written to a canary fails and names the canary", () => {
		const { canaryDirs, state } = setup("w-canary");
		const canary = join(
			realpathSync(canaryDirs["temporary-files"]),
			"yen-run-guard-canary-tok/canary",
		);
		appendFileSync(canary, "!");
		expect(afterWrites(state).problems).toEqual([
			`canary (temporary-files) changed: ${canary}`,
		]);
	});

	test("a file added under a hashed operator root fails and names the file", () => {
		const { home, state } = setup("w-operator");
		writeFileSync(join(home, ".config/yen/added.txt"), "x");
		expect(afterWrites(state).problems).toEqual([
			"operator root changed: $HOME/.config/yen/added.txt",
		]);
	});

	test("a change during the quiet window refuses the run", async () => {
		const home = folder("w-quiet", "home");
		writeFileSync(join(home, ".zshrc"), "# stand-in\n");
		expect(quietWindow(home, roots, 0.2)).toEqual([]);
		const writer = Bun.spawn([
			"/bin/sh",
			"-c",
			`sleep 0.3; printf x >> '${join(home, ".zshrc")}'`,
		]);
		started.push({ pid: writer.pid, exited: writer.exited });
		expect(quietWindow(home, roots, 1.5)).toEqual([".zshrc"]);
	});
});

describe("the leftover guard finds what a run left behind", () => {
	function options(
		fixture: string,
		extra: Partial<Parameters<typeof leftovers>[0]> = {},
	) {
		return {
			bundles: [app("Intended", "org.example.runguard.intended").bundle],
			fixtures: [fixture],
			socketDirs: [fixture],
			harnessPid: process.pid,
			started: [],
			token: "leftover-token",
			...extra,
		};
	}

	test("a clean run leaves nothing and counts the processes it checked", () => {
		const fixture = folder("l-clean", "fx");
		const report = leftovers(options(fixture));
		expect(report.problems).toEqual([]);
		expect(report.processes).toBeGreaterThan(0);
		expect(report.scanned_dirs).toBe(1);
	});

	test("a stub left running fails by its executable, its parent and its recorded pid", async () => {
		const fixture = folder("l-stub", "fx");
		const intended = app("Intended", "org.example.runguard.intended");
		const { pid } = await start(intended.executable);
		const info = procInfo(pid);
		const problems = leftovers(
			options(fixture, { started: [{ pid, start: info?.start as string }] }),
		).problems;
		expect(problems).toContain(
			`process ${pid} runs ${realpathSync(intended.executable)}, inside ${realpathSync(intended.bundle)}`,
		);
		expect(problems).toContain(
			`process ${pid} (${realpathSync(intended.executable)}) descends from the harness`,
		);
		expect(problems).toContain(
			`process ${pid} started by the run is still running`,
		);
	});

	test("a socket file left behind fails and names it", async () => {
		const fixture = folder("l-sock", "fx");
		const socket = join(folder("l-sock", "fx", "zmx"), "s.sock");
		const intended = app("Intended", "org.example.runguard.intended");
		await start(intended.executable, ["--socket", socket]);
		await end(started.pop() as Started);
		expect(leftovers(options(fixture)).problems).toEqual([
			`socket ${socket} was left behind`,
		]);
	});

	test("a socket a live process holds fails and names the process", async () => {
		const fixture = folder("l-held", "fx");
		const socket = join(folder("l-held", "fx", "zmx"), "s.sock");
		const intended = app("Intended", "org.example.runguard.intended");
		const { pid } = await start(intended.executable, ["--socket", socket]);
		expect(leftovers(options(fixture)).problems).toContain(
			`socket ${socket} is held by process ${pid}`,
		);
	});

	test("a reparented daemon stand-in that carries the run token fails", async () => {
		const fixture = folder("l-daemon", "fx");
		const decoy = app("Daemon", "org.example.runguard.daemon");
		const token = `daemon-${process.pid}-${Date.now()}`;
		const { output } = await start(
			decoy.executable,
			["--daemon"],
			{ [TOKEN_VARIABLE]: token },
			isDaemonReady,
		);
		const child = Number(/^(\d+)$/m.exec(output)?.[1]);
		expect(child).toBeGreaterThan(0);
		adopt(child);
		expect(await waitUntil(() => procInfo(child)?.ppid === 1)).toBe(true);
		const problems = leftovers(
			options(fixture, { bundles: [], token }),
		).problems;
		expect(problems).toEqual([`process ${child} carries the run token`]);
	});

	test("a reparented platform binary working in the fixture fails", async () => {
		const fixture = folder("l-cwd", "fx");
		// The sleep gets no copy of the pipe, so the shell's output ends when it exits.
		const shell = Bun.spawn(
			["/bin/sh", "-c", "/bin/sleep 60 >/dev/null 2>&1 & echo $!"],
			{
				cwd: fixture,
				stdout: "pipe",
			},
		);
		const child = pidIn(await new Response(shell.stdout).text());
		await shell.exited;
		adopt(child);
		expect(await waitUntil(() => procInfo(child)?.ppid === 1)).toBe(true);
		expect(leftovers(options(fixture)).problems).toEqual([
			`process ${child} works in ${realpathSync(fixture)}, inside ${realpathSync(fixture)}`,
		]);
	});

	test("a held lock file fails and an unheld one does not", () => {
		const fixture = folder("l-lock", "fx");
		const lock = join(folder("l-lock", "fx", "state"), "sessions.lock");
		writeFileSync(lock, "");
		expect(leftovers(options(fixture)).problems).toEqual([]);
		const fd = openSync(lock, "r");
		try {
			expect(leftovers(options(fixture)).problems).toEqual([
				`lock file ${lock} is held by process ${process.pid}`,
			]);
		} finally {
			closeSync(fd);
		}
	});
});

describe("the plan guard refuses a plan before anything starts", () => {
	const template = SHARED_MAC_ENV;
	const needs = planRequirements("shared_mac");

	function backend(dir: string, name: string, pty: string): Backend {
		const home = folder(dir, name);
		const env = fixtureEnvironment(template, home);
		const config = env.YEN_CONFIG_PATH as string;
		mkdirSync(join(config, ".."), { recursive: true });
		writeFileSync(
			config,
			configWithRequiredKeys("# fixture\n", needs.configKeys),
		);
		const sessions = env.YEN_SESSIONS_DIR as string;
		return {
			name,
			bundle: join(base, dir, `${name}.app`),
			fixture_home: home,
			config,
			session_dir: sessions,
			ptys: [pty],
			session_sockets: [join(sessions, "s.sock")],
			provider_logs: [join(home, ".claude/projects/a.jsonl")],
			env,
		};
	}

	function plan(dir: string): RunPlan {
		return {
			host: "shared_mac",
			operator_home: folder(dir, "operator-home"),
			backends: [
				backend(dir, "reference", "/dev/ttys900"),
				backend(dir, "candidate", "/dev/ttys901"),
			],
		};
	}

	const [reference, candidate] = [0, 1];
	function at(p: RunPlan, i: number): Backend {
		return p.backends[i] as Backend;
	}

	test("a plan with separate writers inside each fixture passes", () => {
		expect(planProblems(plan("p-clean"), needs)).toEqual([]);
		expect(
			configWithRequiredKeys("auto-update = on\n", { "auto-update": "off" }),
		).toBe("auto-update = on\nauto-update = off\n");
	});

	test("two backends writing one PTY are refused", () => {
		const p = plan("p-pty");
		at(p, candidate).ptys = ["/dev/ttys900"];
		expect(planProblems(p, needs)).toEqual([
			"backends reference and candidate both write /dev/ttys900 (PTY, PTY)",
		]);
	});

	test("two backends writing one session socket are refused", () => {
		const p = plan("p-sock");
		const socket = at(p, reference).session_sockets[0] as string;
		at(p, candidate).session_sockets = [socket];
		expect(planProblems(p, needs)).toContain(
			`backends reference and candidate both write ${resolveReal(socket)} (session socket, session socket)`,
		);
	});

	test("two backends writing one or nested session folders are refused", () => {
		const p = plan("p-dir");
		const dir = at(p, reference).session_dir;
		at(p, candidate).session_dir = dir;
		expect(planProblems(p, needs)).toContain(
			`backends reference and candidate both write ${resolveReal(dir)} (session folder, session folder)`,
		);
		at(p, candidate).session_dir = join(dir, "inner");
		expect(planProblems(p, needs)).toContain(
			`backends reference and candidate both write ${resolveReal(join(dir, "inner"))} (session folder, session folder)`,
		);
	});

	test("a fixture path that leaves its root through a symlink is refused", () => {
		const p = plan("p-link");
		const ref = at(p, reference);
		symlinkSync(folder("p-link", "elsewhere"), join(ref.fixture_home, "logs"));
		const log = join(ref.fixture_home, "logs/claude.jsonl");
		ref.provider_logs = [log];
		expect(planProblems(p, needs)).toEqual([
			`reference: provider log ${log} resolves outside the fixture home`,
		]);
	});

	test("a provider log in the operator's home is refused", () => {
		const p = plan("p-provider");
		const log = join(p.operator_home, ".claude/projects/a.jsonl");
		at(p, reference).provider_logs = [log];
		expect(planProblems(p, needs)).toEqual([
			`reference: provider log ${log} resolves into the operator's home`,
			`reference: provider log ${log} resolves outside the fixture home`,
		]);
	});

	test("a token reader linked into the operator's home is refused", () => {
		const p = plan("p-token");
		const ref = at(p, reference);
		symlinkSync(
			folder("p-token", "operator-home", ".codex"),
			join(ref.fixture_home, "tokens"),
		);
		const reader = join(ref.fixture_home, "tokens/sessions.json");
		ref.provider_logs = [reader];
		expect(planProblems(p, needs)).toContain(
			`reference: provider log ${reader} resolves into the operator's home`,
		);
	});

	test("a fixture config that includes a file outside the fixture home is refused", () => {
		const p = plan("p-include");
		const ref = at(p, reference);
		const config = ref.config;
		const decoy = join(folder("p-include", "shared"), "include");
		writeFileSync(decoy, "font-size = 23\n");
		const inside = join(ref.fixture_home, "include");
		writeFileSync(inside, "font-size = 17\n");
		const base = readFileSync(config, "utf8");
		writeFileSync(config, `${base}config-file = ${inside}\n`);
		expect(planProblems(p, needs)).toEqual([]);
		writeFileSync(config, `${base}config-file = "${decoy}"\n`);
		expect(planProblems(p, needs)).toEqual([
			`reference: config-file ${decoy} in ${config} resolves outside the fixture home`,
		]);
		writeFileSync(
			config,
			`${base}config-file = ?${relative(dirname(config), decoy)}\n`,
		);
		expect(planProblems(p, needs)).toEqual([
			`reference: config-file ${decoy} in ${config} resolves outside the fixture home`,
		]);
		writeFileSync(inside, `config-file = ${decoy}\n`);
		writeFileSync(config, `${base}config-file = ${inside}\n`);
		expect(planProblems(p, needs)).toEqual([
			`reference: config-file ${decoy} in ${inside} resolves outside the fixture home`,
		]);
		const { HOME: _, ...noHome } = ref.env;
		ref.env = noHome;
		writeFileSync(config, `${base}config-file = ~/.config/yen/extra\n`);
		expect(planProblems(p, needs)).toContain(
			`reference: config-file ${join(p.operator_home, ".config/yen/extra")} in ${config} resolves outside the fixture home`,
		);
	});

	test("a config line without an equals sign is not read as a config-file", () => {
		const p = plan("p-include-noeq");
		const ref = at(p, reference);
		const decoy = join(folder("p-include-noeq", "shared"), "include");
		writeFileSync(decoy, "font-size = 23\n");
		writeFileSync(
			join(dirname(ref.config), "config-fileX"),
			`config-file = ${decoy}\n`,
		);
		const base = readFileSync(ref.config, "utf8");
		writeFileSync(ref.config, `${base}config-fileX\n`);
		expect(planProblems(p, needs)).toEqual([]);
	});

	test("a fixture config that does not turn the update feed off is refused", () => {
		const p = plan("p-feed");
		const config = at(p, reference).config;
		writeFileSync(
			config,
			"auto-update = off\nwindow-save-state = never\nauto-update = on\n",
		);
		expect(planProblems(p, needs)).toEqual([
			`reference: config ${config} does not set auto-update = off`,
		]);
		writeFileSync(config, "window-save-state = never\n");
		expect(planProblems(p, needs)).toEqual([
			`reference: config ${config} does not set auto-update = off`,
		]);
	});

	test("a file the fixture config includes cannot turn the update feed on", () => {
		const p = plan("p-include-feed");
		const { config, fixture_home } = at(p, reference);
		const extra = join(fixture_home, "extra");
		writeFileSync(
			config,
			`${readFileSync(config, "utf8")}config-file = ${extra}\n`,
		);
		writeFileSync(extra, "auto-update = download\n");
		expect(planProblems(p, needs)).toEqual([
			`reference: config-file ${extra} does not keep auto-update = off`,
		]);
		writeFileSync(extra, "auto-update = off\nfont-size = 17\n");
		expect(planProblems(p, needs)).toEqual([]);
	});

	test("a fixture home that holds the operator's home is refused", () => {
		const p = plan("p-parent");
		const ref = at(p, reference);
		p.operator_home = folder("p-parent", "reference", "operator");
		expect(planProblems(p, needs)).toEqual([
			`reference: fixture home ${ref.fixture_home} and the operator's home overlap`,
		]);
	});

	test("a link to the installed app is refused", () => {
		const p = plan("p-installed");
		const installed = folder(
			"p-installed",
			"operator-home",
			"Applications/YEN.app",
		);
		const link = join(base, "p-installed", "Copy.app");
		symlinkSync(installed, link);
		at(p, candidate).bundle = link;
		expect(planProblems(p, needs)).toEqual([
			`candidate: bundle ${link} is the installed app`,
		]);
	});

	test("an environment missing a shared-Mac variable is refused", () => {
		const p = plan("p-env");
		const { XDG_STATE_HOME: _, ...rest } = at(p, reference).env;
		at(p, reference).env = rest;
		expect(planProblems(p, needs)).toEqual([
			"reference: XDG_STATE_HOME is not set",
		]);
		const guest: RunPlan = { ...p, host: "vm" };
		expect(planProblems(guest, planRequirements("vm"))).toEqual([]);
	});

	test("a shared-Mac variable outside the fixture home is refused", () => {
		const p = plan("p-outside");
		at(p, reference).env.HOME = "/Users/dev";
		expect(planProblems(p, needs)).toEqual([
			"reference: env HOME /Users/dev resolves outside the fixture home",
			"reference: HOME points outside the fixture home",
		]);
	});
});

describe("one entry point runs every guard", () => {
	const cli = join(root, "scripts/rebuild/15-run-guard.ts");

	function runCli(args: string[]) {
		const result = spawnSync(process.execPath, [cli, ...args], {
			cwd: root,
			encoding: "utf8",
			env: { PATH: process.env.PATH ?? "/usr/bin:/bin", NODE_ENV: "test" },
		});
		return {
			status: result.status,
			stdout: result.stdout,
			stderr: result.stderr,
		};
	}

	function planFile(dir: string, config: string): string {
		const home = folder(dir, "fx");
		const env = fixtureEnvironment(SHARED_MAC_ENV, home);
		const configPath = env.YEN_CONFIG_PATH as string;
		mkdirSync(join(configPath, ".."), { recursive: true });
		writeFileSync(configPath, config);
		const plan: RunPlan = {
			host: "shared_mac",
			operator_home: folder(dir, "home"),
			backends: [
				{
					name: "reference",
					bundle: join(base, dir, "Reference.app"),
					fixture_home: home,
					config: configPath,
					session_dir: env.YEN_SESSIONS_DIR as string,
					ptys: [],
					session_sockets: [],
					provider_logs: [],
					env,
				},
			],
		};
		const path = join(base, dir, "plan.json");
		writeFileSync(path, JSON.stringify(plan));
		return path;
	}

	test("the CLI prints receipts, and after fails on a mutated canary and names it", () => {
		const config = "auto-update = off\nwindow-save-state = never\n";
		const plan = planFile("c-ok", config);
		const check = runCli(["check-plan", "--plan", plan]);
		expect(check.stdout).toBe(
			"RAN|run-guard|check-plan backends=1 ptys=0 sockets=0 provider_logs=0 problems=0\n",
		);
		expect(check.status).toBe(0);

		const clean = join(base, "c-ok", "clean.json");
		const temporary = folder("c-ok", "T");
		const before = runCli([
			"before",
			"--plan",
			plan,
			"--state",
			clean,
			"--temporary-dir",
			temporary,
		]);
		expect(before.status).toBe(0);
		expect(before.stdout).toMatch(
			/^RAN\|run-guard\|before backends=1 control_entries=\d+ canaries=2 shared_paths=1 operator_entries=\d+ host=shared_mac\n$/,
		);
		const after = runCli(["after", "--state", clean]);
		expect(after.stderr).toBe("");
		expect(after.status).toBe(0);
		expect(after.stdout).toMatch(/^RAN\|run-guard\|after .* problems=0\n$/);

		const dirty = join(base, "c-ok", "dirty.json");
		expect(
			runCli([
				"before",
				"--plan",
				plan,
				"--state",
				dirty,
				"--temporary-dir",
				temporary,
			]).status,
		).toBe(0);
		expect(
			runCli(["mutate", "--state", dirty, "--what", "canary"]).stdout,
		).toBe("RAN|run-guard|mutate what=canary bytes=1\n");
		const failed = runCli(["after", "--state", dirty]);
		expect(failed.status).toBe(1);
		expect(failed.stderr).toMatch(
			/^FAIL\|run-guard\|after\|canary \(fixed-paths\) changed: \S+\/yen-run-guard-canary-[0-9a-f]{16}\/canary\n$/,
		);
		const leftover = JSON.parse(readFileSync(dirty, "utf8")) as {
			writes: { canaries: { path: string }[] };
		};
		for (const canary of leftover.writes.canaries)
			expect(existsSync(canary.path)).toBe(false);

		const bad = planFile("c-bad", "window-save-state = never\n");
		const refused = runCli(["check-plan", "--plan", bad]);
		expect(refused.status).toBe(1);
		expect(refused.stderr).toContain(
			"FAIL|run-guard|check-plan|reference: config",
		);
		expect(refused.stderr).toContain("does not set auto-update = off");
		expect(
			runCli(["after", "--state", join(base, "c-bad", "none.json")]).stderr,
		).toContain("no state file");
	});
});

describe("the options of the guard's entry point", () => {
	const cli = join(root, "scripts/rebuild/15-run-guard.ts");

	/** `before` on a clean plan, with TMPDIR at a folder of its own. */
	function before(dir: string, ...options: string[]) {
		const plan = singleBackendPlan(
			"candidate",
			join(base, dir, "Candidate.app"),
			folder(dir, "fx"),
			folder(dir, "home"),
		);
		const planFile = join(base, dir, "plan.json");
		const state = join(base, dir, "state.json");
		writeFileSync(planFile, JSON.stringify(plan));
		const args = ["before", "--plan", planFile, "--state", state, ...options];
		const result = spawnSync(process.execPath, [cli, ...args], {
			cwd: root,
			encoding: "utf8",
			env: {
				PATH: process.env.PATH ?? "/usr/bin:/bin",
				NODE_ENV: "test",
				TMPDIR: folder(dir, "moved"),
			},
		});
		return { state, status: result.status, stderr: result.stderr };
	}

	test("the canary stands in Foundation's temporary folder, which TMPDIR does not move", () => {
		const temporary = folder("e-canary", "T");
		const { state, stderr } = before("e-canary", "--temporary-dir", temporary);
		expect(stderr).toBe("");
		const { writes } = JSON.parse(readFileSync(state, "utf8")) as {
			writes: WriteState;
		};
		const canary = writes.canaries.find((c) => c.label === "temporary-files");
		expect(dirname(String(canary?.path))).toBe(realpathSync(temporary));
		removeWatched(writes);
	});

	test("a quiet window that is no number of seconds is refused, not skipped", () => {
		const temporary = folder("e-quiet", "T");
		const run = before(
			"e-quiet",
			"--temporary-dir",
			temporary,
			"--quiet",
			"1m",
		);
		expect(run.status).toBe(1);
		expect(run.stderr).toContain("--quiet needs a number of seconds");
		expect(existsSync(run.state)).toBe(false);
	});
});

describe("83-app-runtime.ts runs through the guards", () => {
	test("83-app-runtime.ts cannot launch, key, quit or record without the guards", () => {
		const source = readFileSync(
			join(root, "scripts/rebuild/83-app-runtime.ts"),
			"utf8",
		);
		const oneRun = source.slice(source.indexOf("async function oneRun"));
		const runOrder = [
			"guardSession(ctx, i, fixture)",
			"observe(ctx, state, fixture, runDir, variant)",
			"stopCopy(state, ctx.app)",
			"guardAfterRun(session)",
			"guardProblems(guard)",
			"throw new Error(`run ${i}: ${problems.join",
		];
		const at = runOrder.map((needle) => oneRun.indexOf(needle));
		expect(at.every((p) => p >= 0)).toBe(true);
		expect([...at].sort((a, b) => a - b)).toEqual(at);
		const inOrder = (from: string, needles: string[]) => {
			const start = source.indexOf(from);
			expect(start, from).toBeGreaterThan(0);
			const body = source.slice(start, source.indexOf("\n}\n", start));
			const places = needles.map((needle) => body.indexOf(needle));
			expect(places.every((p) => p >= 0)).toBe(true);
			expect([...places].sort((a, b) => a - b)).toEqual(places);
		};
		inOrder("async function observe", [
			"await firstWindow(",
			"await scrollStep(",
			"await keyStep(",
		]);
		inOrder("function guardSession", [
			"beforeRun(",
			'singleBackendPlan("measured", ctx.app, fixture.home, homedir())',
		]);
		inOrder("async function launchToWindow", [
			"launch(state.session, ctx, fixture, runDir, keys)",
		]);
		inOrder("async function firstWindow", [
			"await launchToWindow(",
			"recordStarted(state.session, pid)",
			"recordTarget(pid, ctx.app, TARGET_OPTIONS)",
		]);
		inOrder("async function keyStep", [
			'onlyCopy(ctx, pid, "before the keys")',
			"const refused = refusal(state, ctx.app);",
			"keyScript(scriptTarget(state.target))",
		]);
		inOrder("async function splitStep", [
			"const refused = refusal(state, ctx.app);",
			"appCommandScript(scriptTarget(state.target), split)",
			"mustRun(ctx.probe",
		]);
		const main = source.slice(source.indexOf("async function main"));
		expect(main.indexOf("allRuns(contexts")).toBeGreaterThan(0);
		expect(main.indexOf("allRuns(contexts")).toBeLessThan(
			main.indexOf("writeRunFile("),
		);
		const stop = source.slice(source.indexOf("async function stopCopy"));
		expect(stop.indexOf("const second = refusal(state, app);")).toBeLessThan(
			stop.indexOf('process.kill(pid, "SIGTERM")'),
		);
		expect(source).toContain("jxaQuitScript(scriptTarget(state.target))");
		expect(source).not.toMatch(/Application\(\$\{pid\}\)/);
		expect(source).toContain('onlyCopy(ctx, pid, "before the keys")');
	});

	test("the key sender's script is the guarded path tell, and a run guard problem fails the run", () => {
		const target = { pid: 4242, bundle: "/Users/dev/work/YENVerify.app" };
		const script = keyScript(target);
		expect(script).toBe(
			'tell application "/Users/dev/work/YENVerify.app" to if it is running then send key "a" to terminal 1 of window 1',
		);
		expect(lintScript(script, target)).toEqual([]);
		expect(() =>
			keyScript({ ...target, bundle: '/Users/dev/a"b.app' }),
		).toThrow("a bundle path with a quote cannot be addressed");
		const report = (problems: string[]) =>
			({ passed: problems.length === 0, problems }) as unknown as Parameters<
				typeof guardProblems
			>[0];
		expect(
			guardProblems(
				report([
					"operator root changed: $HOME/.config/yen/config.yen",
					"canary (fixed-paths) changed: /x/canary",
				]),
			),
		).toEqual([
			"run guard: operator root changed: $HOME/.config/yen/config.yen",
			"run guard: canary (fixed-paths) changed: /x/canary",
		]);
	});
});

describe("the script lint is an allow-list", () => {
	const target = { pid: 4242, bundle: "/Users/dev/verify/YENVerify.app" };
	const se = 'tell application "System Events" to ';

	function refused(text: string, reason: string): void {
		expect(lintScript(text, target).join("; ")).toContain(reason);
	}

	test("refuses keystrokes and key codes sent to the frontmost app", () => {
		refused(`${se}keystroke "a"`, "uses the global verb `keystroke`");
		refused(`${se}key code 53`, "uses the global verb `key code`");
		refused(`${se}key down shift`, "uses the global verb `key down`");
		refused(`${se}key up shift`, "uses the global verb `key up`");
	});

	test("refuses a click at screen coordinates", () => {
		refused(`${se}click at {10, 10}`, "uses the global verb `click at`");
	});

	test("refuses shell, script, URL and raw event escapes", () => {
		refused('do shell script "true"', "uses the global verb `do shell script`");
		refused('run script "1"', "uses the global verb `run script`");
		refused(
			'load script "/Users/dev/x.scpt"',
			"uses the global verb `load script`",
		);
		refused(
			'open location "https://example.com"',
			"uses the global verb `open location`",
		);
		refused(`${se}«event aevtquit»`, "uses a raw Apple Event code");
	});

	test("refuses launch", () => {
		refused(
			`tell application "${target.bundle}" to launch`,
			"uses the global verb `launch`",
		);
	});

	test("refuses an application named by a variable or an expression", () => {
		const reason = "addresses an application by a variable or an expression";
		refused('set n to "YEN"\ntell application n to quit', reason);
		refused(
			"tell application (path to frontmost application as text) to quit",
			reason,
		);
		refused(
			"tell n to quit",
			"tells something other than an application named by a literal",
		);
	});

	test("refuses current application and me", () => {
		refused(
			"tell current application to quit",
			"addresses `current application`",
		);
		refused("tell me to quit", "addresses `me`");
	});

	test("refuses a path tell that does not check that the copy is running", () => {
		const reason = "tells the guarded bundle without `if it is running then`";
		refused(`tell application "${target.bundle}" to quit`, reason);
		refused(`tell application "${target.bundle}"\n\tquit\nend tell`, reason);
		expect(
			lintScript(
				`tell application "${target.bundle}" to if it is running then quit`,
				target,
			),
		).toEqual([]);
	});

	test("refuses a JXA Application alias, currentApplication, doShellScript and ObjC", () => {
		expect(
			lintJxa(
				"const A = Application; A('YEN').quit(); Application(4242)",
				target,
			),
		).toEqual(["uses Application without the target pid"]);
		expect(
			lintJxa("Application.currentApplication().quit()", target),
		).toContain("uses `currentApplication`");
		const app = "Application(4242)";
		expect(lintJxa(`${app}.doShellScript("true")`, target)).toEqual([
			"uses `doShellScript`",
		]);
		expect(lintJxa(`ObjC.import("AppKit"); ${app}.quit()`, target)).toEqual([
			"uses `ObjC`",
		]);
		// Text assembled at run time hides every token the lint reads.
		expect(
			lintJxa(`eval('Applic' + 'ation("YEN").quit()'); ${app}`, target),
		).toEqual(["uses `eval`"]);
		expect(
			lintJxa(`new Function("return 1")(); ${app}.quit()`, target),
		).toEqual(["uses `Function`"]);
	});
});

describe("the write guard watches the paths no variable moves", () => {
	const roots = OPERATOR_ROOTS;

	function setup(name: string) {
		const fixture = folder(name, "fx");
		const canaryDirs = {
			"fixed-paths": folder(name, "tmp"),
			"temporary-files": folder(name, "T"),
		};
		const paths = sharedPaths(canaryDirs["temporary-files"]);
		const state = beforeWrites({
			fixtures: [
				{ home: fixture, control: join(base, name, "fx-control-tok") },
			],
			token: "tok",
			canaryDirs,
			sharedPaths: paths,
			operatorHome: null,
			operatorRoots: roots,
		});
		return { canaryDirs, state };
	}

	test("a stray image in the clipboard-image folder fails", () => {
		const { canaryDirs, state } = setup("k-image");
		const images = join(
			canaryDirs["temporary-files"],
			"com.yenchat.yen.clipboard-images",
		);
		mkdirSync(images);
		const image = join(images, "com.yenchat.yen.clipboard-image-1.png");
		writeFileSync(image, "png");
		expect(afterWrites(state).problems).toEqual([
			`shared path changed: ${images}`,
			`shared path changed: ${image}`,
		]);
	});
});

describe("the guard removes and writes only its own folders", () => {
	const roots = OPERATOR_ROOTS;

	function session(name: string, token: string): WriteState {
		const canaryDirs = {
			"fixed-paths": folder(name, "tmp"),
			"temporary-files": folder(name, "T"),
		};
		return beforeWrites({
			fixtures: [
				{
					home: folder(name, "fx"),
					control: join(base, name, `fx-control-${token}`),
				},
			],
			token,
			canaryDirs,
			sharedPaths: sharedPaths(canaryDirs["temporary-files"]),
			operatorHome: null,
			operatorRoots: roots,
		});
	}

	test("removing refuses a folder that is not the guard's own control copy", () => {
		const state = session("o-foreign", "tok");
		const foreign = folder("o-foreign", "operator-data");
		writeFileSync(join(foreign, "keep.txt"), "keep");
		const forged = {
			...state,
			controls: [{ label: "control", path: foreign, entries: [] }],
		};
		expect(() => removeWatched(forged)).toThrow(
			`refusing ${foreign}: it is not this session's control copy`,
		);
		expect(() => mutateWatched(forged, "control")).toThrow(
			`refusing ${foreign}: it is not this session's control copy`,
		);
		expect(readFileSync(join(foreign, "keep.txt"), "utf8")).toBe("keep");
	});

	test("removing refuses a symlink to a foreign folder", () => {
		const state = session("o-link", "tok");
		const foreign = folder("o-link", "operator-data");
		const named = join(base, "o-link", "linked-control-tok");
		symlinkSync(foreign, named);
		const forged = {
			...state,
			controls: [{ label: "control", path: named, entries: [] }],
		};
		expect(() => removeWatched(forged)).toThrow(
			`refusing ${named}: it is a symlink`,
		);
		expect(existsSync(foreign)).toBe(true);
	});

	test("removing refuses a canary with another session's token", () => {
		const mine = session("o-token", "tok");
		const other = session("o-token-2", "other");
		const foreign = other.canaries[0] as WriteState["canaries"][number];
		const forged = { ...mine, canaries: [foreign] };
		expect(() => removeWatched(forged)).toThrow(
			`refusing ${foreign.path}: it is not this session's canary`,
		);
		expect(existsSync(foreign.path)).toBe(true);
		removeWatched(other);
		expect(existsSync(foreign.path)).toBe(false);
	});
});
