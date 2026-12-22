// Host facts and the run file of the measurement runners (`80-app-size.ts`,
// `83-app-runtime.ts`). The load goes beside every run, and a CPU and disk
// sampler runs during a runtime family's one unreported probe run, so its
// summary names the limiter.

import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
	privacyFindings,
	sha256,
} from "../../lib/rebuild-data";
import { mustRun, REPO_ROOT, run } from "./host";

const MIN_RUNS = 5;

export interface MeasuredRun {
	index: number;
	/** False for the probe run, whose values never reach the summary. */
	reported: boolean;
	load_before: number[];
	load_after: number[];
	values: Record<string, number>;
	receipt: string;
}

export interface Limiter {
	limiter: string;
	evidence: string;
}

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

// ---------------------------------------------------------------- run files

export function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1
		? (sorted[mid] as number)
		: ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

export function newRun(index: number, reported: boolean): MeasuredRun {
	return {
		index,
		reported,
		load_before: loadAverage(),
		load_after: [],
		values: {},
		receipt: "",
	};
}

export function finishRun(r: MeasuredRun, receipt: string): MeasuredRun {
	r.load_after = loadAverage();
	r.receipt = receipt;
	return r;
}

export interface Summary {
	median: number;
	range: [number, number];
	runs: number;
}

/** The median, range and count of each value over the reported runs. */
export function summaryOf(runs: MeasuredRun[]): Record<string, Summary> {
	const reported = runs.filter((r) => r.reported);
	if (reported.length === 0) throw new Error("no reported run");
	const keys = new Set(reported.flatMap((r) => Object.keys(r.values)));
	const out: Record<string, Summary> = {};
	for (const key of [...keys].sort()) {
		const values = reported.map((r) => {
			const value = r.values[key];
			if (value === undefined || !Number.isFinite(value))
				throw new Error(`run ${r.index} has no value for ${key}`);
			return value;
		});
		out[key] = {
			median: median(values),
			range: [Math.min(...values), Math.max(...values)],
			runs: values.length,
		};
	}
	return out;
}

export interface AppFacts {
	executable: string;
	executable_sha256: string;
	identifier: string;
	version: string;
}

function plistValue(plist: string, key: string): string {
	return mustRun("plutil", ["-extract", key, "raw", "-o", "-", plist]).trim();
}

/** What a run file says about the app it measured; never its path. */
export function appFacts(app: string): AppFacts {
	const plist = join(app, "Contents/Info.plist");
	if (!existsSync(plist)) throw new Error(`${app} has no Contents/Info.plist`);
	const executable = plistValue(plist, "CFBundleExecutable");
	return {
		executable,
		executable_sha256: sha256(
			readFileSync(join(app, "Contents/MacOS", executable)),
		),
		identifier: plistValue(plist, "CFBundleIdentifier"),
		version: plistValue(plist, "CFBundleShortVersionString"),
	};
}

export interface Measurement {
	kind: "size" | "runtime";
	script: string;
	/** The app as given, before any verify copy is made of it. */
	app: string;
	smoke: boolean;
	runs: MeasuredRun[];
	limiters: Record<string, Limiter>;
	notes: string[];
}

export function runFile(m: Measurement) {
	const loads = m.runs
		.filter((r) => r.reported)
		.flatMap((r) => [r.load_before[0], r.load_after[0]])
		.filter((n): n is number => n !== undefined);
	return {
		app: appFacts(m.app),
		cores: coreCount(),
		harness: {
			script: m.script,
			sha256: sha256(readFileSync(join(REPO_ROOT, m.script))),
		},
		host_load: {
			one_minute_max: Math.max(...loads),
			one_minute_min: Math.min(...loads),
		},
		kind: m.kind,
		label: m.smoke ? "smoke" : "measured",
		limiters: m.limiters,
		notes: m.notes,
		runs: m.runs,
		summary: summaryOf(m.runs),
	};
}

/** Write the run file to the work folder and return its path. */
export function writeRunFile(work: string, m: Measurement): string {
	const text = canonicalJson(runFile(m));
	const path = join(work, `${m.kind}.json`);
	const findings = privacyFindings(text, path, machinePrivacyContext());
	if (findings.length > 0)
		throw new Error(
			`refusing to write the run file: ${findings.map((f) => f.problem).join(", ")}`,
		);
	writeFileSync(path, text);
	return path;
}
