// Build the tracked host (`_docs/16-rebuild.md` → Tracked host) in scratch
// against the declared engine artifact, and compare each target's compiled
// Swift file list with git's tracked files.
//
// Usage: bun scripts/rebuild/54-tracked-build.ts --work <scratch folder>
//          [--config Debug|ReleaseLocal]
//          [--action build|build-for-testing] [--clean]
//          [--admit-rebuilt-engine] [--disk-margin-gib <n>]
//          [--trace-tools <folder>] [--vt-release <signed release folder>
//          [--direct-panes]]
//          [--without-engine]
//
// --vt-release links the direct pane beside the engine. --direct-panes makes
// direct panes and YEN's own configuration reader the default there, and the
// preference YENDirectPanes=NO then selects the engine. No other build has them.
//
// The build's PATH holds a wrapper for each host tool the candidate's trace
// pinned (lib/candidate-root-build.ts, candidateHostTools), and fails when one
// lost its digest or path. --trace-tools puts the given folder of trace
// wrappers there instead, for 86-candidate-root.ts --trace-tools: the stamp
// of such a build, and of one with --vt-release or --without-engine, names it a
// scratch build.
//
// --admit-rebuilt-engine is for a clean root that builds its own engine
// (86-candidate-root.ts): the engine library may differ from yen-app/engine.json
// when it holds the declared library's archive members and symbols
// (lib/candidate-root.ts); every other artifact file must still be equal.
//
// --without-engine reads no file of the engine tree. It links YenVT, the pinned
// libghostty-vt release and the shader translator into the app as static
// libraries (lib/vt-static.ts), and fails when the app holds another engine.
//
// --disk-margin-gib lowers the space a build needs above the shared floor
// before it starts (6 GiB by default, at least 2); the watchdog still stops
// the build at the floor. A clean root that already holds its engine passes it.
//
// Every build product, DerivedData folder, module cache, package checkout
// and temporary file lies under --work, with its own HOME, CFFIXED_USER_HOME
// and TMPDIR. The engine artifact is verified before the build and only read,
// and so is the committed project. Each app product is removed from the
// LaunchServices database.

import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { canonicalJson } from "../lib/rebuild-data";
import { catalogTargets, loadPlan } from "./53-tracked-host";
import { surfaces } from "./68-linked-engines";
import { unregisterUnder } from "./lib/app-registration";
import { provideShare } from "./lib/app-share";
import { HOMEBREW_BIN, writeToolsFolder } from "./lib/build-root";
import { type Admission, admitEngine } from "./lib/candidate-root";
import { candidateHostTools, movedHostTools } from "./lib/candidate-root-build";
import { DISK_FLOOR_KB, DISK_WATCHDOG, diskFreeKb } from "./lib/disk-guard";
import { requireGeneratedPath } from "./lib/generated-tree";
import { buildHistoryDecoder } from "./lib/history-decoder";
import { argValue, REPO_ROOT, run } from "./lib/host";
import {
	type HostInputs,
	hostInputs,
	scratchOption,
	stampFile,
	TEST_ACTION,
	type WorkStamp,
} from "./lib/host-inputs";
import {
	ENGINE_FILE,
	type EngineDecl,
	engineFindings,
	expectedSwift,
	groupOf,
	HOST_DIR,
	PBXPROJ,
	REF_TREE,
	trackedSources,
} from "./lib/tracked-host";
import { derivedName } from "./lib/tracked-products";
import { type ProjectModel, renderProject } from "./lib/tracked-project";
import {
	type DebugLink,
	isolateVTWork,
	verifyDebugHost,
	vtRequest,
	vtSettings,
} from "./lib/vt-debug";
import { STATIC_DIR } from "./lib/vt-pin";
import {
	buildStatic,
	comparisonLink,
	comparisonReady,
	type StaticLink,
	staticApp,
	staticFacts,
	staticSettings,
} from "./lib/vt-static";

const PROJECT = dirname(PBXPROJ);
export const SWIFT_TARGETS = ["YEN", "YENTests"];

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

interface Receipt {
	files: number;
	marker: string | null;
	targets: Record<string, TargetResult>;
	warnings: number;
	errors: number;
	findings: string[];
}

/** Targets an action builds: plain `build` of the scheme builds the app only. */
export function builtTargets(action: string): string[] {
	return action === "build" ? ["YEN"] : SWIFT_TARGETS;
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
 * (`lib/build-root.ts`).
 */
export function toolsFolder(
	work: string,
	root = REPO_ROOT,
	homebrew = HOMEBREW_BIN,
): string {
	const dir = join(work, "tools");
	const tools = candidateHostTools(root, homebrew);
	for (const moved of movedHostTools(root, tools))
		console.log(`RAN|tracked-build|host tool ${moved}`);
	writeToolsFolder(dir, tools);
	return dir;
}

function checkTraceFolder(): void {
	const trace = argValue("--trace-tools");
	if (trace && !existsSync(trace))
		throw new Error(`--trace-tools: ${trace} does not exist`);
}

export function xcodebuildArgs(
	work: string,
	config: string,
	action: string,
	link?: DebugLink,
	library?: StaticLink,
): string[] {
	if (
		library?.withEngine &&
		(config !== "ReleaseLocal" || action !== "build" || link)
	)
		throw new Error("The comparison requires a ReleaseLocal app build");
	return [
		"-project",
		library && !library.withEngine
			? join(work, "YEN.xcodeproj")
			: join(REPO_ROOT, PROJECT),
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
		// a plain build too, so an app build would ship coverage counters.
		...(action === "build" ? ["CLANG_COVERAGE_MAPPING=NO"] : []),
		"COMPILER_INDEX_STORE_ENABLE=NO",
		`YEN_HISTORY_DECODER=${join(work, "yen-zstd")}`,
		...vtSettings(config, action, link),
		...(library ? staticSettings(library) : []),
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

/** Each target's compiled Swift files: repository paths under the synchronized roots, and the files Xcode derives. */
export function compiledSwift(
	work: string,
	config: string,
	root = REPO_ROOT,
): Map<string, string[]> {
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
				if (groupOf(rel)) return rel;
				return (
					derivedName(abs) ??
					`outside the synchronized roots: ${rel.startsWith("..") ? "outside-repository" : rel}`
				);
			});
		out.set(target, paths.sort());
	}
	return out;
}

/** Compare compiled with expected Swift lists; a target with tracked files and nothing compiled fails. */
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
				`${target}: compiled zero sources with ${want.length} tracked`,
			);
		else
			findings.push(
				...extra.map((p) => `${target}: compiled and not tracked: ${p}`),
				...missing.map((p) => `${target}: tracked and not compiled: ${p}`),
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
 * symbols.
 */
export function engineGate(
	admit: boolean,
	declared: (file: string) => string[],
	admission: () => Admission,
): { findings: string[]; library: Admission["library"] | null } {
	const admitted = admit ? admission() : null;
	return {
		findings: admitted ? admitted.findings : declared(ENGINE_FILE),
		library: admitted ? admitted.library : null,
	};
}

/** Why the committed project cannot be built, or null: xcodebuild must get the model's render. */
export function projectProblem(
	committed: string,
	model: ProjectModel,
): string | null {
	return committed === renderProject(model)
		? null
		: `${PBXPROJ} is stale; run 53-tracked-host.ts --write before the build`;
}

/** Whether to build the app without the engine tree; an option of the engine beside it is refused. */
export function withoutEngine(args: string[]): boolean {
	if (!args.includes("--without-engine")) return false;
	for (const option of ["--admit-rebuilt-engine", "--vt-release"])
		if (args.includes(option))
			throw new Error(`--without-engine takes no ${option}`);
	if (args[args.indexOf("--action") + 1] !== "build")
		throw new Error("--without-engine needs --action build");
	return true;
}

function checkEngine(): void {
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
}

function preflight(model: ProjectModel, engine: boolean): void {
	if (engine) checkEngine();
	const stale = projectProblem(
		readFileSync(join(REPO_ROOT, PBXPROJ), "utf8"),
		model,
	);
	if (stale) throw new Error(stale);
}

function buildOne(
	work: string,
	model: ProjectModel,
	config: string,
	action: string,
	link?: DebugLink,
	library?: StaticLink,
): Receipt {
	const free = diskFreeKb(work);
	if (free < DISK_FLOOR_KB + buildMarginKb(argValue("--disk-margin-gib")))
		throw new Error(
			`disk: ${Math.round(free / 1048576)} GiB free, below the floor plus the build margin`,
		);
	const log = join(work, "logs", `${config}-${action}.log`);
	mkdirSync(dirname(log), { recursive: true });
	buildHistoryDecoder(work);
	const r = run(
		"/bin/bash",
		[
			"-c",
			DISK_WATCHDOG,
			"watchdog",
			String(DISK_FLOOR_KB),
			"/usr/bin/xcodebuild",
			...xcodebuildArgs(work, config, action, link, library),
		],
		{
			cwd: work,
			env: buildEnv(work, argValue("--trace-tools") ?? toolsFolder(work)),
		},
	);
	const text = `${r.stdout}\n${r.stderr}`;
	writeFileSync(log, text);
	const tracked = trackedSources(REPO_ROOT);
	const { results, findings } = targetFindings(
		expectedSwift(tracked, catalogTargets(model)),
		compiledSwift(work, config),
		builtTargets(action),
	);
	const d = diagnostics(text, work);
	const m = marker(text);
	if (r.status !== 0) findings.unshift(`xcodebuild exited ${r.status}`);
	if (!m?.includes("SUCCEEDED")) findings.unshift("no success marker");
	return {
		files: tracked.length,
		marker: m,
		targets: results,
		warnings: d.warnings,
		errors: d.errors,
		findings,
	};
}

/** The file that marks a work folder as this script's own. */
export const WORK_MARKER = ".tracked-build-work";

/**
 * Remove the work folder's DerivedData. A folder without the marker is another
 * tool's or person's, so its DerivedData stays and the run ends.
 */
function cleanDerivedData(work: string): void {
	const dd = join(work, "dd");
	if (!lstatSync(dd, { throwIfNoEntry: false })) return;
	if (!existsSync(join(work, WORK_MARKER)))
		throw new Error(`refusing to clean ${work}: not a marked work folder`);
	if (lstatSync(dd).isSymbolicLink())
		throw new Error("refusing to clean a symbolic link");
	rmSync(dd, { recursive: true });
}

/** Whether a path, once made, lies in the repository, whatever links lead to it. */
function inRepository(path: string): boolean {
	let there = resolve(path);
	while (!existsSync(there)) there = dirname(there);
	const real = join(realpathSync(there), relative(there, resolve(path)));
	return real === REPO_ROOT || real.startsWith(`${REPO_ROOT}/`);
}

/** Create and mark the work folder; refuse a symbolic link and any folder of the repository. */
export function prepareWork(work: string | undefined, clean: boolean): string {
	if (!work) throw new Error("--work <scratch folder> is required");
	if (inRepository(work))
		throw new Error("--work must lie outside the repository");
	mkdirSync(work, { recursive: true });
	if (lstatSync(work).isSymbolicLink())
		throw new Error("--work must not be a symbolic link");
	// Before the marker is written, which would make any folder look like this script's.
	if (clean) cleanDerivedData(work);
	if (!existsSync(join(work, WORK_MARKER)))
		writeFileSync(join(work, WORK_MARKER), "54-tracked-build\n");
	return work;
}

function printReceipt(r: Receipt, config: string, action: string): void {
	for (const f of r.findings) console.log(`FAIL|tracked-build|${config}|${f}`);
	const targets = Object.entries(r.targets)
		.map(([t, x]) => `${t}=${x.compiled}/${x.expected}`)
		.join(" ");
	console.log(
		`${r.findings.length === 0 ? "RAN" : "FAIL"}|tracked-build|${config} ${action} files=${r.files} marker=${r.marker ?? "none"} errors=${r.errors} warnings=${r.warnings} ${targets}`,
	);
}

/**
 * Stamp the work folder with the host inputs this configuration's products
 * were built from, when no input changed during the build.
 */
function stampWork(
	path: string,
	inputs: HostInputs,
	action: string,
	scratch: string | null,
): void {
	if (hostInputs(REPO_ROOT).sha256 !== inputs.sha256) {
		console.log(
			"FAIL|tracked-build|a host input changed during the build; the work folder gets no stamp",
		);
		process.exitCode = 1;
		return;
	}
	const stamp: WorkStamp = { ...inputs, action, scratch };
	writeFileSync(path, canonicalJson(stamp));
	console.log(
		`RAN|tracked-build|stamped host inputs files=${inputs.files} scratch=${scratch ?? "none"}`,
	);
}

/** Write the project of a build without the engine in the work folder. */
export function writeStaticProject(work: string, model: ProjectModel): string {
	const project = join(work, "YEN.xcodeproj");
	rmSync(project, { recursive: true, force: true });
	cpSync(join(REPO_ROOT, PROJECT), project, { recursive: true });
	writeFileSync(
		join(project, "project.pbxproj"),
		renderProject(model, join(REPO_ROOT, HOST_DIR)),
	);
	// Xcode resolves a scheme's container from projectDirPath, which is not the folder of this copy.
	const scheme = join(project, "xcshareddata/xcschemes/YEN.xcscheme");
	writeFileSync(
		scheme,
		readFileSync(scheme, "utf8").replaceAll(
			"container:YEN.xcodeproj",
			`container:${project}`,
		),
	);
	return project;
}

async function staticLibrary(
	work: string,
	release?: string,
): Promise<StaticLink> {
	const dir = join(work, STATIC_DIR);
	rmSync(dir, { recursive: true, force: true });
	const library = await buildStatic(dir, release);
	console.log(`RAN|tracked-build|static library version=${library.version}`);
	return release ? comparisonLink(library, dir) : library;
}

/** Refuse a built app that holds another engine than the released library. */
function checkStaticApp(app: string): void {
	const { findings } = staticApp(app, surfaces());
	if (findings.length > 0)
		throw new Error(`static link refused: ${findings.join("; ")}`);
	console.log("RAN|tracked-build|engine=release-static findings=0");
}

/** Refuse a built app that does not name the pinned library as the one it runs. */
function checkLibraryVersion(app: string, work: string, pin: string): void {
	const r = run(join(app, "Contents/MacOS/yen"), ["+version"], {
		env: { NODE_ENV: "test", HOME: work, PATH: "/usr/bin:/bin" },
	});
	const version = /^\s*- VT library\s*: (\S+)$/m.exec(r.stdout)?.[1];
	if (r.status !== 0 || version !== pin)
		throw new Error(
			`the built app's library is not ${pin}: ${version ?? "it names none"}`,
		);
	console.log(`RAN|tracked-build|app library version=${version}`);
}

/**
 * Refuse a built app that holds a file its signatures do not seal. Xcode signs
 * the app without a look at the bundles inside it, so two steps that sign one
 * of them at the same time would leave a broken app behind a successful build.
 */
function checkSignature(app: string): void {
	const r = run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
	if (r.status !== 0)
		throw new Error(`the built app's signature is not valid: ${r.stderr}`);
	console.log("RAN|tracked-build|signature=valid");
}

/** The long parts of a build, which a test replaces. */
export const PARTS = { provideShare, staticLibrary, buildOne, unregisterUnder };

async function paneLibraries(
	parts: typeof PARTS,
	work: string,
	config: string,
	release: string | undefined,
	without: boolean,
) {
	if (without) return { library: await parts.staticLibrary(work) };
	if (!release) return {};
	if (config === "ReleaseLocal")
		return { library: await parts.staticLibrary(work, release) };
	const { prepareDebug } = await import("./133-vt-pane");
	const { link } = await prepareDebug(
		release,
		join(REPO_ROOT, ".security-audit/vt-replay"),
	);
	return {
		link: { ...link, isDefault: process.argv.includes("--direct-panes") },
	};
}

/** Build what the command line asks for and stamp its work folder; false when the build has a finding. */
export async function trackedBuild(parts = PARTS): Promise<boolean> {
	const without = withoutEngine(process.argv);
	const release = vtRequest(process.argv.slice(2));
	const requested = argValue("--work");
	if (requested && !inRepository(requested))
		isolateVTWork(requested, !!release);
	const work = prepareWork(
		argValue("--work"),
		process.argv.includes("--clean"),
	);
	const config = argValue("--config") ?? "Debug";
	const action = argValue("--action") ?? TEST_ACTION;
	checkTraceFolder();
	const { model } = loadPlan(REPO_ROOT);
	preflight(model, !without);
	await parts.provideShare();
	const stamp = join(work, stampFile(config));
	rmSync(stamp, { force: true });
	const inputs = hostInputs(REPO_ROOT);
	if (without) writeStaticProject(work, model);
	const { library, link } = await paneLibraries(
		parts,
		work,
		config,
		release,
		without,
	);
	let receipt: Receipt;
	try {
		receipt = parts.buildOne(work, model, config, action, link, library);
		printReceipt(receipt, config, action);
	} finally {
		const apps = parts.unregisterUnder(work);
		console.log(`RAN|tracked-build|unregistered bundles=${apps.length}`);
	}
	if (receipt.findings.length > 0) return false;
	const app = join(work, `dd/Build/Products/${config}/YEN.app`);
	checkSignature(app);
	if (link) verifyDebugHost(join(app, "Contents/MacOS/yen"), link);
	if (library?.withEngine) {
		if (!comparisonReady(staticFacts(join(app, "Contents/MacOS/yen"), "yen")))
			throw new Error(
				"Comparison requires both renderers and no external library",
			);
		console.log("RAN|tracked-build|comparison=static+engine");
	} else if (library) {
		checkStaticApp(app);
		checkLibraryVersion(app, work, library.version);
	}
	stampWork(stamp, inputs, action, scratchOption(process.argv));
	return true;
}

if (import.meta.main && !(await trackedBuild())) process.exit(1);
