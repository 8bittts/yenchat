// Run one native test lane, or list what the built test bundle holds, and
// write the lane capture into the scratch work directory
// (`_docs/16-rebuild.md` -> Native test record).
//
// --lane <name>: runs each `xcodebuild` invocation of the lane as its script
//   declares it, with `test-without-building` against a prebuilt
//   `--derived-data`, a result bundle per invocation, and an empty environment
//   plus only the `TEST_RUNNER_*` variables the lane sets. It hashes the
//   operator's YEN state before and after and fails on any difference.
//   A lane runs only with --dedicated-session, which accepts that the app
//   host shows windows and can take focus.
//   Identifiers come from `xcresulttool`, never from the log or the source.
//   The run fails when a test fails, when no test passes, when a listed suite
//   runs no test, or when xcodebuild exits with an error; it names each skipped
//   test. The test build must be 54's build of this tree's sources, by its stamp.
// --listing: writes the Swift Testing generators compiled into the built
//   YENTests bundle, read with `nm`; it launches nothing.
//
// Usage:
//   bun scripts/rebuild/50-native-lanes.ts --work <scratch> --derived-data <dir> --lane <name>
//     [--project <YEN.xcodeproj>] [--dedicated-session]
//   bun scripts/rebuild/50-native-lanes.ts --work <scratch> --derived-data <dir> --listing
//   bun scripts/rebuild/50-native-lanes.ts --work <scratch> --derived-data <dir> --recapture <name>

import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { argValue, checkWorkDir, mustRun, REPO_ROOT, run } from "./lib/host";
import {
	hostInputs,
	stampFile,
	stampProblem,
	type WorkStamp,
} from "./lib/host-inputs";
import {
	type CapturedTest,
	captureProblems,
	HOST_PROJECT,
	type Invocation,
	LANE_WINDOWS,
	LANES,
	type LaneCapture,
	type LaneResult,
	treeInvocations,
} from "./lib/native-lanes";
import {
	diffSnapshots,
	NATIVE_LANE_OWN_ROOTS,
	snapshotDigest,
	snapshotLaneState,
} from "./lib/operator-state";

const TEST_BINARY =
	"Build/Products/Debug/YEN.app/Contents/PlugIns/YENTests.xctest/Contents/MacOS/YENTests";
const LANE_TIMEOUT_MS = 60 * 60 * 1000;
/** YEN.xctestplan points the test host here, so that it opens no folder macOS guards with a prompt. */
export const TEST_HOST_CONFIG = "/tmp/YEN/testing_config.yen";

interface XcNode {
	name?: string;
	nodeType?: string;
	nodeIdentifier?: string;
	result?: string;
	children?: XcNode[];
}

const RESULT_NAMES: Record<string, LaneResult> = {
	Passed: "passed",
	Failed: "failed",
	Skipped: "skipped",
	"Expected Failure": "expected-failure",
};

/** Machine paths out of a reason: keep only the file name of any absolute path. */
export function sanitizeReason(text: string): string {
	return text
		.replace(/(?:\/[^\s/:"']+)+\/([^\s/:"']+)/g, "$1")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 300);
}

const REASON_NODES = new Set(["Failure Message", "Skip Message"]);

function reasonOf(node: XcNode): string | null {
	const messages: string[] = [];
	const visit = (n: XcNode) => {
		if (REASON_NODES.has(n.nodeType ?? "") && n.name) messages.push(n.name);
		for (const c of n.children ?? []) visit(c);
	};
	visit(node);
	return messages.length > 0 ? sanitizeReason(messages.join(" | ")) : null;
}

function testCase(
	node: XcNode,
	target: string,
	suites: string[],
): CapturedTest {
	const result = RESULT_NAMES[node.result ?? ""];
	if (!result) throw new Error(`unknown result ${node.result}`);
	const args = (node.children ?? []).filter(
		(c) => c.nodeType === "Arguments",
	).length;
	const test = node.name ?? "";
	const suite = suites.join("/");
	return {
		target,
		suite,
		test,
		identifier: `${target}/${suite}/${test}`,
		result,
		cases: args > 0 ? args : null,
		reason: result === "passed" ? null : reasonOf(node),
	};
}

const BUNDLES = new Set(["Unit test bundle", "UI test bundle"]);

/** Every test case of a `xcresulttool get test-results tests` tree. */
export function testsFromResults(root: {
	testNodes?: XcNode[];
}): CapturedTest[] {
	const out: CapturedTest[] = [];
	const visit = (node: XcNode, outerTarget: string, outerSuites: string[]) => {
		const type = node.nodeType ?? "";
		const target = BUNDLES.has(type) ? (node.name ?? "") : outerTarget;
		const suites =
			type === "Test Suite" ? [...outerSuites, node.name ?? ""] : outerSuites;
		if (type === "Test Case") {
			out.push(testCase(node, target, suites));
			return;
		}
		for (const child of node.children ?? []) visit(child, target, suites);
	};
	for (const node of root.testNodes ?? []) visit(node, "", []);
	return out;
}

function cleanEnv(extra: Record<string, string>): Record<string, string> {
	return {
		HOME: homedir(),
		PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
		TMPDIR: process.env.TMPDIR ?? "/tmp",
		NODE_ENV: "production",
		...extra,
	};
}

/** Run a command that starts the test host; its config is written first when absent. */
export function runTestHost(
	command: string[],
	env: Record<string, string>,
	config = TEST_HOST_CONFIG,
) {
	if (!existsSync(config)) {
		mkdirSync(dirname(config), { recursive: true });
		writeFileSync(config, "working-directory = /tmp/YEN\n");
	}
	return Bun.spawnSync(command, {
		env: cleanEnv(env),
		cwd: REPO_ROOT,
		timeout: LANE_TIMEOUT_MS,
	});
}

function xcodebuildArgs(
	inv: Invocation,
	project: string,
	derived: string,
	bundle: string,
): string[] {
	const args = [...inv.args];
	const at = args.indexOf("-project");
	if (at < 0) throw new Error(`${inv.array} has no -project`);
	args[at + 1] = project;
	return [
		...args,
		"-derivedDataPath",
		derived,
		"-resultBundlePath",
		bundle,
		"test-without-building",
	];
}

/** The count the lane's own receipt reads: the last `Test run with N tests`. */
function loggedCount(log: string): number {
	const counts = [...log.matchAll(/Test run with ([0-9]+) tests/g)].map((m) =>
		Number(m[1]),
	);
	return counts[counts.length - 1] ?? 0;
}

interface InvocationReceipt {
	array: string;
	exit: number | null;
	seconds: number;
	logged_tests: number;
	result_tests: number;
	result_bundle_sha256: string;
}

function runInvocation(
	inv: Invocation,
	index: number,
	dir: string,
	project: string,
	derived: string,
): { receipt: InvocationReceipt; tests: CapturedTest[] } {
	const bundle = join(dir, `${index}-${inv.array}.xcresult`);
	const env: Record<string, string> = {};
	let fixtures: string | null = null;
	if (inv.test_runner_env.includes("TEST_RUNNER_YEN_NATIVE_TEST_SOURCE_ROOT")) {
		fixtures = join(dir, `${index}-source-fixtures`);
		mkdirSync(fixtures);
		mustRun("python3", [
			"scripts/native/source-fixtures.py",
			"prepare",
			REPO_ROOT,
			fixtures,
		]);
		env.TEST_RUNNER_YEN_NATIVE_TEST_SOURCE_ROOT = fixtures;
	}
	const started = Date.now();
	const result = runTestHost(
		["xcodebuild", ...xcodebuildArgs(inv, project, derived, bundle)],
		env,
	);
	const seconds = Math.round((Date.now() - started) / 1000);
	const log = `${result.stdout.toString()}${result.stderr.toString()}`;
	writeFileSync(join(dir, `${index}-${inv.array}.log`), log);
	if (fixtures)
		mustRun("python3", [
			"scripts/native/source-fixtures.py",
			"verify",
			REPO_ROOT,
			fixtures,
		]);
	if (!existsSync(bundle)) throw new Error(`${inv.array}: no result bundle`);
	const json = mustRun("xcrun", [
		"xcresulttool",
		"get",
		"test-results",
		"tests",
		"--path",
		bundle,
		"--compact",
	]);
	writeFileSync(join(dir, `${index}-${inv.array}.tests.json`), json);
	const tests = testsFromResults(JSON.parse(json));
	return {
		receipt: {
			array: inv.array,
			exit: result.exitCode,
			seconds,
			logged_tests: loggedCount(log),
			result_tests: tests.length,
			result_bundle_sha256: sha256(json),
		},
		tests,
	};
}

/**
 * Start lib/host-windows.swift beside a lane; the returned function stops it
 * and waits for it, so `logs/windows-<lane>.log` is complete.
 */
function startWindowSampler(
	work: string,
	lane: string,
	derived: string,
): () => void {
	const binary = join(work, "host-windows");
	if (!existsSync(binary))
		mustRun("xcrun", [
			"swiftc",
			"-O",
			join(REPO_ROOT, "scripts/rebuild/lib/host-windows.swift"),
			"-o",
			binary,
		]);
	mkdirSync(join(work, "logs"), { recursive: true });
	const stop = join(work, `stop-${lane}`);
	const done = join(work, `done-${lane}`);
	// A blocking wait cannot see a Bun child exit, so the shell marks it.
	Bun.spawn(
		[
			"/bin/sh",
			"-c",
			'"$0" "$1" "$2" "$3"; : > "$4"',
			binary,
			`${derived}/`,
			stop,
			join(work, "logs", `windows-${lane}.log`),
			done,
		],
		{ env: cleanEnv({}) },
	);
	return () => {
		writeFileSync(stop, "");
		const deadline = Date.now() + 15_000;
		while (!existsSync(done)) {
			if (Date.now() > deadline) throw new Error("window sampler did not stop");
			Bun.sleepSync(100);
		}
	};
}

interface LaneReceipt {
	lane: string;
	host_inputs: string;
	invocations: Pick<InvocationReceipt, "array" | "exit">[];
	operator_state: { changed: string[] };
}

const readTree = (path: string) => readFileSync(join(REPO_ROOT, path), "utf8");

/** The digest of the sources of 54's test build; a build of other sources is refused. */
function builtInputs(derived: string): string {
	const path = join(dirname(derived), stampFile("Debug"));
	const stamp = existsSync(path)
		? (JSON.parse(readFileSync(path, "utf8")) as WorkStamp)
		: null;
	const now = hostInputs(REPO_ROOT);
	const problem = stampProblem(stamp, now);
	if (problem) throw new Error(`--derived-data: ${problem}`);
	return now.sha256;
}

/** Write the run's capture, name each skipped test and each failure, and exit 1 on a failure. */
function judge(dir: string, receipt: LaneReceipt, tests: CapturedTest[]): void {
	const { lane, host_inputs, invocations, operator_state } = receipt;
	const { changed } = operator_state;
	const capture: LaneCapture = {
		lane,
		host_inputs,
		failures: [
			...invocations
				.filter((r) => r.exit !== 0)
				.map((r) => `${r.array}: xcodebuild exited ${r.exit}`),
			...(changed.length > 0
				? [`operator state changed: ${changed.join(", ")}`]
				: []),
		],
		tests,
	};
	writeFileSync(join(dir, "capture.json"), canonicalJson(capture));
	for (const t of tests.filter((t) => t.result === "skipped"))
		console.log(`SKIP ${t.identifier}: ${t.reason ?? "no reason given"}`);
	const failures = captureProblems(capture, readTree);
	for (const failure of failures) console.error(`FAIL ${failure}`);
	if (failures.length > 0) process.exit(1);
}

function runLane(name: string, work: string, derived: string): void {
	const lane = LANES.find((l) => l.name === name);
	if (!lane) throw new Error(`unknown lane ${name}`);
	if (!process.argv.includes("--dedicated-session"))
		throw new Error(`lane ${name} ${LANE_WINDOWS}`);
	const inputs = builtInputs(derived);
	const project = join(REPO_ROOT, argValue("--project") ?? HOST_PROJECT);
	const dir = join(work, "lanes", name);
	if (existsSync(dir)) throw new Error(`${dir} exists; use a fresh work dir`);
	mkdirSync(dir, { recursive: true });
	const invocations = treeInvocations(lane, readTree);
	const sampler = startWindowSampler(work, name, derived);
	const before = snapshotLaneState();
	const started = Date.now();
	const receipts: InvocationReceipt[] = [];
	const tests: CapturedTest[] = [];
	try {
		invocations.forEach((inv, index) => {
			const done = runInvocation(inv, index, dir, project, derived);
			receipts.push(done.receipt);
			tests.push(...done.tests);
		});
	} finally {
		sampler();
	}
	const after = snapshotLaneState();
	const changed = diffSnapshots(before.foreign, after.foreign);
	const ownChanged = diffSnapshots(before.own, after.own);
	const receipt = {
		lane: name,
		host_inputs: inputs,
		seconds: Math.round((Date.now() - started) / 1000),
		invocations: receipts,
		operator_state: {
			entries: before.foreign.size,
			digest_before: snapshotDigest(before.foreign),
			digest_after: snapshotDigest(after.foreign),
			changed,
		},
		// The lane's own Debug domain: recorded, never a failure.
		own_state: { roots: NATIVE_LANE_OWN_ROOTS, changed: ownChanged },
	};
	writeFileSync(join(dir, "receipt.json"), canonicalJson(receipt));
	const tally = (r: LaneResult) => tests.filter((t) => t.result === r).length;
	console.log(
		`RAN|native-lane|lane=${name} executed=${tests.length} passed=${tally("passed")} failed=${tally("failed")} skipped=${tally("skipped")} expected_failure=${tally("expected-failure")} seconds=${receipt.seconds} operator_state_changed=${changed.length} own_state_changed=${ownChanged.length}`,
	);
	judge(dir, receipt, tests);
}

/** The mangled macro context of each compiled `@Test` generator symbol. */
export function generatorContexts(demangled: string): string[] {
	const re =
		/^static YENTests\..+?\.\((\$s\S*?fMp_\S*?generator\S*?fMu_) in _[0-9A-F]+\)@Sendable \(\) async -> Testing\.Test$/;
	const out = new Set<string>();
	for (const line of demangled.split("\n")) {
		const m = re.exec(line);
		if (m?.[1]) out.add(m[1]);
	}
	return [...out].sort();
}

/** `Suite/Inner/function` from each demangled `peer macro @Test expansion` line. */
export function generatorsFromContexts(demangled: string): string[] {
	const re =
		/peer macro @Test expansion #[0-9]+ of ([A-Za-z_][A-Za-z0-9_]*) in YENTests\.(\S+)$/;
	const out: string[] = [];
	for (const line of demangled.split("\n")) {
		const m = re.exec(line.trim());
		if (m) out.push(`${(m[2] ?? "").replace(/\./g, "/")}/${m[1]}`);
	}
	return out.sort();
}

function listing(work: string, derived: string): void {
	const binary = join(derived, TEST_BINARY);
	const symbols = mustRun("nm", ["-j", binary]);
	const demangle = (input: string) => {
		const result = run("xcrun", ["swift-demangle"], { input });
		if (result.status !== 0) throw new Error("swift-demangle failed");
		return result.stdout;
	};
	const contexts = generatorContexts(demangle(symbols));
	const generators = generatorsFromContexts(demangle(contexts.join("\n")));
	if (generators.length !== contexts.length)
		throw new Error(
			`${contexts.length} generators but ${generators.length} named`,
		);
	const dir = join(work, "listing");
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, "swift-testing-generators.json"),
		canonicalJson({ binary_sha256: sha256(readFileSync(binary)), generators }),
	);
	console.log(
		`RAN|native-listing|swift_testing_generators=${generators.length}`,
	);
}

/**
 * Rewrite a lane's capture from the test results it saved, without running
 * anything, so a reader fix applies to a run that already happened.
 */
function recapture(name: string, work: string): void {
	const dir = join(work, "lanes", name);
	const files = readdirSync(dir)
		.filter((f) => f.endsWith(".tests.json"))
		.sort();
	if (files.length === 0) throw new Error(`${dir} holds no saved results`);
	const path = join(dir, "receipt.json");
	if (!existsSync(path))
		throw new Error(`${dir} holds no receipt: the run did not finish`);
	const receipt = JSON.parse(readFileSync(path, "utf8")) as LaneReceipt;
	const tests = files.flatMap((f) =>
		testsFromResults(JSON.parse(readFileSync(join(dir, f), "utf8"))),
	);
	console.log(`RAN|native-recapture|lane=${name} tests=${tests.length}`);
	judge(dir, receipt, tests);
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const derived = argValue("--derived-data");
	if (!derived || !existsSync(join(derived, "Build/Products")))
		throw new Error(
			"--derived-data <dir with a build-for-testing> is required",
		);
	if (process.argv.includes("--listing")) {
		listing(work, derived);
		return;
	}
	const again = argValue("--recapture");
	if (again) {
		recapture(again, work);
		return;
	}
	const lane = argValue("--lane");
	if (!lane) throw new Error("--lane <name> or --listing is required");
	runLane(lane, work, derived);
}

if (import.meta.main) main();
