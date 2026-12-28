// bun --no-env-file scripts/rebuild/137-gate-batch.ts <release-dir> <ignored-audit-dir> [<verified.json>]
// Runs every gate of one landing in this checkout and judges the logs it wrote.
// With the receipt of an earlier comparison, 132 runs only when its inputs changed.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
	closeSync,
	copyFileSync,
	mkdtempSync,
	openSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { sha256 } from "../lib/rebuild-data";
import { comparisonHolds } from "./132-vt-replay";
import { REPO_ROOT } from "./lib/host";

const GATES = [
	"tracked",
	"lists",
	"skips",
	"check",
	"build",
	"test",
	"policy",
	"prod",
	"doctor",
	"compare",
	"strict",
	"tsan",
	"pair",
] as const;
/** The tests of the committed lists, which a landing often leaves out of date. */
export const LISTS = [
	"tests/45-overlay-patching.test.ts",
	"tests/139-swift-suite-allowlist.test.ts",
	"tests/194-rebuild-entry-points.test.ts",
	"tests/212-rebuild-tracked-host.test.ts",
	"tests/567-baseline-of-2000.test.ts",
	"tests/735-vt-pane.test.ts",
];
/** Loads every test file and runs only the tests that this Mac would skip, as failures. */
export const SKIP_CHECK = [
	"bun",
	"test",
	"--parallel=8",
	"--pass-with-no-tests",
	"--preload",
	join(import.meta.dir, "lib/skip-check.ts"),
	"--test-name-pattern",
	"would skip: ",
];
export type Gate = (typeof GATES)[number];
export type Run = { code: number | null; seconds: number };
type Verdict = Partial<Run> & {
	sha256?: string;
	receipt?: string;
	problem?: string;
};
type Fingerprints = Record<string, string>;
type Files = {
	fingerprints?: Fingerprints;
	test: string[];
	policy: number;
	prod: number;
};

/** The records of the last signed candidate, which the next signed build renews. */
export const KNOWN_FAILURES: Record<string, string[]> = {
	"tests/240-guest-config.test.ts": [
		"the judge > the committed record holds and its rows are the writer's",
	],
	"tests/245-candidate-gates.test.ts": [
		"the record check > holds for the committed record",
	],
	"tests/252-guest-automation.test.ts": [
		"the committed records > stand under the rules: their judgment has no finding",
	],
	"tests/253-signed-candidate.test.ts": [
		"the committed receipt proves the signed copy of its candidate",
	],
	"tests/256-offline-matrix.test.ts": [
		"the files that ran are a bundle's > every product file of this tree is in the candidate's bundle",
		"the committed record > has no finding",
		"the committed record > is refused after a change of a product file, a test file or a build",
	],
};

// The exact assertion diffs at 3b3af7a48. Stack frames contain checkout-specific paths.
const baseline: Fingerprints = {
	"the committed records > stand under the rules: their judgment has no finding":
		"7b84d9c206186fefecfd567fdc5c8a1c38d5834ae1d33bdef711af2c7277f892",
	"the judge > the committed record holds and its rows are the writer's":
		"321c6c2760cee7cb1a77a8a5a14cb9659ed1558c2e01aa669891eb980333b17f",
	"the files that ran are a bundle's > every product file of this tree is in the candidate's bundle":
		"40b61abb3bf41e9c1056a64d1dd023662a10e7951c093221471357246c9fa0aa",
	"the committed record > has no finding":
		"ef04f599575d64a372dfe6e7159e57fa329d64b4415da61708cc2dfc8df2bab7",
	"the committed record > is refused after a change of a product file, a test file or a build":
		"c542be89b3be955d3fa8b05b7224e5fdaf651ccdb0624dd85c2ab0b6c15a73f7",
	"the record check > holds for the committed record":
		"15e232fdabd2405ef89f6affc5df53eb261264b20c1e2793018a297557bf6319",
	"the committed receipt proves the signed copy of its candidate":
		"a76884eb3cb8c06377d9dedbcf97080190d169944b92a320406f1314d0ec4e74",
};

export function cleanEnvironment(env: Record<string, string | undefined>) {
	return Object.fromEntries(
		Object.entries(env).filter(
			([name]) =>
				!/^(?:_?YEN_|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$|AI_AGENT$)/.test(name),
		),
	);
}

/**
 * Give every gate one new temporary folder, because each Bun start reads the user's own
 * folder in full. Its short name leaves room for a session socket's 103 bytes.
 */
export function ownFolder() {
	const folder = mkdtempSync("/private/tmp/yg-");
	process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
	process.env.TMPDIR = folder;
}

function receipt(log: string, pattern: RegExp) {
	const line = log.match(pattern)?.[0];
	assert(line, `no line like ${pattern}`);
	return line;
}

function counts(log: string, files: number) {
	const number = (pattern: RegExp) =>
		Number(receipt(log, pattern).trim().split(" ")[0]);
	const pass = number(/^ *\d+ pass$/m);
	const fail = number(/^ *\d+ fail$/m);
	const line = receipt(log, /^Ran \d+ tests? across \d+ files?\./m);
	const [tests, ran] = (line.match(/\d+/g) ?? []).map(Number);
	assert.equal(ran, files, "test files that ran");
	assert(pass > 0, "no test passed");
	assert.equal(pass + fail, tests, "a test neither passed nor failed");
	return { pass, fail, line };
}

type Result = {
	file: string;
	name: string;
	ok: boolean;
	ms: number;
	late: boolean;
	fingerprint: string | undefined;
};
type Timeout = { test: string; suiteMs: number; aloneMs: number };

const resultLine = /^\((pass|fail)\) (.+?)(?: \[([\d.]+)ms\])?$/;
const lateLine = /^ {2}\^ this test timed out after \d+ms\.$/;

function fingerprint(lines: string[]) {
	const start = lines.findIndex((line) => line.startsWith("error:"));
	if (start < 0) return;
	const stack = lines.findIndex((line, i) => i > start && /^\s+at /.test(line));
	if (
		stack < 0 ||
		lines.slice(stack).some((line) => line.trim() && !/^\s+at /.test(line))
	)
		return;
	return sha256(lines.slice(start, stack).join("\n").trim());
}

/** Every result of a Bun log with its file, without the list of failures at the end. */
function results(log: string) {
	const [body = ""] = log.split(/^\d+ tests? failed:$/m);
	const files = new Set<string>();
	const rows: Result[] = [];
	let file = "";
	let last: Result | undefined;
	const context: string[] = [];
	for (const row of body.split("\n")) {
		const header = row.match(/^(tests\/\S+\.test\.tsx?):$/)?.[1];
		if (header) {
			file = header;
			files.add(file);
			context.length = 0;
		}
		if (last && lateLine.test(row)) last.late = true;
		last = undefined;
		const [, state, name, ms] = row.match(resultLine) ?? [];
		if (!state || !name) {
			context.push(row);
			continue;
		}
		last = {
			file,
			name,
			ok: state === "pass",
			ms: Number(ms),
			late: false,
			fingerprint: state === "fail" ? fingerprint(context) : undefined,
		};
		context.length = 0;
		rows.push(last);
	}
	return { files: [...files], rows };
}

/** The tests that hit their limit; any other failure must be a known one. */
function suite(log: string, files: string[], fingerprints = baseline) {
	const { pass, fail, line } = counts(log, files.length);
	const { files: seen, rows } = results(log);
	assert.deepEqual(seen.sort(), [...files].sort(), "test files in the log");
	const known = files.flatMap((file) =>
		(KNOWN_FAILURES[file] ?? []).map((name) => `${file}: ${name}`),
	);
	const failed = rows.filter((row) => !row.ok);
	const late = failed.filter(
		(row) => row.late && !known.includes(`${row.file}: ${row.name}`),
	);
	assert.deepEqual(
		failed
			.filter((row) => !late.includes(row))
			.map((row) => `${row.file}: ${row.name}`)
			.sort(),
		known.sort(),
		"failures are not the known ones",
	);
	for (const row of failed) {
		if (late.includes(row)) continue;
		assert(
			!row.late &&
				row.fingerprint &&
				row.fingerprint === fingerprints[row.name],
			`Unexpected failure in ${row.file}: ${row.name}`,
		);
	}
	assert.equal(rows.length - failed.length, pass, "passing lines in the log");
	assert.equal(failed.length, fail, "failing lines in the log");
	return {
		rows,
		late,
		fingerprints,
		code: fail ? 1 : 0,
		line: `${line} ${known.length} known failures`,
	};
}

export const retryLog = (file: string) => `retry-${basename(file)}.log`;

/** The files with a test that hit its limit, when nothing else is wrong with the suite. */
export function timedOut(
	dir: string,
	files: string[],
	fingerprints = baseline,
) {
	try {
		const log = readFileSync(join(dir, "test.log"), "utf8");
		return [
			...new Set(suite(log, files, fingerprints).late.map((row) => row.file)),
		];
	} catch {
		// The verdict of the test gate names the problem.
		return [];
	}
}

/** Judge the second run of each file with a test that hit its limit. */
function retried(
	dir: string,
	{ rows, late, fingerprints }: ReturnType<typeof suite>,
	retries: Record<string, Run>,
): Timeout[] {
	return late.map(({ file, name, ms }) => {
		const run = retries[file];
		assert(run, `${file}: ${name} hit its limit and did not run alone`);
		const log = readFileSync(join(dir, retryLog(file)), "utf8");
		const alone = suite(log, [file], fingerprints);
		const wanted = alone.code;
		assert.equal(run.code, wanted, `exit status of ${file} alone`);
		assert.deepEqual(alone.late, [], `${file} hits a limit alone too`);
		const names = (list: Result[]) =>
			list
				.filter((row) => row.file === file)
				.map((row) => row.name)
				.sort();
		assert.deepEqual(names(alone.rows), names(rows), `tests of ${file} alone`);
		const again = alone.rows.filter((row) => row.name === name);
		return {
			test: `${file}: ${name}`,
			suiteMs: ms,
			aloneMs: Math.max(...again.map((row) => row.ms)),
		};
	});
}

const judges: Record<
	Exclude<Gate, "test">,
	(log: string, files: Files) => string
> = {
	tracked: (log) =>
		receipt(log, /^RAN\|tracked-host\|check files=[1-9]\d* .*\bfindings=0$/m),
	lists: (log) => allPass(log, LISTS.length),
	skips: (log, files) => {
		const skips = results(log).rows.map(
			({ file, name }) => `${file}: ${name.replace("would skip: ", "")}`,
		);
		assert(
			!skips.length,
			`These tests skip on this Mac. Install the program that each one needs, or put it first in PATH:\n${skips.join("\n")}`,
		);
		const looked = log.match(/^Looked for skips in /gm)?.length;
		assert.equal(looked, files.test.length, "test files that were read");
		return `Read ${looked} test files, none skips a test`;
	},
	check: (log) => {
		receipt(log, /^\$ tsc --noEmit --incremental false$/m);
		return receipt(log, /^Checked [1-9]\d* files/m);
	},
	build: (log) =>
		receipt(
			log,
			/^\[bundle-leaks\] scanned [1-9]\d* credentials against [1-9]\d* artifacts/m,
		),
	policy: (log, files) => allPass(log, files.policy),
	prod: (log, files) => allPass(log, files.prod),
	doctor: (log) => {
		receipt(log, /Scanned [1-9]\d* files/);
		return receipt(log, /^Score: 100 \/ 100/m);
	},
	compare: (log) =>
		receipt(
			log,
			/^(?:RAN\|vt-replay\|paired=[1-9]\d* key_cells=[1-9]\d* cell=65 reviewed=printer-status reflow=[1-9]\d*|Reused comparison [0-9a-f]{64})$/m,
		),
	strict: (log) => pane(log, "strict"),
	tsan: (log) => pane(log, "tsan"),
	pair: (log) => receipt(log, /^VT pane pair verified [0-9a-f]{64}$/m),
};

function allPass(log: string, files: number) {
	const { fail, line } = counts(log, files);
	assert.equal(fail, 0, "failed tests");
	return line;
}

function pane(log: string, mode: "strict" | "tsan") {
	return receipt(
		log,
		new RegExp(
			`^VT \\S+ ${mode} passed [1-9]\\d* tests, isolated control verified$`,
			"m",
		),
	);
}

export function summarize(
	dir: string,
	runs: Partial<Record<Gate, Run>>,
	files: Files,
	retries: Record<string, Run> = {},
) {
	let timeouts: Timeout[] = [];
	let testCode = 0;
	const judge = (gate: Gate, log: string) => {
		if (gate !== "test") return judges[gate](log, files);
		const judged = suite(log, files.test, files.fingerprints);
		testCode = judged.code;
		timeouts = retried(dir, judged, retries);
		return judged.line;
	};
	const verdict = (gate: Gate): Verdict => {
		const run = runs[gate];
		try {
			assert(run, "did not run");
			const log = readFileSync(join(dir, `${gate}.log`), "utf8");
			const receipt = judge(gate, log);
			assert.equal(run.code, gate === "test" ? testCode : 0, "exit status");
			return { ...run, sha256: sha256(log), receipt };
		} catch (error) {
			return {
				...run,
				problem: error instanceof Error ? error.message : `${error}`,
			};
		}
	};
	const gates = Object.fromEntries(
		GATES.map((gate) => [gate, verdict(gate)]),
	) as Record<Gate, Verdict>;
	return {
		accepted: GATES.every((gate) => !gates[gate].problem),
		timeouts,
		gates,
	};
}

const git = (args: string[], cwd = REPO_ROOT) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** The commit of a checkout that holds nothing else. */
export function committed(root: string) {
	const changes = git(["status", "--porcelain"], root);
	assert.equal(changes, "", `Commit these files first:\n${changes}`);
	return git(["rev-parse", "HEAD"], root);
}

export function isStillAt(root: string, commit: string) {
	try {
		return committed(root) === commit;
	} catch {
		return false;
	}
}

function start(dir: string, cmd: string[], name: string) {
	const began = Date.now();
	const fd = openSync(join(dir, `${name}.log`), "wx");
	const [program = "", ...args] = cmd;
	console.log("Running", name);
	return new Promise<Run>((done, failed) => {
		const child = spawn(program, args, {
			cwd: REPO_ROOT,
			env: cleanEnvironment(process.env) as NodeJS.ProcessEnv,
			stdio: ["ignore", fd, fd],
		});
		closeSync(fd);
		child.on("error", failed);
		child.on("exit", (code) => {
			const seconds = Math.round((Date.now() - began) / 1000);
			console.log(name, "exit", code, `${seconds} s`);
			done({ code, seconds });
		});
	});
}

/** The one folder that a runner of this batch printed. */
function folder(dir: string, gate: Gate, label: string) {
	const log = readFileSync(join(dir, `${gate}.log`), "utf8");
	const path = log.match(new RegExp(`^${label} (/.+)$`, "m"))?.[1];
	assert(path, `${gate} printed no work folder`);
	return path;
}

function report(
	dir: string,
	commit: string,
	unchanged: boolean,
	summary: ReturnType<typeof summarize>,
) {
	for (const gate of GATES) {
		const { problem, receipt } = summary.gates[gate];
		console.log(problem ? "FAILED" : "ok", gate, problem ?? receipt);
	}
	if (summary.timeouts.length) {
		console.log("Hit their limit in the suite and passed alone:");
		for (const { test, suiteMs, aloneMs } of summary.timeouts)
			console.log(`  ${test}: ${suiteMs} ms, alone ${aloneMs} ms`);
	}
	if (!unchanged) console.log("FAILED the checkout changed during the batch");
	console.log(
		summary.accepted && unchanged ? "Batch accepted" : "Batch refused",
		`commit=${commit}`,
		dir,
	);
}

async function main() {
	const [release, parent, earlier, ...extra] = process.argv.slice(2);
	assert(
		release && parent && !extra.length,
		"Expected release-dir audit-dir [verified.json]",
	);
	// Bun would hand the values of .env.local to every gate.
	assert(
		process.execArgv.includes("--no-env-file"),
		"Start this with bun --no-env-file",
	);
	const commit = committed(REPO_ROOT);
	git(["check-ignore", "--quiet", join(resolve(parent), "gates-check")]);
	const dir = mkdtempSync(join(resolve(parent), "gates-"));
	console.log("Logs", dir);
	ownFolder();
	const { scripts } = JSON.parse(
		readFileSync(join(REPO_ROOT, "package.json"), "utf8"),
	) as { scripts: Record<string, string> };
	const listed = (name: string) =>
		(scripts[name]?.match(/ \.\/tests\//g) ?? []).length;
	const files: Files = {
		test: git(["ls-files", "tests/*.test.ts", "tests/*.test.tsx"]).split("\n"),
		policy: listed("test:policy"),
		prod: listed("test:prod"),
	};
	const reuse = earlier && comparisonHolds(earlier, resolve(release));
	const runs: Partial<Record<Gate, Run>> = {};
	const retries: Record<string, Run> = {};
	const run = async (gate: Gate, ...cmd: string[]) => {
		runs[gate] = await start(dir, cmd, gate);
		return runs[gate].code === 0;
	};
	const native = (gate: Gate, ...args: string[]) =>
		run(gate, "bun", "scripts/rebuild/133-vt-pane.ts", ...args);
	const doctor = "react-doctor@latest . --verbose --scope changed --base main";
	const compare = async () => {
		if (earlier && reuse) {
			const receipt = readFileSync(earlier);
			writeFileSync(
				join(dir, "compare.log"),
				`Reused comparison ${sha256(receipt)}\n`,
			);
			copyFileSync(earlier, join(dir, "compare-verified.json"));
			runs.compare = { code: 0, seconds: 0 };
			return;
		}
		if (
			await run(
				"compare",
				"bun",
				"scripts/rebuild/132-vt-replay.ts",
				release,
				dir,
			)
		)
			copyFileSync(
				join(folder(dir, "compare", "VT work"), "verified.json"),
				join(dir, "compare-verified.json"),
			);
	};
	if (
		(await run(
			"tracked",
			"bun",
			"scripts/rebuild/53-tracked-host.ts",
			"--check",
		)) &&
		(await run("lists", "bun", "test", ...LISTS.map((file) => `./${file}`))) &&
		(await run("skips", ...SKIP_CHECK)) &&
		(await run("check", "bun", "run", "check")) &&
		(await run("build", "bun", "run", "build"))
	) {
		await run("test", "bun", "run", "test");
		for (const file of timedOut(dir, files.test))
			retries[file] = await start(
				dir,
				["bun", "test", `./${file}`],
				retryLog(file).slice(0, -".log".length),
			);
		const [strict, tsan] = await Promise.all([
			native("strict", release, dir, "strict"),
			native("tsan", release, dir, "tsan"),
			run("doctor", "bunx", ...doctor.split(" ")),
			run("policy", "bun", "run", "test:policy"),
			run("prod", "bun", "run", "test:prod"),
			compare(),
		]);
		if (strict && tsan)
			await native(
				"pair",
				"pair",
				folder(dir, "strict", "Pane work"),
				folder(dir, "tsan", "Pane work"),
			);
	}
	const summary = summarize(dir, runs, files, retries);
	const unchanged = isStillAt(REPO_ROOT, commit);
	const accepted = summary.accepted && unchanged;
	writeFileSync(
		join(dir, "summary.json"),
		`${JSON.stringify({ commit, unchanged, ...summary, accepted }, null, 2)}\n`,
		{ flag: "wx" },
	);
	report(dir, commit, unchanged, summary);
	process.exit(accepted ? 0 : 1);
}

if (import.meta.main) await main();
