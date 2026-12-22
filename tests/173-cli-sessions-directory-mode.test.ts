import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";

// The session directory holds sockets and zmx logs that record working
// directories and environment values, so YEN keeps it 0700: the CLI repairs an
// existing directory and runs every zmx with ZMX_DIR_MODE=0700, because zmx
// creates logs/ with 0750 otherwise. Scratch directories live under /tmp/<short>
// for the socket path limit, never in the user's ~/.local/state/yen.

const repoRoot = join(import.meta.dir, "..");
const yen = join(repoRoot, "yen-cli/bin/yen");
const zmx = join(repoRoot, "yen-terminal/customizations/vendor/zmx/zmx");
const vendored = existsSync(zmx);
const roots: string[] = [];
const daemons: Daemon[] = [];

/// A zmx session daemon this file started: its socket folder, its id (new
/// for each run, so its command line is this run's alone) and the pids that
/// ps showed with that command line after `zmx run`.
interface Daemon {
	directory: string;
	id: string;
	pids: number[];
}

function environment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, YEN_LIB: "", ...extra };
	for (const key of Object.keys(env)) {
		if (key.startsWith("ZMX_")) delete env[key];
	}
	return { ...env, ...extra };
}

function scratch(): string {
	const root = mkdtempSync("/tmp/ysm-");
	roots.push(root);
	return root;
}

function sessions(directory: string, args: string[]) {
	return spawnSync(yen, ["sessions", ...args], {
		encoding: "utf8",
		env: environment({ YEN_SESSIONS_DIR: directory }),
		timeout: 15_000,
	});
}

function mode(path: string): number {
	return statSync(path).mode & 0o777;
}

/// A session directory and its logs/ and bin/ as zmx's default leaves them.
function groupReadable(root: string): string {
	const directory = join(root, "zmx");
	for (const path of [
		directory,
		join(directory, "logs"),
		join(directory, "bin"),
	]) {
		mkdirSync(path, { recursive: true });
		chmodSync(path, 0o750);
	}
	return directory;
}

/// The pids whose command line is `zmx run <id> ...`.
function daemonPids(id: string): number[] {
	const prefix = `${zmx} run ${id} `;
	const r = spawnSync("/bin/ps", ["-axo", "pid=,args="], { encoding: "utf8" });
	return r.stdout
		.split("\n")
		.map((line) => /^\s*(\d+) (.*)$/.exec(line))
		.filter((m): m is RegExpExecArray => m?.[2]?.startsWith(prefix) === true)
		.map((m) => Number(m[1]));
}

/// The pids whose parent is `pid`.
function childPids(pid: number): number[] {
	const r = spawnSync("/bin/ps", ["-axo", "pid=,ppid="], { encoding: "utf8" });
	return r.stdout
		.split("\n")
		.map((line) => line.trim().split(/\s+/).map(Number))
		.filter(([, parent]) => parent === pid)
		.map(([child]) => child as number);
}

/// Whether a process with this pid exists.
function running(pid: number): boolean {
	return spawnSync("/bin/ps", ["-p", String(pid)]).status === 0;
}

/// Start a detached session. It is recorded before zmx runs, so a failed,
/// slow or timed-out run is still ended by `endDaemon`.
function startDaemon(directory: string, id: string) {
	const daemon: Daemon = { directory, id, pids: [] };
	daemons.push(daemon);
	const run = spawnSync(zmx, ["run", id, "-d", "/bin/sleep", "60"], {
		env: environment({ ZMX_DIR: directory, ZMX_DIR_MODE: "0700" }),
		timeout: 10_000,
	});
	daemon.pids = daemonPids(id);
	// zmx answers once its daemon has forked the session's shell, and until that
	// child calls exec it has the daemon's command line. A second daemon stays.
	const limit = Date.now() + 5_000;
	while (daemon.pids.length > 1 && Date.now() < limit) {
		Bun.sleepSync(50);
		daemon.pids = daemonPids(id);
	}
	return { daemon, run };
}

/// End a daemon by its own kill command in its own socket folder, then by
/// each recorded pid that still carries its command line.
function endDaemon(daemon: Daemon): void {
	spawnSync(zmx, ["kill", daemon.id, "--force"], {
		env: environment({ ZMX_DIR: daemon.directory }),
		timeout: 10_000,
	});
	const live = new Set(daemonPids(daemon.id));
	for (const pid of daemon.pids) {
		if (!live.has(pid)) continue;
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// It ended between the look and the signal.
		}
	}
	for (let i = 0; i < 40 && daemonPids(daemon.id).length > 0; i += 1)
		Bun.sleepSync(50);
}

afterAll(() => {
	for (const daemon of daemons.splice(0)) endDaemon(daemon);
	for (const root of roots) rmSync(root, { recursive: true, force: true });
}, 60_000);

describe("yen sessions keeps the session directory private", () => {
	test("the vendored zmx is present", () => {
		requireGeneratedPath(
			zmx,
			"the zmx session tests",
			"run scripts/48-vendor-zmx.sh",
		);
	});

	test("list repairs a 0750 directory, logs/ and bin/ to 0700", () => {
		const directory = groupReadable(scratch());
		const result = sessions(directory, ["list", "--porcelain"]);
		expect(result.status, result.stderr).toBe(0);
		expect(mode(directory)).toBe(0o700);
		expect(mode(join(directory, "logs"))).toBe(0o700);
		expect(mode(join(directory, "bin"))).toBe(0o700);
	});

	test("attach repairs the directory even when the session is missing", () => {
		const directory = groupReadable(scratch());
		const result = sessions(directory, [
			"attach",
			"6F1D2C3B-0A4E-4F5A-9B8C-1D2E3F4A5B6C",
		]);
		expect(result.status).toBe(1);
		expect(mode(directory)).toBe(0o700);
		expect(mode(join(directory, "logs"))).toBe(0o700);
	});

	test("the repair never follows a symlink", () => {
		const root = scratch();
		const elsewhere = join(root, "elsewhere");
		mkdirSync(elsewhere);
		chmodSync(elsewhere, 0o755);
		const linked = join(root, "linked");
		symlinkSync(elsewhere, linked);
		sessions(linked, ["list", "--porcelain"]);
		expect(lstatSync(linked).isSymbolicLink()).toBe(true);
		expect(mode(elsewhere)).toBe(0o755);

		const real = join(root, "real");
		const logsElsewhere = join(root, "logs-elsewhere");
		mkdirSync(real);
		mkdirSync(logsElsewhere);
		chmodSync(real, 0o750);
		chmodSync(logsElsewhere, 0o755);
		symlinkSync(logsElsewhere, join(real, "logs"));
		const result = sessions(real, ["list", "--porcelain"]);
		expect(result.status, result.stderr).toBe(0);
		expect(mode(real)).toBe(0o700);
		expect(mode(logsElsewhere)).toBe(0o755);
	});

	test.if(vendored)(
		"zmx run by the CLI creates logs/ as 0700 (kill on a real session)",
		() => {
			const root = scratch();
			const directory = join(root, "z");
			const id = randomUUID().toUpperCase();
			const { daemon, run } = startDaemon(directory, id);
			try {
				expect(run.status, run.stderr?.toString()).toBe(0);
				// zmx recreates logs/ on its next run; the CLI's run must make it private.
				renameSync(join(directory, "logs"), join(root, "old-logs"));
				const result = sessions(directory, ["kill", id]);
				expect(result.status, result.stderr).toBe(0);
				expect(existsSync(join(directory, "logs"))).toBe(true);
				expect(mode(join(directory, "logs"))).toBe(0o700);
			} finally {
				endDaemon(daemon);
			}
		},
		30_000,
	);

	test.if(vendored)(
		"a daemon whose socket is gone is still ended, by its recorded pid",
		() => {
			const directory = join(scratch(), "z");
			const id = randomUUID().toUpperCase();
			const { daemon, run } = startDaemon(directory, id);
			try {
				expect(run.status, run.stderr?.toString()).toBe(0);
				expect(daemon.pids).toHaveLength(1);
				const children = childPids(daemon.pids[0] as number);
				expect(children.length).toBeGreaterThan(0);
				// Without its socket, the session's own kill command cannot reach it.
				rmSync(join(directory, id));
				endDaemon(daemon);
				expect(daemonPids(id)).toEqual([]);
				// Its session shell ends with it.
				for (let i = 0; i < 40 && children.some(running); i += 1)
					Bun.sleepSync(50);
				expect(children.filter(running)).toEqual([]);
			} finally {
				endDaemon(daemon);
			}
		},
		30_000,
	);
});
