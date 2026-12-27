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
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { sha256 } from "../lib/rebuild-data";
import { comparisonHolds } from "./132-vt-replay";
import { REPO_ROOT } from "./lib/host";

const GATES = [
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
export type Gate = (typeof GATES)[number];
export type Run = { code: number | null; seconds: number };
type Verdict = Partial<Run> & {
	sha256?: string;
	receipt?: string;
	problem?: string;
};
type Files = { test: string[]; policy: number; prod: number };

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

export function cleanEnvironment(env: Record<string, string | undefined>) {
	return Object.fromEntries(
		Object.entries(env).filter(
			([name]) =>
				!/^(?:_?YEN_|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$|AI_AGENT$)/.test(name),
		),
	);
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

function suite(log: string, files: string[]) {
	const { pass, fail, line } = counts(log, files.length);
	const [results = ""] = log.split(/^\d+ tests? failed:$/m);
	const seen = new Set<string>();
	const failed: string[] = [];
	let file = "";
	let passed = 0;
	for (const row of results.split("\n")) {
		const header = row.match(/^(tests\/\S+\.test\.tsx?):$/)?.[1];
		if (header) {
			file = header;
			seen.add(file);
		}
		if (row.startsWith("(pass) ")) passed++;
		const name = row.match(/^\(fail\) (.+?)(?: \[[\d.]+ms\])?$/)?.[1];
		if (name) failed.push(`${file}: ${name}`);
	}
	const known = Object.entries(KNOWN_FAILURES).flatMap(([path, names]) =>
		names.map((name) => `${path}: ${name}`),
	);
	assert.deepEqual(
		[...seen].sort(),
		[...files].sort(),
		"test files in the log",
	);
	assert.deepEqual(
		failed.sort(),
		known.sort(),
		"failures are not the known ones",
	);
	assert.equal(passed, pass, "passing lines in the log");
	assert.equal(fail, known.length);
	return `${line} ${fail} known failures`;
}

const judges: Record<Gate, (log: string, files: Files) => string> = {
	check: (log) => {
		receipt(log, /^\$ tsc --noEmit --incremental false$/m);
		return receipt(log, /^Checked [1-9]\d* files/m);
	},
	build: (log) =>
		receipt(
			log,
			/^\[bundle-leaks\] scanned [1-9]\d* credentials against [1-9]\d* artifacts/m,
		),
	test: (log, files) => suite(log, files.test),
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

function verdict(
	gate: Gate,
	dir: string,
	run: Run | undefined,
	files: Files,
): Verdict {
	try {
		assert(run, "did not run");
		const log = readFileSync(join(dir, `${gate}.log`), "utf8");
		assert.equal(run.code, gate === "test" ? 1 : 0, "exit status");
		return { ...run, sha256: sha256(log), receipt: judges[gate](log, files) };
	} catch (error) {
		return {
			...run,
			problem: error instanceof Error ? error.message : `${error}`,
		};
	}
}

export function summarize(
	dir: string,
	runs: Partial<Record<Gate, Run>>,
	files: Files,
) {
	const gates = Object.fromEntries(
		GATES.map((gate) => [gate, verdict(gate, dir, runs[gate], files)]),
	) as Record<Gate, Verdict>;
	return {
		accepted: GATES.every((gate) => !gates[gate].problem),
		gates,
	};
}

const git = (args: string[], env = process.env) =>
	execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8", env }).trim();

/** The tree id of this checkout with its uncommitted and untracked files. */
function treeId(dir: string) {
	const env = { ...process.env, GIT_INDEX_FILE: join(dir, "tree.index") };
	git(["read-tree", "HEAD"], env);
	git(["add", "-A"], env);
	return git(["write-tree"], env);
}

function start(dir: string, cmd: string[], gate: Gate) {
	const began = Date.now();
	const fd = openSync(join(dir, `${gate}.log`), "wx");
	const [name = "", ...args] = cmd;
	console.log("Running", gate);
	return new Promise<Run>((done, failed) => {
		const child = spawn(name, args, {
			cwd: REPO_ROOT,
			env: cleanEnvironment(process.env) as NodeJS.ProcessEnv,
			stdio: ["ignore", fd, fd],
		});
		closeSync(fd);
		child.on("error", failed);
		child.on("exit", (code) => {
			const seconds = Math.round((Date.now() - began) / 1000);
			console.log(gate, "exit", code, `${seconds} s`);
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
	git(["check-ignore", "--quiet", join(resolve(parent), "gates-check")]);
	const dir = mkdtempSync(join(resolve(parent), "gates-"));
	console.log("Logs", dir);
	const { scripts } = JSON.parse(
		readFileSync(join(REPO_ROOT, "package.json"), "utf8"),
	) as { scripts: Record<string, string> };
	const listed = (name: string) =>
		(scripts[name]?.match(/ \.\/tests\//g) ?? []).length;
	const others = ["-co", "--exclude-standard"];
	const files: Files = {
		test: git([
			"ls-files",
			...others,
			"tests/*.test.ts",
			"tests/*.test.tsx",
		]).split("\n"),
		policy: listed("test:policy"),
		prod: listed("test:prod"),
	};
	const reuse = earlier && comparisonHolds(earlier, resolve(release));
	const tree = treeId(dir);
	const runs: Partial<Record<Gate, Run>> = {};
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
		(await run("check", "bun", "run", "check")) &&
		(await run("build", "bun", "run", "build"))
	) {
		await run("test", "bun", "run", "test");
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
	const summary = summarize(dir, runs, files);
	const unchanged = treeId(dir) === tree;
	const accepted = summary.accepted && unchanged;
	writeFileSync(
		join(dir, "summary.json"),
		`${JSON.stringify({ commit: git(["rev-parse", "HEAD"]), tree, unchanged, ...summary, accepted }, null, 2)}\n`,
		{ flag: "wx" },
	);
	for (const gate of GATES) {
		const { problem, receipt } = summary.gates[gate];
		console.log(problem ? "FAILED" : "ok", gate, problem ?? receipt);
	}
	if (!unchanged) console.log("FAILED the checkout changed during the batch");
	console.log(
		accepted ? "Batch accepted" : "Batch refused",
		`tree=${tree}`,
		dir,
	);
	process.exit(accepted ? 0 : 1);
}

if (import.meta.main) await main();
