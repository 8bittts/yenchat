import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliBundle, plain } from "./fixtures/cli-bundle";

const ROOT = join(import.meta.dir, "..");

// `yen reload` and `yen config reset` signal the app of the CLI's own bundle
// (_docs/12-commands.md): every running process whose executable is the one
// the bundle's Info.plist names, and nothing else. A copy with another
// executable name, or a persistent pane outside the app's process tree, must
// never reach another YEN.
//
// The fixture processes are copies of /bin/sleep: SIGUSR2 ends one, and its
// exit names the signal. A copy started as `<exe> +300` stands for a CLI
// action of the app's executable (`yen +list-themes`): only the app installs
// a SIGUSR2 handler, so the signal would end an action, and reload must skip
// it. No real YEN can be reached, even by the CLI before the fix: a pgrep
// stand-in first on PATH prints only the decoy's pid, and a ps stand-in
// answers no parent (as in a pane whose parent is launchd) while it passes
// every other query to /bin/ps.

// Each case starts bash, ps and processes; the host load swings widely.
setDefaultTimeout(60_000);

const COPY_APP = "YEN Copy.app";
const COPY_EXE = "yencopy";
const COPY_ID = "com.yenchat.yen.copy";

let dir = "";
let sleeper = "";
let copy: CliBundle;
let copyExe = "";
let decoyExe = "";
let env: Record<string, string> = {};

interface Proc {
	child: ChildProcess;
	pid: number;
	path: string;
	ended: Promise<string>;
	result: string;
}
const procs: Proc[] = [];

/** The fixture processes, as ps names their executables. */
function fixtureProcesses(): string[] {
	const r = spawnSync("/bin/ps", ["-axo", "pid=,comm="], { encoding: "utf8" });
	return r.stdout
		.split("\n")
		.filter((line) => dir !== "" && line.includes(dir));
}

/** A running copy of the signed sleep at `path`, seen by ps under that path. */
async function start(path: string, arg = "300"): Promise<Proc> {
	const child = spawn(path, [arg], { stdio: "ignore" });
	if (child.pid === undefined) throw new Error(`${path} did not start`);
	const proc: Proc = {
		child,
		pid: child.pid,
		path,
		result: "",
		ended: Promise.resolve(""),
	};
	proc.ended = new Promise((resolve) => {
		child.on("exit", (code, signal) => {
			proc.result = signal ?? `exit ${code}`;
			resolve(proc.result);
		});
	});
	procs.push(proc);
	for (let i = 0; i < 100; i += 1) {
		const r = spawnSync("/bin/ps", ["-p", String(proc.pid), "-o", "comm="], {
			encoding: "utf8",
		});
		if (r.stdout.trim() === path) return proc;
		await Bun.sleep(50);
	}
	throw new Error(`${path} never ran as itself (pid ${proc.pid})`);
}

/** The signal that ended `proc`, or "running" after `ms`. */
async function outcome(proc: Proc, ms: number): Promise<string> {
	return Promise.race([
		proc.ended,
		Bun.sleep(ms).then(() => proc.result || "running"),
	]);
}

/** The pgrep stand-in prints only the decoy's pid and records its call. */
function decoyPgrep(decoy: Proc): void {
	copy.onPath("pgrep", `printf '%s\\n' '${decoy.pid}'`);
}

const out = (r: { stdout: string; stderr: string }) =>
	plain(`${r.stdout}${r.stderr}`).trim();

beforeAll(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "t282-")));
	// A plain copy of a platform binary is killed at launch; an ad hoc
	// signature lets each copy run under its own path.
	sleeper = join(dir, "sleep");
	copyFileSync("/bin/sleep", sleeper);
	const signed = spawnSync("/usr/bin/codesign", ["-s", "-", "-f", sleeper], {
		encoding: "utf8",
	});
	if (signed.status !== 0) throw new Error(`codesign: ${signed.stderr}`);

	mkdirSync(join(dir, "copy"));
	copy = new CliBundle(join(dir, "copy"), COPY_APP);
	copy.infoPlist({ CFBundleExecutable: COPY_EXE, CFBundleIdentifier: COPY_ID });
	copyExe = join(copy.contents, "MacOS", COPY_EXE);
	mkdirSync(join(copy.contents, "MacOS"));
	copyFileSync(sleeper, copyExe);
	chmodSync(copyExe, 0o755);

	decoyExe = join(dir, "decoy/YEN.app/Contents/MacOS/yen");
	mkdirSync(join(decoyExe, ".."), { recursive: true });
	copyFileSync(sleeper, decoyExe);
	chmodSync(decoyExe, 0o755);

	copy.onPath("pgrep", "exit 1");
	copy.onPath(
		"ps",
		'for a in "$@"; do [[ "$a" == *ppid* ]] && exit 0; done\nexec /bin/ps "$@"',
	);
	env = {
		TERM_PROGRAM: "yen",
		PATH: `${copy.path}:${copy.resources}/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
	};

	// No case runs unless both stand-ins are the ones the CLI finds.
	const found = spawnSync(
		"/bin/bash",
		["-c", 'command -v pgrep; command -v ps; ps -p "$$" -o ppid=; echo end'],
		{ encoding: "utf8", env: { ...env, HOME: copy.home, NODE_ENV: "test" } },
	);
	const want = `${join(copy.path, "pgrep")}\n${join(copy.path, "ps")}\nend\n`;
	if (found.stdout !== want)
		throw new Error(`the stand-ins are not first on PATH: ${found.stdout}`);
	copy.forget();
});

afterEach(async () => {
	copy.infoPlist({ CFBundleExecutable: COPY_EXE, CFBundleIdentifier: COPY_ID });
	for (const proc of procs.splice(0)) {
		if (proc.result === "") {
			process.kill(proc.pid, "SIGKILL");
			await outcome(proc, 5000);
		}
	}
	copy.forget();
});

afterAll(() => {
	const left = fixtureProcesses();
	if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
	expect(left).toEqual([]);
});

describe("yen reload signals its own bundle's app only", () => {
	test("from a copy, it signals the copy's process and not a YEN.app/Contents/MacOS/yen decoy", async () => {
		const own = await start(copyExe);
		const decoy = await start(decoyExe);
		decoyPgrep(decoy);
		const r = copy.run(["reload"], { env });
		expect({
			status: r.status,
			own: await outcome(own, 5000),
			decoy: await outcome(decoy, 500),
		}).toEqual({ status: 0, own: "SIGUSR2", decoy: "running" });
		expect(out(r)).toContain("Configuration reloaded");
	});

	test("every process of the copy's executable gets the signal", async () => {
		const first = await start(copyExe);
		const second = await start(copyExe);
		const decoy = await start(decoyExe);
		decoyPgrep(decoy);
		const r = copy.run(["reload"], { env });
		expect({
			status: r.status,
			first: await outcome(first, 5000),
			second: await outcome(second, 5000),
			decoy: await outcome(decoy, 500),
		}).toEqual({
			status: 0,
			first: "SIGUSR2",
			second: "SIGUSR2",
			decoy: "running",
		});
	});

	test("config reset reloads the copy's process and not the decoy", async () => {
		const config = join(
			copy.home,
			"Library/Application Support",
			COPY_ID,
			"config.yen",
		);
		mkdirSync(join(config, ".."), { recursive: true });
		writeFileSync(config, "font-size = 13\n");
		const own = await start(copyExe);
		const decoy = await start(decoyExe);
		decoyPgrep(decoy);
		const r = copy.run(["config", "reset"], { env, input: "y" });
		expect({
			status: r.status,
			removed: !existsSync(config),
			own: await outcome(own, 5000),
			decoy: await outcome(decoy, 500),
		}).toEqual({ status: 0, removed: true, own: "SIGUSR2", decoy: "running" });
		expect(out(r)).toContain("Configuration reloaded");
	});

	test("a bundle that cannot name its executable signals nothing and exits non-zero, in one line", async () => {
		const own = await start(copyExe);
		const decoy = await start(decoyExe);
		decoyPgrep(decoy);
		for (const keys of [
			{ CFBundleIdentifier: COPY_ID },
			{ CFBundleExecutable: "", CFBundleIdentifier: COPY_ID },
			{ CFBundleExecutable: "gone", CFBundleIdentifier: COPY_ID },
			{
				CFBundleExecutable: `../MacOS/${COPY_EXE}`,
				CFBundleIdentifier: COPY_ID,
			},
		]) {
			copy.infoPlist(keys);
			const r = copy.run(["reload"], { env });
			const text = out(r);
			expect({
				keys,
				failed: r.status !== 0 && r.status !== null,
				lines: text.split("\n").length,
				says: text.includes("CFBundleExecutable"),
			}).toEqual({ keys, failed: true, lines: 1, says: true });
		}
		expect({
			own: await outcome(own, 500),
			decoy: await outcome(decoy, 500),
		}).toEqual({ own: "running", decoy: "running" });
	});

	test("with no process of its executable running, it signals nothing and says it found none", async () => {
		const decoy = await start(decoyExe);
		decoyPgrep(decoy);
		const r = copy.run(["reload"], { env });
		expect({ status: r.status, decoy: await outcome(decoy, 500) }).toEqual({
			status: 1,
			decoy: "running",
		});
		expect(out(r)).toContain("Could not find YEN process to signal");
	});

	test("outside YEN it signals nothing", async () => {
		const own = await start(copyExe);
		const decoy = await start(decoyExe);
		decoyPgrep(decoy);
		const r = copy.run(["reload"], {
			env: { ...env, TERM_PROGRAM: "Apple_Terminal" },
		});
		expect({
			status: r.status,
			own: await outcome(own, 500),
			decoy: await outcome(decoy, 500),
		}).toEqual({ status: 1, own: "running", decoy: "running" });
		expect(out(r)).toContain("YEN Terminal is not running");
	});

	test("from a development checkout it signals the checkout's zig-out build, and with no build nothing", async () => {
		const repo = join(dir, "repo");
		cpSync(join(ROOT, "yen-cli"), join(repo, "yen-cli"), { recursive: true });
		const yen = join(repo, "yen-cli/bin/yen");
		const run = () =>
			spawnSync(yen, ["reload"], {
				cwd: copy.home,
				encoding: "utf8",
				env: { ...env, HOME: copy.home, NODE_ENV: "test", TMPDIR: dir },
				timeout: 30_000,
			});
		const decoy = await start(decoyExe);
		decoyPgrep(decoy);
		const none = run();
		expect({
			status: none.status,
			lines: out(none).split("\n").length,
			decoy: await outcome(decoy, 500),
		}).toEqual({ status: 1, lines: 1, decoy: "running" });

		const build = join(
			repo,
			"yen-terminal/ghostty/zig-out/YEN.app/Contents/MacOS/yen",
		);
		mkdirSync(join(build, ".."), { recursive: true });
		copyFileSync(sleeper, build);
		chmodSync(build, 0o755);
		const own = await start(build);
		const r = run();
		expect({
			status: r.status,
			own: await outcome(own, 5000),
			decoy: await outcome(decoy, 500),
		}).toEqual({ status: 0, own: "SIGUSR2", decoy: "running" });
	});

	test("a CLI action of the copy's executable is not the app: it gets no signal", async () => {
		// The bundle folder holds a space, so the path does too.
		expect(copyExe).toContain(" ");
		const own = await start(copyExe);
		const action = await start(copyExe, "+300");
		const decoy = await start(decoyExe);
		decoyPgrep(decoy);
		const r = copy.run(["reload"], { env });
		expect({
			status: r.status,
			own: await outcome(own, 5000),
			action: await outcome(action, 500),
			decoy: await outcome(decoy, 500),
		}).toEqual({
			status: 0,
			own: "SIGUSR2",
			action: "running",
			decoy: "running",
		});
	});

	test("with only a CLI action of its executable running, it signals nothing and says it found none", async () => {
		const action = await start(copyExe, "+300");
		const decoy = await start(decoyExe);
		decoyPgrep(decoy);
		const r = copy.run(["reload"], { env });
		expect({
			status: r.status,
			action: await outcome(action, 500),
			decoy: await outcome(decoy, 500),
		}).toEqual({ status: 1, action: "running", decoy: "running" });
		expect(out(r)).toContain("Could not find YEN process to signal");
	});
});

describe("yen web counts only its own app as running", () => {
	test("with only a CLI action of its executable running it reads as not running, and with the app it posts", async () => {
		copy.onPath("osascript", "exit 1");
		const posts = () => copy.calls().filter((c) => c[0] === "osascript");
		const action = await start(copyExe, "+300");
		const idle = copy.run(["web", "status"], { env });
		expect({ stdout: idle.stdout, posts: posts().length }).toEqual({
			stdout: "YEN.app: not running\n",
			posts: 0,
		});

		const own = await start(copyExe);
		copy.run(["web", "status"], { env });
		expect(posts().length).toBe(1);
		expect({
			own: await outcome(own, 300),
			action: await outcome(action, 300),
		}).toEqual({ own: "running", action: "running" });
	});
});
