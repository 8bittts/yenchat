import { afterAll, beforeEach, expect, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkedPid, pidIn } from "./pid";

// Shared driver for `yen sessions --host` tests against tests/fixtures/fake-ssh.sh.
// Each harness owns a root directory; `next()` starts a fresh fake-ssh state
// directory for one scenario, which is also the home of its CLI runs.

/// A run that hangs is ended after 40 seconds, so a test that starts one needs
/// a longer limit than Bun's 5 seconds. Bun keeps the limit for one file, and a
/// module loads once for several files, so each file's own harness sets it.
export const RUN_LIMIT_MS = 40_000;
export const allowLongRuns = () => setDefaultTimeout(RUN_LIMIT_MS + 20_000);

export const repoRoot = join(import.meta.dir, "../..");
export const yen = join(repoRoot, "yen-cli/bin/yen");
export const fakeSSH = join(repoRoot, "tests/fixtures/fake-ssh.sh");
export const sessionID = "6F1D2C3B-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
export const header = "yen-sessions\t1";

export const EXIT = {
	usage: 2,
	unreachable: 10,
	firstConnection: 11,
	notInstalled: 12,
	tooOld: 13,
	noSession: 14,
	hostKeyChanged: 15,
	keyRequired: 16,
	checkRequired: 17,
} as const;

export const LIST = ["list", "--porcelain", "--host", "mini"];
export const ATTACH = ["attach", "--host", "mini", sessionID];
export const DROPPED = "1 255 Connection to mini closed by remote host.";
export const REFUSED =
	"0 255 ssh: connect to host mini port 22: Connection refused";

/// The environment of a session run in a home of its own. Every `yen sessions`
/// call changes the mode of its home's session folder, and a shell it starts
/// reads its home's startup files, so no run may get the tester's home. A test
/// run from a YEN pane also inherits that pane's session variables.
export function sessionEnvironment(
	home: string,
	extra: Record<string, string> = {},
): NodeJS.ProcessEnv {
	const environment: NodeJS.ProcessEnv = { ...process.env, HOME: home };
	for (const key of Object.keys(environment)) {
		if (/^(ZMX_|YEN_|ZDOTDIR$|BASH_ENV$)/.test(key)) delete environment[key];
	}
	return { ...environment, ...extra };
}

/// `sessionEnvironment` with the fake ssh and no backoff sleep.
export function cliEnvironment(
	sshDir: string,
	extra: Record<string, string> = {},
): NodeJS.ProcessEnv {
	return sessionEnvironment(sshDir, {
		YEN_SSH_BIN: fakeSSH,
		YEN_SSH_RETRY_MAX_DELAY: "0",
		FAKE_SSH_DIR: sshDir,
		...extra,
	});
}

export class RemoteHarness {
	private run = 0;
	sshDir = "";

	constructor(readonly root: string) {
		allowLongRuns();
	}

	next(): string {
		this.run += 1;
		this.sshDir = join(this.root, `ssh-${this.run}`);
		mkdirSync(this.sshDir);
		return this.sshDir;
	}

	/// One plan line per ssh call; optional stdout and stderr files per call.
	plan(
		lines: string[],
		stdout: Record<number, string> = {},
		stderr: Record<number, string> = {},
	) {
		writeFileSync(join(this.sshDir, "plan"), `${lines.join("\n")}\n`);
		for (const [call, text] of Object.entries(stdout)) {
			writeFileSync(join(this.sshDir, `stdout-${call}`), text);
		}
		for (const [call, text] of Object.entries(stderr)) {
			writeFileSync(join(this.sshDir, `stderr-${call}`), text);
		}
	}

	sessions(args: string[], env: Record<string, string> = {}, input?: string) {
		return spawnSync(yen, ["sessions", ...args], {
			encoding: "utf8",
			env: cliEnvironment(this.sshDir, env),
			input,
			timeout: RUN_LIMIT_MS,
		});
	}

	/// A CLI run that goes on while the test looks at it or signals it.
	start(args: string[], env: Record<string, string> = {}) {
		return Bun.spawn([yen, "sessions", ...args], {
			env: cliEnvironment(this.sshDir, env),
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
		});
	}

	/// A `sleep` first on PATH: records each delay, then returns at once, or with
	/// FAKE_SLEEP_HANG=1 records its pid and sleeps for real.
	fakeSleep(env: Record<string, string> = {}): Record<string, string> {
		const bin = join(this.sshDir, "bin");
		mkdirSync(bin);
		writeFileSync(
			join(bin, "sleep"),
			[
				"#!/bin/bash",
				'echo "$1" >> "$FAKE_SSH_DIR/sleeps"',
				'if [[ "${FAKE_SLEEP_HANG:-}" == 1 ]]; then echo "$$" > "$FAKE_SSH_DIR/sleep-pid"; exec /bin/sleep 30; fi',
				"",
			].join("\n"),
			{ mode: 0o755 },
		);
		return { PATH: `${bin}:${process.env.PATH}`, ...env };
	}

	/// The pid a fake left in `name`; a loaded Mac may need long to start it.
	pid(name: string): Promise<number> {
		return waitForFile(join(this.sshDir, name), 30);
	}

	/// The delays the fake `sleep` was asked for.
	sleeps(): number[] {
		const text = readFileSync(join(this.sshDir, "sleeps"), "utf8");
		return text.trim().split("\n").map(Number);
	}

	calls(): string[][] {
		return readdirSync(this.sshDir)
			.filter((name) => name.startsWith("argv-"))
			.sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)))
			.map((name) =>
				readFileSync(join(this.sshDir, name), "utf8").split("\0").slice(0, -1),
			);
	}

	firstCall(): string[] {
		const [argv] = this.calls();
		if (!argv) throw new Error("fake ssh was not called");
		return argv;
	}

	/// What ssh call `n` read on stdin (FAKE_SSH_CAPTURE_STDIN=1).
	stdinOf(call: number): string | undefined {
		const path = join(this.sshDir, `stdin-${call}`);
		return existsSync(path) ? readFileSync(path, "utf8") : undefined;
	}

	/// A peer YEN.app whose bundled CLI runs `script`, for the exec plan step.
	peerApp(script: string): string {
		const app = join(this.root, `peer-${this.run}`, "YEN.app");
		const bin = join(app, "Contents/Resources/bin");
		mkdirSync(bin, { recursive: true });
		writeFileSync(join(bin, "yen"), `#!/bin/bash\n${script}\n`, {
			mode: 0o755,
		});
		return app;
	}
}

/// A harness for one test file: a fresh scenario for each test, removed at the end.
export function remoteHarness(): RemoteHarness {
	const harness = new RemoteHarness(mkdtempSync(join(tmpdir(), "yen-remote-")));
	afterAll(() => rmSync(harness.root, { recursive: true, force: true }));
	beforeEach(() => {
		harness.next();
	});
	return harness;
}

/// The reconnecting mark and its clear, as `reports` gives them.
export const MARK = "4;0";
export const CLEAR = "0";

/// The state and value of every OSC 9;4 report the CLI wrote to its pane.
export function reports(stdout: string): string[] {
	const [start, end] = [`${String.fromCharCode(27)}]9;4;`, "\u0007"];
	return stdout
		.split(start)
		.slice(1)
		.map((rest) => rest.slice(0, Math.max(rest.indexOf(end), 0)));
}

/// The reports with repeats folded, so a refresh of the same state reads once.
export const transitions = (stdout: string): string[] =>
	reports(stdout).filter((state, i, all) => state !== all[i - 1]);

/// How many stderr watchers run for the CLI whose TMPDIR is `tmp`.
export function watchers(tmp: string): number {
	// The arguments of every process on a busy Mac pass the default limit of
	// 1 MB, and a listing cut there shows no watcher.
	const listing = spawnSync("/bin/ps", ["-axww", "-o", "command="], {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
	expect(listing.status, String(listing.error)).toBe(0);
	return listing.stdout
		.split("\n")
		.filter(
			(line) => line.includes("sessions-remote-watch.sh") && line.includes(tmp),
		).length;
}

/// The value of `-o <name>=<value>`, the first one as ssh reads it.
export function option(argv: string[], name: string) {
	const value = argv.find(
		(entry, i) => argv[i - 1] === "-o" && entry.startsWith(`${name}=`),
	);
	return value?.slice(name.length + 1);
}

export function alive(pid: number) {
	checkedPid(pid);
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/// The pid a fake wrote to `path`, read once the file holds one. The fake's
/// `echo "$$" > file` leaves the file empty for a moment, so a file that
/// exists is not yet a pid; after `seconds` without one this throws.
export async function waitForFile(path: string, seconds = 5) {
	for (const end = Date.now() + seconds * 1000; Date.now() < end; ) {
		const text = existsSync(path) ? readFileSync(path, "utf8") : "";
		if (/^\s*\d+\s*$/.test(text)) return pidIn(text);
		await Bun.sleep(50);
	}
	throw new Error(`no pid in ${path} after ${seconds} seconds`);
}

/// How `expectGone` looks at and ends a process; a test may pass its own.
export type PidProbe = {
	alive: (pid: number) => boolean;
	kill: (pid: number, signal: NodeJS.Signals) => void;
};
const systemProbe: PidProbe = {
	alive,
	kill: (pid, signal) => process.kill(pid, signal),
};

/// Wait two seconds for `pid` to end, end it if it did not, and fail then.
export async function expectGone(pid: number, probe: PidProbe = systemProbe) {
	checkedPid(pid);
	for (let i = 0; i < 40 && probe.alive(pid); i++) await Bun.sleep(50);
	const survived = probe.alive(pid);
	if (survived) probe.kill(pid, "SIGKILL");
	expect(survived).toBe(false);
}
