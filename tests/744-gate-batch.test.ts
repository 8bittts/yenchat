import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	cleanEnvironment,
	committed,
	type Gate,
	isStillAt,
	KNOWN_FAILURES,
	LISTS,
	type Run,
	retryLog,
	SKIP_CHECK,
	summarize,
	timedOut,
} from "../scripts/rebuild/137-gate-batch";

const files = ["tests/01-other.test.ts", ...Object.keys(KNOWN_FAILURES)];
const known = Object.entries(KNOWN_FAILURES);
const ran = (tests: number, count: number, pass: number, fail = 0) =>
	` ${pass} pass\n ${fail} fail\nRan ${tests} tests across ${count} files. [1.00s]\n`;
const diagnostic =
	"error: expect(received).toEqual(expected)\n\n- []\n+ [stale]";
const fingerprints = Object.fromEntries(
	known.flatMap(([, names]) =>
		names.map((name) => [
			name,
			new Bun.CryptoHasher("sha256").update(diagnostic).digest("hex"),
		]),
	),
);
const failure = (name: string) =>
	`${diagnostic}\n      at <anonymous> (/tests/one:1:1)\n(fail) ${name} [2.00ms]`;
const suite = [
	"tests/01-other.test.ts:",
	"(pass) a group > works [1.00ms]",
	...known.flatMap(([file, names]) => [`\n${file}:`, ...names.map(failure)]),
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
const tracked = "RAN|tracked-host|check files=205 engine=compared findings=0";
const good: Record<Gate, string> = {
	tracked: `${tracked}\n`,
	lists: ran(119, 6, 119),
	skips: `${files.map((file) => `${file}:\nLooked for skips in /x/${file}\n`).join("\n")}\n`,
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
	summarize(dir, changed, { test: files, policy: 3, prod: 1, fingerprints });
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

test("the lists run first, and each of their files exists", () => {
	expect(Object.keys(judge().gates).slice(0, 3)).toEqual([
		"tracked",
		"lists",
		"skips",
	]);
	expect(LISTS.filter((file) => !existsSync(file))).toEqual([]);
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
		["tracked", "files=205", "files=0"],
		["tracked", "findings=0", "findings=1"],
		["lists", "across 6 files", "across 5 files"],
		["lists", " 0 fail", " 1 fail"],
		["skips", "Looked for skips in /x/tests/01", "/x/tests/01"],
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

describe("a test that would skip on this Mac", () => {
	const source = `import { describe, test } from "bun:test";
test("runs", () => { throw new Error("a test body ran"); });
test.skipIf(false)("runs too", () => {});
test.if(true)("and this", () => {});`;
	const look = (text: string) => {
		mkdirSync(join(dir, "tests"));
		writeFileSync(join(dir, "tests/01-other.test.ts"), text);
		const [program = "", ...args] = SKIP_CHECK;
		const { status, stdout, stderr } = spawnSync(program, args, {
			cwd: dir,
			encoding: "utf8",
			env: cleanEnvironment(process.env) as NodeJS.ProcessEnv,
		});
		writeFileSync(join(dir, "skips.log"), stdout + stderr);
		return summarize(
			dir,
			{ skips: { code: status, seconds: 1 } },
			{ test: ["tests/01-other.test.ts"], policy: 3, prod: 1 },
		).gates.skips;
	};

	test("is absent when every condition lets its test run", () => {
		expect(look(source).problem).toBeUndefined();
	});

	test("is named with its file, in each form, before any test runs", () => {
		const { problem } = look(`${source}
test.skipIf(!Bun.which("no-such-shell"))("needs a shell", () => {});
test.skipIf(true).each([1, 2])("needs %d", () => {});
test.if(false)("needs a Mac", () => {});
test.skip("is off", () => {});
test.todo("is planned");
describe("a group", () => {
	describe.skipIf(true)("needs a file", () => { test("inside", () => {}); });
});`);
		for (const name of [
			"needs a shell",
			"needs %d",
			"needs a Mac",
			"is off",
			"is planned",
			"a group > needs a file",
		])
			expect(problem).toContain(`tests/01-other.test.ts: ${name}`);
		expect(problem).not.toContain("runs");
		expect(problem).toContain("Install the program");
		expect(problem).toContain("PATH");
	});

	test("is not taken for absent when a file does not load", () => {
		expect(look(`${source}\nthrow new Error("broken");`).problem).toBeTruthy();
	});
});

describe("the Bun suite", () => {
	const first = known[0]?.[1][0] ?? "";
	test.each([
		[
			"a different assertion diff",
			diagnostic,
			diagnostic.replace("stale", "other"),
		],
		["a new exception", diagnostic, "error: unexpected exception"],
		["a missing diagnostic", diagnostic, ""],
		[
			"a known test timing out",
			failure(first),
			`${failure(first)}\n  ^ this test timed out after 5000ms.`,
		],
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

	test("a clean suite with no exceptions requires status zero", () => {
		const file = "tests/01-other.test.ts";
		writeFileSync(
			join(dir, "test.log"),
			[`${file}:`, "(pass) a group > works [1.00ms]", ran(1, 1, 1)].join("\n"),
		);
		const check = (code: number) =>
			summarize(
				dir,
				{ ...runs(), test: { code, seconds: 1 } },
				{ test: [file], policy: 3, prod: 1 },
			).gates.test.problem;
		expect(check(0)).toBeUndefined();
		expect(check(1)).toBeTruthy();
	});
	test("the real candidate rules reject the synthetic diagnostics", () => {
		expect(
			summarize(dir, runs(), { test: files, policy: 3, prod: 1 }).accepted,
		).toBe(false);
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
			TMPDIR: "/var/folders/x/T/",
			YEN_PROJECT_ENV_FILES: "1",
			_YEN_X: "1",
			YEN_ALLOW_MISSING_VENDOR_TREE: "1",
			CLAUDECODE: "1",
			CLAUDE_CODE_ENTRYPOINT: "cli",
			AI_AGENT: "x",
		}),
	).toEqual({ ...kept, TMPDIR: "/var/folders/x/T/" });
});

describe("the temporary folder of a batch", () => {
	const batch = join(import.meta.dir, "../scripts/rebuild/137-gate-batch.ts");
	const use = (end: string) => {
		const { stdout, status } = spawnSync(
			"bun",
			[
				"-e",
				`const { cleanEnvironment, ownFolder } = await import(${JSON.stringify(batch)});
				ownFolder();
				const { stdout } = Bun.spawnSync(["/bin/sh", "-c", 'echo made > "$TMPDIR/file"; echo "$TMPDIR"; ls "$TMPDIR"'], { env: cleanEnvironment(process.env) });
				process.stdout.write(stdout);
				${end}`,
			],
			{ encoding: "utf8" },
		);
		const [folder = "", ...content] = stdout.trim().split("\n");
		return { folder, content, status };
	};

	test.each([
		["ends", "", 0],
		["is refused", "process.exit(1)", 1],
		["breaks", 'throw new Error("broken")', 1],
	])(
		"is small, serves each gate and goes when the batch %s",
		(_, end, code) => {
			const { folder, content, status } = use(end);
			expect(status).toBe(code);
			expect(folder).toMatch(/^\/private\/tmp\/yg-\w{6}$/);
			expect(content).toEqual(["file"]);
			expect(existsSync(folder)).toBe(false);
		},
	);
});

describe("a test that hits its limit while the suite runs", () => {
	const late = "tests/01-other.test.ts";
	const slow = "(fail) a group > waits [5000.10ms]";
	const mark = "  ^ this test timed out after 5000ms.";
	const crowded = (rows: string, tests = 9, fail = 8) =>
		suite
			.replace(
				"(pass) a group > works [1.00ms]",
				`(pass) a group > works [1.00ms]\n${rows}`,
			)
			.replace(ran(8, files.length, 1, 7), ran(tests, files.length, 1, fail));
	const alone = (rows: string[], pass: number, fail = 0, file = late) =>
		[`${file}:`, ...rows, ran(pass + fail, 1, pass, fail)].join("\n");
	const works = "(pass) a group > works [2.00ms]";
	const waits = "(pass) a group > waits [900.00ms]";
	const retry = (log: string | null, code = 0, file = late) => {
		if (log !== null) writeFileSync(join(dir, retryLog(file)), log);
		return summarize(
			dir,
			runs(),
			{ test: files, policy: 3, prod: 1, fingerprints },
			{ [file]: { code, seconds: 1 } },
		);
	};
	const write = (log: string) => writeFileSync(join(dir, "test.log"), log);

	test("is accepted when its whole file passes alone, with both times", () => {
		write(crowded(`${slow}\n${mark}`));
		expect(timedOut(dir, files, fingerprints)).toEqual([late]);
		const summary = retry(alone([works, waits], 2));
		expect(summary.gates.test.problem).toBeUndefined();
		expect(summary.accepted).toBe(true);
		expect(summary.timeouts).toEqual([
			{ test: `${late}: a group > waits`, suiteMs: 5000.1, aloneMs: 900 },
		]);
	});

	test("is accepted when another test of its file has the same name", () => {
		const twin = "(pass) a group > waits [1.00ms]";
		write(
			crowded(`${twin}\n${slow}\n${mark}`, 10, 8).replace(" 1 pass", " 2 pass"),
		);
		expect(retry(alone([works, twin, waits], 3)).timeouts).toEqual([
			{ test: `${late}: a group > waits`, suiteMs: 5000.1, aloneMs: 900 },
		]);
		expect(retry(alone([works, waits], 2)).accepted).toBe(false);
	});

	test("lists no timeout for a suite without one", () => {
		expect(timedOut(dir, files, fingerprints)).toEqual([]);
		expect(judge().timeouts).toEqual([]);
	});

	test.each([
		["did not run alone", null, 0],
		["ends badly alone", alone([works, waits], 2), 1],
		["fails alone", alone([works, slow], 1, 1), 1],
		["hits its limit again", alone([works, `${slow}\n${mark}`], 1, 1), 1],
		["is missing alone", alone([works], 1), 0],
		["loses another test of its file", alone([waits], 1), 0],
		["ran another file", alone([works, waits], 2, 0, "tests/x.test.ts"), 0],
	] as const)("is refused when it %s", (_, log, code) => {
		write(crowded(`${slow}\n${mark}`));
		const summary = retry(log, code);
		expect(summary.gates.test.problem).toBeTruthy();
		expect(summary.accepted).toBe(false);
	});

	test("is refused without its second run", () => {
		write(crowded(`${slow}\n${mark}`));
		expect(judge().accepted).toBe(false);
	});

	test.each([
		["has no mark", slow],
		["has the mark in another place", `${slow}\n(note)\n${mark}`],
	])("is an ordinary failure when it %s", (_, rows) => {
		write(crowded(rows));
		expect(timedOut(dir, files, fingerprints)).toEqual([]);
		expect(retry(alone([works, waits], 2)).accepted).toBe(false);
	});

	test("does not excuse another failure of the suite", () => {
		write(crowded(`${slow}\n${mark}\n(fail) a group > breaks [1.00ms]`, 10, 9));
		expect(timedOut(dir, files, fingerprints)).toEqual([]);
		expect(
			retry(alone([works, waits, "(pass) a group > breaks [1.00ms]"], 3))
				.accepted,
		).toBe(false);
	});

	test("in a file with known failures needs exactly those alone", () => {
		const [file = "", names = []] = known[0] ?? [];
		const rows = names.map(failure);
		write(
			suite
				.replace(`\n${file}:`, `\n${file}:\n${works}\n${slow}\n${mark}`)
				.replace(ran(8, files.length, 1, 7), ran(10, files.length, 2, 8)),
		);
		expect(timedOut(dir, files, fingerprints)).toEqual([file]);
		const count = rows.length;
		const again = (own: string[], pass: number, fail: number) =>
			retry(alone([works, ...own], pass, fail, file), fail ? 1 : 0, file)
				.accepted;
		expect(again([waits, ...rows], 2, count)).toBe(true);
		expect(again([slow, mark, ...rows], 1, count + 1)).toBe(false);
		const passing = rows.map((row) => row.replace("(fail)", "(pass)"));
		expect(again([waits, ...passing], 2 + count, 0)).toBe(false);
	});
});

test("a batch proves a commit, so it refuses a checkout with other files", () => {
	const git = (...args: string[]) =>
		spawnSync(
			"git",
			["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
			{ cwd: dir, encoding: "utf8" },
		).stdout.trim();
	git("init", "-q");
	git("add", "-A");
	git("commit", "-q", "-m", "all");
	expect(committed(dir)).toBe(git("rev-parse", "HEAD"));
	writeFileSync(join(dir, "new.txt"), "");
	expect(() => committed(dir)).toThrow("new.txt");
	rmSync(join(dir, "new.txt"));
	writeFileSync(join(dir, "check.log"), "changed");
	expect(() => committed(dir)).toThrow("check.log");
	expect(() => committed(join(dir, "absent"))).toThrow();
	expect(isStillAt(dir, git("rev-parse", "HEAD"))).toBe(false);
	git("commit", "-qam", "more");
	expect(isStillAt(dir, git("rev-parse", "HEAD"))).toBe(true);
	expect(isStillAt(dir, git("rev-parse", "HEAD~"))).toBe(false);
});
