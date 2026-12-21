import { describe, expect, test } from "bun:test";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	fixtureSpawningNames,
	unlimitedSpawningHooks,
} from "./fixtures/hook-limits";

// Tests that launch the real CLI slow down on a busy machine, at every launch
// and every temp-directory removal. Bun's 5-second default then fails healthy
// tests. The shared CLI temp fixture owns one limit policy for every file that
// imports it; these cases run a real `bun test` child against it, so they hold
// whatever the fixture does internally.

const repoRoot = process.cwd();
const fixturePath = join(repoRoot, "tests/fixtures/cli-temp");
const remoteHarnessPath = join(
	repoRoot,
	"tests/fixtures/sessions-remote-harness",
);
const BUN_DEFAULT_LIMIT_SECONDS = 5;
const SLOWER_THAN_DEFAULT_SECONDS = BUN_DEFAULT_LIMIT_SECONDS + 0.3;
const CHILD_RUN_LIMIT_MS = 60_000;

async function runChildTestFile(source: string): Promise<{
	exitCode: number;
	output: string;
}> {
	const dir = mkdtempSync(join(tmpdir(), "yen-cli-limits-"));
	try {
		const file = join(dir, "child.test.ts");
		writeFileSync(file, source, "utf8");
		const child = Bun.spawn(["bun", "test", file], {
			cwd: repoRoot,
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		]);
		return { exitCode, output: `${stdout}\n${stderr}` };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const slowCliCallFile = `
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createCliTemp } from ${JSON.stringify(fixturePath)};

const { cliTemp } = createCliTemp();

test("a CLI call slower than Bun's default limit", () => {
	cliTemp("yen-cli-limits-child-");
	const call = spawnSync("/bin/sleep", ["${SLOWER_THAN_DEFAULT_SECONDS}"]);
	expect({ status: call.status, signal: call.signal }).toEqual({
		status: 0,
		signal: null,
	});
});
`;

// The removal blocks once, the way a stalled disk blocks it under build load.
const slowCleanupFile = `
import { expect, mock, test } from "bun:test";
import * as realFs from "node:fs";

const realRmSync = realFs.rmSync;
let slowRemovals = 0;
mock.module("node:fs", () => ({
	...realFs,
	rmSync: (...args: Parameters<typeof realFs.rmSync>) => {
		if (slowRemovals === 0) Bun.sleepSync(${SLOWER_THAN_DEFAULT_SECONDS * 1000});
		slowRemovals += 1;
		return realRmSync(...args);
	},
}));

const { createCliTemp } = await import(${JSON.stringify(fixturePath)});
const { cliTemp } = createCliTemp();
let tracked = "";

test("a test whose cleanup is slower than Bun's default limit", () => {
	tracked = cliTemp("yen-cli-limits-child-");
	expect(realFs.existsSync(tracked)).toBe(true);
});

test("the slow cleanup ran and removed the directory", () => {
	expect(slowRemovals).toBeGreaterThan(0);
	expect(realFs.existsSync(tracked)).toBe(false);
});
`;

// A hook takes the file default in force when it registers, else Bun's 5
// seconds, whatever the test's own limit; at the limit Bun kills the process
// the hook started. These child files prove each half of that rule.
const slowHook = `beforeEach(() => {
	const call = spawnSync("/bin/sleep", ["${SLOWER_THAN_DEFAULT_SECONDS}"]);
	expect({ status: call.status, signal: call.signal }).toEqual({ status: 0, signal: null });
});`;
const hookFile = (
	order: "default-first" | "hook-first" | "test-limit-only",
) => `
import { beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
${order === "default-first" ? "setDefaultTimeout(60_000);" : ""}
${slowHook}
${order === "hook-first" ? "setDefaultTimeout(60_000);" : ""}
test("a test after a slow hook", () => {
	expect(1).toBe(1);
}${order === "test-limit-only" ? ", 60_000" : ""});
`;

// tests/177 and its siblings take their limit from the harness they import.
const slowRemoteCaseFile = `
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import ${JSON.stringify(remoteHarnessPath)};

test("a remote sessions case slower than Bun's default limit", () => {
	const call = spawnSync("/bin/sleep", ["${SLOWER_THAN_DEFAULT_SECONDS}"]);
	expect({ status: call.status, signal: call.signal }).toEqual({
		status: 0,
		signal: null,
	});
});
`;

describe("CLI test limits", () => {
	test(
		"a slow CLI call and a slow cleanup both pass in a file that uses the CLI temp fixture",
		async () => {
			const [slowCall, slowCleanup] = await Promise.all([
				runChildTestFile(slowCliCallFile),
				runChildTestFile(slowCleanupFile),
			]);

			expect(slowCall.output).not.toContain("timed out");
			expect(slowCall.output).toContain(" 1 pass");
			expect(slowCall.exitCode).toBe(0);

			expect(slowCleanup.output).not.toContain("timed out");
			expect(slowCleanup.output).toContain(" 2 pass");
			expect(slowCleanup.exitCode).toBe(0);
		},
		CHILD_RUN_LIMIT_MS,
	);

	test("no test that uses the CLI temp fixture sets its own numeric limit below the shared policy", () => {
		const importsFixture = /^import [^;]+ from "\.\/fixtures\/cli-temp";$/m;
		const fixtureTestFiles = readdirSync(join(repoRoot, "tests"))
			.filter((name) => /\.(test|integration)\.ts$/.test(name))
			.filter((name) =>
				importsFixture.test(
					readFileSync(join(repoRoot, "tests", name), "utf8"),
				),
			)
			.sort();
		expect(fixtureTestFiles.length).toBeGreaterThan(0);

		// A literal such as a 15-second option is tighter than the shared
		// default and fails first under load; the shared constants replace it.
		const numericTestLimit = /\{\s*timeout:\s*[\d_]+\s*[,}]|\},\s*[\d_]+\s*\);/;
		const offenders = fixtureTestFiles.filter((name) =>
			numericTestLimit.test(
				readFileSync(join(repoRoot, "tests", name), "utf8"),
			),
		);
		expect(offenders).toEqual([]);
	});
});

describe("hook limits", () => {
	test(
		"a slow hook passes only under a default set above it",
		async () => {
			const [defaultFirst, hookFirst, testLimitOnly] = await Promise.all([
				runChildTestFile(hookFile("default-first")),
				runChildTestFile(hookFile("hook-first")),
				runChildTestFile(hookFile("test-limit-only")),
			]);

			expect(defaultFirst.output).not.toContain("timed out");
			expect(defaultFirst.output).toContain(" 1 pass");
			expect(defaultFirst.exitCode).toBe(0);

			for (const run of [hookFirst, testLimitOnly]) {
				expect(run.output).toContain("hook timed out");
				expect(run.output).toContain(" 1 fail");
				expect(run.exitCode).not.toBe(0);
			}
		},
		CHILD_RUN_LIMIT_MS,
	);

	test("the scan finds a spawning hook with no limit and only that", () => {
		const fixtures = new Set(["ok"]);
		const scan = (text: string) =>
			unlimitedSpawningHooks(text, fixtures).map((h) => h.line);

		expect(scan('beforeAll(() => {\n\tspawnSync("x");\n});')).toEqual([1]);
		expect(scan("afterEach(() => p.ok([]));")).toEqual([1]);
		expect(
			scan('function stop() {\n\tspawnSync("x");\n}\nafterAll(stop);'),
		).toEqual([4]);
		expect(
			scan('function stop() {\n\tspawnSync("x");\n}\nafterAll(() => stop());'),
		).toEqual([4]);
		expect(scan('beforeAll(() => {\n\tspawnSync("x");\n}, 30_000);')).toEqual(
			[],
		);
		expect(
			scan('setDefaultTimeout(30_000);\nbeforeAll(() => spawnSync("x"));'),
		).toEqual([]);
		expect(
			scan('beforeAll(() => spawnSync("x"));\nsetDefaultTimeout(30_000);'),
		).toEqual([1]);
		expect(scan("beforeAll(() => /a/.exec(text));")).toEqual([]);
		expect(scan('beforeAll(() => rmSync("x"));')).toEqual([]);
	});

	// What the scan cannot see is stated in tests/fixtures/hook-limits.ts: a
	// spawn through a module outside tests/fixtures, a function passed as a
	// value, a hook a helper registers, a computed call, and a default set
	// inside a function that runs later than its place in the file.
	test("every test hook that starts a process has a limit", () => {
		const testsDir = join(repoRoot, "tests");
		const names = fixtureSpawningNames(testsDir);
		expect(names.has("launch")).toBe(true);
		expect(names.has("sweep")).toBe(true);
		const files = readdirSync(testsDir)
			.filter((name) => name.endsWith(".test.ts"))
			.sort();
		expect(files.length).toBeGreaterThan(200);
		const offenders = files.flatMap((name) =>
			unlimitedSpawningHooks(
				readFileSync(join(testsDir, name), "utf8"),
				names,
			).map((h) => `tests/${name}:${h.line} ${h.hook}`),
		);
		expect(offenders).toEqual([]);
	});
});

describe("remote sessions test limits", () => {
	test(
		"a case slower than Bun's default passes in a file that imports the remote harness",
		async () => {
			const run = await runChildTestFile(slowRemoteCaseFile);
			expect(run.output).not.toContain("timed out");
			expect(run.output).toContain(" 1 pass");
			expect(run.exitCode).toBe(0);
		},
		CHILD_RUN_LIMIT_MS,
	);
});
