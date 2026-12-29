import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	closeSync,
	cpSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { sha256 } from "../lib/rebuild-data";
import { preparePane } from "./132-vt-replay";
import { shaderLibraryReady } from "./141-shader-library";
import { REPO_ROOT } from "./lib/host";
import { shaderFramework, verifyShaderFramework } from "./lib/shader-library";
import { coexist } from "./lib/vt-coexist";
import { fontDigest, fontName, paneFont } from "./lib/vt-debug";
import {
	fileHashes,
	frameworkFiles,
	paneFiles,
	verifyInput,
} from "./lib/vt-inputs";

const controlsByMode = {
	tsan: "negativeControlBypassingTheQueueRaces",
	strict: "negativeControlClosingAMonitoredDescriptorTraps",
} as const;
type Mode = keyof typeof controlsByMode;
const controls: string[] = Object.values(controlsByMode);

export function verifyControl(mode: Mode, status: number | null, log: string) {
	assert.equal(status, 1);
	const name = controlsByMode[mode];
	assert.deepEqual(
		Array.from(log.matchAll(/^\S+ Test (\w+)\(\) started\./gm), (m) => m[1]),
		[name],
	);
	assert.doesNotMatch(log, /recorded an issue|\(\) skipped|Test run .* failed/);
	if (mode === "strict") {
		assert.match(log, /^VT control closing registered descriptor$/m);
		assert.doesNotMatch(log, /VT control survived descriptor close/);
		assert.match(
			log,
			/^error: Process .*YenVTTests.*exited with unexpected signal code 5$/m,
		);
		assert.doesNotMatch(log, /\(\) passed|ThreadSanitizer/);
		return;
	}
	assert.match(
		log,
		/^\S+ Test negativeControlBypassingTheQueueRaces\(\) passed after /m,
	);
	assert.match(log, /^\S+ Test run with 1 test in 1 suite passed after /m);
	assert.doesNotMatch(log, /uncaught exception|Fatal error:/);
	// The sanitizer can abort after its report. SwiftPM may interleave this with a stack frame.
	assert.doesNotMatch(log, /unexpected signal code (?!6(?:\s|$))/);
	const warnings = log.match(/^WARNING: ThreadSanitizer: /gm)?.length ?? 0;
	assert(warnings > 0);
	assert.equal(
		log.match(
			/^SUMMARY: ThreadSanitizer: (?:Swift access|data) race .*\bEffectContext\.saw\b/gm,
		)?.length,
		warnings,
	);
	assert.match(
		log,
		new RegExp(`^ThreadSanitizer: reported ${warnings} warnings?$`, "m"),
	);
}

/**
 * The regular tests of a Swift source. An attribute it cannot read is refused, not skipped.
 * A test with a condition stays expected, so a run that skips it fails.
 */
export function paneTestNames(source: string) {
	const names = Array.from(
		source.matchAll(
			/^\s*(?:@\w+\s+)*@Test(?:\((?:(?!@Test)[\s\S])*?\))?\s+func\s+(\w+)/gm,
		),
		(match) => ({ name: match[1] ?? "", attribute: match[0] }),
	);
	assert.equal(
		names.length,
		source.match(/@Test\b/g)?.length ?? 0,
		"Unreadable test attribute",
	);
	return names.flatMap(({ name, attribute }) => {
		if (controls.includes(name)) return [];
		assert.match(
			attribute,
			/@Test(?:\(arguments:|\(\.enabled\(if:|\s)/,
			`Unknown trait: ${name}`,
		);
		return [name];
	});
}

/** The tests of a package. The log of a run names no suite, so each name must be the only one. */
export function paneInventory(pkg: string) {
	const files = new Map<string, string[]>();
	const processes: string[] = [];
	for (const file of new Bun.Glob("Tests/**/*.swift").scanSync({ cwd: pkg }))
		for (const name of paneTestNames(readFileSync(join(pkg, file), "utf8"))) {
			files.set(name, [...(files.get(name) ?? []), file]);
			if (file === "Tests/YenVTTests/ProcessTests.swift") processes.push(name);
		}
	const doubled = [...files].filter(([, places]) => places.length > 1);
	assert.equal(
		doubled.map(([name, places]) => `${name}: ${places.join(", ")}`).join("\n"),
		"",
		"Pane tests with the same name",
	);
	const expected = [...files.keys()];
	assert(expected.length > 0, `No pane test in ${pkg}`);
	return { expected, processes };
}

const namesOf = (log: string, result: "passed" | "skipped") =>
	Array.from(
		log.matchAll(
			new RegExp(
				`^\\S+ Test (\\w+)\\((?:\\)|[\\w:]+\\) with \\d+ test cases?) ${result}\\b`,
				"gm",
			),
		),
		(match) => match[1],
	).sort();

function verifyPart(name: string, log: string) {
	const passed = namesOf(log, "passed");
	const skipped = namesOf(log, "skipped");
	const totals = Array.from(
		log.matchAll(
			/^\S+ Test run with (\d+) tests? in [1-9]\d* suites? passed after /gm,
		),
		(match) => Number(match[1]),
	);
	assert(passed.length > 0, `No test passed in ${name}`);
	assert.deepEqual(
		totals,
		[passed.length + skipped.length],
		`Total of ${name}`,
	);
	assert.doesNotMatch(
		log,
		/WARNING: ThreadSanitizer|recorded an issue|Test run .* failed/,
	);
	return { passed, skipped };
}

/** Groups whose suites use no Metal, so its validation prints nothing. */
const withoutDrawing = ["children", "bounds"];

/** Over all parts, each regular test passed once and only the two controls were skipped. */
export function verifySuite(
	logs: { children: string } & Record<string, string>,
	expected: string[],
	processes: string[],
) {
	assert(
		expected.length >= 108 &&
			expected.includes(
				"issue15462PreservesLongCellsWhenWideningWithoutReflow",
			) &&
			new Set(expected).size === expected.length,
		"Incomplete pane test inventory",
	);
	assert(processes.includes("shortChildrenReportExitAndDrainOutput"));
	const parts = Object.entries(logs).map(([name, log]) =>
		verifyPart(name, log),
	);
	const all = (result: "passed" | "skipped") =>
		parts.flatMap((part) => part[result]).sort();
	assert.deepEqual(all("passed"), [...expected].sort());
	assert.deepEqual(all("skipped"), [...controls].sort());
	assert.deepEqual(namesOf(logs.children, "passed"), [...processes].sort());
	assert.deepEqual(namesOf(logs.children, "skipped"), []);
	for (const [name, log] of Object.entries(logs))
		assert(
			withoutDrawing.includes(name) ||
				log.includes("Metal API Validation Enabled"),
			`Metal did not check the draws of ${name}`,
		);
}

/**
 * The flags of each group of suites. A group takes no suite of an earlier one, and the
 * last takes the rest. The long suites stand in different groups, because the groups
 * run at the same time. The sanitizer can stall in the preparation of a fork when
 * another thread needs the same sanitizer locks, so PTY stress has its own process.
 */
export function paneGroups() {
	const suites = {
		children: "ProcessTests",
		bounds: "ConfigurationBoundsTests",
		early: "[A-G]\\w*",
		host: "[H-O]\\w*",
		late: undefined,
	};
	const taken: string[] = [];
	const flags = (suite: string | undefined) => {
		const own = suite && `YenVTTests\\.${suite}/`;
		const skips = taken.flatMap((pattern) => ["--skip", pattern]);
		if (own) taken.push(own);
		return [...(own ? ["--filter", own] : []), ...skips];
	};
	return Object.fromEntries(
		Object.entries(suites).map(([name, suite]) => [name, flags(suite)]),
	) as Record<keyof typeof suites, string[]>;
}

const zmxPath = "yen-terminal/customizations/vendor/zmx/zmx";
const zmxBaseline = "yen-terminal/.zmx-baseline";

function paneInputs() {
	return {
		files: paneFiles(join(REPO_ROOT, "yen-vt")),
		runner: fileHashes(REPO_ROOT, [
			zmxPath,
			zmxBaseline,
			"rebuild/reference.json",
			"yen-app/engine.json",
			"yen-vt/vt-inputs.json",
			"yen-vt/shader-inputs.json",
			"scripts/lib/rebuild-data.ts",
			"scripts/rebuild/132-vt-replay.ts",
			"scripts/rebuild/133-vt-pane.ts",
			"scripts/rebuild/141-shader-library.ts",
			...[
				"host",
				"vt-inputs",
				"vt-debug",
				"vt-coexist",
				"vt-comparison",
				"shader-library",
			].map((name) => `scripts/rebuild/lib/${name}.ts`),
		]),
	};
}

async function copyPackage(
	root: string,
	version: string,
	files: Record<string, string>,
) {
	const source = join(REPO_ROOT, "yen-vt");
	const dest = join(root, "yen-vt");
	mkdirSync(dest);
	for (const path of ["Package.swift", "Sources", "Tests", "Debug"])
		cpSync(join(source, path), join(dest, path), { recursive: true });
	assert.deepEqual(paneFiles(dest), files, "Pane copy differs from source");
	await shaderLibraryReady();
	const shader = join(dest, "YenShader.xcframework");
	cpSync(shaderFramework, shader, { recursive: true });
	verifyShaderFramework(shader);
	writeFileSync(
		join(dest, "Sources/YenVT/VTRelease.generated.swift"),
		`enum VTRelease { static let version = "${version}" }\n`,
		{ flag: "wx" },
	);
}

function descendants(pid: number): number[] {
	const { stdout } = spawnSync("/usr/bin/pgrep", ["-P", `${pid}`], {
		encoding: "utf8",
	});
	const children = stdout.split("\n").filter(Boolean).map(Number);
	return children.flatMap((child) => [child, ...descendants(child)]);
}

/**
 * The fork waits for a lock of the system, such as the one of Objective-C, the random
 * numbers or the locale, while another thread waits for the sanitizer.
 */
export function forkDeadlock(stacks: string) {
	return (
		/ \w+_atfork_prepare .*\n.* wrap_os_unfair_lock_lock/.test(stacks) &&
		stacks.includes(" __tsan::SlotLock(")
	);
}

const sampled = (pid: number) =>
	spawnSync("/usr/bin/sample", [`${pid}`, "1", "100", "-mayDie"], {
		encoding: "utf8",
	}).stdout;

/**
 * Run a command into a new log. Return its exit status, or name the sanitizer's deadlock.
 * The stacks of a run that it stops stand beside the log.
 */
export async function watched(
	cmd: string[],
	log: string,
	options: {
		look: number;
		limit: number;
		cwd?: string;
		env?: NodeJS.ProcessEnv;
	},
) {
	const { look, limit, cwd, env } = options;
	const [program = "", ...args] = cmd;
	const fd = openSync(log, "wx");
	const child = spawn(program, args, { cwd, env, stdio: ["ignore", fd, fd] });
	closeSync(fd);
	const exit = once(child, "exit");
	const end = Date.now() + limit;
	for (;;) {
		const wait = Math.min(look, Math.max(0, end - Date.now()));
		const ended = await Promise.race([
			exit,
			sleep(wait, undefined, { ref: false }),
		]);
		if (ended) return ended[0] as number | null;
		assert(child.pid);
		const tree = [child.pid, ...descendants(child.pid)];
		const stacks = tree.map(sampled);
		const deadlock = stacks.some(forkDeadlock);
		if (!deadlock && Date.now() < end) continue;
		writeFileSync(`${log}.stall.txt`, stacks.join("\n"), { flag: "wx" });
		spawnSync("/bin/kill", ["-KILL", ...tree.map(String)]);
		await exit;
		if (deadlock) return "deadlock";
		throw new Error(`No end after ${limit} ms, see ${log}`);
	}
}

/** Only a run without findings may start again after the sanitizer's deadlock. */
export function verifyDeadlock(path: string, log: string, attempt: number) {
	assert(attempt < 3, `The sanitizer deadlocked again, see ${path}`);
	assert.doesNotMatch(
		log,
		/WARNING: ThreadSanitizer|recorded an issue/,
		`Findings before the deadlock, see ${path}`,
	);
	console.log(`Sanitizer deadlock in fork, runs again, see ${path}`);
}

function stagePaneFont(scratch: string) {
	verifyInput(paneFont, fontDigest);
	const target = join(scratch, fontName);
	writeFileSync(target, readFileSync(paneFont), { flag: "wx" });
	verifyInput(target, fontDigest);
	return target;
}

/** Build once, run every group at the same time in folders of its own, then the control. */
async function run(root: string, mode: Mode) {
	const zmx = join(REPO_ROOT, zmxPath);
	const expected = /^output_sha256=([a-f0-9]{64})$/m.exec(
		readFileSync(join(REPO_ROOT, zmxBaseline), "utf8"),
	)?.[1];
	assert(expected, "Missing zmx digest");
	verifyInput(zmx, expected);
	const cache = join(root, "cache");
	mkdirSync(cache);
	const environment = (name: string) => {
		const dir = (part: string) => {
			const path = join(root, name, part);
			mkdirSync(path, { recursive: true });
			return path;
		};
		const home = dir("home");
		const env = {
			NODE_ENV: "test" as const,
			HOME: home,
			CFFIXED_USER_HOME: home,
			TMPDIR: dir("tmp"),
			PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
			CLANG_MODULE_CACHE_PATH: cache,
			LIBDISPATCH_STRICT: "1",
			MTL_DEBUG_LAYER: "1",
			YEN_VT_TEST_ZMX: zmx,
			YEN_VT_SCRATCH: dir("tests"),
			YEN_VT_EVIDENCE: dir("evidence"),
		};
		return { env, font: stagePaneFont(env.YEN_VT_SCRATCH) };
	};
	const args = [
		"--disable-sandbox",
		"--package-path",
		"yen-vt",
		"--scratch-path",
		"build",
		...(mode === "tsan" ? ["--sanitize=thread"] : []),
	];
	const minutes = (count: number) => ({
		cwd: root,
		look: 60000,
		limit: count * 60000,
	});
	const build = join(root, "build.log");
	const built = await watched(
		["/usr/bin/swift", "build", "--build-tests", ...args],
		build,
		{ ...minutes(10), env: environment("make").env },
	);
	assert.equal(built, 0, `Swift ${mode} build failed, see ${build}`);
	// The groups only read the build, so none waits for SwiftPM's lock on it. Concurrent
	// suites in one process can occupy every Swift worker with synchronous font requests.
	const command = ["/usr/bin/swift", "test", ...args].concat(
		"--skip-build",
		"--ignore-lock",
		"--no-parallel",
	);
	async function group(name: string, flags: string[]) {
		const { env, font } = environment(name);
		for (let attempt = 1; ; attempt++) {
			const part = join(root, `${name}-${attempt}.log`);
			const status = await watched([...command, ...flags], part, {
				...minutes(10),
				env,
			});
			const log = readFileSync(part, "utf8");
			if (status === "deadlock") {
				verifyDeadlock(part, log, attempt);
				continue;
			}
			assert.equal(status, 0, `Swift ${mode} ${name} failed, see ${part}`);
			verifyInput(font, fontDigest);
			return [name, log] as const;
		}
	}
	const ends = await Promise.allSettled(
		Object.entries(paneGroups()).map(([name, flags]) => group(name, flags)),
	);
	const failures = ends.flatMap((end) =>
		end.status === "rejected" ? [`${end.reason}`] : [],
	);
	assert(!failures.length, failures.join("\n"));
	const logs = Object.fromEntries(
		ends.flatMap((end) => (end.status === "fulfilled" ? [end.value] : [])),
	) as Record<keyof ReturnType<typeof paneGroups>, string>;
	writeFileSync(join(root, "swift.log"), Object.values(logs).join(""), {
		flag: "wx",
	});
	const { env, font } = environment("control");
	const path = join(root, "control.log");
	const status = await watched(
		[...command, "--filter", controlsByMode[mode]],
		path,
		{
			...minutes(1),
			env: { ...env, [`YEN_VT_${mode.toUpperCase()}_NEGATIVE`]: "1" },
		},
	);
	assert(status !== "deadlock", `The control deadlocked, see ${path}`);
	const control = readFileSync(path, "utf8");
	verifyControl(mode, status, control);
	verifyInput(font, fontDigest);
	console.log("Verified isolated control", controlsByMode[mode]);
	return { logs, control };
}

export async function prepareDebug(
	input: string,
	parent: string,
	proof: "startup" | "native" = "startup",
) {
	const inputs = paneInputs();
	const { expected, processes } = paneInventory(join(REPO_ROOT, "yen-vt"));
	const { root, xc, version, zip } = await preparePane(input, parent);
	console.log(`Pane work ${root}`);
	await copyPackage(root, version, inputs.files);
	const framework = frameworkFiles(xc);
	const manifest = JSON.stringify(
		{ version, zip, framework, ...inputs },
		null,
		2,
	);
	writeFileSync(join(root, "pane-inputs.json"), manifest, { flag: "wx" });
	const target = join(root, "yen-vt/GhosttyVt.xcframework");
	renameSync(xc, target);
	const font = stagePaneFont(root);
	const link = coexist(root, target, version, proof);
	verifyInput(font, fontDigest);
	assert.deepEqual(frameworkFiles(target), framework);
	assert.deepEqual(paneInputs(), inputs);
	const compiled = paneFiles(join(root, "yen-vt"));
	for (const [file, hash] of Object.entries(inputs.files))
		assert.equal(compiled[file], hash, file);
	return {
		root,
		version,
		expected,
		processes,
		link,
		inputs,
		compiled,
		inputDigest: sha256(manifest),
		framework,
	};
}

type PaneProof = {
	mode: Mode;
	inputs: string;
	compiled: Record<string, string>;
};

export function verifyPair(strict: PaneProof, tsan: PaneProof) {
	assert.equal(strict.mode, "strict");
	assert.equal(tsan.mode, "tsan");
	assert.equal(strict.inputs, tsan.inputs, "Pane inputs changed between modes");
	assert.deepEqual(
		strict.compiled,
		tsan.compiled,
		"Compiled package changed between modes",
	);
}

/** Judge two finished runs by their folders, against the tree as it is now. */
export function verifyFolders(
	strictDir: string,
	tsanDir: string,
	tree: ReturnType<typeof paneInputs>,
) {
	const read = (dir: string) => {
		const proof = JSON.parse(
			readFileSync(join(dir, "pane-verified.json"), "utf8"),
		) as PaneProof & { passed: number; logs: Record<string, string> };
		const input = join(dir, "pane-inputs.json");
		verifyInput(input, proof.inputs);
		const { files, runner } = JSON.parse(readFileSync(input, "utf8"));
		assert.deepEqual({ files, runner }, tree, "The tree changed after the run");
		assert.deepEqual(fileHashes(dir, ["swift.log", "control.log"]), proof.logs);
		return proof;
	};
	const strict = read(strictDir);
	const tsan = read(tsanDir);
	verifyPair(strict, tsan);
	assert(strict.passed > 0);
	assert.equal(strict.passed, tsan.passed, "Test counts differ between modes");
	return strict.inputs;
}

async function testPane(input: string, parent: string, mode: Mode) {
	const {
		root,
		version,
		expected,
		processes,
		inputs,
		compiled,
		inputDigest,
		framework,
	} = await prepareDebug(input, parent, "native");
	const pkg = join(root, "yen-vt");
	const { logs: parts, control } = await run(root, mode);
	verifySuite(parts, expected, processes);
	assert.deepEqual(paneInputs(), inputs);
	assert.deepEqual(paneFiles(pkg), compiled);
	assert.deepEqual(
		frameworkFiles(join(pkg, "GhosttyVt.xcframework")),
		framework,
	);
	verifyShaderFramework(join(pkg, "YenShader.xcframework"));
	verifyInput(join(root, "pane-inputs.json"), inputDigest);
	const logs = fileHashes(root, ["swift.log", "control.log"]);
	assert.equal(logs["swift.log"], sha256(Object.values(parts).join("")));
	assert.equal(logs["control.log"], sha256(control));
	const proof = {
		mode,
		version,
		passed: expected.length,
		control: controlsByMode[mode],
		compiled,
		logs,
		inputs: inputDigest,
	};
	writeFileSync(
		join(root, "pane-verified.json"),
		JSON.stringify(proof, null, 2),
		{ flag: "wx" },
	);
	console.log(
		`VT ${version} ${mode} passed ${expected.length} tests, isolated control verified`,
	);
	return proof;
}

async function main([input, parent, mode, ...extra]: string[]) {
	if (input === "pair") {
		assert(
			parent && mode && !extra.length,
			"Expected pair strict-dir tsan-dir",
		);
		console.log(
			"VT pane pair verified",
			verifyFolders(parent, mode, paneInputs()),
		);
		return;
	}
	assert(
		input &&
			parent &&
			(mode === "strict" ||
				mode === "tsan" ||
				mode === "link" ||
				mode === "both") &&
			!extra.length,
		"Expected release-dir audit-dir strict|tsan|link|both, or pair strict-dir tsan-dir",
	);
	if (mode === "link") await prepareDebug(input, parent);
	else if (mode === "both") {
		const strict = await testPane(input, parent, "strict");
		const tsan = await testPane(input, parent, "tsan");
		verifyPair(strict, tsan);
		console.log("VT pane pair verified", strict.inputs);
	} else await testPane(input, parent, mode);
}

if (import.meta.main) await main(process.argv.slice(2));
