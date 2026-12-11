// The leftover guard of a harness run (`_docs/16-rebuild.md` → Run guards).
// After a run, no process of this user may run an executable inside the
// bundle under test or the fixture, work in the fixture, carry the run's
// token, descend from the harness, or be a pid the run started; and no socket
// may remain, and no lock file may be held, under the fixture's session and
// state folders.
//
// A session daemon double-forks and is reparented to launchd, so the parent
// tree alone misses it; the token and the working folder catch it. `ps`
// shows no environment for Apple platform binaries such as /bin/zsh, so the
// token scan sees only the app's own executables.

import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { run } from "./host";
import {
	descendantsOf,
	type ProcInfo,
	processCwd,
	userProcesses,
} from "./run-guard-proc";

export const TOKEN_VARIABLE = "YEN_RUN_GUARD_TOKEN";

export interface StartedPid {
	pid: number;
	start: string;
}

export interface LeftoverOptions {
	/** Bundles under test; a process whose executable is inside one is a leftover. */
	bundles: string[];
	/** Fixture homes: an executable or working folder inside one is a leftover. */
	fixtures: string[];
	/** The fixture's session and state folders, scanned for sockets and lock files. */
	socketDirs: string[];
	/** The harness process; any descendant still running is a leftover. */
	harnessPid: number;
	/** Every pid the run recorded, with its start time, so a reused pid is not blamed. */
	started: StartedPid[];
	/** The run's token, passed in the environment of everything it launched. */
	token: string | null;
}

function realOrSelf(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

function inside(roots: string[], path: string | null): string | null {
	if (!path) return null;
	return (
		roots.find((root) => path === root || path.startsWith(`${root}/`)) ?? null
	);
}

/** Pids of this user whose environment holds `<TOKEN_VARIABLE>=<token>`. */
export function pidsWithToken(token: string): number[] {
	const result = run("ps", ["-A", "-ww", "-E", "-o", "pid=,command="]);
	if (result.status !== 0) throw new Error("ps could not list processes");
	const needle = `${TOKEN_VARIABLE}=${token}`;
	return result.stdout
		.split("\n")
		.filter((line) => line.split(/\s+/).includes(needle))
		.map((line) => Number.parseInt(line.trim(), 10))
		.filter((pid) => pid !== process.pid);
}

/** A process whose executable is in the bundle or fixture, or that works in the fixture. */
function placeProblems(
	proc: ProcInfo,
	bundles: string[],
	fixtures: string[],
): string[] {
	const problems: string[] = [];
	const exe = proc.executable ? realOrSelf(proc.executable) : null;
	const where = inside([...bundles, ...fixtures], exe);
	if (where) problems.push(`process ${proc.pid} runs ${exe}, inside ${where}`);
	const cwd = processCwd(proc.pid);
	const cwdRoot = inside(fixtures, cwd ? realOrSelf(cwd) : null);
	if (cwdRoot)
		problems.push(`process ${proc.pid} works in ${cwd}, inside ${cwdRoot}`);
	return problems;
}

function startedProblems(started: StartedPid[], table: ProcInfo[]): string[] {
	const byPid = new Map(table.map((p) => [p.pid, p]));
	return started
		.filter((s) => byPid.get(s.pid)?.start === s.start)
		.map((s) => `process ${s.pid} started by the run is still running`);
}

function processProblems(
	options: LeftoverOptions,
	table: ProcInfo[],
): string[] {
	const bundles = options.bundles.map(realOrSelf);
	const fixtures = options.fixtures.map(realOrSelf);
	const others = table.filter((p) => p.pid !== process.pid);
	const problems = others.flatMap((p) => placeProblems(p, bundles, fixtures));
	for (const proc of descendantsOf(options.harnessPid, others))
		problems.push(
			`process ${proc.pid} (${proc.executable}) descends from the harness`,
		);
	problems.push(...startedProblems(options.started, table));
	if (options.token)
		for (const pid of pidsWithToken(options.token))
			problems.push(`process ${pid} carries the run token`);
	return problems;
}

function walkSpecial(
	dir: string,
	out: { sockets: string[]; locks: string[] },
): void {
	for (const name of readdirSync(dir).sort()) {
		const path = join(dir, name);
		const stat = lstatSync(path);
		if (stat.isDirectory()) walkSpecial(path, out);
		else if (stat.isSocket()) out.sockets.push(path);
		else if (/\.lock$|^lock$/.test(name)) out.locks.push(path);
	}
}

/** Pids holding each path open, from one `lsof` call; status 1 with no output means none. */
function holders(paths: string[]): Map<string, number[]> {
	const out = new Map<string, number[]>();
	const live = paths.filter((path) => existsSync(path));
	if (live.length === 0) return out;
	const result = run("lsof", ["-Fpn", "--", ...live]);
	if (result.status !== 0 && result.stdout.trim() === "") return out;
	let pid = 0;
	for (const line of result.stdout.split("\n")) {
		if (line.startsWith("p")) pid = Number(line.slice(1));
		else if (line.startsWith("n")) {
			const name = realOrSelf(line.slice(1));
			out.set(name, [...(out.get(name) ?? []), pid]);
		}
	}
	return out;
}

function fileProblems(options: LeftoverOptions): string[] {
	const found = { sockets: [] as string[], locks: [] as string[] };
	for (const dir of options.socketDirs)
		if (existsSync(dir)) walkSpecial(dir, found);
	const held = holders([...found.sockets, ...found.locks]);
	const problems: string[] = [];
	for (const path of found.sockets) {
		if (!existsSync(path)) continue;
		const pids = held.get(realOrSelf(path)) ?? [];
		problems.push(
			pids.length > 0
				? `socket ${path} is held by process ${pids.join(", ")}`
				: `socket ${path} was left behind`,
		);
	}
	for (const path of found.locks) {
		const pids = held.get(realOrSelf(path)) ?? [];
		if (pids.length > 0)
			problems.push(`lock file ${path} is held by process ${pids.join(", ")}`);
	}
	return problems;
}

export interface LeftoverReport {
	problems: string[];
	processes: number;
	scanned_dirs: number;
}

/** Every leftover of the run; an empty list means nothing was left behind. */
export function leftovers(options: LeftoverOptions): LeftoverReport {
	const table = userProcesses();
	return {
		problems: [...processProblems(options, table), ...fileProblems(options)],
		processes: table.length,
		scanned_dirs: options.socketDirs.filter((d) => existsSync(d)).length,
	};
}
