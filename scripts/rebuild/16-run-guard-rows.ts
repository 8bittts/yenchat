// Run-guard rows (`_docs/16-rebuild.md` → Run guards): one `RGD` row per rule
// in `scripts/rebuild/lib/run-guard-rules.ts`, with the mistake it catches,
// the test in tests/207 that makes that mistake, and that test's result.
//
// A row is `executed` only when its test passed in the recorded run of
// tests/207. `--junit <file>` takes the results from a junit report of that
// file; without it the generator reuses the results in the committed record.
// It fails when a rule names a test the file does not hold, a test that did
// not pass, or an ISO rule that does not exist, and when the report holds no
// result for tests/207.
//
//   bun test tests/207-rebuild-run-guards.test.ts --reporter=junit --reporter-outfile=<scratch>/207.xml
//   bun scripts/rebuild/16-run-guard-rows.ts --junit <scratch>/207.xml
//   bun scripts/rebuild/16-run-guard-rows.ts --check

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Finding,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { setRows, writeOrCheck } from "./lib/exit-data";
import { argValue, REPO_ROOT } from "./lib/host";
import { GUARDS, type GuardRule, RULES } from "./lib/run-guard-rules";

export const RGD_ROWS = "rebuild/rows/run-guards.jsonl";
export const RGD_RECORD = "rebuild/isolation/run-guards.json";
export const TEST_FILE = "tests/207-rebuild-run-guards.test.ts";
const OWNER = "_docs/16-rebuild.md";

export type Result = "passed" | "failed" | "skipped";

/** Every `test("...")` name in a test file's source. */
export function testNames(source: string): string[] {
	const names: string[] = [];
	for (const match of source.matchAll(/\btest\(\s*("(?:[^"\\]|\\.)*")/g))
		names.push(JSON.parse(String(match[1])) as string);
	return names;
}

function unescapeXml(text: string): string {
	return text
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");
}

/** Each test case of the test file in a bun junit report, with its result. */
export function parseJunit(
	xml: string,
	file: string = TEST_FILE,
): Record<string, Result> {
	const start = xml.indexOf(`<testsuite name="${file}"`);
	if (start < 0) throw new Error(`the junit report holds no suite for ${file}`);
	const depthEnd = suiteEnd(xml, start);
	const suite = xml.slice(start, depthEnd);
	const out: Record<string, Result> = {};
	const cases = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
	for (const match of suite.matchAll(cases)) {
		const name = /\bname="([^"]*)"/.exec(String(match[1]))?.[1];
		if (name === undefined) continue;
		const body = match[3] ?? "";
		out[unescapeXml(name)] = /<failure\b|<error\b/.test(body)
			? "failed"
			: /<skipped\b/.test(body)
				? "skipped"
				: "passed";
	}
	return out;
}

/** The index just past the `</testsuite>` that closes the suite opening at `start`. */
function suiteEnd(xml: string, start: number): number {
	const tags = /<testsuite\b[^>]*?(\/?)>|<\/testsuite>/g;
	tags.lastIndex = start;
	let depth = 0;
	for (const match of xml.matchAll(tags)) {
		if (match.index === undefined || match.index < start) continue;
		if (match[0].startsWith("</")) depth -= 1;
		else if (match[1] !== "/") depth += 1;
		if (depth === 0) return match.index + match[0].length;
	}
	throw new Error("the junit report's suite is not closed");
}

export interface RunGuardResult {
	rows: Row[];
	findings: Finding[];
	rowsText: string;
	recordText: string;
}

function ruleFindings(
	rule: GuardRule,
	names: Set<string>,
	results: Record<string, Result>,
	isoIds: Set<string>,
): Finding[] {
	const where = `RGD-${rule.key}`;
	const findings: Finding[] = [];
	if (!names.has(rule.test))
		findings.push({
			where,
			problem: `names no test in ${TEST_FILE}: ${rule.test}`,
		});
	else if (results[rule.test] !== "passed")
		findings.push({
			where,
			problem: `its test did not pass in the recorded run (${results[rule.test] ?? "no result"})`,
		});
	if (rule.iso_rule !== null && !isoIds.has(rule.iso_rule))
		findings.push({ where, problem: `names no ISO row ${rule.iso_rule}` });
	return findings;
}

/** The recorded results must name exactly the tests the file holds now. */
function staleFindings(
	names: Set<string>,
	results: Record<string, Result>,
): Finding[] {
	if (Object.keys(results).length === 0) return [];
	const where = "run-guards";
	return [
		...[...names]
			.filter((name) => !(name in results))
			.map((name) => ({
				where,
				problem: `the recorded run has no result for a test of ${TEST_FILE}: ${name}`,
			})),
		...Object.keys(results)
			.filter((name) => !names.has(name))
			.map((name) => ({
				where,
				problem: `the recorded run has a result for a test ${TEST_FILE} no longer holds: ${name}`,
			})),
	];
}

/** The rows and record, and every reason they cannot stand as evidence. */
export function buildRunGuards(
	rules: GuardRule[],
	source: string,
	results: Record<string, Result>,
	isoIds: Set<string>,
): RunGuardResult {
	const names = new Set(testNames(source));
	const findings: Finding[] = [];
	if (rules.length === 0)
		findings.push({ where: "run-guards", problem: "no rules" });
	if (Object.keys(results).length === 0)
		findings.push({
			where: "run-guards",
			problem: `no recorded result for ${TEST_FILE}`,
		});
	findings.push(...staleFindings(names, results));
	const keys = rules.map((r) => r.key);
	for (const [i, key] of keys.entries())
		if (keys.indexOf(key) !== i)
			findings.push({ where: `RGD-${key}`, problem: "the key is used twice" });
	for (const rule of rules)
		findings.push(...ruleFindings(rule, names, results, isoIds));
	const rows: Row[] = rules.map((rule) => ({
		evidence: results[rule.test] === "passed" ? "executed" : "unverified",
		guard: rule.guard,
		id: `RGD-${rule.key}`,
		iso_rule: rule.iso_rule,
		mistake: rule.mistake,
		negative_control: rule.test,
		owner: OWNER,
		rule: rule.rule,
		test_file: TEST_FILE,
	}));
	const rowsText = canonicalJsonl(rows);
	const tests = Object.fromEntries(
		Object.entries(results).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
	);
	const values = Object.values(tests);
	const recordText = canonicalJson({
		by_guard: Object.fromEntries(
			GUARDS.map((g) => [g, rules.filter((r) => r.guard === g).length]),
		),
		rows: rows.length,
		set_digest: sha256(rowsText),
		test_file: TEST_FILE,
		tests,
		tests_passed: values.filter((v) => v === "passed").length,
		tests_total: values.length,
	});
	return { rows, findings, rowsText, recordText };
}

/** The test results of the committed record, or none. */
export function committedResults(root: string): Record<string, Result> {
	const path = join(root, RGD_RECORD);
	if (!existsSync(path)) return {};
	const record = JSON.parse(readFileSync(path, "utf8")) as {
		tests?: Record<string, Result>;
	};
	return record.tests ?? {};
}

export function isoRowIds(root: string): Set<string> {
	return new Set(setRows(root, "state-isolation").map((row) => String(row.id)));
}

function main(): void {
	const check = process.argv.includes("--check");
	const junit = argValue("--junit");
	const results = junit
		? parseJunit(readFileSync(junit, "utf8"))
		: committedResults(REPO_ROOT);
	const source = readFileSync(join(REPO_ROOT, TEST_FILE), "utf8");
	const result = buildRunGuards(RULES, source, results, isoRowIds(REPO_ROOT));
	for (const finding of result.findings)
		console.error(`FAIL ${finding.where}: ${finding.problem}`);
	const executed = result.rows.filter((r) => r.evidence === "executed").length;
	const receipt = `rows=${result.rows.length} executed=${executed} tests=${Object.keys(results).length} findings=${result.findings.length}`;
	if (result.findings.length > 0) {
		console.error(`FAIL|run-guards|${receipt}`);
		process.exit(1);
	}
	const stale = writeOrCheck(
		REPO_ROOT,
		[
			[RGD_ROWS, result.rowsText],
			[RGD_RECORD, result.recordText],
		],
		check,
	);
	if (check && stale > 0) {
		console.error(`FAIL|run-guards|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|run-guards|${receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
