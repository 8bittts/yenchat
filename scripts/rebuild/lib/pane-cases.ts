// The cases of the pane comparison (`142-pane-compare.ts`): their input files,
// what each process runs, and the judges of its answers. A judge throws on a
// missing or different answer; it never returns a number for one.

import { closeSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import { cpuLimiters, type Limiter, type MeasuredRun, median } from "./measure";

const MIB = 1024 * 1024;

/** How much work a run does. A smoke run only proves that each case works. */
export interface Size {
	fileMiB: number;
	/** Prints of the plain file for the 1 GiB case. */
	bigRepeat: number;
	historyLines: number;
	keys: number;
	paintChanges: number;
	scrolls: number;
	starts: number;
	idleSeconds: number;
	closedPanes: number;
	settleSeconds: number;
	hiddenSeconds: number;
	prints: number;
	smallWrites: number;
}
export const FULL: Size = {
	fileMiB: 32,
	bigRepeat: 32,
	historyLines: 900_000,
	keys: 40,
	paintChanges: 1000,
	scrolls: 500,
	starts: 10,
	idleSeconds: 12,
	closedPanes: 100,
	settleSeconds: 5,
	hiddenSeconds: 30,
	prints: 20,
	smallWrites: 40_000,
};
export const SMOKE: Size = {
	fileMiB: 1,
	bigRepeat: 2,
	historyLines: 100_000,
	keys: 5,
	paintChanges: 125,
	scrolls: 30,
	starts: 2,
	idleSeconds: 2,
	closedPanes: 10,
	settleSeconds: 1,
	hiddenSeconds: 1,
	prints: 3,
	smallWrites: 2000,
};

/** One 60 Hz frame, which the control case adds to every answer. */
export const DELAY_US = 16_667;

// A change needs a full 60 Hz refresh plus time to submit the frame.
const EVENT_INTERVAL_MS = 20;

const WORDS =
	"the quick brown fox jumps over a lazy dog while seven wizards mix liquor in quart jugs".split(
		" ",
	);
const SCRIPTS = [
	"漢字仮名交じり文",
	"Ελληνικά κείμενα",
	"русский текст",
	"e\u0301a\u0300o\u0302n\u0303",
	"👩‍💻🚀🇯🇵👍🏽",
	"한국어 문장",
	"─│┌┐└┘█▓",
];
const CRLF = "\r\n";

/** Line `i` of an input. The same call always gives the same text. */
export const INPUTS: Record<string, (i: number) => string> = {
	plain: (i) =>
		Array.from({ length: 14 }, (_, n) => WORDS[(i * 7 + n * 5) % 17]).join(
			" ",
		) + CRLF,
	color: (i) =>
		`${Array.from({ length: 12 }, (_, n) => {
			const word = WORDS[(i + n * 3) % 17];
			return n % 2
				? `\x1b[38;5;${(i + n * 11) % 256}m${word}`
				: `\x1b[1;38;2;${(i * 3) % 256};${(n * 20) % 256};90;48;5;${(i + n) % 256}m${word}`;
		}).join(" ")}\x1b[0m${CRLF}`,
	unicode: (i) =>
		SCRIPTS.map((_, n) => SCRIPTS[(i + n) % SCRIPTS.length]).join(" ") + CRLF,
	long: (i) =>
		Array.from({ length: 20_000 }, (_, n) => WORDS[(i + n) % 17]).join(" ") +
		CRLF,
	history: (i) => `${i + 1} ${INPUTS.plain?.(i)}`,
};

/** Write one input file: whole lines up to `bytes`, or exactly `lines` lines. */
export function writeInput(
	path: string,
	line: (i: number) => string,
	until: { bytes: number } | { lines: number },
): void {
	const file = openSync(path, "wx");
	try {
		let written = 0;
		let part = "";
		for (let i = 0; ; i++) {
			if ("lines" in until ? i === until.lines : written >= until.bytes) break;
			const text = line(i);
			written += Buffer.byteLength(text);
			part += text;
			if (part.length > MIB) {
				writeSync(file, part);
				part = "";
			}
		}
		writeSync(file, part);
	} finally {
		closeSync(file);
	}
}

export function writeInputs(dir: string, size: Size): void {
	for (const [name, line] of Object.entries(INPUTS))
		writeInput(
			join(dir, name),
			line,
			name === "history"
				? { lines: size.historyLines }
				: { bytes: size.fileMiB * MIB },
		);
}

/** The paint case that runs with the shader of the stage. */
const SHADER = "shader";

/** The configuration file of a case, in the folder its process runs in. */
export const configurationOf = (args: string[]): string =>
	args[1] === SHADER ? "config-shader" : "config";

/** A blur of 64 samples. It reads no time, so only a change of the program draws a frame. */
export const SHADER_SOURCE = `void mainImage(out vec4 color, in vec2 at) {
  vec4 sum = vec4(0.0);
  for (int i = 0; i < 64; i++) {
    vec2 step = vec2(float(i % 8) - 3.5, float(i / 8) - 3.5);
    sum += texture(iChannel0, (at + step) / iResolution.xy);
  }
  color = sum / 64.0;
}
`;

/** The arguments of each process of a run, in order. A new process starts clean. */
export function caseArguments(dir: string, size: Size): string[][] {
	const file = (name: string) => join(dir, name);
	const keys = String(size.keys);
	return [
		...["plain", "color", "unicode", "long"].map((name) => [
			"output",
			`output-${name}-mib-per-s`,
			file(name),
			"1",
		]),
		["output", "output-1gib-mib-per-s", file("plain"), String(size.bigRepeat)],
		["key", "key-to-frame", keys, "0"],
		["key", "key-to-frame-delayed", keys, String(DELAY_US)],
		...["one", "all", "words", "mixed", "pictures", SHADER].map((what) => [
			"paint",
			what,
			String(size.paintChanges),
			String(EVENT_INTERVAL_MS),
		]),
		["last", file("plain"), String(size.prints)],
		["small", String(size.smallWrites)],
		[
			"scroll",
			file("history"),
			String(size.scrolls),
			String(EVENT_INTERVAL_MS),
		],
		["start", String(size.starts)],
		...["1", "20"].flatMap((count) =>
			["visible", "hidden"].map((state) => [
				"idle",
				count,
				state,
				String(size.idleSeconds),
			]),
		),
		[
			"memory",
			file("history"),
			String(size.closedPanes),
			String(size.settleSeconds),
			String(size.hiddenSeconds),
		],
	];
}

export interface CaseResult {
	values: Record<string, number>;
	cores: Record<string, Record<string, number>>;
	grid: string;
	frames: number;
	/** CPU seconds of the programs in the panes. */
	programs: number;
	history?: number;
	/** The changes or scrolls that the pane was given. */
	events?: number;
	/** What the process used for all of `events`. */
	cost?: { name: string; cpuMs: number; gpuMs: number; minstr: number };
}

// The engine also draws refreshes without a change, so a cost per frame would flatter it.
function costValues(result: CaseResult): Record<string, number> {
	const { cost, events = 0, frames } = result;
	if (!cost) return {};
	return {
		[`${cost.name}-cpu-ms`]: cost.cpuMs / events,
		[`${cost.name}-gpu-ms`]: cost.gpuMs / events,
		[`${cost.name}-minstr`]: cost.minstr / events,
		[`${cost.name}-frames`]: frames / events,
	};
}

/** The one answer of a process that ended well. */
export function caseResult(status: number | null, output: string): CaseResult {
	const lines = output.split("\n").filter((l) => l.startsWith("RESULT "));
	if (status !== 0 || lines.length !== 1)
		throw new Error(
			`the pane program ended with ${status} and ${lines.length} results: ${/^pane-host: .*$/m.exec(output)?.[0] ?? "no reason given"}`,
		);
	const result = JSON.parse((lines[0] as string).slice(7)) as CaseResult;
	Object.assign(result.values, costValues(result));
	const values = Object.entries(result.values);
	if (values.length === 0) throw new Error("the pane program gave no value");
	for (const [name, value] of values)
		if (!Number.isFinite(value)) throw new Error(`${name} is not a number`);
	if (!/^\d+x\d+$/.test(result.grid)) throw new Error("no grid was reported");
	return result;
}

type Work = Pick<CaseResult, "grid" | "history" | "events">;

/** Both sides must show the same grid, keep the same history and get the same events. */
export function sameWork(name: string, a: Work, b: Work): void {
	if (a.grid !== b.grid)
		throw new Error(`${name}: one side shows ${a.grid}, the other ${b.grid}`);
	if (a.history !== b.history)
		throw new Error(
			`${name}: one side keeps ${a.history} lines, the other ${b.history}`,
		);
	if (a.events !== b.events)
		throw new Error(
			`${name}: one side got ${a.events} events, the other ${b.events}`,
		);
}

/** Pairs inside one side that must differ, or the runner cannot see a slower pane. */
export const CONTROLS: [slower: string, faster: string][] = [
	["key-to-frame-delayed-ms", "key-to-frame-ms"],
	["update-all-minstr", "update-one-minstr"],
	["update-shader-gpu-ms", "update-one-gpu-ms"],
];

/** The controls that did not hold. Every run of the slower metric must be above every other run. */
export function failedControls(runs: MeasuredRun[]): string[] {
	const reported = runs.filter((r) => r.reported);
	if (reported.length === 0) throw new Error("no reported run");
	const all = (metric: string) =>
		reported.map((r) => r.values[metric] ?? Number.NaN);
	return CONTROLS.filter(
		([slower, faster]) =>
			!(Math.min(...all(slower)) > Math.max(...all(faster))),
	).map(
		([slower, faster]) =>
			`${slower} ${median(all(slower))} is not above ${faster} ${median(all(faster))}`,
	);
}

/** Below this, a side drew several changes as one. A loaded Mac makes a pane do that. */
const FRAMES_PER_EVENT = 0.9;

/** The costs of runs that skipped frames. The engine may draw more than it was asked, which only adds to its cost. */
export function skippedFrames(runs: MeasuredRun[]): string[] {
	const drawn = runs
		.filter((r) => r.reported)
		.flatMap((r) => Object.entries(r.values))
		.filter(([name]) => name.endsWith("-frames"));
	if (drawn.length === 0) throw new Error("no frame count");
	return drawn
		.filter(([, frames]) => !(frames >= FRAMES_PER_EVENT))
		.map(
			([name, frames]) => `${name} ${frames} is below one frame for each event`,
		);
}

export const higherIsBetter = (metric: string): boolean =>
	metric.endsWith("-per-s");

const COUNTER: Limiter = {
	limiter: "none: a counter over a fixed time, not a timing",
	evidence: "the kernel's counters of the process",
};
const COUNT: Limiter = {
	limiter: "none: a count per event, not a timing",
	evidence: "the kernel's instruction counter and the completed frames",
};
const FOOTPRINT: Limiter = {
	limiter: "none: a footprint after a fixed workload, not a timing",
	evidence: "the kernel's footprint of the process, once a run",
};

const GRAPHICS: Limiter = {
	limiter: "the graphics processor, whose own time this is",
	evidence: "the start and the end of each command buffer of the process",
};

const CLOCK: Limiter = {
	limiter: "none: the refresh rate of the main display, which paces both sides",
	evidence: "the ticks of the display's own link for 1 s",
};

export function paneLimiters(runs: MeasuredRun[]): Record<string, Limiter> {
	const metrics = runs.flatMap((r) => Object.keys(r.values));
	const fixed = (prefix: string, limiter: Limiter) =>
		Object.fromEntries(
			metrics.filter((m) => m.startsWith(prefix)).map((m) => [m, limiter]),
		);
	const graphics = metrics.filter((m) => m.endsWith("-gpu-ms"));
	const counted = metrics.filter((m) => /-(minstr|kinstr|frames)$/.test(m));
	return {
		...cpuLimiters(runs),
		...Object.fromEntries(counted.map((m) => [m, COUNT])),
		...Object.fromEntries(graphics.map((m) => [m, GRAPHICS])),
		...fixed("idle-", COUNTER),
		...fixed("memory-", FOOTPRINT),
		...fixed("screen-clock-", CLOCK),
	};
}
