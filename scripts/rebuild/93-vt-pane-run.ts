// Fetch and verify the pinned libghostty-vt release, build the yen-vt
// package clean in scratch, run its Swift Testing suite three times with
// libdispatch in strict mode and once under the thread sanitizer, run the
// negative control of each, record the resident bytes each plain run reports
// for the memory workloads, and write the evidence to rebuild/vt-pane
// (`_docs/16-rebuild.md` → Direct VT pane).
// Every build and test run gets its own HOME, TMPDIR and caches inside the
// work folder; nothing reads or writes the operator's home. A failed step,
// a zero test count or a missing artifact exits non-zero.
//
// Usage: bun scripts/rebuild/93-vt-pane-run.ts --work <empty scratch dir>

import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { DISK_FLOOR_KB, diskFreeKb } from "./lib/budget-host";
import { writeChecked } from "./lib/checked-write";
import { argValue, download, mustRun, REPO_ROOT } from "./lib/host";
import {
	checkEmptyWork,
	headerVersion,
	minisignVerify,
	requireMinisign,
	unzipXcframework,
} from "./lib/official-release";
import {
	declaredTests,
	EVIDENCE_DIR,
	FRAMES,
	INPUTS_FILE,
	inputProblems,
	type MemoryLine,
	memoryRecord,
	PACKAGE_DIR,
	PACKAGE_LOCAL_ONLY,
	parseMemoryLines,
	parseTestLog,
	REPORT_FILE,
	readInputs,
	readSources,
	runProblems,
	STRICT_CONTROL,
	STRICT_ENV,
	STRICT_NEGATIVE_ENV,
	STRICT_NEGATIVE_TEST,
	type TestCounts,
	TRAP_LINE,
	TSAN_CONTROL,
	TSAN_NEGATIVE_ENV,
	TSAN_NEGATIVE_TEST,
	type VtInputs,
} from "./lib/vt-pane-run";

const MARKER = ".yen-vt-pane-scratch";
const RUNS = 3;
const MINISIGN = process.env.MINISIGN ?? "minisign";

export interface Verified {
	xcframework: string;
	trustedComment: string;
	headerVersion: string;
}

export function requireDisk(work: string): void {
	const free = diskFreeKb(work);
	if (free < DISK_FLOOR_KB) {
		throw new Error(
			`disk floor: ${free} KiB free, ${DISK_FLOOR_KB} KiB required`,
		);
	}
}

/** Download SHA256SUMS and its signature, verify both, then the XCFramework. */
export function fetchVerified(work: string, inputs: VtInputs): Verified {
	requireMinisign(MINISIGN);
	const sums = download(
		`${inputs.release_dir}SHA256SUMS`,
		work,
		"vt-sums",
		inputs.sha256sums_sha256,
	);
	const sig = `${sums.path}.minisig`;
	const sigFile = download(
		`${inputs.release_dir}SHA256SUMS.minisig`,
		work,
		"vt-sig",
	);
	copyFileSync(sigFile.path, sig);
	const trustedComment = minisignVerify(
		MINISIGN,
		inputs.minisign_public_key,
		sums.path,
	);
	const line = `${inputs.xcframework.sha256}  ${inputs.xcframework.name}`;
	if (!readFileSync(sums.path, "utf8").includes(line)) {
		throw new Error(
			`SHA256SUMS does not list ${inputs.xcframework.name} with its declared digest`,
		);
	}
	const zip = download(
		`${inputs.release_dir}${inputs.xcframework.name}`,
		work,
		"vt-xcframework",
		inputs.xcframework.sha256,
	);
	const xcframework = unzipXcframework(zip.path, work);
	const version = headerVersion(
		join(xcframework, "macos-arm64_x86_64/Headers"),
	);
	if (version !== inputs.version) {
		throw new Error(
			`headers say ${version}, vt-inputs.json declares ${inputs.version}`,
		);
	}
	return { xcframework, trustedComment, headerVersion: version };
}

/** A build root inside the work folder, marked as ours. */
export function buildRoot(work: string, label: string): string {
	const root = join(work, label);
	mkdirSync(root);
	writeFileSync(join(root, MARKER), "yen-vt pane scratch\n");
	for (const sub of ["home", "tmp", "cache", "tests", "evidence"])
		mkdirSync(join(root, sub));
	return root;
}

/** Remove a build root only when it is ours: inside work, not a link, marked. */
export function removeRoot(work: string, root: string): void {
	const real = realpathSync(root);
	if (relative(work, real).startsWith("..") || relative(work, real) === "") {
		throw new Error(`${root} is not inside the work folder`);
	}
	if (lstatSync(root).isSymbolicLink()) throw new Error(`${root} is a link`);
	if (!existsSync(join(root, MARKER)))
		throw new Error(`${root} has no scratch marker`);
	rmSync(root, { recursive: true, force: true });
}

export function stagePackage(
	root: string,
	xcframework: string,
	link: string,
): string {
	const pkg = join(root, "pkg");
	const source = join(REPO_ROOT, PACKAGE_DIR);
	cpSync(source, pkg, {
		recursive: true,
		filter: (src) => {
			const rel = relative(source, src);
			return !PACKAGE_LOCAL_ONLY.some(
				(n) => rel === n || rel.startsWith(`${n}/`),
			);
		},
	});
	symlinkSync(xcframework, join(pkg, link));
	return pkg;
}

/** The whole environment of a build or test run: nothing from the caller. */
function buildEnv(
	root: string,
	extra: Record<string, string> = {},
): NodeJS.ProcessEnv {
	return {
		NODE_ENV: "production",
		PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
		HOME: join(root, "home"),
		CFFIXED_USER_HOME: join(root, "home"),
		TMPDIR: `${join(root, "tmp")}/`,
		CLANG_MODULE_CACHE_PATH: join(root, "cache/clang"),
		SWIFTPM_MODULECACHE_OVERRIDE: join(root, "cache/swiftpm"),
		YEN_VT_SCRATCH: join(root, "tests"),
		YEN_VT_EVIDENCE: join(root, "evidence"),
		...extra,
	};
}

export interface Step {
	status: number | null;
	log: string;
}

export function swift(
	root: string,
	pkg: string,
	args: string[],
	log: string,
	extra: Record<string, string> = {},
): Step {
	const full = [
		...args,
		"--scratch-path",
		join(root, "build"),
		"--cache-path",
		join(root, "cache/pkg"),
		"--disable-sandbox",
	];
	const result = spawnSync("swift", full, {
		cwd: pkg,
		env: buildEnv(root, extra),
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
	});
	if (result.error) throw result.error;
	const text = `${result.stdout ?? ""}${result.stderr ?? ""}`;
	writeFileSync(log, `${text}\nexit=${result.status}\n`);
	return { status: result.status, log: text };
}

function requirePass(step: Step, what: string): void {
	if (step.status !== 0) throw new Error(`${what} exited ${step.status}`);
}

interface RunRecord {
	label: string;
	exit: number | null;
	passed: number;
	failed: number;
	skipped: number;
	summary_total: number | null;
	sanitizer_reports: number;
	libdispatch_strict: boolean;
}

function sanitizerReports(log: string): number {
	return (log.match(/WARNING: ThreadSanitizer/g) ?? []).length;
}

function record(
	label: string,
	step: Step,
	counts: TestCounts,
	strict: boolean,
): RunRecord {
	return {
		label,
		exit: step.status,
		passed: counts.passed.length,
		failed: counts.failed.length,
		skipped: counts.skipped.length,
		summary_total: counts.summaryTotal,
		sanitizer_reports: sanitizerReports(step.log),
		libdispatch_strict: strict,
	};
}

/**
 * A negative control that failed as it must. The record holds the fact, not
 * a count: how many reports a racing test prints differs from run to run.
 */
function control(label: string, test: string, required: string) {
	return { label, observed: true, required, test };
}

/** Build once, then run the suite RUNS times; every run must pass every test. */
function plainRuns(
	work: string,
	xcframework: string,
	inputs: VtInputs,
	expected: string[],
) {
	const root = buildRoot(work, "plain");
	const pkg = stagePackage(root, xcframework, inputs.xcframework.link_as);
	requirePass(
		swift(root, pkg, ["build", "--build-tests"], join(work, "build.log")),
		"swift build",
	);
	const runs: RunRecord[] = [];
	const memory: MemoryLine[][] = [];
	let last: TestCounts | null = null;
	for (let i = 1; i <= RUNS; i++) {
		const step = swift(
			root,
			pkg,
			["test", "--skip-build"],
			join(work, `test-${i}.log`),
			STRICT_ENV,
		);
		const counts = parseTestLog(step.log);
		const problems = runProblems(counts, expected);
		if (step.status !== 0 || problems.length > 0) {
			throw new Error(
				`test run ${i}: exit ${step.status}; ${problems.join("; ")}`,
			);
		}
		runs.push(record(`run-${i}`, step, counts, true));
		memory.push(parseMemoryLines(step.log));
		last = counts;
	}
	// Strict mode must be in force, or the runs above prove nothing about
	// descriptors: the control closes a monitored descriptor and must trap.
	const neg = swift(
		root,
		pkg,
		["test", "--skip-build", "--filter", STRICT_NEGATIVE_TEST],
		join(work, "strict-negative.log"),
		{ ...STRICT_ENV, [STRICT_NEGATIVE_ENV]: "1" },
	);
	if (neg.status === 0 || !TRAP_LINE.test(neg.log)) {
		throw new Error("the strict-libdispatch negative control did not trap");
	}
	mkdirSync(join(REPO_ROOT, EVIDENCE_DIR, "frames"), { recursive: true });
	for (const frame of FRAMES) {
		const src = join(root, "evidence", frame);
		if (!existsSync(src)) throw new Error(`the suite wrote no ${frame}`);
		copyFileSync(src, join(REPO_ROOT, EVIDENCE_DIR, "frames", frame));
	}
	removeRoot(work, root);
	return {
		runs,
		memory: memoryRecord(memory),
		last: last as TestCounts,
		negative: control(
			STRICT_CONTROL,
			STRICT_NEGATIVE_TEST,
			"libdispatch traps the test process (signal 5)",
		),
	};
}

/** One sanitizer run of the suite, then the negative control alone. */
function sanitizerRuns(
	work: string,
	xcframework: string,
	inputs: VtInputs,
	expected: string[],
) {
	const root = buildRoot(work, "tsan");
	const pkg = stagePackage(root, xcframework, inputs.xcframework.link_as);
	const args = ["test", "--sanitize=thread", "--no-parallel"];
	const step = swift(root, pkg, args, join(work, "tsan.log"));
	const counts = parseTestLog(step.log);
	const problems = runProblems(counts, expected);
	const run = record("tsan", step, counts, false);
	if (step.status !== 0 || problems.length > 0 || run.sanitizer_reports > 0) {
		throw new Error(
			`sanitizer run: exit ${step.status}; ${problems.join("; ")}; reports ${run.sanitizer_reports}`,
		);
	}
	const neg = swift(
		root,
		pkg,
		[...args, "--skip-build", "--filter", TSAN_NEGATIVE_TEST],
		join(work, "tsan-negative.log"),
		{
			[TSAN_NEGATIVE_ENV]: "1",
		},
	);
	// The sanitizer must report a race (a "data race" or a Swift "access
	// race") and fail the run.
	if (
		neg.status === 0 ||
		sanitizerReports(neg.log) === 0 ||
		!/ThreadSanitizer: .*race/.test(neg.log)
	) {
		throw new Error("the sanitizer negative control did not report a race");
	}
	removeRoot(work, root);
	return {
		run,
		negative: control(
			TSAN_CONTROL,
			TSAN_NEGATIVE_TEST,
			"the sanitizer reports a race and the run fails",
		),
	};
}

export function swiftVersion(): string {
	const line = mustRun("swift", ["--version"], {
		env: { NODE_ENV: "production", PATH: "/usr/bin:/bin" },
	})
		.split("\n")
		.find((l) => l.includes("Swift version"));
	return line?.replace(/\s*\(.*$/, "").trim() ?? "unknown";
}

function main(): void {
	const work = checkEmptyWork(argValue("--work"));
	requireDisk(work);
	const inputs = readInputs();
	const pin = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	).libghostty_vt;
	const problems = inputProblems(inputs, pin);
	if (problems.length > 0)
		throw new Error(`${INPUTS_FILE}: ${problems.join("; ")}`);
	const verified = fetchVerified(work, inputs);
	const expected = declaredTests(
		readSources(REPO_ROOT, `${PACKAGE_DIR}/Tests`),
	);
	if (expected.length === 0) throw new Error("the package declares no tests");
	requireDisk(work);
	const plain = plainRuns(work, verified.xcframework, inputs, expected);
	requireDisk(work);
	const tsan = sanitizerRuns(work, verified.xcframework, inputs, expected);
	const sources = readSources(REPO_ROOT, PACKAGE_DIR);
	writeChecked(
		REPORT_FILE,
		canonicalJson({
			artifact: {
				header_version: verified.headerVersion,
				minisign_trusted_comment: verified.trustedComment,
				sha256sums_sha256: inputs.sha256sums_sha256,
				xcframework: inputs.xcframework.name,
				xcframework_sha256: inputs.xcframework.sha256,
			},
			declared_tests: expected.length,
			evidence: "executed",
			frames: FRAMES.map((f) => `${EVIDENCE_DIR}/frames/${f}`),
			memory: plain.memory,
			package_sources_sha256: sha256(canonicalJson(sources)),
			passed_tests: plain.last.passed,
			negative_controls: [plain.negative, tsan.negative],
			runs: [...plain.runs, tsan.run],
			skipped_tests: plain.last.skipped,
			swift: swiftVersion(),
			timing_claims: "none",
		}),
	);
	const p = plain.runs.map((r) => r.passed).join(",");
	console.log(
		`RAN|vt-pane-run|declared=${expected.length} passed=${p} strict_runs=${plain.runs.length} tsan_passed=${tsan.run.passed} tsan_reports=0 negative_controls=2`,
	);
}

if (import.meta.main) main();
