// The package side of a library update rehearsal (`_docs/16-rebuild.md` →
// Library update rehearsal): the package files as digests, the edits a staged
// copy carries, a test log as one result per declared test, and why a test
// failed. Pure: tests/230 runs it on made-up logs and file maps.

import { sha256 } from "../../lib/rebuild-data";
import { GATED_TESTS, parseTestLog } from "./vt-pane-run";

export type TestResult = "passed" | "failed" | "skipped" | "not-run";

export interface SuiteRun {
	exit: number | null;
	summary_total: number | null;
	summary_passed: boolean;
	results: Record<string, TestResult>;
	/** The first issue line Swift Testing printed for each failed test. */
	issues: Record<string, string>;
}

/** Path → `sha256:<hex>` of each package file. */
export type FileMap = Record<string, string>;

/**
 * A file digest as the record stores it. The prefix keeps a path that names
 * a key (`KeyMap.swift`, `key.h`) followed by bare hex from reading as a
 * credential to gitleaks' generic rule.
 */
export function fileDigest(text: string): string {
	return `sha256:${sha256(text)}`;
}

export function fileMap(files: Record<string, string>): FileMap {
	const out: FileMap = {};
	for (const [path, text] of Object.entries(files).sort())
		out[path] = fileDigest(text);
	return out;
}

/** The paths whose digest differs between two file maps, or that only one holds. */
export function changedFiles(a: FileMap, b: FileMap): string[] {
	const paths = new Set([...Object.keys(a), ...Object.keys(b)]);
	return [...paths].filter((p) => a[p] !== b[p]).sort();
}

/** Every package source (Swift, C, header) that quotes the pinned version: a second pin. */
export function pinLiterals(
	sources: Record<string, string>,
	version: string,
): string[] {
	const quoted = `"${version}"`;
	return Object.entries(sources)
		.filter(([, text]) => text.includes(quoted))
		.map(([path]) => path)
		.sort();
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** The first issue each test recorded, from `✘ Test name() recorded an issue at <where>: <text>`. */
function issueLines(log: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const m of log
		.replace(ANSI, "")
		.matchAll(
			/^✘ Test (\w+)\(\) recorded an issue(?: at [^:\n]+:\d+:\d+)?: (.*)$/gm,
		)) {
		const name = m[1] as string;
		out[name] ??= (m[2] as string).trim();
	}
	return out;
}

/** One result per declared test; a declared test the log does not name is `not-run`. */
export function suiteRun(
	log: string,
	exit: number | null,
	declared: string[],
): SuiteRun {
	const counts = parseTestLog(log);
	const results: Record<string, TestResult> = {};
	for (const name of declared) results[name] = "not-run";
	for (const name of counts.skipped) results[name] = "skipped";
	for (const name of counts.passed) results[name] = "passed";
	for (const name of counts.failed) results[name] = "failed";
	const issues = issueLines(log);
	const failedIssues: Record<string, string> = {};
	for (const name of counts.failed)
		failedIssues[name] = issues[name] ?? "no issue line";
	return {
		exit,
		summary_total: counts.summaryTotal,
		summary_passed: counts.summaryPassed,
		results,
		issues: failedIssues,
	};
}

/** A failed test's reason: the first known cause whose pattern matches its issue line. */
export interface FailureCause {
	id: string;
	pattern: RegExp;
	reason: string;
}

/**
 * Why a test of a staged copy can fail in a rehearsal. A failure no cause
 * matches is unlisted, and `77 --check` fails on it.
 */
export const FAILURE_CAUSES: FailureCause[] = [
	{
		id: "second-pin",
		pattern: /headers are [0-9.]+, the package pins [0-9.]+/,
		reason:
			"VTLibrary.pinnedVersion in yen-vt/Sources/YenVT/Library.swift still names the old release, so checkCompatibility() throws before a pane starts",
	},
];

export interface ListedFailure {
	test: string;
	cause: string;
	reason: string;
}

export function listFailures(
	run: SuiteRun,
	causes: FailureCause[] = FAILURE_CAUSES,
): ListedFailure[] {
	const out: ListedFailure[] = [];
	for (const [test, issue] of Object.entries(run.issues).sort()) {
		const cause = causes.find((c) => c.pattern.test(issue));
		if (cause) out.push({ test, cause: cause.id, reason: cause.reason });
	}
	return out;
}

/** Problems of one suite run: not run, no passing test, a declared test not run, a skip other than a gated control, or an unlisted failure. */
export function suiteProblems(
	label: string,
	run: SuiteRun | null,
	listed: ListedFailure[],
): string[] {
	if (!run) return [`${label}: the suite did not run`];
	const problems: string[] = [];
	if (run.summary_total === null)
		problems.push(`${label}: no test summary line`);
	const results = Object.entries(run.results);
	if (!results.some(([, r]) => r === "passed"))
		problems.push(`${label}: zero tests passed`);
	const listedNames = new Set(listed.map((l) => l.test));
	for (const [test, result] of results) {
		if (result === "not-run") problems.push(`${label}: ${test} did not run`);
		if (result === "skipped" && !GATED_TESTS.includes(test))
			problems.push(`${label}: ${test} skipped`);
		if (result === "failed" && !listedNames.has(test))
			problems.push(`${label}: ${test} failed and the record does not list it`);
	}
	if (run.summary_passed !== !results.some(([, r]) => r === "failed"))
		problems.push(`${label}: the summary and the results disagree`);
	return problems;
}
