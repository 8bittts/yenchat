// Host facts and run bookkeeping for the budget harness (scripts/rebuild/80-89).
// Load and core count go beside every run; a CPU and disk sampler runs during
// the one probe run of a family that is never reported, and its summary names
// the limiter. Run files are written to the scratch work directory always, and
// to rebuild/budget-runs/ only for a measured (non-smoke) run.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import {
	type BudgetRun,
	type Family,
	type Limiter,
	MIN_RUNS,
	RUNS_DIR,
	type RunFile,
} from "./budget-model";
import { writeChecked } from "./checked-write";
import { mustRun, REPO_ROOT, run } from "./host";

/** The 1, 5 and 15 minute load averages. */
export function loadAverage(): number[] {
	const text = run("/usr/sbin/sysctl", ["-n", "vm.loadavg"]).stdout;
	const nums = text
		.replace(/[{}]/g, " ")
		.trim()
		.split(/\s+/)
		.map(Number)
		.filter((n) => Number.isFinite(n));
	if (nums.length < 3) throw new Error(`sysctl vm.loadavg gave ${text}`);
	return nums.slice(0, 3);
}

export function coreCount(): number {
	const n = Number(run("/usr/sbin/sysctl", ["-n", "hw.ncpu"]).stdout.trim());
	if (!Number.isInteger(n) || n <= 0) throw new Error("sysctl hw.ncpu failed");
	return n;
}

export function nowMs(): number {
	return performance.timeOrigin + performance.now();
}

export interface Options {
	runs: number;
	smoke: boolean;
	work: string;
	maxLoad: number;
}

/** --runs <n> (default 5), --smoke, --max-load <1-minute load> (default 2). */
export function parseOptions(argv: string[], work: string): Options {
	const value = (name: string) => {
		const i = argv.indexOf(name);
		return i >= 0 ? argv[i + 1] : undefined;
	};
	const runs = Number(value("--runs") ?? MIN_RUNS);
	if (!Number.isInteger(runs) || runs < 1)
		throw new Error("--runs must be a positive integer");
	const smoke = argv.includes("--smoke");
	if (!smoke && runs < MIN_RUNS)
		throw new Error(
			`a measured run needs --runs ${MIN_RUNS} or more; use --smoke for a shorter proof`,
		);
	return { runs, smoke, work, maxLoad: Number(value("--max-load") ?? 2) };
}

/** CPU (percent of one core) of every process outside `root`'s process tree, from one ps. */
export function otherWorkCpu(root = process.pid): number {
	const out = mustRun("/bin/ps", ["-A", "-o", "pid=,ppid=,%cpu="]);
	const parent = new Map<number, number>();
	const cpu = new Map<number, number>();
	for (const line of out.split("\n")) {
		const [pid, ppid, pct] = line.trim().split(/\s+/).map(Number);
		if (pid === undefined || !Number.isFinite(pid)) continue;
		parent.set(pid, ppid ?? 0);
		cpu.set(pid, pct ?? 0);
	}
	const own = (pid: number) => {
		for (let x = pid, hops = 0; x > 1 && hops < 64; hops++) {
			if (x === root) return true;
			x = parent.get(x) ?? 0;
		}
		return false;
	};
	let total = 0;
	for (const [pid, pct] of cpu) if (!own(pid)) total += pct;
	return Math.round(total);
}

/** The mean of otherWorkCpu over `seconds`, polled every 3 s. */
export function sampleOtherWork(seconds = 15): number {
	const values: number[] = [];
	for (let t = 0; t < seconds; t += 3) {
		values.push(otherWorkCpu());
		Bun.sleepSync(3000);
	}
	return Math.round(values.reduce((s, v) => s + v, 0) / values.length);
}

/** A measured family refuses to start on a busy host; a smoke run only records the load. */
export function requireQuietHost(opts: Options): void {
	const [one] = loadAverage();
	if (!opts.smoke && (one ?? 0) > opts.maxLoad) {
		throw new Error(
			`host load ${one} is above --max-load ${opts.maxLoad}; a timing taken now is not a result`,
		);
	}
}

/**
 * Before each reported run: wait for the 1-minute load to fall below the
 * limit, because the previous run's own work raises it; fail if it never does.
 */
export function waitForQuiet(opts: Options, maxSeconds = 600): number[] {
	if (opts.smoke) return loadAverage();
	const end = Date.now() + maxSeconds * 1000;
	for (;;) {
		const load = loadAverage();
		if ((load[0] ?? 0) <= opts.maxLoad) return load;
		if (Date.now() > end)
			throw new Error(
				`host load stayed at ${load[0]}, above --max-load ${opts.maxLoad}, for ${maxSeconds} s`,
			);
		Bun.sleepSync(10000);
	}
}

// ---------------------------------------------------------------- sampler

export interface Sampler {
	stop(): SamplerSummary;
}

export interface SamplerSummary {
	samples: number;
	seconds: number;
	cpu_percent_mean: number;
	cpu_percent_peak: number;
	cores: number;
	top: { command: string; cpu_percent_mean: number }[];
	disk_mb_per_s_mean: number;
	disk_mb_per_s_peak: number;
}

const SAMPLER_SCRIPT = `
out="$1"; stop="$2"
while [ ! -e "$stop" ]; do
  echo "T $(date +%s)"
  /bin/ps -A -o %cpu=,comm= | /usr/bin/awk '$1 > 0.5 { n=split($2, p, "/"); printf "P %s %s\\n", $1, p[n] }'
  /usr/sbin/iostat -d -c 2 -w 1 2>/dev/null | /usr/bin/tail -1 | /usr/bin/awk '{ s=0; for (i=3; i<=NF; i+=3) s+=$i; printf "D %s\\n", s }'
done > "$out"
`;

/** Sample CPU per command and disk MB/s about once a second until stopped. */
export function startSampler(dir: string, label: string): Sampler {
	const out = join(dir, `sampler-${label}.txt`);
	const stopFile = join(dir, `sampler-${label}.stop`);
	const script = join(dir, "sampler.sh");
	writeFileSync(script, SAMPLER_SCRIPT);
	const child = spawn("/bin/bash", [script, out, stopFile], {
		stdio: "ignore",
		env: { NODE_ENV: "production", PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
	});
	const started = nowMs();
	return {
		stop() {
			writeFileSync(stopFile, "");
			const end = Date.now() + 10000;
			while (child.exitCode === null && Date.now() < end) Bun.sleepSync(100);
			return summarize(readFileSync(out, "utf8"), (nowMs() - started) / 1000);
		},
	};
}

/** Summarize a sampler file: per-command mean CPU, host CPU and disk throughput per tick. */
export function summarize(text: string, seconds: number): SamplerSummary {
	const ticks: { total: number; byCmd: Map<string, number>; disk: number }[] =
		[];
	for (const line of text.split("\n")) {
		const [kind, a, b] = line.split(" ");
		if (kind === "T") ticks.push({ total: 0, byCmd: new Map(), disk: 0 });
		const tick = ticks.at(-1);
		if (!tick) continue;
		if (kind === "P" && b) {
			tick.total += Number(a);
			tick.byCmd.set(b, (tick.byCmd.get(b) ?? 0) + Number(a));
		}
		if (kind === "D") tick.disk = Number(a);
	}
	const n = Math.max(ticks.length, 1);
	const sums = new Map<string, number>();
	for (const tick of ticks)
		for (const [cmd, cpu] of tick.byCmd)
			sums.set(cmd, (sums.get(cmd) ?? 0) + cpu);
	const r = (v: number) => Math.round(v * 10) / 10;
	return {
		samples: ticks.length,
		seconds: r(seconds),
		cpu_percent_mean: r(ticks.reduce((s, t) => s + t.total, 0) / n),
		cpu_percent_peak: r(Math.max(0, ...ticks.map((t) => t.total))),
		cores: coreCount(),
		top: [...sums]
			.sort((x, y) => y[1] - x[1])
			.slice(0, 10)
			.map(([command, cpu]) => ({ command, cpu_percent_mean: r(cpu / n) })),
		disk_mb_per_s_mean: r(ticks.reduce((s, t) => s + t.disk, 0) / n),
		disk_mb_per_s_peak: r(Math.max(0, ...ticks.map((t) => t.disk))),
	};
}

/**
 * Name the limiter from a probe-run summary by a fixed rule, so the sentence
 * follows the evidence and not a reading of the code.
 */
export function limiterFrom(
	summary: SamplerSummary,
	focus: string[] = [],
): Limiter {
	const capacity = summary.cores * 100;
	const share = summary.cpu_percent_mean / capacity;
	// The step's own busiest process when a focus list names them; another
	// program on a shared host must not be named as the limiter.
	const own = summary.top.filter((t) => focus.includes(t.command));
	const lead = focus.length > 0 ? own[0] : summary.top[0];
	const focusCpu = own.reduce((s, t) => s + t.cpu_percent_mean, 0);
	let limiter: string;
	if (share >= 0.6)
		limiter = `CPU across cores: mean ${summary.cpu_percent_mean}% of ${capacity}%`;
	else if (focus.length > 0 && focusCpu >= 80)
		limiter = `CPU in ${own.map((t) => t.command).join(", ")}: about ${Math.round(focusCpu / 100)} core(s) busy (${Math.round(focusCpu)}%) while the host is ${Math.round(share * 100)}% used`;
	else if (summary.disk_mb_per_s_mean >= 200)
		limiter = `disk I/O: mean ${summary.disk_mb_per_s_mean} MB/s`;
	else
		limiter = `serial work and waiting: host ${Math.round(share * 100)}% used, busiest ${focus.length > 0 ? "own " : ""}process ${lead?.command ?? "none in the top 10"} at ${lead?.cpu_percent_mean ?? 0}%`;
	// The repository is public: name only the step's own processes, and give
	// everything else on the host as a count and a total.
	const named = focus.length > 0 ? own : summary.top;
	const others = summary.top.filter((t) => !named.includes(t));
	const otherCpu = Math.round(
		others.reduce((s, t) => s + t.cpu_percent_mean, 0),
	);
	const top = [
		...named.map((t) => `${t.command} ${t.cpu_percent_mean}%`),
		...(others.length > 0
			? [`${others.length} other processes ${otherCpu}%`]
			: []),
	].join(", ");
	return {
		limiter,
		evidence: `probe run, not reported: ${summary.samples} samples over ${summary.seconds} s; host CPU mean ${summary.cpu_percent_mean}% peak ${summary.cpu_percent_peak}% of ${capacity}%; top ${top}; disk mean ${summary.disk_mb_per_s_mean} MB/s peak ${summary.disk_mb_per_s_peak} MB/s`,
	};
}

// ---------------------------------------------------------------- operator state

/**
 * Paths, taken from the home folder, under the real ~/.config/yen/ide/ that the
 * IDE tests once wrote: trust lists, the evidence files for pull request 123,
 * timeline.log and profile logs, and the folders that hold them.
 * tests/01-preload.ts now gives the suite its own home (tests/201), so this is
 * a cheap guard for an old checkout or another tool writing the same files: a
 * runtime run whose operator-state difference is only these paths cannot be
 * told apart from such a write, so it is inconclusive and runs again; any
 * other changed path is a real failure.
 */
const TEST_WRITTEN_PATHS = [
	/^\.config\/yen\/ide$/,
	/^\.config\/yen\/ide\/(evidence|profiles)$/,
	/^\.config\/yen\/ide\/(.*\/)?[^/]*trust[^/]*$/,
	/^\.config\/yen\/ide\/evidence\/pr-123-[^/]*\.md$/,
	/^\.config\/yen\/ide\/(.*\/)?timeline\.log$/,
	/^\.config\/yen\/ide\/profiles\/[^/]*\.log$/,
];

export function onlyTestWrittenPaths(changed: string[]): boolean {
	return (
		changed.length > 0 &&
		changed.every((p) => TEST_WRITTEN_PATHS.some((re) => re.test(p)))
	);
}

/** Free space under a path in KiB, from df. */
export function diskFreeKb(path: string): number {
	const line = run("/bin/df", ["-k", path]).stdout.trim().split("\n").at(-1);
	const free = Number(line?.split(/\s+/)[3]);
	if (!Number.isFinite(free))
		throw new Error(`df gave no free space for ${path}`);
	return free;
}

/** The floor other agents on this Mac need: 10 GiB free at all times. */
export const DISK_FLOOR_KB = 10 * 1024 * 1024;

/** Exit status of the watchdog when it stopped a step at the disk floor. */
export const DISK_FLOOR_EXIT = 75;

/**
 * bash -c DISK_WATCHDOG watchdog <floor KiB> <cmd> [args...]: runs the command
 * in its own process group while a background watcher polls every 3 s. Each
 * poll prints `BUDGET_LOAD <1-minute load>`, `BUDGET_OTHER <percent>` (the
 * CPU of every process outside the command's process group and tree, so a
 * child whose parent has exited is still the command's) and `BUDGET_FREE_KB` on
 * stderr and checks df; below the floor the watcher ends that group, the
 * only processes it started, and the script exits 75. The script returns as
 * soon as the command does, so the poll adds no time to a step, and a sysctl
 * and a df every 3 s are the same load in every run. Otherwise it exits with
 * the command's status.
 */
export const DISK_WATCHDOG = `floor=$1; shift
flag=$(/usr/bin/mktemp -t budget-disk-floor)
set -m
"$@" & pid=$!
set +m
(
  s=
  trap 'kill "$s" 2>/dev/null; exit 0' TERM
  while kill -0 "$pid" 2>/dev/null; do
    echo "BUDGET_LOAD $(/usr/sbin/sysctl -n vm.loadavg | /usr/bin/awk '{print $2}')" >&2
    /bin/ps -A -o pid=,ppid=,pgid=,%cpu=,comm= | /usr/bin/awk -v root="$pid" '
      { p[$1] = $2; g[$1] = $3; c[$1] = $4; n[$1] = $5 }
      END {
        for (k in p) {
          x = k; own = (g[k] == root)
          while (!own && x > 1) { if (x == root) { own = 1; break }; x = p[x] }
          if (!own) { t += c[k]; if (c[k] >= 20) top = top " " n[k] ":" c[k] }
        }
        printf "BUDGET_OTHER %.0f%s\\n", t, top
      }' >&2
    free=$(/bin/df -k . | /usr/bin/awk 'NR==2{print $4}')
    echo "BUDGET_FREE_KB $free" >&2
    if [ "$free" -lt "$floor" ]; then
      echo "DISK_FLOOR free_kb=$free floor_kb=$floor" >&2
      echo stopped > "$flag"
      kill -TERM -"$pid" 2>/dev/null
      exit 0
    fi
    /bin/sleep 3 & s=$!
    wait "$s"
  done
) & watcher=$!
wait "$pid"; status=$?
kill "$watcher" 2>/dev/null; wait "$watcher" 2>/dev/null
if [ -s "$flag" ]; then /bin/rm -f "$flag"; exit ${DISK_FLOOR_EXIT}; fi
/bin/rm -f "$flag"
exit "$status"
`;

/**
 * The most CPU, in percent of one core, that processes outside the step's own
 * process tree used at any poll: other work on the host, which the 1-minute
 * load cannot separate from the build's own threads. NaN when none printed.
 * The step log keeps the names of processes above 20%; the run file does not.
 */
export function otherCpuMaxFrom(stderr: string): number {
	const values = [...stderr.matchAll(/^BUDGET_OTHER (\d+)/gm)].map((m) =>
		Number(m[1]),
	);
	return values.length > 0 ? Math.max(...values) : Number.NaN;
}

/** Every other-work value the watchdog printed, in percent of one core. */
export function otherCpuPollsFrom(stderr: string): number[] {
	return [...stderr.matchAll(/^BUDGET_OTHER (\d+)/gm)].map((m) => Number(m[1]));
}

/** The lowest free disk (KiB) the watchdog printed, or NaN when it printed none. */
export function diskTroughFrom(stderr: string): number {
	const values = [...stderr.matchAll(/^BUDGET_FREE_KB (\d+)$/gm)].map((m) =>
		Number(m[1]),
	);
	return values.length > 0 ? Math.min(...values) : Number.NaN;
}

/** The highest load the watchdog printed, or NaN when it printed none. */
export function loadMaxFrom(stderr: string): number {
	const loads = [...stderr.matchAll(/^BUDGET_LOAD ([\d.]+)$/gm)].map((m) =>
		Number(m[1]),
	);
	return loads.length > 0 ? Math.max(...loads) : Number.NaN;
}

// ---------------------------------------------------------------- run files

export function scriptDigest(script: string): string {
	return sha256(readFileSync(join(REPO_ROOT, script)));
}

export function newRun(index: number, reported: boolean): BudgetRun {
	return {
		index,
		reported,
		load_before: loadAverage(),
		load_after: [],
		values: {},
		errors: 0,
		receipt: "",
	};
}

export function finishRun(r: BudgetRun, receipt: string): BudgetRun {
	r.load_after = loadAverage();
	r.receipt = receipt;
	return r;
}

/** Write the run file to scratch, and to rebuild/budget-runs/ unless it is a smoke run. */
export function writeRunFile(
	family: Family,
	script: string,
	opts: Options,
	runs: BudgetRun[],
	limiters: Record<string, Limiter>,
	blocked: Record<string, string>,
	notes: string[],
	stopped?: string,
): string {
	const file: RunFile = {
		family,
		label: opts.smoke ? "smoke" : "measured",
		evidence: "executed",
		harness: { script, sha256: scriptDigest(script) },
		cores: coreCount(),
		runs,
		limiters,
		blocked,
		notes,
		...(stopped ? { stopped } : {}),
	};
	const text = canonicalJson(file);
	const scratch = join(opts.work, `budget-${family}.json`);
	writeFileSync(scratch, text);
	if (opts.smoke) return scratch;
	const path = `${RUNS_DIR}/${family}.json`;
	writeChecked(path, text);
	return path;
}

export function readRunFile(path: string): RunFile | null {
	const full = join(REPO_ROOT, path);
	if (!existsSync(full)) return null;
	return JSON.parse(readFileSync(full, "utf8")) as RunFile;
}

/** A path for messages: relative to the work directory when it is inside it. */
export function shown(work: string, path: string): string {
	const rel = relative(work, path);
	return rel.startsWith("..") ? path : `<work>/${rel}`;
}

export function mustSpawn(
	cmd: string,
	args: string[],
	opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): { status: number | null; stdout: string; stderr: string } {
	const result = spawnSync(cmd, args, {
		cwd: opts.cwd,
		env: opts.env,
		encoding: "utf8",
		maxBuffer: 512 * 1024 * 1024,
	});
	if (result.error) throw result.error;
	return {
		status: result.status,
		stdout: result.stdout ?? "",
		stderr: result.stderr ?? "",
	};
}
