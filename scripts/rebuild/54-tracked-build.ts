// Build the tracked host at admission steps (`_docs/16-rebuild.md` →
// Tracked host): for each `--through` order, render the project with the
// files admitted so far, build it in scratch against the declared engine
// artifact, read each target's compiled Swift file list from the build, and
// record the receipt.
//
// Usage: bun scripts/rebuild/54-tracked-build.ts --work <scratch folder>
//          --through <order>[,<order>...|all] [--config Debug|ReleaseLocal]
//          [--action build|build-for-testing] [--clean] [--record]
//          [--drop <generated path>] [--drop-test <generated path>]
//          [--admit-rebuilt-engine] [--disk-margin-gib <n>]
//          [--trace-tools <folder>]
//
// The build's PATH holds a wrapper for each host tool the candidate's trace
// pinned (lib/candidate-root-build.ts, candidateHostTools), and fails when one
// lost its digest or path. --trace-tools puts the given folder of trace
// wrappers there instead, for 86-candidate-root.ts --trace-tools: such a
// build is never recorded, and its stamp names it a scratch build.
//
// --admit-rebuilt-engine is for a clean root that builds its own engine
// (86-candidate-root.ts): the engine library may differ from yen-app/engine.json
// when it holds the declared library's archive members and symbols
// (lib/candidate-root.ts); every other artifact file must still be equal.
//
// --disk-margin-gib lowers the space a build needs above the shared floor
// before it starts (6 GiB by default, at least 2); the watchdog still stops
// the build at the floor. A clean root that already holds its engine passes it.
//
// --drop takes one overlay Swift source out of the plan for this run only,
// as a scratch removal: the rendered project excludes it, the expected
// compile lists omit it, and the committed project is restored afterwards.
// It cannot be combined with --record. Without --clean it is an incremental
// build, so it is refused unless an earlier build in --work compiled the file.
//
// --drop-test takes one Swift file of a test target out of the plan for this
// run only, the same way, for the Phase 3 exit check's control (58-host-exit.ts
// --control test-file). It needs --action build-for-testing, cannot be
// combined with --record or --drop, and writes no committed record.
//
// Every build product, DerivedData folder, module cache, package checkout
// and temporary file lies under --work, with its own HOME, CFFIXED_USER_HOME
// and TMPDIR. The engine artifact is verified before the first build and
// only read. The committed project is restored after the last build, and
// each app product is removed from the LaunchServices database.

import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { canonicalJson } from "../lib/rebuild-data";
import { type Loaded, lastOrder, loadPlan } from "./53-tracked-host";
import { unregisterUnder } from "./lib/app-registration";
import {
	DISK_FLOOR_KB,
	DISK_WATCHDOG,
	diskFreeKb,
	mustSpawn,
} from "./lib/budget-host";
import { writeToolsFolder } from "./lib/build-root";
import { type Admission, admitEngine } from "./lib/candidate-root";
import { candidateHostTools } from "./lib/candidate-root-build";
import { writeChecked } from "./lib/checked-write";
import { requireGeneratedPath } from "./lib/generated-tree";
import { argValue, REPO_ROOT } from "./lib/host";
import {
	type HostInputs,
	hostInputs,
	stampFile,
	type WorkStamp,
} from "./lib/host-inputs";
import { restoreOnSignal } from "./lib/scratch-restore";
import {
	ENGINE_FILE,
	ENGINE_SHARE_FILE,
	type EngineDecl,
	engineFindings,
	expectedSwift,
	PBXPROJ,
	REF_TREE,
} from "./lib/tracked-host";
import {
	BUNDLES,
	type BundleFacts,
	bundleFacts,
	derivedName,
} from "./lib/tracked-products";
import { renderProject } from "./lib/tracked-project";

export const RECEIPTS_FILE = "rebuild/tracked/admission-builds.json";
/** The full build's compiled lists and bundle facts, per configuration and action. */
export const HOST_BUILD_FILE = "rebuild/tracked/host-build.json";

export interface FullBuild {
	configuration: string;
	action: string;
	compiled: Record<string, string[]>;
	bundles: Record<string, BundleFacts>;
}
export const SWIFT_TARGETS = [
	"YEN",
	"DockTilePlugin",
	"YENTests",
	"YENUITests",
];

/** Space a build needs above the shared floor before it starts. */
const BUILD_MARGIN_KB = 6 * 1024 * 1024;

/** The margin for this run: `--disk-margin-gib <n>` (at least 2), or the default. */
export function buildMarginKb(raw: string | undefined): number {
	if (raw === undefined) return BUILD_MARGIN_KB;
	const gib = Number(raw);
	if (!Number.isInteger(gib) || gib < 2 || gib > 6)
		throw new Error(
			`--disk-margin-gib: ${raw} is not a whole number from 2 to 6`,
		);
	return gib * 1024 * 1024;
}

export interface TargetResult {
	expected: number;
	compiled: number;
	missing: string[];
	extra: string[];
}

export interface Receipt {
	through: number;
	configuration: string;
	action: string;
	/** The admission step at this order, and the files the order adds. */
	step: string;
	added: number;
	files: number;
	exit: number;
	marker: string | null;
	targets: Record<string, TargetResult>;
	warnings: number;
	errors: number;
	error_lines: string[];
	/** Set when the app compiled but cannot link yet because its entry point is not admitted. */
	link_waits_for: string | null;
	findings: string[];
}

export const ENTRY_POINT = "macos/Sources/App/main.swift";

/** Symbols the linker reported undefined. */
export function undefinedSymbols(log: string): string[] {
	const out = new Set<string>();
	let inBlock = false;
	for (const line of log.split("\n")) {
		if (line.startsWith("Undefined symbols for architecture")) inBlock = true;
		else if (inBlock && /^ {2}"(.+)", referenced from:/.test(line))
			out.add(
				(
					/^ {2}"(.+)", referenced from:/.exec(line) as RegExpExecArray
				)[1] as string,
			);
		else if (inBlock && !line.startsWith(" ")) inBlock = false;
	}
	return [...out].sort();
}

/** Targets an action builds: plain `build` of the scheme builds the app and its plug-in only. */
export function builtTargets(action: string): string[] {
	return action === "build" ? ["YEN", "DockTilePlugin"] : SWIFT_TARGETS;
}

/** The build environment: scratch HOME, TMPDIR and caches, no operator variables. */
export function buildEnv(work: string, tools: string): NodeJS.ProcessEnv {
	const home = join(work, "home");
	const tmp = join(work, "tmp");
	mkdirSync(home, { recursive: true });
	mkdirSync(tmp, { recursive: true });
	return {
		NODE_ENV: "production",
		HOME: home,
		CFFIXED_USER_HOME: home,
		TMPDIR: `${tmp}/`,
		PATH: `${tools}:/usr/bin:/bin:/usr/sbin:/sbin`,
		LANG: "en_US.UTF-8",
	};
}

/**
 * Write the pinned-tools folder under the work folder: one wrapper per host
 * tool the candidate's trace pinned, after its digest matches
 * (`lib/build-root.ts`). 54 builds only the candidate tree, so it never reads
 * the 1.313 host-tools list.
 */
export function toolsFolder(work: string, root = REPO_ROOT): string {
	const dir = join(work, "tools");
	writeToolsFolder(dir, candidateHostTools(root));
	return dir;
}

/** The `--trace-tools` folder, when given and allowed with these arguments. */
function traceFolder(): string | undefined {
	const trace = argValue("--trace-tools");
	if (!trace) return undefined;
	const problem = traceToolsProblem(process.argv);
	if (problem) throw new Error(problem);
	if (!existsSync(trace))
		throw new Error(`--trace-tools: ${trace} does not exist`);
	return trace;
}

/** Why `--trace-tools <folder>` cannot run with these arguments, or null. */
export function traceToolsProblem(args: string[]): string | null {
	if (args.includes("--record"))
		return "--trace-tools is a trace build and cannot be recorded";
	return null;
}

export function xcodebuildArgs(
	work: string,
	config: string,
	action: string,
): string[] {
	return [
		"-project",
		join(REPO_ROOT, "yen-app/YEN.xcodeproj"),
		"-scheme",
		"YEN",
		"-configuration",
		config,
		"-destination",
		"platform=macOS,arch=arm64",
		"-derivedDataPath",
		join(work, "dd"),
		"-clonedSourcePackagesDirPath",
		join(work, "spm"),
		"-packageCachePath",
		join(work, "spm-cache"),
		"-onlyUsePackageVersionsFromResolvedFile",
		// The scheme's test plan turns coverage on, and xcodebuild applies it to
		// a plain build too; the reference builds the app with `-target YEN`,
		// which has no test plan, so a host build matches it only without.
		...(action === "build" ? ["CLANG_COVERAGE_MAPPING=NO"] : []),
		"COMPILER_INDEX_STORE_ENABLE=NO",
		action,
	];
}

/**
 * A path under `/tmp` or `/var` spelled through `/private`, as `realpath`
 * gives it: Xcode writes file lists with the short spelling of a root under
 * `/private/tmp`, while the script's own folder has the long one.
 */
export function privateSpelling(path: string): string {
	return /^\/(tmp|var)(\/|$)/.test(path) ? `/private${path}` : path;
}

/** Each target's compiled Swift files, as generated-tree paths through the plan. */
export function compiledSwift(
	work: string,
	config: string,
	loaded: Loaded,
	root = REPO_ROOT,
): Map<string, string[]> {
	const byHost = new Map(
		loaded.plan.filter((f) => f.host).map((f) => [f.host as string, f.path]),
	);
	const out = new Map<string, string[]>();
	for (const target of SWIFT_TARGETS) {
		const list = join(
			work,
			`dd/Build/Intermediates.noindex/YEN.build/${config}/${target}.build/Objects-normal/arm64/${target}.SwiftFileList`,
		);
		if (!existsSync(list)) continue;
		const paths = readFileSync(list, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((line) => {
				const abs = line.replace(/\\ /g, " ");
				const rel = relative(privateSpelling(root), privateSpelling(abs));
				return (
					byHost.get(rel) ??
					derivedName(abs) ??
					`unplanned:${rel.startsWith("..") ? "outside-repository" : rel}`
				);
			});
		out.set(target, paths.sort());
	}
	return out;
}

/** Compare compiled with expected Swift lists; a target with admitted files and nothing compiled fails. */
export function targetFindings(
	expected: Map<string, string[]>,
	compiled: Map<string, string[]>,
	targets: string[] = SWIFT_TARGETS,
): { results: Record<string, TargetResult>; findings: string[] } {
	const results: Record<string, TargetResult> = {};
	const findings: string[] = [];
	for (const target of targets) {
		const want = expected.get(target) ?? [];
		const have = compiled.get(target) ?? [];
		const missing = want.filter((p) => !have.includes(p));
		const extra = have.filter((p) => !want.includes(p));
		results[target] = {
			expected: want.length,
			compiled: have.length,
			missing,
			extra,
		};
		if (want.length > 0 && have.length === 0)
			findings.push(
				`${target}: compiled zero sources with ${want.length} admitted`,
			);
		else if (missing.length > 0 || extra.length > 0)
			findings.push(
				`${target}: compiled list differs (missing ${missing.length}, extra ${extra.length})`,
			);
	}
	return { results, findings };
}

/** Error and warning lines of a build log with machine paths removed. */
export function diagnostics(
	log: string,
	work: string,
): { warnings: number; errors: number; lines: string[] } {
	const clean = (l: string) =>
		l.split(REPO_ROOT).join("<repo>").split(work).join("<work>").trim();
	const warn = new Set<string>();
	const err = new Set<string>();
	for (const l of log.split("\n")) {
		if (/\berror: /.test(l)) err.add(clean(l));
		else if (/\bwarning: /.test(l)) warn.add(clean(l));
	}
	return {
		warnings: warn.size,
		errors: err.size,
		lines: [...err].sort().slice(0, 40),
	};
}

function marker(log: string): string | null {
	const m = /\*\* (?:TEST )?BUILD (?:SUCCEEDED|FAILED) \*\*/.exec(log);
	return m ? m[0] : null;
}

/**
 * The engine preflight's findings. Without the flag every file of the engine
 * artifact must carry its declared size and SHA-256, and the admission is
 * never read. With it the library may instead hold the declared members and
 * symbols. The share files are compared by digest either way.
 */
export function engineGate(
	admit: boolean,
	declared: (file: string) => string[],
	admission: () => Admission,
): { findings: string[]; library: Admission["library"] | null } {
	const admitted = admit ? admission() : null;
	return {
		findings: [
			...(admitted ? admitted.findings : declared(ENGINE_FILE)),
			...declared(ENGINE_SHARE_FILE),
		],
		library: admitted ? admitted.library : null,
	};
}

function preflight(work: string, loaded: Loaded): void {
	if (resolve(work).startsWith(`${REPO_ROOT}/`))
		throw new Error("--work must lie outside the repository");
	if (
		!requireGeneratedPath(
			join(REPO_ROOT, REF_TREE),
			"54-tracked-build",
			"rebuild the generated tree with /update-yen",
		)
	)
		throw new Error(
			"the build links the engine artifact in the generated tree, which is absent",
		);
	const declared = (file: string) =>
		engineFindings(
			REPO_ROOT,
			JSON.parse(readFileSync(join(REPO_ROOT, file), "utf8")) as EngineDecl,
		);
	const gate = engineGate(
		process.argv.includes("--admit-rebuilt-engine"),
		declared,
		() => admitEngine(REPO_ROOT),
	);
	if (gate.library !== null && gate.findings.length === 0)
		console.log(`RAN|tracked-build|engine library=${gate.library}`);
	if (gate.findings.length > 0)
		throw new Error(`engine artifact refused: ${gate.findings.join("; ")}`);
	if (loaded.plan.length === 0) throw new Error("the admission plan is empty");
}

function buildOne(
	work: string,
	loaded: Loaded,
	through: number,
	config: string,
	action: string,
): Receipt {
	const free = diskFreeKb(work);
	if (free < DISK_FLOOR_KB + buildMarginKb(argValue("--disk-margin-gib")))
		throw new Error(
			`disk: ${Math.round(free / 1048576)} GiB free, below the floor plus the build margin`,
		);
	writeFileSync(
		join(REPO_ROOT, PBXPROJ),
		renderProject(loaded.model, loaded.plan, through),
	);
	const log = join(work, "logs", `${config}-${action}-${through}.log`);
	mkdirSync(dirname(log), { recursive: true });
	const r = mustSpawn(
		"/bin/bash",
		[
			"-c",
			DISK_WATCHDOG,
			"watchdog",
			String(DISK_FLOOR_KB),
			"/usr/bin/xcodebuild",
			...xcodebuildArgs(work, config, action),
		],
		{
			cwd: work,
			env: buildEnv(work, argValue("--trace-tools") ?? toolsFolder(work)),
		},
	);
	const text = `${r.stdout}\n${r.stderr}`;
	writeFileSync(log, text);
	const { results, findings } = targetFindings(
		expectedSwift(loaded.plan, through),
		compiledSwift(work, config, loaded),
		builtTargets(action),
	);
	const d = diagnostics(text, work);
	const m = marker(text);
	const entry = loaded.plan.find((f) => f.path === ENTRY_POINT);
	const waits =
		r.status !== 0 &&
		entry !== undefined &&
		entry.order > through &&
		undefinedSymbols(text).join(",") === "_main" &&
		d.lines.every((l) => /linker command failed/.test(l));
	if (r.status !== 0 && !waits)
		findings.unshift(`xcodebuild exited ${r.status}`);
	if (!m?.includes("SUCCEEDED") && !waits)
		findings.unshift("no success marker");
	return {
		through,
		configuration: config,
		action,
		step: loaded.admission.find((a) => a.order === through)?.id ?? "project",
		added: loaded.plan.filter((f) => f.order === through).length,
		files: loaded.plan.filter((f) => f.order <= through).length,
		exit: r.status ?? -1,
		marker: m,
		targets: results,
		warnings: d.warnings,
		errors: d.errors,
		error_lines: d.lines,
		link_waits_for: waits ? ENTRY_POINT : null,
		findings,
	};
}

function throughList(loaded: Loaded): number[] {
	const raw = argValue("--through");
	if (!raw) throw new Error("--through <order>[,<order>...|all] is required");
	if (raw === "all") return [lastOrder(loaded.admission)];
	return raw.split(",").map((s) => {
		const n = s.trim() === "" ? Number.NaN : Number(s);
		if (!Number.isInteger(n) || n < 0)
			throw new Error(`--through: ${s} is not an admission order`);
		return n;
	});
}

function record(receipts: Receipt[]): void {
	const path = join(REPO_ROOT, RECEIPTS_FILE);
	const prior = existsSync(path)
		? (JSON.parse(readFileSync(path, "utf8")) as { builds: Receipt[] }).builds
		: [];
	const key = (r: Receipt) => `${r.configuration}|${r.action}|${r.through}`;
	const merged = new Map(prior.map((r) => [key(r), r]));
	for (const r of receipts) merged.set(key(r), r);
	const builds = [...merged.values()].sort((a, b) =>
		key(a).localeCompare(key(b), "en", { numeric: true }),
	);
	writeChecked(RECEIPTS_FILE, canonicalJson({ builds }));
}

/** The file that marks a work folder as this script's own. */
export const WORK_MARKER = ".tracked-build-work";

/**
 * Remove the work folder's DerivedData, only when the folder is provably this
 * script's: outside the repository, not a symbolic link, holding the marker.
 */
export function cleanDerivedData(work: string): void {
	const dd = join(work, "dd");
	if (resolve(work).startsWith(`${REPO_ROOT}/`))
		throw new Error("refusing to clean inside the repository");
	if (lstatSync(work).isSymbolicLink() || !existsSync(join(work, WORK_MARKER)))
		throw new Error(`refusing to clean ${work}: not a marked work folder`);
	if (existsSync(dd)) {
		if (lstatSync(dd).isSymbolicLink())
			throw new Error("refusing to clean a symbolic link");
		rmSync(dd, { recursive: true });
	}
}

/** Create and mark the work folder; refuse a symbolic link. */
function prepareWork(): string {
	const work = argValue("--work");
	if (!work) throw new Error("--work <scratch folder> is required");
	mkdirSync(work, { recursive: true });
	if (lstatSync(work).isSymbolicLink())
		throw new Error("--work must not be a symbolic link");
	if (!existsSync(join(work, WORK_MARKER)))
		writeFileSync(join(work, WORK_MARKER), "54-tracked-build\n");
	if (process.argv.includes("--clean")) cleanDerivedData(work);
	return work;
}

function printReceipt(r: Receipt, config: string, action: string): void {
	for (const f of r.findings)
		console.log(`FAIL|tracked-build|${config}|${r.through}|${f}`);
	const targets = Object.entries(r.targets)
		.map(([t, x]) => `${t}=${x.compiled}/${x.expected}`)
		.join(" ");
	const wait = r.link_waits_for ? " link-waits-for-entry-point" : "";
	console.log(
		`${r.findings.length === 0 ? "RAN" : "FAIL"}|tracked-build|${config} ${action} through=${r.through} files=${r.files} marker=${r.marker ?? "none"}${wait} errors=${r.errors} ${targets}`,
	);
}

/** Record the full build's lists and bundle facts; only a passing build at the last order counts. */
function recordFull(work: string, loaded: Loaded, r: Receipt): void {
	if (r.through !== lastOrder(loaded.admission) || r.findings.length > 0)
		return;
	const products = join(work, "dd/Build/Products", r.configuration);
	const compiled = Object.fromEntries(
		compiledSwift(work, r.configuration, loaded),
	);
	const bundles = Object.fromEntries(
		BUNDLES.map((b) => [b, bundleFacts(products, b)]),
	);
	const path = join(REPO_ROOT, HOST_BUILD_FILE);
	const prior = existsSync(path)
		? (JSON.parse(readFileSync(path, "utf8")) as { builds: FullBuild[] }).builds
		: [];
	const key = (b: FullBuild) => `${b.configuration}|${b.action}`;
	const entry: FullBuild = {
		configuration: r.configuration,
		action: r.action,
		compiled,
		bundles,
	};
	const builds = [...prior.filter((b) => key(b) !== key(entry)), entry].sort(
		(a, b) => key(a).localeCompare(key(b)),
	);
	writeChecked(HOST_BUILD_FILE, canonicalJson({ builds }));
	console.log(`RAN|tracked-build|full ${key(entry)} bundles=${BUNDLES.length}`);
}

/** Fresh and incremental builds with one source dropped (`--drop`). */
export const DROP_FILE = "rebuild/tracked/drop-builds.json";

export interface DropBuild {
	path: string;
	mode: "fresh" | "incremental";
	configuration: string;
	marker: string | null;
	/** Targets whose compiled list held the dropped file; must be empty. */
	compiled_in: string[];
	/** Files each target compiled. */
	compiled: Record<string, number>;
}

/** Targets whose compiled list holds a file. */
export function compiledIn(
	lists: Map<string, string[]>,
	path: string,
): string[] {
	return [...lists].filter(([, l]) => l.includes(path)).map(([t]) => t);
}

/**
 * Why a `--drop` run without `--clean` would prove nothing: no earlier
 * build in the work folder compiled the file, so the run would be a first
 * build with an incremental label. Null when an earlier build did.
 */
export function dropStartProblem(
	before: Map<string, string[]>,
	path: string,
): string | null {
	return compiledIn(before, path).length > 0
		? null
		: `--drop without --clean needs an earlier build in --work that compiled ${path}; run a full build there first, or pass --clean for a fresh build`;
}

function requireDropStart(
	work: string,
	config: string,
	drop: string | undefined,
): void {
	if (!drop || process.argv.includes("--clean")) return;
	const before = compiledSwift(work, config, loadPlan(REPO_ROOT));
	const problem = dropStartProblem(before, drop);
	if (problem) throw new Error(problem);
}

/** Record a dropped-source build; only a build with no finding counts. */
function recordDrop(
	work: string,
	loaded: Loaded,
	path: string,
	r: Receipt,
): void {
	if (r.findings.length > 0) return;
	const lists = compiledSwift(work, r.configuration, {
		...loaded,
		plan: loaded.plan.map((f) => (f.path === path ? { ...f, order: 0 } : f)),
	});
	const entry: DropBuild = {
		path,
		mode: process.argv.includes("--clean") ? "fresh" : "incremental",
		configuration: r.configuration,
		marker: r.marker,
		compiled_in: compiledIn(lists, path),
		compiled: Object.fromEntries([...lists].map(([t, l]) => [t, l.length])),
	};
	const file = join(REPO_ROOT, DROP_FILE);
	const prior = existsSync(file)
		? (JSON.parse(readFileSync(file, "utf8")) as { builds: DropBuild[] }).builds
		: [];
	const builds = [...prior.filter((b) => b.mode !== entry.mode), entry].sort(
		(a, b) => a.mode.localeCompare(b.mode),
	);
	writeChecked(DROP_FILE, canonicalJson({ builds }));
	console.log(
		`RAN|tracked-build|drop ${entry.mode} ${path} compiled_in=${entry.compiled_in.length}`,
	);
}

/** The plan with one overlay Swift source moved past every admission order, so no build admits it. */
export function withDropped(loaded: Loaded, path: string): Loaded {
	const file = loaded.plan.find((f) => f.path === path);
	if (file?.cls !== "overlay" || !path.endsWith(".swift"))
		throw new Error(
			`--drop: ${path} is not an overlay Swift source of the plan`,
		);
	return {
		...loaded,
		plan: loaded.plan.map((f) =>
			f.path === path ? { ...f, order: Number.MAX_SAFE_INTEGER } : f,
		),
	};
}

/** Why `--drop-test <path>` cannot run with these arguments, or null. */
export function dropTestProblem(
	loaded: Loaded,
	path: string,
	action: string,
	args: string[],
): string | null {
	const file = loaded.plan.find((f) => f.path === path);
	if (!file?.targets.some((t) => t === "YENTests" || t === "YENUITests"))
		return `--drop-test: ${path} is not a Swift file of a test target`;
	if (action !== "build-for-testing")
		return "--drop-test needs --action build-for-testing";
	if (args.includes("--record") || args.includes("--drop"))
		return "--drop-test is a scratch removal and cannot be recorded or combined with --drop";
	return null;
}

/** The plan for this run: the committed plan, or with `--drop` or `--drop-test` one source taken out. */
function planFor(drop: string | undefined, action: string): Loaded {
	const dropTest = argValue("--drop-test");
	if (dropTest) {
		const loaded = loadPlan(REPO_ROOT);
		const problem = dropTestProblem(loaded, dropTest, action, process.argv);
		if (problem) throw new Error(problem);
		return withDropped(loaded, dropTest);
	}
	if (!drop) return loadPlan(REPO_ROOT);
	if (process.argv.includes("--record"))
		throw new Error("--drop is a scratch removal and cannot be recorded");
	return withDropped(loadPlan(REPO_ROOT), drop);
}

/** What a build left out of the committed plan, or null for a build of the whole plan. */
export function scratchOf(build: {
	drop: string | undefined;
	dropTest: string | undefined;
	trace?: string | undefined;
	through: number;
	last: number;
}): string | null {
	if (build.trace) return "--trace-tools";
	if (build.drop) return `--drop ${build.drop}`;
	if (build.dropTest) return `--drop-test ${build.dropTest}`;
	if (build.through !== build.last) return `--through ${build.through}`;
	return null;
}

/**
 * Stamp the work folder with the host inputs this configuration's products
 * were built from, when every build passed and no input changed meanwhile.
 * 57 --snapshot and 58 --signatures record a bundle only with this stamp.
 */
function stampWork(
	path: string,
	inputs: HostInputs,
	scratch: string | null,
	receipts: Receipt[],
): void {
	if (receipts.length === 0 || receipts.some((r) => r.findings.length > 0))
		return;
	if (hostInputs(REPO_ROOT).sha256 !== inputs.sha256) {
		console.log(
			"FAIL|tracked-build|a host input changed during the build; the work folder gets no stamp",
		);
		process.exitCode = 1;
		return;
	}
	const stamp: WorkStamp = { ...inputs, scratch };
	writeFileSync(path, canonicalJson(stamp));
	console.log(
		`RAN|tracked-build|stamped host inputs files=${inputs.files} scratch=${scratch ?? "none"}`,
	);
}

function main(): void {
	const work = prepareWork();
	const config = argValue("--config") ?? "Debug";
	const action = argValue("--action") ?? "build-for-testing";
	const drop = argValue("--drop");
	const trace = traceFolder();
	const loaded = planFor(drop, action);
	preflight(work, loaded);
	requireDropStart(work, config, drop);
	const stamp = join(work, stampFile(config));
	rmSync(stamp, { force: true });
	const inputs = hostInputs(REPO_ROOT);
	const committed = readFileSync(join(REPO_ROOT, PBXPROJ), "utf8");
	const restore = () => writeFileSync(join(REPO_ROOT, PBXPROJ), committed);
	const settled = restoreOnSignal(restore);
	const receipts: Receipt[] = [];
	try {
		for (const through of throughList(loaded)) {
			const r = buildOne(work, loaded, through, config, action);
			receipts.push(r);
			printReceipt(r, config, action);
			if (r.findings.length > 0) break;
		}
	} finally {
		restore();
		settled();
		const apps = unregisterUnder(work);
		console.log(`RAN|tracked-build|unregistered bundles=${apps.length}`);
	}
	const scratch = scratchOf({
		drop,
		dropTest: argValue("--drop-test"),
		trace,
		through: receipts.at(-1)?.through ?? -1,
		last: lastOrder(loaded.admission),
	});
	stampWork(stamp, inputs, scratch, receipts);
	if (drop) for (const r of receipts) recordDrop(work, loaded, drop, r);
	if (process.argv.includes("--record")) record(receipts);
	if (process.argv.includes("--record"))
		for (const r of receipts) recordFull(work, loaded, r);
	if (receipts.some((r) => r.findings.length > 0)) process.exit(1);
}

if (import.meta.main) main();
