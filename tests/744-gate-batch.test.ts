import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	cleanEnvironment,
	type Gate,
	KNOWN_FAILURES,
	type Run,
	summarize,
} from "../scripts/rebuild/137-gate-batch";

const files = ["tests/01-other.test.ts", ...Object.keys(KNOWN_FAILURES)];
const known = Object.entries(KNOWN_FAILURES);
const ran = (tests: number, count: number, pass: number, fail = 0) =>
	` ${pass} pass\n ${fail} fail\nRan ${tests} tests across ${count} files. [1.00s]\n`;
const suite = [
	"tests/01-other.test.ts:",
	"(pass) a group > works [1.00ms]",
	...known.flatMap(([file, names]) => [
		`\n${file}:`,
		...names.map((name) => `(fail) ${name} [2.00ms]`),
	]),
	"\n7 tests failed:",
	...known.flatMap(([, names]) =>
		names.map((name) => `(fail) ${name} [2.00ms]`),
	),
	ran(8, files.length, 1, 7),
].join("\n");
const receipt =
	"RAN|vt-replay|paired=390 key_cells=672 cell=65 reviewed=printer-status reflow=20";
const pane = (mode: string) =>
	`Pane work /x/${mode}\nVT 1.1.0 ${mode} passed 707 tests, isolated control verified\n`;
const good: Record<Gate, string> = {
	check:
		"$ biome check\nChecked 597 files in 433ms. No fixes applied.\n$ tsc --noEmit --incremental false\n",
	build:
		"[bundle-leaks] scanned 24 credentials against 267 artifacts (28 client)\n",
	test: suite,
	policy: ran(22, 3, 22),
	prod: ran(6, 1, 6),
	doctor: "Scanned 546 files in 38.0s\nScore: 100 / 100 Great\n",
	compare: `${receipt}\n`,
	strict: pane("strict"),
	tsan: pane("tsan"),
	pair: `VT pane pair verified ${"a".repeat(64)}\n`,
};
const gates = Object.keys(good) as Gate[];

let dir = "";
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "yen-gate-batch-"));
	for (const gate of gates) writeFileSync(join(dir, `${gate}.log`), good[gate]);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const runs = (): Partial<Record<Gate, Run>> =>
	Object.fromEntries(
		gates.map((gate) => [gate, { code: gate === "test" ? 1 : 0, seconds: 1 }]),
	);
const judge = (changed = runs()) =>
	summarize(dir, changed, { test: files, policy: 3, prod: 1 });
const put = (gate: Gate, from: string, to: string) => {
	expect(good[gate]).toContain(from);
	writeFileSync(join(dir, `${gate}.log`), good[gate].replace(from, to));
};

test("a batch passes when every gate left its receipt", () => {
	const summary = judge();
	expect(summary.gates.test?.problem).toBeUndefined();
	expect(summary.accepted).toBe(true);
	expect(Object.keys(summary.gates).sort()).toEqual([...gates].sort());
});

test("a comparison with the same inputs is reused by the digest of its receipt", () => {
	put("compare", receipt, `Reused comparison ${"b".repeat(64)}`);
	expect(judge().accepted).toBe(true);
	put("compare", receipt, "Reused comparison");
	expect(judge().accepted).toBe(false);
});

describe("a batch fails", () => {
	test.each(gates)("without the log of %s", (gate) => {
		rmSync(join(dir, `${gate}.log`));
		expect(judge().gates[gate].problem).toBeTruthy();
		expect(judge().accepted).toBe(false);
	});

	test.each(gates)(
		"when %s did not run, says nothing or ends badly",
		(gate) => {
			const missing = runs();
			delete missing[gate];
			expect(judge(missing).accepted).toBe(false);
			expect(
				judge({ ...runs(), [gate]: { code: 2, seconds: 1 } }).accepted,
			).toBe(false);
			writeFileSync(join(dir, `${gate}.log`), "");
			expect(judge().accepted).toBe(false);
		},
	);

	test.each([
		["check", "Checked 597 files", "Checked 0 files"],
		["build", "scanned 24 credentials", "scanned 0 credentials"],
		["policy", "across 3 files", "across 2 files"],
		["policy", " 22 pass", " 21 pass"],
		["prod", " 0 fail", " 1 fail"],
		["doctor", "Score: 100", "Score: 99"],
		["compare", "paired=390", "paired=0"],
		["strict", "strict passed 707", "strict passed 0"],
		["tsan", "tsan passed 707", "tsan passed 0"],
		["pair", "verified", "missing"],
	] as const)("when the count of %s changes: %s", (gate, from, to) => {
		put(gate, from, to);
		expect(judge().accepted).toBe(false);
	});
});

describe("the Bun suite", () => {
	const first = known[0]?.[1][0] ?? "";
	test.each([
		["another failure", "(pass) a group > works", "(fail) a group > works"],
		[
			"a known name in another file",
			`\n${known[0]?.[0]}:`,
			"\ntests/01-other.test.ts:",
		],
		["a known failure under another name", first, "another name"],
		["a known failure that passes", `(fail) ${first}`, `(pass) ${first}`],
		[
			"a file that did not run",
			"tests/01-other.test.ts:",
			"tests/09-new.test.ts:",
		],
		["a lost result line", "(pass) a group > works [1.00ms]\n", ""],
		["a skipped test", " 1 pass", " 0 pass\n 1 skip"],
		["a smaller file count", `across ${files.length} files`, "across 1 files"],
	])("fails on %s", (_, from, to) => {
		put("test", from, to);
		expect(judge().gates.test.problem).toBeTruthy();
		expect(judge().accepted).toBe(false);
	});

	test("fails when it ends with status 0", () => {
		expect(judge({ ...runs(), test: { code: 0, seconds: 1 } }).accepted).toBe(
			false,
		);
	});
});

test("a gate sees no variable of the terminal or the agent that starts it", () => {
	const kept = { PATH: "/bin", HOME: "/Users/dev" };
	expect(
		cleanEnvironment({
			...kept,
			YEN_PROJECT_ENV_FILES: "1",
			_YEN_X: "1",
			YEN_ALLOW_MISSING_VENDOR_TREE: "1",
			CLAUDECODE: "1",
			CLAUDE_CODE_ENTRYPOINT: "cli",
			AI_AGENT: "x",
		}),
	).toEqual(kept);
});
