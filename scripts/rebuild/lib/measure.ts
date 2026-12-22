// Host facts, the run file and the comparison of the measurement runners
// (`80-app-size.ts`, `83-app-runtime.ts`, `84-shell-startup.ts`). A run file
// holds every run of every app with the load beside it, and says itself when
// its numbers are not a measurement.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
	privacyFindings,
	sha256,
} from "../../lib/rebuild-data";
import { mustRun, REPO_ROOT, run } from "./host";
import { pause } from "./interrupt";

const MIN_RUNS = 5;

export interface MeasuredRun {
	index: number;
	/** False for the probe run, whose values never reach the summary. */
	reported: boolean;
	load_before: number[];
	load_after: number[];
	/** Cores that other work kept busy, read around and during the run. */
	busy_cores: number[];
	/** Cores each process used during the step a metric times. */
	cores: Record<string, Record<string, number>>;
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
	/** Cores other work may keep busy during a measured run. */
	maxBusy: number;
}

/** Every value of a flag that may repeat. */
export function argValues(argv: string[], name: string): string[] {
	return argv.flatMap((arg, i) =>
		arg === name && argv[i + 1] ? [argv[i + 1] as string] : [],
	);
}

/** --runs <n> (default 5), --smoke, --max-busy <cores of other work> (default 2). */
export function parseOptions(argv: string[], work: string): Options {
	const smoke = argv.includes("--smoke");
	const runs = Number(argValues(argv, "--runs")[0] ?? (smoke ? 1 : MIN_RUNS));
	if (!Number.isInteger(runs) || runs < 1)
		throw new Error("--runs must be a positive integer");
	if (!smoke && runs < MIN_RUNS)
		throw new Error(
			`a measured run needs --runs ${MIN_RUNS} or more; use --smoke for a shorter proof`,
		);
	const maxBusy = Number(argValues(argv, "--max-busy")[0] ?? 2);
	if (!(maxBusy > 0)) throw new Error("--max-busy must be a number of cores");
	return { runs, smoke, work, maxBusy };
}

function busyCpuMs(): number {
	return cpus().reduce(
		(sum, { times }) => sum + times.user + times.nice + times.sys,
		0,
	);
}

/** Start a reading of the cores in use on the whole Mac; the result ends it. */
export function startBusyReading(): () => number {
	const busy = busyCpuMs();
	const at = nowMs();
	return () => (busyCpuMs() - busy) / (nowMs() - at);
}

/**
 * Wait until other work leaves the Mac alone and return the cores in use. The
 * load average is not used: the previous run's own work holds it up for
 * minutes. A smoke run reads once and goes on.
 */
export async function waitForQuiet(
	opts: Options,
	maxSeconds = 120,
): Promise<number> {
	const end = Date.now() + maxSeconds * 1000;
	for (;;) {
		const read = startBusyReading();
		await pause(2000);
		const busy = read();
		if (opts.smoke || busy <= opts.maxBusy) return busy;
		if (Date.now() > end)
			throw new Error(
				`other work kept ${busy.toFixed(1)} cores busy, above --max-busy ${opts.maxBusy}, for ${maxSeconds} s; a timing taken now is not a result`,
			);
	}
}

/**
 * Name what bounds a step from the cores each of its processes used: the
 * process that fills a core, or waiting when none does.
 */
export function cpuLimiter(cores: Record<string, number>): Limiter {
	const parts = Object.entries(cores).sort((a, b) => b[1] - a[1]);
	const [lead] = parts;
	if (!lead) throw new Error("no process was read for a limiter");
	for (const [name, used] of parts)
		if (!(used >= 0)) throw new Error(`${name} has no CPU reading`);
	const round = (n: number) => Math.round(n * 100) / 100;
	const evidence = `median of the runs: ${parts.map(([name, used]) => `${name} ${round(used)} cores`).join(", ")}`;
	return {
		limiter:
			lead[1] >= 0.8
				? `CPU in ${lead[0]}: ${round(lead[1])} cores`
				: `waiting: ${lead[0]} is the busiest at ${round(lead[1])} cores`,
		evidence,
	};
}

/** The limiter of each metric whose runs recorded CPU, from the median of the runs. */
export function cpuLimiters(runs: MeasuredRun[]): Record<string, Limiter> {
	const reported = runs.filter((r) => r.reported);
	const out: Record<string, Limiter> = {};
	for (const metric of Object.keys(reported[0]?.cores ?? {})) {
		const names = Object.keys(reported[0]?.cores[metric] ?? {});
		out[metric] = cpuLimiter(
			Object.fromEntries(
				names.map((name) => [
					name,
					median(reported.map((r) => r.cores[metric]?.[name] ?? Number.NaN)),
				]),
			),
		);
	}
	return out;
}

/** The order of `count` apps in a round: each one starts a round in turn. */
export function rotation(count: number, round: number): number[] {
	return Array.from({ length: count }, (_, i) => (i + round) % count);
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
		busy_cores: [],
		cores: {},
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

/** One app of a session, as given, before any verify copy is made of it. */
export interface Subject {
	name: string;
	app: string;
	runs: MeasuredRun[];
	limiters: Record<string, Limiter>;
}

export interface Measurement {
	kind: "size" | "runtime" | "shell";
	script: string;
	smoke: boolean;
	maxBusy: number;
	/** The first is compared with each other one. */
	subjects: Subject[];
	notes: string[];
	higherIsBetter?: (metric: string) => boolean;
	/** The metric to compare with in an app that lacks this one. */
	standIn?: (metric: string) => string;
	/** Pairs of metrics to compare inside each app, as `[metric, against]`. */
	within?: [string, string][];
}

export type Verdict =
	| "better"
	| "worse"
	| "equal"
	| "inconclusive"
	| "not a measurement";

export interface Comparison {
	metric: string;
	subject: string;
	against: string;
	/** Named when it is not `metric`. */
	against_metric?: string;
	/** The median over the other median. */
	ratio: number | null;
	verdict: Verdict;
	reason: string;
}

/** `a` against `b`: ranges that meet decide nothing, unless every value is the same. */
export function compare(
	a: Summary,
	b: Summary,
	higher: boolean,
): { verdict: Verdict; reason: string } {
	const [aLow, aHigh] = a.range;
	const [bLow, bHigh] = b.range;
	if (aLow === aHigh && bLow === bHigh && aLow === bLow)
		return { verdict: "equal", reason: "every run gave the same value" };
	if (aLow <= bHigh && bLow <= aHigh)
		return { verdict: "inconclusive", reason: "the ranges overlap" };
	return {
		verdict: aLow > bHigh === higher ? "better" : "worse",
		reason: "the ranges do not overlap",
	};
}

/** Why the numbers of a session are not a measurement; empty when they are. */
export function notAMeasurement(m: Measurement): string {
	if (m.smoke) return "a smoke run proves the runner only";
	if (m.kind === "size") return "";
	const reported = m.subjects.flatMap((s) => s.runs.filter((r) => r.reported));
	if (reported.some((r) => r.busy_cores.length === 0))
		return "a run has no reading of other work";
	const busiest = Math.max(...reported.flatMap((r) => r.busy_cores));
	return busiest <= m.maxBusy
		? ""
		: `other work kept ${Math.round(busiest * 10) / 10} cores busy, above ${m.maxBusy}`;
}

interface Side {
	name: string;
	metric: string;
	limited: boolean;
	summary: Summary;
}

function comparison(
	a: Side,
	b: Side,
	higher: boolean,
	invalid: string,
): Comparison {
	let result = compare(a.summary, b.summary, higher);
	if (!a.limited || !b.limited)
		result = { verdict: "inconclusive", reason: "no limiter is named" };
	if (invalid) result = { verdict: "not a measurement", reason: invalid };
	return {
		metric: a.metric,
		subject: a.name,
		against: b.name,
		...(b.metric === a.metric ? {} : { against_metric: b.metric }),
		ratio: b.summary.median > 0 ? a.summary.median / b.summary.median : null,
		...result,
	};
}

export function runFile(m: Measurement) {
	if (m.subjects.length === 0) throw new Error("no app was measured");
	const names = m.subjects.map((s) => s.name);
	if (new Set(names).size !== names.length)
		throw new Error(`two apps have one name: ${names.join(", ")}`);
	const reason = notAMeasurement(m);
	const summaries = new Map(m.subjects.map((s) => [s, summaryOf(s.runs)]));
	const side = (s: Subject, metric: string): Side | null => {
		const summary = summaries.get(s)?.[metric];
		return summary
			? { name: s.name, metric, limited: metric in s.limiters, summary }
			: null;
	};
	const pairs: [Side | null, Side | null][] = [];
	const [first, ...others] = m.subjects as [Subject, ...Subject[]];
	for (const other of others)
		for (const metric of Object.keys(summaries.get(first) ?? {}))
			pairs.push([
				side(first, metric),
				side(other, metric) ?? side(other, m.standIn?.(metric) ?? metric),
			]);
	for (const s of m.subjects)
		for (const [metric, against] of m.within ?? [])
			pairs.push([side(s, metric), side(s, against)]);
	return {
		comparisons: pairs.flatMap(([a, b]) =>
			a && b
				? [comparison(a, b, m.higherIsBetter?.(a.metric) ?? false, reason)]
				: [],
		),
		cores: coreCount(),
		harness: {
			script: m.script,
			sha256: sha256(readFileSync(join(REPO_ROOT, m.script))),
		},
		kind: m.kind,
		label: reason ? "not a measurement" : "measured",
		max_busy_cores: m.maxBusy,
		notes: m.notes,
		reason,
		subjects: Object.fromEntries(
			m.subjects.map((s) => {
				const loads = s.runs
					.filter((r) => r.reported)
					.flatMap((r) => [r.load_before[0], r.load_after[0]])
					.filter((n): n is number => n !== undefined);
				return [
					s.name,
					{
						app: appFacts(s.app),
						host_load: {
							one_minute_max: Math.max(...loads),
							one_minute_min: Math.min(...loads),
						},
						limiters: s.limiters,
						runs: s.runs,
						summary: summaries.get(s) as Record<string, Summary>,
					},
				];
			}),
		),
	};
}

/** A name for each app from its executable and version; equal ones get a number. */
export function subjectNames(apps: string[]): string[] {
	const names = apps.map((app) => {
		const { executable, version } = appFacts(app);
		return `${executable}-${version}`;
	});
	return names.map((name, i) => {
		const before = names.slice(0, i).filter((n) => n === name).length;
		return before > 0 ? `${name}#${before + 1}` : name;
	});
}

/** One line for each comparison and, for one app, each metric. */
export function reportLines(m: Measurement): string[] {
	const file = runFile(m);
	const n = (v: number) => String(Math.round(v * 1000) / 1000);
	const lines = Object.entries(file.subjects).flatMap(([name, s]) =>
		Object.entries(s.summary).map(
			([metric, v]) =>
				`VALUE|${name}|${metric}|median=${n(v.median)} range=${n(v.range[0])}..${n(v.range[1])} runs=${v.runs} limiter=${s.limiters[metric]?.limiter ?? "none named"}`,
		),
	);
	return [
		...lines,
		...file.comparisons.map(
			(c) =>
				`VERDICT|${c.subject} ${c.metric}|against ${c.against}${c.against_metric ? ` ${c.against_metric}` : ""}|${c.verdict}|ratio=${c.ratio === null ? "none" : n(c.ratio)}|${c.reason}`,
		),
		`LABEL|${file.label}${file.reason ? `|${file.reason}` : ""}`,
	];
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
