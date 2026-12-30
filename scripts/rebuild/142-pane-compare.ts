// Compare one pane of the direct backend (YenVT) with one of the engine that
// 1.313 ships (YENKit), with no window on the screen: output, key to frame,
// frame cost, scrolling, the start of a pane, idle CPU and memory. Each side is
// the same release-mode program (`pane-compare/`) with its own library, and
// gets the same font, size, configuration and inputs.
//
// Usage: bun scripts/rebuild/142-pane-compare.ts --release <libghostty-vt release> --work <scratch>
//   [--runs 5] [--smoke] [--max-busy 2] [--engine <folder of libyen-internal.a>]
// Writes <scratch>/pane.json. Prints a VALUE line per number, a VERDICT line
// per comparison and RAN|pane-compare|label=<measured|not a measurement>
// runs=<n> cases=<n>, or FAIL and exit 1.
//
// `_docs/16-rebuild.md` → Acceptance budgets says what the numbers leave out.

import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { sha256 } from "../lib/rebuild-data";
import { preparePane } from "./132-vt-replay";
import { shaderLibraryReady } from "./141-shader-library";
import { unregisterUnder } from "./lib/app-registration";
import { argValue, checkWorkDir, freshDir, REPO_ROOT } from "./lib/host";
import {
	failureExitCode,
	throwIfInterrupted,
	watchSignals,
} from "./lib/interrupt";
import {
	finishRun,
	type MeasuredRun,
	type Measurement,
	newRun,
	nowMs,
	type Options,
	parseOptions,
	reportLines,
	rotation,
	startBusyReading,
	subjectNames,
	waitForQuiet,
	writeRunFile,
} from "./lib/measure";
import {
	type CaseResult,
	CONTROLS,
	caseArguments,
	caseResult,
	configurationOf,
	FULL,
	failedControls,
	higherIsBetter,
	paneLimiters,
	SHADER_SOURCE,
	SMOKE,
	sameWork,
	skippedFrames,
	writeInputs,
} from "./lib/pane-cases";
import { verifyInput } from "./lib/vt-inputs";

const SCRIPT = "scripts/rebuild/142-pane-compare.ts";
const SOURCES = join(REPO_ROOT, "scripts/rebuild/pane-compare");
const PACKAGE = join(REPO_ROOT, "yen-vt/Sources");
const ENGINE_SLICE = "macos-arm64";
const LAUNCH_LIMIT_MS = 15 * 60 * 1000;
const TARGET = ["-target", "arm64-apple-macosx27.0"];
const FRAMEWORKS = [
	..."AppKit Carbon CoreGraphics CoreText CoreVideo GameController ImageIO".split(
		" ",
	),
	..."IOSurface Metal QuartzCore UniformTypeIdentifiers UserNotifications".split(
		" ",
	),
].flatMap((name) => ["-framework", name]);

interface Engine {
	dir: string;
	digest: string;
}

/** The engine's library. The one in the repository must be the one `yen-app/engine.json` names. */
export function engineLibrary(named?: string): Engine {
	const manifest = JSON.parse(
		readFileSync(join(REPO_ROOT, "yen-app/engine.json"), "utf8"),
	) as { artifact: string; files: { path: string; sha256: string }[] };
	const dir = named
		? resolve(named)
		: join(REPO_ROOT, manifest.artifact, ENGINE_SLICE);
	const library = join(dir, "libyen-internal.a");
	if (!named) {
		const entry = manifest.files.find(
			(f) => f.path === `${ENGINE_SLICE}/libyen-internal.a`,
		);
		if (!entry) throw new Error("yen-app/engine.json names no engine library");
		verifyInput(library, entry.sha256);
	}
	return { dir, digest: sha256(readFileSync(library)) };
}

/** An app folder for one side, so a run file names it as it names an app. */
function bundle(work: string, name: string, version: string): string {
	const contents = join(work, `${name}.app/Contents`);
	mkdirSync(join(contents, "MacOS"), { recursive: true });
	const keys = {
		CFBundleExecutable: name,
		CFBundleIdentifier: `com.yenchat.pane-compare.${name.toLowerCase()}`,
		CFBundlePackageType: "APPL",
		CFBundleShortVersionString: version,
	};
	writeFileSync(
		join(contents, "Info.plist"),
		`<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n${Object.entries(
			keys,
		)
			.map(([k, v]) => `<key>${k}</key><string>${v}</string>\n`)
			.join("")}<key>LSBackgroundOnly</key><true/>\n</dict></plist>\n`,
	);
	return join(contents, "MacOS", name);
}

function swift(work: string, args: string[]): void {
	execFileSync(
		"/usr/bin/swiftc",
		[...TARGET, "-swift-version", "6", "-O", ...args],
		{ cwd: work, stdio: ["ignore", 2, 2] },
	);
}

const program = (side: string) =>
	["main", "Hooks", "Marker", "Program", side].map((f) =>
		join(SOURCES, `${f}.swift`),
	);

async function buildDirect(work: string, release: string): Promise<string> {
	const parent = join(REPO_ROOT, ".security-audit/vt-replay");
	mkdirSync(parent, { recursive: true });
	const prepared = await preparePane(release, parent);
	const vt = join(work, "GhosttyVt.xcframework");
	renameSync(prepared.xc, vt);
	rmSync(prepared.root, { recursive: true });
	const slice = join(vt, "macos-arm64_x86_64");
	const include = join(work, "include");
	mkdirSync(include);
	copyFileSync(
		join(PACKAGE, "YenVTPTY/include/yen_vt_pty.h"),
		join(include, "yen_vt_pty.h"),
	);
	writeFileSync(
		join(include, "module.modulemap"),
		'module YenVTPTY { header "yen_vt_pty.h" export * }\n',
	);
	execFileSync(
		"/usr/bin/clang",
		[
			...TARGET,
			...["-O2", "-I", include, "-o", "pty.o"],
			...["-c", join(PACKAGE, "YenVTPTY/yen_vt_pty.c")],
		],
		{ cwd: work },
	);
	const shader = await shaderLibraryReady();
	const version = join(work, "VTRelease.generated.swift");
	writeFileSync(
		version,
		`enum VTRelease { static let version = "${prepared.version}" }\n`,
	);
	const includes = [
		include,
		join(slice, "Headers"),
		join(shader, "../Headers"),
	].flatMap((path) => ["-I", path]);
	const sources = [
		...new Bun.Glob("*.swift").scanSync({ cwd: join(PACKAGE, "YenVT") }),
	]
		.sort()
		.map((file) => join(PACKAGE, "YenVT", file));
	if (sources.length === 0) throw new Error("no YenVT source");
	swift(work, [
		...["-wmo", "-parse-as-library", "-emit-library", "-static"],
		...["-emit-module", "-emit-module-path", "YenVT.swiftmodule"],
		...["-module-name", "YenVT", ...includes, ...sources, version],
		...["-o", "libYenVT.a"],
	]);
	const binary = bundle(work, "YenVT", prepared.version);
	swift(work, [
		...["-module-name", "PaneHost", "-I", work, ...includes],
		...[...program("Direct"), "libYenVT.a", "pty.o"],
		...[join(slice, "libghostty-vt.a"), shader, "-lc++"],
		...[...FRAMEWORKS, "-o", binary],
	]);
	return join(work, "YenVT.app");
}

function buildEngine(work: string, engine: Engine): string {
	const binary = bundle(work, "YENKit", engine.digest.slice(0, 12));
	swift(work, [
		...["-module-name", "PaneHost", "-I", join(engine.dir, "Headers")],
		...[...program("Engine"), join(engine.dir, "libyen-internal.a")],
		...["-lc++", ...FRAMEWORKS, "-o", binary],
	]);
	return join(work, "YENKit.app");
}

/**
 * The folder every process runs in. It lies outside the operator's documents,
 * because macOS asks before a program reads those.
 */
function stage(work: string): string {
	const dir = join(work, "stage");
	for (const name of ["", "home", "fonts"]) mkdirSync(join(dir, name));
	const fonts = join(REPO_ROOT, "yen-terminal/customizations/fonts");
	for (const file of new Bun.Glob("*.ttf").scanSync({ cwd: fonts }))
		copyFileSync(join(fonts, file), join(dir, "fonts", file));
	// A blinking cursor would add frames that no input asked for.
	const config = "cursor-style-blink = false\n";
	const shader = join(dir, "shader.glsl");
	writeFileSync(shader, SHADER_SOURCE);
	writeFileSync(join(dir, "config"), config);
	writeFileSync(
		join(dir, "config-shader"),
		`${config}custom-shader = ${shader}\ncustom-shader-animation = false\n`,
	);
	return dir;
}

/** Run one case; `own` is the CPU seconds that the case itself used. */
async function launch(app: string, dir: string, args: string[]) {
	const executable = join(app, "Contents/MacOS", basename(app, ".app"));
	const home = join(dir, "home");
	const child = Bun.spawn([executable, ...args], {
		cwd: dir,
		env: {
			PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
			SHELL: "/bin/zsh",
			HOME: home,
			CFFIXED_USER_HOME: home,
			TMPDIR: home,
			YEN_CONFIG_PATH: join(dir, configurationOf(args)),
		},
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
		timeout: LAUNCH_LIMIT_MS,
	});
	const [out, err] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	]);
	const status = await child.exited;
	const result = caseResult(status, `${out}\n${err}`);
	const cpu = Number(child.resourceUsage()?.cpuTime.total ?? 0n) / 1e6;
	return { result, own: cpu + result.programs };
}

async function oneRun(
	opts: Options,
	app: string,
	dir: string,
	cases: string[][],
	run: MeasuredRun,
): Promise<CaseResult[]> {
	const results: CaseResult[] = [];
	for (const args of cases) {
		throwIfInterrupted();
		run.busy_cores.push(await waitForQuiet(opts));
		const mac = startBusyReading();
		const at = nowMs();
		const { result, own } = await launch(app, dir, args);
		const seconds = (nowMs() - at) / 1000;
		run.busy_cores.push(Math.max(0, mac() - own / seconds));
		Object.assign(run.values, result.values);
		Object.assign(run.cores, result.cores);
		results.push(result);
	}
	finishRun(
		run,
		`grid=${results[0]?.grid} history=${results.find((r) => r.history)?.history} frames=${results.reduce((n, r) => n + r.frames, 0)}`,
	);
	return results;
}

async function main(): Promise<void> {
	const release = argValue("--release");
	if (!release || !existsSync(release))
		throw new Error("--release <libghostty-vt release folder> is required");
	const opts = parseOptions(process.argv, checkWorkDir(argValue("--work")));
	watchSignals();
	const engine = engineLibrary(argValue("--engine"));
	const work = freshDir(opts.work, "pane-compare");
	try {
		const apps = [
			await buildDirect(work, resolve(release)),
			buildEngine(work, engine),
		];
		const dir = stage(work);
		const size = opts.smoke ? SMOKE : FULL;
		writeInputs(dir, size);
		const cases = caseArguments(dir, size);
		const runs: MeasuredRun[][] = apps.map(() => []);
		// The first round is not reported: it warms the file and shader caches.
		for (let i = 0; i <= opts.runs; i++) {
			const results: CaseResult[][] = [];
			for (const at of rotation(apps.length, i)) {
				const run = newRun(i, i > 0);
				results[at] = await oneRun(opts, apps[at] as string, dir, cases, run);
				runs[at]?.push(run);
			}
			for (const [n, args] of cases.entries())
				sameWork(
					args.join(" "),
					results[0]?.[n] as CaseResult,
					results[1]?.[n] as CaseResult,
				);
		}
		const names = subjectNames(apps);
		const failed = runs.flatMap((list, i) =>
			[...failedControls(list), ...skippedFrames(list)].map(
				(why) => `${names[i]}: ${why}`,
			),
		);
		const measurement: Measurement = {
			kind: "pane",
			script: SCRIPT,
			smoke: opts.smoke,
			maxBusy: opts.maxBusy,
			subjects: apps.map((app, i) => ({
				name: names[i] as string,
				app,
				runs: runs[i] ?? [],
				limiters: paneLimiters(runs[i] ?? []),
			})),
			higherIsBetter,
			within: CONTROLS,
			notes: [
				`engine library sha256 ${engine.digest}`,
				"A frame counts when its GPU work is done; the display adds up to one refresh to both sides.",
				"The main display's own link paces both sides (screen-clock-per-s), because the link of an unshown view never ticks. Frame pacing in a shown window is a hands-on check.",
				"No window is shown, so the window server's work and memory are not in any number.",
			],
		};
		// A smoke run has too few samples for its ranges to part on a loaded Mac, which also skips frames.
		const refused = failed.length > 0 && !opts.smoke;
		// The numbers of a refused run show what went wrong, and cost an hour.
		cpSync(
			writeRunFile(work, measurement),
			join(opts.work, refused ? "pane-refused.json" : "pane.json"),
		);
		const lines = reportLines(measurement);
		for (const line of lines) console.log(line);
		for (const why of failed) console.log(`CONTROL|not held|${why}`);
		if (refused)
			throw new Error(`a control did not hold: ${failed.join("; ")}`);
		console.log(
			`RAN|pane-compare|label=${lines.at(-1)?.split("|")[1]} runs=${opts.runs} cases=${cases.length} out=<work>/pane.json`,
		);
	} finally {
		unregisterUnder(work);
		rmSync(work, { recursive: true });
	}
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(`FAIL|pane-compare|${(error as Error).message}`);
		process.exit(failureExitCode());
	}
}
