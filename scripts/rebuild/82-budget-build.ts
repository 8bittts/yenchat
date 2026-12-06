// Build budgets of the reference app commit (`_docs/16-rebuild.md` →
// Acceptance budgets): cold and warm builds of the engine and app, cold and
// warm zmx builds, the YEN-owned compiled helpers, a one-file UI edit, and the
// engine update steps of one upstream bump. Everything runs in a clone of
// app.commit under <work>/DerivedData with its own HOME, TMPDIR, Zig caches and
// Xcode DerivedData with its module cache. Xcode still reads and writes its
// per-user plug-in and SDK stat caches in the per-user cache folder, which
// follows neither HOME nor TMPDIR; 84-budget-user-cache.ts records what changed
// there, and lib/budget-user-cache.ts states what cold means.
// The documented local build is build-release.sh (via its smoke wrapper's
// arguments); no release, signing, notarization or upload step runs.
//
// A measured invocation runs one probe run first, with a CPU and disk sampler,
// that is never reported; its summary names each limiter. A --smoke run samples
// its single run instead and writes only to the work directory.
//
// Usage: bun scripts/rebuild/82-budget-build.ts --work <scratch> --engine-archive <verified archive> [--runs 5] [--smoke] [--max-load 2] [--keep]
// Prints RAN|budget-build|runs=<n> probe=<0|1> steps=<n> errors=0 disk_used_kb=<n> disk_released=<0|1>, or FAIL and exit 1.

import {
	appendFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { sha256 } from "../lib/rebuild-data";
import {
	DISK_FLOOR_EXIT,
	DISK_FLOOR_KB,
	DISK_WATCHDOG,
	diskFreeKb,
	diskTroughFrom,
	finishRun,
	limiterFrom,
	loadMaxFrom,
	mustSpawn,
	newRun,
	nowMs,
	type Options,
	otherCpuMaxFrom,
	parseOptions,
	type Sampler,
	type SamplerSummary,
	sampleOtherWork,
	startSampler,
	writeRunFile,
} from "./lib/budget-host";
import { type BudgetRun, EDIT_FILE, type Limiter } from "./lib/budget-model";
import {
	argValue,
	checkWorkDir,
	download,
	gitShow,
	mustRun,
	REPO_ROOT,
} from "./lib/host";

const SCRIPT = "scripts/rebuild/82-budget-build.ts";
const HELPERS = ["yen-pdfthumb", "yen-svgthumb", "yen-vidthumb"];
const REPLICA_PATHS = [
	"scripts",
	"yen-cli",
	"yen-pdfthumb",
	"yen-svgthumb",
	"yen-terminal",
	"yen-thumbcommon",
	"yen-vidthumb",
];
const VENDOR_FILES: [
	string,
	string,
	"output_sha256" | "companion_output_sha256",
][] = [
	["btop", "btop/btop", "output_sha256"],
	["fastfetch", "fastfetch/fastfetch", "output_sha256"],
	["fd", "fd/fd", "output_sha256"],
	["lazygit", "lazygit/lazygit", "output_sha256"],
	["ripgrep", "ripgrep/rg", "output_sha256"],
	["yazi", "yazi/yazi", "output_sha256"],
	["yazi", "yazi/ya", "companion_output_sha256"],
	["zmx", "zmx/zmx", "output_sha256"],
];

interface Reference {
	app: { commit: string };
	engine: { commit: string; source_archive_sha256: string };
	release: { record_commit: string; record_path: string };
	toolchain: { zig: { version: string } };
	vendors: Record<string, Record<string, string>>;
}

interface Ctx {
	opts: Options;
	reference: Reference;
	root: string;
	src: string;
	home: string;
	logs: string;
	archive: string;
	zmxArchive: string;
	env: NodeJS.ProcessEnv;
	/** Why zmx cannot build here, when its package fetch fails; null when it can. */
	zmxBlocked: string | null;
	gate: Gate;
}

/**
 * The build family's host gates. The 1-minute load is recorded, not gated:
 * on a shared Mac other light work keeps it near 4, and a build alone drives
 * it past 12. Other work (CPU outside this script's process tree) gates
 * instead. The disk floor may go down to 8 GiB for this family only.
 */
interface Gate {
	floorKb: number;
	/** Other work, mean over 15 s, at most this before a run starts. */
	startOtherMax: number;
	/** Other work at any 3 s poll during a run above this drops the run. */
	dropOtherMax: number;
}

const MIN_FLOOR_GIB = 8;
const GIB_KB = 1024 * 1024;

function gateFrom(args: string[]): Gate {
	const num = (flag: string, fallback: number) => {
		const i = args.indexOf(flag);
		const v = i >= 0 ? Number(args[i + 1]) : fallback;
		if (!Number.isFinite(v)) throw new Error(`${flag} needs a number`);
		return v;
	};
	const floorGib = num("--disk-floor-gib", DISK_FLOOR_KB / GIB_KB);
	if (floorGib < MIN_FLOOR_GIB)
		throw new Error(`--disk-floor-gib is never below ${MIN_FLOOR_GIB}`);
	return {
		floorKb: Math.round(floorGib * GIB_KB),
		startOtherMax: num("--start-other-cpu", 300),
		dropOtherMax: num("--max-other-cpu", 400),
	};
}

/** The watchdog stopped a step at the disk floor; the family stops and keeps its runs. */
class DiskFloorStop extends Error {}

/** Commands the build steps start, so a limiter never names another program on the host. */
const BUILD_PROCESSES = [
	"zig",
	"build",
	"swift-frontend",
	"swift-driver",
	"swiftc",
	"xcodebuild",
	"XCBBuildService",
	"clang",
	"ld",
	"libtool",
	"lipo",
	"ibtool",
	"actool",
	"codesign",
	"bash",
	"perl",
	"python3",
	"git",
	"tar",
	"rsync",
	"ditto",
	"cp",
	"sed",
	"awk",
	"grep",
	"find",
	"msgfmt",
	"bun",
];

/** The rows that need a zmx build, blocked together when zmx cannot fetch. */
const ZMX_KEYS = [
	"build-cold-zmx",
	"build-warm-zmx",
	"build-cold-total",
	"build-warm-total",
	"bump-total",
];

// ---------------------------------------------------------------- setup

function zigDir(expected: string): string {
	const exe = mustRun("/bin/sh", ["-c", "command -v zig"]).trim();
	const version = mustRun(exe, ["version"]).trim();
	if (version !== expected)
		throw new Error(
			`zig on PATH is ${version}; the reference pins ${expected} (scripts/lib/zig-toolchain.sh names the recovery)`,
		);
	return dirname(exe);
}

/** The build environment: scratch HOME, TMPDIR and Xcode home, no operator variables. */
function buildEnv(root: string, home: string, zig: string): NodeJS.ProcessEnv {
	const shim = join(root, "shim");
	mkdirSync(shim, { recursive: true });
	// zig build starts xcodebuild with PATH alone, so HOME would fall back to the
	// account's home and its shared DerivedData; the shim pins the scratch home.
	writeFileSync(
		join(shim, "xcodebuild"),
		`#!/bin/bash\nexport HOME=${JSON.stringify(home)} CFFIXED_USER_HOME=${JSON.stringify(home)}\nexec /usr/bin/xcodebuild "$@"\n`,
		{ mode: 0o755 },
	);
	const tmp = join(root, "tmp");
	mkdirSync(tmp, { recursive: true });
	return {
		NODE_ENV: "production",
		HOME: home,
		CFFIXED_USER_HOME: home,
		TMPDIR: `${tmp}/`,
		PATH: [
			shim,
			zig,
			dirname(process.execPath),
			"/opt/homebrew/bin",
			"/usr/bin",
			"/bin",
			"/usr/sbin",
			"/sbin",
		].join(":"),
		LANG: "en_US.UTF-8",
		SHELL: "/bin/bash",
		YEN_ZIP_NOTIFY: "off",
		YEN_PREBUILD_COMPONENT_GATE_MODE: "off",
	};
}

function checkVendors(src: string, reference: Reference): void {
	const vendor = join(src, "yen-terminal/customizations/vendor");
	for (const [name, file, field] of VENDOR_FILES) {
		const expected = reference.vendors[name]?.[field];
		const actual = sha256(readFileSync(join(vendor, file)));
		if (actual !== expected)
			throw new Error(
				`vendored ${file} does not match its ${field} pin in rebuild/reference.json`,
			);
	}
}

function prepareClone(ctx: Ctx): void {
	const { src, reference } = ctx;
	mustRun("git", ["clone", "-q", "--shared", "--no-checkout", REPO_ROOT, src]);
	mustRun("git", [
		"-C",
		src,
		"checkout",
		"-q",
		"--detach",
		reference.app.commit,
	]);
	writeFileSync(
		join(src, reference.release.record_path),
		gitShow(reference.release.record_commit, reference.release.record_path),
	);
	// Ignored vendored tools, as a worktree gets them: copied in as real files.
	mustRun("/bin/cp", [
		"-cRp",
		join(REPO_ROOT, "yen-terminal/customizations/vendor"),
		join(src, "yen-terminal/customizations/vendor"),
	]);
	checkVendors(src, reference);
	pinSparkleKey(src);
}

/**
 * The scratch HOME has no keychain, so the clone's generate_keys -p prints the
 * SUPublicEDKey the released Info.plist carries instead; the build's pre- and
 * post-build key checks still compare the app against it.
 */
function pinSparkleKey(src: string): void {
	const artifact = JSON.parse(
		readFileSync(
			join(REPO_ROOT, "rebuild/captures/reference-artifact.json"),
			"utf8",
		),
	) as { app: { info_plist: { SUPublicEDKey: string } } };
	const key = artifact.app.info_plist.SUPublicEDKey;
	if (!/^[A-Za-z0-9+/=]{40,}$/.test(key))
		throw new Error("the reference artifact has no SUPublicEDKey");
	writeFileSync(
		join(src, "tools/sparkle/bin/generate_keys"),
		`#!/bin/bash\n[ "$1" = "-p" ] || exit 1\necho ${key}\n`,
		{ mode: 0o755 },
	);
}

const NEUTRALIZE = `set -euo pipefail
export YEN_TERMINAL="$1/yen-terminal"
for fn in write_atomic_text_file neutralize_vendored_agent_files; do
  body="$(/usr/bin/sed -n "/^$fn() {/,/^}/p" "$1/scripts/10-update-ghostty.sh")"
  [ -n "$body" ] || { echo "ERROR: $fn not found" >&2; exit 1; }
  eval "$body"
done
neutralize_vendored_agent_files
`;

/** Extract the verified engine archive as yen-terminal/ghostty of a tree and strip the upstream agent files. */
function engineSteps(): string {
	return `${NEUTRALIZE.replace("neutralize_vendored_agent_files\n", "")}
mkdir -p "$1/.extract"
tar -xzf "$2" -C "$1/.extract"
mv "$1/.extract/ghostty-$3" "$1/yen-terminal/ghostty"
rmdir "$1/.extract"
neutralize_vendored_agent_files
`;
}

/** The engine update steps: extract, strip agent files, apply the overlays, stamp the version. */
function bumpScript(root: string): string {
	const script = join(root, "bump-steps.sh");
	writeFileSync(
		script,
		`${engineSteps()}(cd "$1/yen-terminal" && bash apply-overlays.sh)\n(cd "$1" && bash scripts/02-sync-versions.sh)\n`,
	);
	return script;
}

/**
 * The generated tree as a vendor update leaves it, rebuilt from the verified
 * archive (the build's clean step needs the overlay-made YEN project). The
 * fetched Zig packages survive, so no download is timed.
 */
function freshEngine(ctx: Ctx): void {
	const tree = join(ctx.src, "yen-terminal/ghostty");
	const keep = join(ctx.root, "zig-pkg-keep");
	if (existsSync(join(tree, "zig-pkg")) && !existsSync(keep))
		renameSync(join(tree, "zig-pkg"), keep);
	rmSync(tree, { recursive: true, force: true });
	const result = mustSpawn(
		"/bin/bash",
		[bumpScript(ctx.root), ctx.src, ctx.archive, ctx.reference.engine.commit],
		{ cwd: ctx.src, env: ctx.env },
	);
	writeFileSync(
		join(ctx.logs, "fresh-engine.log"),
		result.stdout + result.stderr,
	);
	check(result, "fresh engine tree");
	if (existsSync(keep)) renameSync(keep, join(tree, "zig-pkg"));
	// The build empties this cache itself before it compiles.
	fetchAllPackages(
		tree,
		{ ...ctx.env, ZIG_GLOBAL_CACHE_DIR: join(tree, ".yen-zig-global-cache") },
		"engine fetch",
	);
}

function check(
	result: { status: number | null; stderr: string },
	what: string,
): void {
	if (result.status !== 0)
		throw new Error(
			`${what} exited ${result.status}: ${result.stderr.slice(-600)}`,
		);
}

// ---------------------------------------------------------------- timed steps

interface StepResult {
	seconds: number;
	summary: SamplerSummary | null;
	/** The highest 1-minute load the watchdog sampled during the step. */
	loadMax: number;
	/** The most CPU outside the step's own process tree at any poll. */
	otherMax: number;
	/** The lowest free disk (KiB) at any poll. */
	freeMin: number;
}

/** Time one command; its whole output goes to a log, and a non-zero exit fails the run. */
function timed(
	ctx: Ctx,
	label: string,
	cmd: string,
	args: string[],
	opts: { cwd: string; env?: NodeJS.ProcessEnv; sample: boolean },
): StepResult {
	const sampler: Sampler | null = opts.sample
		? startSampler(ctx.logs, label)
		: null;
	const start = nowMs();
	const result = mustSpawn(
		"/bin/bash",
		["-c", DISK_WATCHDOG, "watchdog", String(ctx.gate.floorKb), cmd, ...args],
		{ cwd: opts.cwd, env: opts.env ?? ctx.env },
	);
	const seconds = (nowMs() - start) / 1000;
	const summary = sampler ? sampler.stop() : null;
	const log = join(ctx.logs, `${label}.log`);
	writeFileSync(
		log,
		`${result.stdout}\n--- stderr ---\n${result.stderr}\nexit=${result.status}\n`,
	);
	if (result.status === DISK_FLOOR_EXIT && result.stderr.includes("DISK_FLOOR"))
		throw new DiskFloorStop(
			`host disk: the watchdog stopped ${label} at the ${gib(ctx.gate.floorKb)} GiB floor`,
		);
	if (result.status !== 0)
		throw new Error(`${label} exited ${result.status}; see ${log}`);
	return {
		seconds,
		summary,
		loadMax: loadMaxFrom(result.stderr),
		otherMax: otherCpuMaxFrom(result.stderr),
		freeMin: diskTroughFrom(result.stderr),
	};
}

function gib(kb: number): number {
	return Math.round((kb / GIB_KB) * 10) / 10;
}

/** Free disk a run needs before it starts: the floor, its measured peak and 0.5 GiB. */
function diskNeededKb(ctx: Ctx): number {
	return ctx.gate.floorKb + RUN_PEAK_KB + GIB_KB / 2;
}

/**
 * Why a run cannot start for disk, or null. The peak was measured from before
 * the clone, so it includes what the clone already holds: free disk plus the
 * clone's own size must cover the floor, the peak and the margin.
 */
function diskStop(ctx: Ctx, free: number): string | null {
	const mine = Number(
		mustRun("/usr/bin/du", ["-sk", ctx.root]).trim().split(/\s+/)[0],
	);
	if (!Number.isFinite(mine)) throw new Error(`du gave no size for the clone`);
	if (free + mine >= diskNeededKb(ctx)) return null;
	return `host disk: ${gib(free)} GiB free plus ${gib(mine)} GiB in the clone, below the ${gib(diskNeededKb(ctx))} GiB a run needs (floor ${gib(ctx.gate.floorKb)}, peak ${gib(RUN_PEAK_KB)}, margin 0.5)`;
}

/** Peak scratch use of the clone with one run: 3.4 GB in the smoke run, measured from before the clone, raised to the next GiB. */
const RUN_PEAK_KB = 4 * 1024 * 1024;

function requireNewer(path: string, since: number, what: string): void {
	if (!existsSync(path) || statSync(path).mtimeMs < since - 1000)
		throw new Error(`${what}: ${path} was not produced by this step`);
}

const APP_EXE = "yen-terminal/ghostty/zig-out/YEN.app/Contents/MacOS/yen";

function appBuild(
	ctx: Ctx,
	label: string,
	flag: string,
	sample: boolean,
): StepResult {
	const start = Date.now();
	const step = timed(
		ctx,
		label,
		"/bin/bash",
		[
			join(ctx.src, "yen-terminal/customizations/build-release.sh"),
			flag,
			"--skip-vendor",
		],
		{ cwd: ctx.src, sample },
	);
	requireNewer(join(ctx.src, APP_EXE), start, label);
	const log = readFileSync(join(ctx.logs, `${label}.log`), "utf8");
	if (!log.includes("BUILD COMPLETE"))
		throw new Error(`${label}: no BUILD COMPLETE line`);
	return step;
}

/** Needs the generated tree freshEngine leaves; oneRun makes it first. */
function coldApp(ctx: Ctx, i: number, sample: boolean): StepResult {
	rmSync(join(ctx.home, "Library/Developer/Xcode/DerivedData"), {
		recursive: true,
		force: true,
	});
	return appBuild(ctx, `cold-app-${i}`, "--build-only", sample);
}

function prepareZmx(ctx: Ctx, i: number): string {
	const dir = join(ctx.root, `zmx-${i}`);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	mustRun("tar", ["-xzf", ctx.zmxArchive, "-C", dir]);
	const tree = join(dir, `zmx-${ctx.reference.vendors.zmx?.source_commit}`);
	const text = readFileSync(join(ctx.src, "scripts/48-vendor-zmx.sh"), "utf8");
	const fn = /^patch_zmx_source\(\) \{[\s\S]*?^\}/m.exec(text)?.[0];
	const anchor = /^patch_anchor\(\) \{[\s\S]*?^\}/m.exec(text)?.[0];
	if (!fn || !anchor)
		throw new Error(
			"48-vendor-zmx.sh no longer defines patch_zmx_source and patch_anchor",
		);
	const script = join(ctx.root, "zmx-patch.sh");
	writeFileSync(
		script,
		`set -euo pipefail\nENGINE_ID=${JSON.stringify(ctx.reference.vendors.zmx?.build_input_id)}\n${anchor}\n${fn}\npatch_zmx_source "$1"\n`,
	);
	check(mustSpawn("/bin/bash", [script, tree], { env: ctx.env }), "zmx patch");
	// As 48-vendor-zmx.sh does: clone the overlay-applied engine in, without its build outputs.
	mustRun("/bin/cp", [
		"-cRp",
		join(ctx.src, "yen-terminal/ghostty"),
		join(tree, "yen-engine"),
	]);
	for (const out of [
		".zig-cache",
		"zig-out",
		"macos/build",
		".yen-zig-global-cache",
	])
		rmSync(join(tree, "yen-engine", out), { recursive: true, force: true });
	fetchAllPackages(tree, zmxEnv(ctx), "zmx fetch");
	return tree;
}

/**
 * Untimed, so no reported run times a download. --fetch=all also fetches lazy
 * dependencies: plain --fetch leaves them to the build, and Zig 0.17.0 then
 * crashed at address 0xaaaaaaaaaaaaaaaa when an on-demand fetch failed. One
 * package host sometimes answers with ProtocolError, so try three times, 10 s
 * apart. A tree that already holds every package fetches nothing.
 */
function fetchAllPackages(
	tree: string,
	env: NodeJS.ProcessEnv,
	what: string,
): void {
	const fetch = () =>
		mustSpawn("zig", ["build", "--fetch=all"], { cwd: tree, env });
	let result = fetch();
	for (let attempt = 2; attempt <= 3 && result.status !== 0; attempt++) {
		Bun.sleepSync(10000);
		result = fetch();
	}
	check(result, what);
}

/**
 * Untimed, once: zmx fetches its translate-c package from a host outside this
 * Mac's control. When that host refuses after three tries, the zmx rows and the
 * totals that add zmx are recorded as blocked with Zig's own message, and the
 * other steps still run. Any other failure stops the family.
 */
function zmxFetchBlocker(ctx: Ctx): string | null {
	try {
		freshEngine(ctx);
		prepareZmx(ctx, -1);
		return null;
	} catch (error) {
		const text = (error as Error).message;
		if (!text.startsWith("zmx fetch")) throw error;
		const lines = text.split("\n").map((l) => l.trim());
		const why = lines.find((l) => l.includes("error:")) ?? lines[0] ?? "";
		const url = lines.find((l) => l.startsWith(".url")) ?? "";
		return `zmx could not fetch its packages after three tries: ${why.replace(/^.*error: /, "")} ${url}`.trim();
	} finally {
		rmSync(join(ctx.root, "zmx--1"), { recursive: true, force: true });
	}
}

function zmxEnv(ctx: Ctx): NodeJS.ProcessEnv {
	return {
		...ctx.env,
		ZIG_GLOBAL_CACHE_DIR: join(ctx.root, "zmx-global-cache"),
	};
}

function zmxBuild(
	ctx: Ctx,
	tree: string,
	label: string,
	sample: boolean,
): StepResult {
	const start = Date.now();
	const step = timed(
		ctx,
		label,
		"zig",
		[
			"build",
			"-Doptimize=ReleaseSafe",
			"-Dtarget=aarch64-macos",
			"--prefix",
			join(tree, "out-arm64"),
		],
		{ cwd: tree, env: zmxEnv(ctx), sample },
	);
	const exe = join(tree, "out-arm64/bin/zmx");
	if (!existsSync(exe)) throw new Error(`${label}: no zmx was installed`);
	const digest = sha256(readFileSync(exe));
	if (label.startsWith("cold")) {
		requireNewer(exe, start, label);
		coldZmxDigest.set(tree, digest);
	} else if (digest !== coldZmxDigest.get(tree))
		// A warm build with no change leaves the installed file as it was.
		throw new Error(`${label}: zmx differs from the cold build's output`);
	if (mustRun("lipo", ["-archs", exe]).trim() !== "arm64")
		throw new Error(`${label}: zmx is not arm64-only`);
	return step;
}

/** The cold build's zmx digest per tree, which the warm build must keep. */
const coldZmxDigest = new Map<string, string>();

function helpers(ctx: Ctx, i: number, sample: boolean): StepResult {
	const start = Date.now();
	const script = HELPERS.map(
		(h) => `(cd ${JSON.stringify(join(ctx.src, h))} && ./build.sh)`,
	).join(" && ");
	const step = timed(
		ctx,
		`tools-${i}`,
		"/bin/bash",
		["-c", `set -e; ${script}`],
		{ cwd: ctx.src, sample },
	);
	for (const h of HELPERS)
		requireNewer(join(ctx.src, h, h), start, `tools-${i}`);
	return step;
}

function editApp(ctx: Ctx, i: number, sample: boolean): StepResult {
	const marker = `// budget one-file UI edit ${i}`;
	appendFileSync(join(ctx.src, EDIT_FILE), `${marker}\n`);
	try {
		const step = appBuild(ctx, `edit-app-${i}`, "--local", sample);
		const mirror = join(
			ctx.src,
			EDIT_FILE.replace("yen-terminal/overlays/", "yen-terminal/ghostty/"),
		);
		if (!readFileSync(mirror, "utf8").includes(marker))
			throw new Error(`edit-app-${i}: the edit did not reach the build tree`);
		return step;
	} finally {
		mustRun("git", ["-C", ctx.src, "checkout", "--", EDIT_FILE]);
	}
}

function bumpSteps(ctx: Ctx, i: number, sample: boolean): StepResult {
	const replica = join(ctx.root, `bump-${i}`);
	rmSync(replica, { recursive: true, force: true });
	mkdirSync(replica, { recursive: true });
	const tar = join(ctx.root, "replica.tar");
	mustRun("git", [
		"-C",
		ctx.src,
		"archive",
		"-o",
		tar,
		ctx.reference.app.commit,
		...REPLICA_PATHS,
	]);
	mustRun("tar", ["-xf", tar, "-C", replica]);
	mkdirSync(join(replica, "public/stable"), { recursive: true });
	cpSync(
		join(ctx.src, ctx.reference.release.record_path),
		join(replica, ctx.reference.release.record_path),
	);
	const step = timed(
		ctx,
		`bump-${i}`,
		"/bin/bash",
		[bumpScript(ctx.root), replica, ctx.archive, ctx.reference.engine.commit],
		{ cwd: replica, sample },
	);
	const log = readFileSync(join(ctx.logs, `bump-${i}.log`), "utf8");
	if (
		!/Overlays applied \(/.test(log) ||
		!existsSync(
			join(replica, "yen-terminal/ghostty/macos/YEN.xcodeproj/project.pbxproj"),
		)
	)
		throw new Error(
			`bump-${i}: the overlay pipeline printed no tally or left no YEN project`,
		);
	rmSync(replica, { recursive: true, force: true });
	return step;
}

// ---------------------------------------------------------------- runs

type Summaries = Record<string, SamplerSummary | null>;

/** Run two independent steps, in the given order on even runs and reversed on odd ones. */
function pair<A, B>(i: number, a: () => A, b: () => B): [A, B] {
	if (i % 2 === 0) {
		const first = a();
		return [first, b()];
	}
	const second = b();
	return [a(), second];
}

/**
 * One run. The untimed setup rebuilds the generated tree and the zmx tree
 * first, so their inputs are the same in every order. Steps that do not
 * depend on each other swap order on odd runs: the cold app and cold zmx
 * builds, the warm app and warm zmx builds, and the one-file edit and the
 * bump steps; the helpers run first or last. Warm and edit builds always
 * follow the cold app build they reuse.
 */
function oneRun(
	ctx: Ctx,
	i: number,
	reported: boolean,
	sample: boolean,
): { run: BudgetRun; summaries: Summaries } {
	const r = newRun(i, reported);
	freshEngine(ctx);
	const zmxTree = ctx.zmxBlocked ? null : prepareZmx(ctx, i);
	rmSync(join(ctx.root, "zmx-global-cache"), { recursive: true, force: true });
	const zmxStep = (label: string) =>
		zmxTree ? zmxBuild(ctx, zmxTree, `${label}-${i}`, sample) : null;
	const helpersFirst = i % 2 === 1;
	const early = helpersFirst ? helpers(ctx, i, sample) : null;
	const [cold, coldZmx] = pair(
		i,
		() => coldApp(ctx, i, sample),
		() => zmxStep("cold-zmx"),
	);
	const [warm, warmZmx] = pair(
		i,
		() => appBuild(ctx, `warm-app-${i}`, "--local", sample),
		() => zmxStep("warm-zmx"),
	);
	const [edit, bump] = pair(
		i,
		() => editApp(ctx, i, sample),
		() => bumpSteps(ctx, i, sample),
	);
	const tools = early ?? helpers(ctx, i, sample);
	rmSync(join(ctx.root, `zmx-${i}`), { recursive: true, force: true });
	const steps = [cold, coldZmx, warm, warmZmx, edit, bump, tools].filter(
		(x): x is StepResult => x !== null,
	);
	r.load_max = Math.max(...steps.map((x) => x.loadMax));
	r.other_cpu_max = Math.max(...steps.map((x) => x.otherMax));
	r.disk_free_trough_kb = Math.min(...steps.map((x) => x.freeMin));
	const s = (x: StepResult) => Math.round(x.seconds * 1000) / 1000;
	r.values = {
		"build-cold-app": s(cold),
		"build-cold-tools": s(tools),
		"build-warm-app": s(warm),
		"build-edit-app": s(edit),
		"bump-engine-steps": s(bump),
		...(coldZmx && warmZmx
			? {
					"build-cold-zmx": s(coldZmx),
					"build-cold-total": s(cold) + s(coldZmx),
					"build-warm-zmx": s(warmZmx),
					"build-warm-total": s(warm) + s(warmZmx),
					"bump-total": s(bump) + s(coldZmx),
				}
			: {}),
	};
	const timing =
		/^TIMING\|build-release\|.*$/m.exec(
			readFileSync(join(ctx.logs, `cold-app-${i}.log`), "utf8"),
		)?.[0] ?? "TIMING missing";
	finishRun(
		r,
		`RAN|budget-build-run|index=${i} reported=${reported} order=${i % 2 === 0 ? "a" : "b"} steps=${coldZmx ? 8 : 6} zmx=${coldZmx ? "built" : "blocked"} load_max=${r.load_max} other_cpu_max=${r.other_cpu_max} ${timing}`,
	);
	const summaries: Summaries = {
		"build-cold-app": cold.summary,
		"build-cold-zmx": coldZmx?.summary ?? null,
		"build-cold-tools": tools.summary,
		"build-warm-app": warm.summary,
		"build-warm-zmx": warmZmx?.summary ?? null,
		"build-edit-app": edit.summary,
		"bump-engine-steps": bump.summary,
	};
	return { run: r, summaries };
}

/** Top-tier (performance) cores of the reference Mac, from reference.json. */
const PERFORMANCE_CORES = 6;

/**
 * The background beside a step, in generic words: how many processes outside
 * the build held about a full core, and how many top-tier cores that left.
 * No process name is recorded, because the repository is public.
 */
function backgroundNote(summary: SamplerSummary): string {
	const outside = summary.top.filter(
		(t) => !BUILD_PROCESSES.includes(t.command),
	);
	const full = outside.filter((t) => t.cpu_percent_mean >= 80).length;
	const some = outside.filter(
		(t) => t.cpu_percent_mean >= 10 && t.cpu_percent_mean < 80,
	).length;
	return `background: ${full} process(es) outside the build at about a full core and ${some} more above 10%, so the build had ${Math.max(0, PERFORMANCE_CORES - full)} of the ${PERFORMANCE_CORES} top-tier performance cores free`;
}

function limitersFrom(summaries: Summaries): Record<string, Limiter> {
	const out: Record<string, Limiter> = {};
	for (const [key, summary] of Object.entries(summaries)) {
		if (!summary) continue;
		const l = limiterFrom(summary, BUILD_PROCESSES);
		out[key] = {
			limiter: `${l.limiter}; ${backgroundNote(summary)}`,
			evidence: l.evidence,
		};
	}
	const total = (key: string, parts: string[]) => {
		const named = parts.map((p) => out[p]).filter((l): l is Limiter => !!l);
		if (named.length !== parts.length) return;
		out[key] = {
			limiter: `the sum of its parts: ${parts.map((p, n) => `${p}: ${named[n]?.limiter}`).join("; ")}`,
			evidence: named.map((l) => l.evidence).join(" | "),
		};
	};
	total("build-cold-total", ["build-cold-app", "build-cold-zmx"]);
	total("build-warm-total", ["build-warm-app", "build-warm-zmx"]);
	total("bump-total", ["bump-engine-steps", "build-cold-zmx"]);
	return out;
}

/** The probe run (unreported, sampled) first, then the reported runs; a smoke run samples its one run. */
function allRuns(
	ctx: Ctx,
	probe: boolean,
	freeBefore: number,
): {
	runs: BudgetRun[];
	summaries: Summaries;
	lowestFree: number;
	stopped: string | null;
} {
	const runs: BudgetRun[] = [];
	let summaries: Summaries = {};
	let lowestFree = freeBefore;
	let counted = 0;
	let stopped: string | null = null;
	const wanted = ctx.opts.runs + (probe ? 1 : 0);
	const deadline = Date.now() + TIME_BOX_MS;
	for (let i = 0; counted < wanted && Date.now() < deadline; i++) {
		const reported = !(probe && counted === 0);
		const sample = !reported || ctx.opts.smoke;
		const attempt = gatedRun(ctx, i, reported, sample);
		if ("stop" in attempt) {
			stopped = attempt.stop;
			break;
		}
		runs.push(attempt.run);
		lowestFree = Math.min(lowestFree, diskFreeKb(ctx.root));
		if (keepsRun(ctx, attempt.run)) {
			if (sample) summaries = attempt.summaries;
			counted++;
		}
	}
	return { runs, summaries, lowestFree, stopped };
}

/** One run behind the disk and start gates, or the reason the family stops. */
function gatedRun(
	ctx: Ctx,
	i: number,
	reported: boolean,
	sample: boolean,
): { run: BudgetRun; summaries: Summaries } | { stop: string } {
	const free = diskFreeKb(ctx.root);
	const start = ctx.opts.smoke
		? { other: Number.NaN, stop: null }
		: startGate(ctx);
	const stop = diskStop(ctx, free) ?? start.stop;
	if (stop) return { stop };
	try {
		const result = oneRun(ctx, i, reported, sample);
		Object.assign(result.run, {
			other_cpu_start: start.other,
			disk_floor_kb: ctx.gate.floorKb,
			disk_free_start_kb: free,
		});
		return result;
	} catch (error) {
		if (error instanceof DiskFloorStop) return { stop: error.message };
		throw error;
	}
}

/** Count a run, or keep it for the record with errors=1 so it repeats. */
function keepsRun(ctx: Ctx, run: BudgetRun): boolean {
	const noise = otherWork(run, ctx.gate.dropOtherMax);
	if (ctx.opts.smoke || !noise) return true;
	run.errors += 1;
	run.receipt += ` dropped=${noise}`;
	return false;
}

/** The time box from the first run; rows short of 5 runs then become inconclusive. */
const TIME_BOX_MS = 75 * 60 * 1000;

/** How long a run may wait for other work to fall before the family stops. */
const START_WAIT_MS = 10 * 60 * 1000;

/**
 * Before a run: other work, sampled for 15 s, must be at most the start
 * limit. It retries for up to 10 minutes; then the family stops and reports.
 */
function startGate(ctx: Ctx): { other: number; stop: string | null } {
	const until = Date.now() + START_WAIT_MS;
	let other = sampleOtherWork(15);
	while (other > ctx.gate.startOtherMax) {
		if (Date.now() > until)
			return {
				other,
				stop: `other work: above ${ctx.gate.startOtherMax}% of one core for 10 minutes before a run (last ${other}%)`,
			};
		other = sampleOtherWork(15);
	}
	return { other, stop: null };
}

/**
 * Why a run must be dropped, or null: other work (the CPU outside the step's
 * process tree) above the limit at any 3 s poll. The 1-minute load is kept
 * at the start and end of every run but not judged, because the build alone
 * drives it past 12 and other light work keeps it near 4.
 */
function otherWork(run: BudgetRun, limit: number): string | null {
	const other = run.other_cpu_max;
	if (other === undefined || !Number.isFinite(other))
		return "no-other-work-sample";
	if (other > limit) return `other-work-${other}pct-above-${limit}pct`;
	return null;
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const opts = parseOptions(process.argv, work);
	const archivePath = argValue("--engine-archive");
	if (!archivePath)
		throw new Error("--engine-archive <verified engine archive> is required");
	const reference = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as Reference;
	if (
		sha256(readFileSync(archivePath)) !== reference.engine.source_archive_sha256
	)
		throw new Error(
			"--engine-archive digest does not match engine.source_archive_sha256",
		);
	const gate = gateFrom(process.argv);
	const root = join(work, "DerivedData", "budget-build");
	rmSync(root, { recursive: true, force: true });
	const home = join(root, "home");
	const logs = join(work, "budget-build-logs");
	for (const d of [home, logs]) mkdirSync(d, { recursive: true });
	const zmx = reference.vendors.zmx ?? {};
	const zmxArchive = download(
		String(zmx.source_archive_url),
		work,
		"zmx-src",
		String(zmx.source_tarball_sha256),
	).path;
	const freeBefore = diskFreeKb(work);
	const ctx: Ctx = {
		opts,
		reference,
		root,
		src: join(root, "src"),
		home,
		logs,
		archive: archivePath,
		zmxArchive,
		env: buildEnv(root, home, zigDir(reference.toolchain.zig.version)),
		zmxBlocked: null,
		gate,
	};
	prepareClone(ctx);
	ctx.zmxBlocked = zmxFetchBlocker(ctx);
	const probe = !opts.smoke;
	const { runs, summaries, lowestFree, stopped } = allRuns(
		ctx,
		probe,
		freeBefore,
	);
	const usedKb = freeBefore - lowestFree;
	const notes = [
		`Disk floor ${gib(gate.floorKb)} GiB for this family; a run starts only with ${gib(diskNeededKb(ctx))} GiB free (floor, a ${gib(RUN_PEAK_KB)} GiB peak and 0.5 GiB), and each run records free disk at its start and its lowest point.`,
		`Start gate: other work (CPU outside this script's process tree) at most ${gate.startOtherMax}% of one core over 15 s; a run with more than ${gate.dropOtherMax}% at any 3 s poll is dropped and repeated. The 1-minute load is recorded at the start and end of each run, not gated.`,
		`Peak scratch disk use about ${Math.round(usedKb / 1024)} MiB (df free space before minus the lowest after any run).`,
		"The first run fetches the engine's Zig packages; later runs keep zig-pkg, so no reported run times a download.",
		"zmx is built in a scratch path, not the fixed path 48-vendor-zmx.sh uses for a reproducible output digest, so its output digest is not compared with the pin.",
	];
	const path = writeRunFile(
		"build",
		SCRIPT,
		opts,
		runs,
		limitersFrom(summaries),
		ctx.zmxBlocked
			? Object.fromEntries(ZMX_KEYS.map((k) => [k, ctx.zmxBlocked as string]))
			: {},
		notes,
		stopped ?? undefined,
	);
	if (!argv("--keep")) rmSync(root, { recursive: true, force: true });
	const released = !existsSync(root);
	const valid = runs.filter((r) => r.reported && r.errors === 0).length;
	console.log(
		`RAN|budget-build|runs=${runs.filter((r) => r.reported).length} valid=${valid} stopped=${stopped ? JSON.stringify(stopped) : "no"} probe=${probe ? 1 : 0} steps=${ctx.zmxBlocked ? 6 : 8} zmx=${ctx.zmxBlocked ? "blocked" : "built"} errors=0 disk_used_kb=${usedKb} disk_released=${released ? 1 : 0} out=${path.startsWith("rebuild/") ? path : "<work>"}`,
	);
}

function argv(flag: string): boolean {
	return process.argv.includes(flag);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		// The clone holds gigabytes on a shared disk: release it on failure too.
		const work = argValue("--work");
		if (work && !argv("--keep"))
			rmSync(join(work, "DerivedData", "budget-build"), {
				recursive: true,
				force: true,
			});
		console.error(`FAIL|budget-build|${(error as Error).message}`);
		process.exit(1);
	}
}
