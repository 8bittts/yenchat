// Shared facts and pure parsing for the direct VT pane (`_docs/16-rebuild.md`
// → Direct VT pane): where the package and its evidence live, how a
// `swift test` log is counted, and how the package sources are scanned.
// 93-vt-pane-run.ts does the I/O; tests/217 checks this logic offline.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./host";

export const PACKAGE_DIR = "yen-vt";
export const INPUTS_FILE = "yen-vt/vt-inputs.json";
export const EVIDENCE_DIR = "rebuild/vt-pane";
export const REPORT_FILE = "rebuild/vt-pane/report.json";
export const COVERAGE_FILE = "rebuild/vt-pane/adapter-coverage.json";
export const FRAMES = ["shell-echo.png", "colors.png", "kitty-rgba.png"];
/** Folders a local build leaves in the package; never staged or scanned. */
export const PACKAGE_LOCAL_ONLY = [
	"GhosttyVt.xcframework",
	".build",
	".swiftpm",
];
/** The one test the sanitizer negative control enables. */
export const TSAN_NEGATIVE_TEST = "negativeControlBypassingTheQueueRaces";
export const TSAN_NEGATIVE_ENV = "YEN_VT_TSAN_NEGATIVE";
/**
 * With this set, libdispatch traps when a descriptor closes while a dispatch
 * source still monitors it, where it otherwise only logs. The plain runs set
 * it, so a pane that closes its pty too early fails the run.
 */
export const STRICT_ENV = { LIBDISPATCH_STRICT: "1" };
/** The one test the strict-libdispatch negative control enables. */
export const STRICT_NEGATIVE_TEST =
	"negativeControlClosingAMonitoredDescriptorTraps";
export const STRICT_NEGATIVE_ENV = "YEN_VT_STRICT_NEGATIVE";
/** The labels of the two negative controls in the run record. */
export const STRICT_CONTROL = "libdispatch-strict";
export const TSAN_CONTROL = "thread-sanitizer";
/** Tests a normal run skips: each runs alone in its own runner step. */
export const GATED_TESTS = [TSAN_NEGATIVE_TEST, STRICT_NEGATIVE_TEST];
/** The budget row the memory workloads are recorded beside. */
export const MEMORY_BUDGET_ROW = "BUD-memory-after-workload";
/** The workloads residentBytesPerWorkload measures, in its order. */
export const MEMORY_WORKLOADS = ["empty", "lines-10000", "print-32mib"];
/** Why the pane's numbers and the budget's cannot be compared. */
export const MEMORY_NOT_COMPARABLE =
	"The pane reads the terminal's resident bytes from the library's memory report in a test process with no window; BUD-memory-after-workload reads the physical footprint of the whole signed app in a window after its print and 40 keys, and has no reference value yet. Method, scope and unit differ, so no budget is checked.";

/** How `swift test` reports a test process that libdispatch trapped. */
export const TRAP_LINE = /exited with unexpected signal code 5\b/;

export interface VtInputs {
	library: string;
	version: string;
	release_dir: string;
	xcframework: { name: string; sha256: string; link_as: string };
	sha256sums_sha256: string;
	minisign_public_key: string;
	deployment_target: string;
	architecture: string;
}

export function readInputs(root: string = REPO_ROOT): VtInputs {
	return JSON.parse(readFileSync(join(root, INPUTS_FILE), "utf8")) as VtInputs;
}

/** Disagreements between the package's declared input and the release pin. */
export function inputProblems(
	inputs: VtInputs,
	pin: {
		version: string;
		release_dir: string;
		sha256sums_sha256: string;
		artifacts: { name: string; sha256: string }[];
		signature: { public_key: string };
	},
): string[] {
	const problems: string[] = [];
	const artifact = pin.artifacts.find(
		(a) => a.name === inputs.xcframework.name,
	);
	if (inputs.version !== pin.version)
		problems.push("version differs from the pin");
	if (inputs.release_dir !== pin.release_dir)
		problems.push("release_dir differs from the pin");
	if (inputs.sha256sums_sha256 !== pin.sha256sums_sha256)
		problems.push("SHA256SUMS digest differs from the pin");
	if (!artifact)
		problems.push(`${inputs.xcframework.name} is not a pinned artifact`);
	else if (artifact.sha256 !== inputs.xcframework.sha256)
		problems.push("XCFramework digest differs from the pin");
	if (inputs.minisign_public_key !== pin.signature.public_key)
		problems.push("minisign key differs from the pin");
	if (
		inputs.xcframework.name !== `ghostty-vt-${inputs.version}.xcframework.zip`
	)
		problems.push("XCFramework name does not carry the version");
	return problems;
}

export interface TestCounts {
	passed: string[];
	failed: string[];
	skipped: string[];
	/** The count from the "Test run with N tests" summary line, or null. */
	summaryTotal: number | null;
	summaryPassed: boolean;
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** Count Swift Testing results from a `swift test` console log. */
export function parseTestLog(log: string): TestCounts {
	const text = log.replace(ANSI, "");
	const names = (re: RegExp): string[] =>
		[...text.matchAll(re)].map((m) => m[1] as string).sort();
	const summary =
		/Test run with (\d+) tests? in \d+ suites? (passed|failed)/.exec(text);
	return {
		passed: names(/^✔ Test (\w+)\(\) passed/gm),
		failed: names(/^✘ Test (\w+)\(\) failed/gm),
		skipped: names(/^➜ Test (\w+)\(\) skipped/gm),
		summaryTotal: summary ? Number(summary[1]) : null,
		summaryPassed: summary?.[2] === "passed",
	};
}

/**
 * A run passes only with a passing summary, at least one test passed, no
 * failure, and every expected test either passed or (only a gated
 * negative control) skipped.
 */
export function runProblems(counts: TestCounts, expected: string[]): string[] {
	const problems: string[] = [];
	if (counts.summaryTotal === null) problems.push("no test summary line");
	if (!counts.summaryPassed) problems.push("the summary does not say passed");
	if (counts.passed.length === 0) problems.push("zero tests passed");
	if (counts.failed.length > 0)
		problems.push(`failed: ${counts.failed.join(", ")}`);
	const seen = new Set([...counts.passed, ...counts.skipped]);
	const missing = expected.filter((name) => !seen.has(name));
	if (missing.length > 0) problems.push(`not run: ${missing.join(", ")}`);
	const extraSkips = counts.skipped.filter((n) => !GATED_TESTS.includes(n));
	if (extraSkips.length > 0) problems.push(`skipped: ${extraSkips.join(", ")}`);
	return problems;
}

export interface MemoryLine {
	workload: string;
	resident_bytes: number;
	image_bytes: number;
}

/** The VTP-MEMORY lines residentBytesPerWorkload prints into a test log. */
export function parseMemoryLines(log: string): MemoryLine[] {
	return [
		...log
			.replace(ANSI, "")
			.matchAll(
				/^VTP-MEMORY\|workload=([\w-]+)\|resident_bytes=(\d+)\|image_bytes=(\d+)$/gm,
			),
	].map((m) => ({
		workload: m[1] as string,
		resident_bytes: Number(m[2]),
		image_bytes: Number(m[3]),
	}));
}

export interface MemoryRecord {
	budget_row: string;
	comparable: boolean;
	reason: string;
	source: string;
	unit: string;
	workloads: {
		workload: string;
		resident_bytes: number[];
		image_bytes: number[];
	}[];
}

/**
 * The memory record of several runs: each workload's bytes in run order.
 * Throws when a run lacks a workload or reports one twice.
 */
export function memoryRecord(runs: MemoryLine[][]): MemoryRecord {
	const workloads = MEMORY_WORKLOADS.map((workload) => {
		const lines = runs.map((run, i) => {
			const found = run.filter((l) => l.workload === workload);
			if (found.length !== 1)
				throw new Error(
					`run ${i + 1} reports ${found.length} ${workload} memory lines`,
				);
			return found[0] as MemoryLine;
		});
		return {
			workload,
			resident_bytes: lines.map((l) => l.resident_bytes),
			image_bytes: lines.map((l) => l.image_bytes),
		};
	});
	return {
		budget_row: MEMORY_BUDGET_ROW,
		comparable: false,
		reason: MEMORY_NOT_COMPARABLE,
		source:
			"Pane.memory().residentBytes, the library's GHOSTTY_TERMINAL_DATA_MEMORY_USAGE",
		unit: "bytes",
		workloads,
	};
}

/** Every Swift file under a package folder, relative to it, sorted. */
export function swiftFiles(root: string, dir = ""): string[] {
	const out: string[] = [];
	for (const name of readdirSync(join(root, dir))) {
		const rel = dir ? `${dir}/${name}` : name;
		if (PACKAGE_LOCAL_ONLY.includes(name)) continue;
		if (statSync(join(root, rel)).isDirectory())
			out.push(...swiftFiles(root, rel));
		else if (
			name.endsWith(".swift") ||
			name.endsWith(".c") ||
			name.endsWith(".h")
		)
			out.push(rel);
	}
	return out.sort();
}

/** The names of the `@Test` functions declared in Swift test sources. */
export function declaredTests(sources: Record<string, string>): string[] {
	const names: string[] = [];
	for (const text of Object.values(sources)) {
		for (const m of text.matchAll(/@Test\b[\s\S]*?\bfunc\s+(\w+)\s*\(/g)) {
			names.push(m[1] as string);
		}
	}
	return names.sort();
}

/** Read every package source file into a map keyed by its relative path. */
export function readSources(root: string, sub: string): Record<string, string> {
	const base = join(root, sub);
	const out: Record<string, string> = {};
	for (const rel of swiftFiles(base))
		out[`${sub}/${rel}`] = readFileSync(join(base, rel), "utf8");
	return out;
}

// ---- Source scans (tests/217) ------------------------------------------------

/**
 * Signs that the package grew its own escape-sequence parser or cell grid:
 * byte-level escape handling, a CSI/OSC/DCS state machine, or a 2-D cell
 * store. The library owns all of these.
 */
const OWN_PARSER_OR_GRID: { what: string; re: RegExp }[] = [
	{
		what: "an escape-byte comparison",
		re: /(==|case)\s*(0x1[bB]|27\b|"\\u\{1[bB]\}"|"\\e")/,
	},
	{
		what: "a parser state enum",
		re: /\benum\s+\w*(Parser|ParseState|VTState|EscapeState)\b/,
	},
	{
		what: "a CSI, OSC or DCS dispatcher",
		re: /\b(func|case)\s+(csi|osc|dcs|esc)(Dispatch|Param|Final)?\w*\s*[(:]/i,
	},
	{
		what: "a two-dimensional cell store",
		re: /\[\[\s*(Cell|CellModel|Character|UInt32|Unicode\.Scalar)\s*\]\]/,
	},
	{
		what: "an SGR parameter parser",
		re: /\bsgr\w*\s*\(|parseSGR|parseParams/i,
	},
];

/** Findings of the parser and grid scan over non-test package sources. */
export function ownParserFindings(sources: Record<string, string>): string[] {
	const findings: string[] = [];
	for (const [path, text] of Object.entries(sources)) {
		if (path.includes("/Tests/")) continue;
		const code = stripComments(text);
		for (const { what, re } of OWN_PARSER_OR_GRID) {
			if (re.test(code)) findings.push(`${path}: ${what}`);
		}
	}
	return findings;
}

/** Library functions whose result carries no GhosttyResult to check. */
export const UNCHECKED_ALLOWED = new Set([
	"ghostty_terminal_vt_write",
	"ghostty_terminal_free",
	"ghostty_formatter_free",
	"ghostty_free",
	"ghostty_alloc",
	"ghostty_render_state_free",
	"ghostty_render_state_row_iterator_free",
	"ghostty_render_state_row_cells_free",
	"ghostty_render_state_image_iterator_free",
	"ghostty_render_state_row_iterator_next",
	"ghostty_render_state_row_cells_next",
	"ghostty_render_state_image_iterator_next",
	"ghostty_key_encoder_free",
	"ghostty_key_event_free",
	"ghostty_mouse_encoder_free",
	"ghostty_mouse_event_free",
	"ghostty_selection_gesture_free",
	"ghostty_selection_gesture_event_free",
	"ghostty_search_free",
	"ghostty_kitty_graphics_image",
	"ghostty_version",
	"ghostty_mode_new",
]);

/**
 * Calls to `ghostty_*` functions whose GhosttyResult is not checked. A call is
 * checked when it is the argument of `vt(` or `vtValue(`, when it is compared
 * with a `GHOSTTY_` result right after it closes, when it is bound to a name
 * that a later `vt(name` or comparison reads, or when a closure returns it to
 * a caller that binds and checks it. A discarded result (`_ =`) is always a
 * finding; functions that return no result are listed in UNCHECKED_ALLOWED.
 */
export function uncheckedResultFindings(
	sources: Record<string, string>,
): string[] {
	const findings: string[] = [];
	for (const [path, text] of Object.entries(sources)) {
		if (path.includes("/Tests/") || !path.endsWith(".swift")) continue;
		const code = stripComments(text);
		for (const call of code.matchAll(/\bghostty_\w+(?=\s*\()/g)) {
			const verdict = callVerdict(code, call.index ?? 0, call[0]);
			if (verdict) findings.push(`${path}: ${verdict} result of ${call[0]}`);
		}
	}
	return findings;
}

/** "discarded", "unchecked", or null when the call's result is checked. */
function callVerdict(code: string, index: number, name: string): string | null {
	if (UNCHECKED_ALLOWED.has(name)) return null;
	const before = code.slice(Math.max(0, index - 200), index);
	const line = before.slice(before.lastIndexOf("\n") + 1);
	if (/\b_\s*=\s*$/.test(line)) return "discarded";
	if (/\b(vt|vtValue)\(\s*$/.test(before)) return null;
	const close = closingParen(code, index + name.length);
	const after = code.slice(close + 1, close + 400);
	if (/^\s*(==|!=)\s*GHOSTTY_/.test(after)) return null;
	const bound = /\b(?:let|var)\s+(\w+)\s*=\s*$/.exec(line);
	if (bound && readsResult(after, bound[1] as string)) return null;
	if (/\breturn\s+$/.test(line)) return null;
	return "unchecked";
}

function readsResult(after: string, variable: string): boolean {
	const name = variable.replace(/[^\w]/g, "");
	// Checked here, or returned (alone or in a tuple) to a caller that binds it.
	return new RegExp(
		`\\b(vt|vtValue)\\(\\s*${name}\\b|\\b${name}\\s*(==|!=)\\s*GHOSTTY_|\\breturn\\s*\\(?\\s*${name}\\b`,
	).test(after);
}

/** Index of the parenthesis that closes the one opening at or after `from`. */
function closingParen(code: string, from: number): number {
	let depth = 0;
	for (let k = code.indexOf("(", from); k < code.length; k++) {
		if (code[k] === "(") depth++;
		if (code[k] === ")") depth--;
		if (depth === 0) return k;
	}
	return code.length;
}

/** Blank out comments and string literals, so names in prose are not calls. */
function stripComments(text: string): string {
	return text
		.replace(/\/\*[\s\S]*?\*\//g, " ")
		.replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
		.replace(/\/\/[^\n]*/g, "");
}
