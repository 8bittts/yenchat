// Build the tracked host in one clean root from declared inputs
// (`_docs/16-rebuild.md` → Clean-root builds and maps → Candidate root).
//
// The root is `<work>/root-c` outside every checkout, with its own HOME,
// TMPDIR, Zig caches, DerivedData, Swift package and module caches. Its source
// is a fetch of one commit of this repository with no alternates and no remote.
// The engine mirror comes from the verified engine archive through the same
// extract, agent-file, engine-preparation and version steps, and the release's own engine
// and host steps (`scripts/lib/host-app.sh`) build the engine library without
// the generated app and the host (ReleaseLocal) on that engine.
//
// Usage:
//   bun scripts/rebuild/86-candidate-root.ts --engine-build
//     Prepare the mirror of this checkout and build its engine library with the
//     root's own engine step, before 53 --write declares it. The library holds
//     the release version, so a version change needs a new build and declaration.
//   bun scripts/rebuild/86-candidate-root.ts --engine-structure [--check]
//     Write (or compare) the declared library's member and symbol facts.
//   bun scripts/rebuild/86-candidate-root.ts --work <dir> --inputs <dir> [--commit <sha>]
//     Build in <work>/root-c. The inputs folder holds exactly
//     engine.tar.gz, whose digest the commit's .ghostty-baseline pins.
//     A root whose path the release scanner's HOME_FOLDER_REGEX matches is
//     refused (lib/scanner-home.ts), so no root goes under /Users.
//     This checkout must hold the engine library yen-app/engine.json declares:
//     the root's library is compared with it byte by byte outside the debug
//     sections, and a difference stops the build before the host.
//     The root must have the candidate toolchain (CANDIDATE_TOOLCHAIN), and its
//     PATH holds only the host tools the candidate pin lists (candidateHostTools).
//   bun scripts/rebuild/86-candidate-root.ts --work <dir> --inputs <dir> --commit <sha> --trace-tools
//     The same build with logging wrappers where Homebrew stood;
//     writes the candidate pin rebuild/build/candidate/host-tools-trace.json,
//     not the receipt. The commit must hold this 54, which takes the wrappers.
//   bun scripts/rebuild/86-candidate-root.ts --work <dir> --without-engine [--commit <sha>] [--trace-tools]
//     Build in <work>/root-c with no engine archive, mirror or engine library
//     (54 --without-engine). The receipt names the released library in place of
//     the engine. With --trace-tools it writes host-tools-trace.json in the
//     root and leaves the candidate pin.
//   bun scripts/rebuild/86-candidate-root.ts --work <dir> --pack <keep dir>
//     Pack the built app with its digest, commit and host inputs, and its dSYMs
//     in a second archive, which finalize-build.sh --app needs. The app archive
//     is an input of later guest runs: keep it outside temporary storage.
//   bun scripts/rebuild/86-candidate-root.ts --work <dir> --remove
// Prints RAN|candidate-root|... or FAIL|candidate-root|<reason> and exit 1.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { surfaces } from "./68-linked-engines";
import { unregisterUnder } from "./lib/app-registration";
import {
	archiveFindings,
	commitEnginePin,
	commitVendorPins,
	createRoot,
	digestTree,
	ENGINE_ARCHIVE,
	ENV_NAMES,
	type EnginePin,
	fileDigest,
	HOMEBREW_BIN,
	type HostTool,
	hostToolFindings,
	layoutOf,
	type RootLayout,
	reachableFromHomebrew,
	removalRefusals,
	removeRoot,
	rootEnv,
	rootIn,
	rootLocationFindings,
	traceCandidates,
	vendoredPinFindings,
	vendoredPinsSha256,
	watchedLocations,
	writeToolsFolder,
	writeTraceFolder,
} from "./lib/build-root";
import { guardedStep, type StepRecord } from "./lib/build-steps";
import { PACK_RECORD } from "./lib/candidate-builds";
import {
	admitEngine,
	declaredLibraryFindings,
	ENGINE_LIBRARY,
	ENGINE_STRUCTURE,
	libraryStructure,
	type StructureRecord,
} from "./lib/candidate-root";
import {
	bundleDigest,
	bundleManifest,
	CANDIDATE_DEVIATIONS,
	CANDIDATE_HOST_TOOLS,
	CANDIDATE_RECORD,
	candidateHostTools,
	canonicalCheckout,
	checkCandidateToolchain,
	HOST_BUNDLE,
	HOST_WORK,
	LIBRARY_DEVIATIONS,
	movedHostTools,
	packTar,
	pathCounts,
	sectionDifferences,
} from "./lib/candidate-root-build";
import {
	type CandidateRecord,
	differenceFindings,
} from "./lib/candidate-root-check";
import {
	isolationFailures,
	isolationRows,
	listAll,
	NEUTRALIZE,
	rootSpellings,
	toolchainFacts,
	UNREDIRECTABLE,
	zigDir,
} from "./lib/clean-root";
import { DISK_FLOOR_KB, diskFreeKb } from "./lib/disk-guard";
import { codeDifferences } from "./lib/engine-code";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, checkWorkDir, mustRun, REPO_ROOT } from "./lib/host";
import {
	hostInputs,
	packagedFindings,
	scratchOption,
	stampFile,
	VERSION_FILE,
	type WorkStamp,
} from "./lib/host-inputs";
import { traceLog, traceRecord, traceSelfTest } from "./lib/host-tools-trace";
import { type LibraryRecord, libraryRecord } from "./lib/released-library";
import { scannerHomeFindings, scannerHomePattern } from "./lib/scanner-home";
import { ENGINE_FILE, type EngineDecl, engineOnDisk } from "./lib/tracked-host";
import { RELEASE_DIR, vtPin } from "./lib/vt-pin";
import { staticApp } from "./lib/vt-static";

const NAME = "c";
const VENDOR_DIR = "yen-terminal/customizations/vendor";
const TREE = "yen-terminal/ghostty";
/** Free space a step needs above the floor before it starts, in KiB. */
const STEP_MARGIN_KB = 3 * 1024 * 1024;

/** What a commit pins of the inputs of its root: the engine source and each vendored binary. */
interface CommitPins {
	engine: EnginePin;
	pins: [string, string][];
}

interface Ctx extends CommitPins {
	layout: RootLayout;
	env: NodeJS.ProcessEnv;
	/** The folder of the engine archive, or null in a build without the engine. */
	inputs: string | null;
	commit: string;
	steps: StepRecord[];
	/** The host tools the build runs, at the paths it runs them from; empty in a trace build. */
	tools: HostTool[];
	disk: { step: string; free_kb: number }[];
	/** A trace build: logging wrappers stand where Homebrew stood, and the build pins the host tools it ran. */
	trace: boolean;
}

// ---------------------------------------------------------------- structure

function structureMode(): void {
	const check = process.argv.includes("--check");
	const decl = JSON.parse(
		readFileSync(join(REPO_ROOT, ENGINE_FILE), "utf8"),
	) as EngineDecl;
	const want = decl.files.find((f) => f.path === ENGINE_LIBRARY);
	if (!want) throw new Error(`${ENGINE_FILE} lists no ${ENGINE_LIBRARY}`);
	const lib = join(REPO_ROOT, decl.artifact, ENGINE_LIBRARY);
	if (check) {
		const rec = JSON.parse(
			readFileSync(join(REPO_ROOT, ENGINE_STRUCTURE), "utf8"),
		) as StructureRecord;
		if (rec.library.sha256 !== want.sha256 || rec.library.size !== want.size)
			throw new Error(
				`${ENGINE_STRUCTURE} is not of the library ${ENGINE_FILE} declares`,
			);
		const local = existsSync(lib) && fileDigest(lib) === want.sha256;
		if (local) {
			const fresh = canonicalJson(structureRecord(lib));
			if (writeOrCheck(REPO_ROOT, [[ENGINE_STRUCTURE, fresh]], true) > 0)
				throw new Error("stale=1");
		}
		console.log(
			`RAN|candidate-engine-structure|stale=0 reread=${local ? 1 : 0}`,
		);
		return;
	}
	if (fileDigest(lib) !== want.sha256)
		throw new Error(
			`the generated tree's library is not the one ${ENGINE_FILE} declares`,
		);
	const rec = structureRecord(lib);
	writeOrCheck(REPO_ROOT, [[ENGINE_STRUCTURE, canonicalJson(rec)]], false);
	console.log(
		`RAN|candidate-engine-structure|members=${rec.library.members} symbols=${rec.library.symbols}`,
	);
}

function structureRecord(lib: string): StructureRecord {
	return {
		declaration: ENGINE_FILE,
		evidence: "executed",
		library: libraryStructure(lib),
	};
}

/** Prepare the mirror under `root` and build its engine library, which `53 --write` then declares. */
export function buildDeclaredEngine(
	root: string,
	inherited: NodeJS.ProcessEnv = process.env,
): { version: string; sha256: string } {
	const { ZIG_LOCAL_CACHE_DIR: _elsewhere, ...env } = inherited;
	const run = (args: string[]): string => {
		const r = spawnSync("/bin/bash", args, {
			cwd: root,
			encoding: "utf8",
			env: {
				...env,
				ZIG_GLOBAL_CACHE_DIR: join(root, TREE, ".yen-zig-global-cache"),
			},
			maxBuffer: 256 * 1024 * 1024,
			stdio: ["ignore", "pipe", "inherit"],
		});
		process.stdout.write(r.stdout ?? "");
		if (r.status !== 0) throw new Error(`the engine build exited ${r.status}`);
		return r.stdout;
	};
	run([join(root, "yen-terminal/prepare-engine.sh")]);
	const out = run(["-c", engineScript(root)]);
	const version = /^VERSION_SEMVER=(\S+)$/m.exec(out)?.[1];
	const built = fileDigest(
		join(root, TREE, "macos/YENKit.xcframework", ENGINE_LIBRARY),
	);
	if (!version || !built || !/^ENGINE_READY$/m.test(out))
		throw new Error("the engine build did not reach its end");
	return { version, sha256: built };
}

// ---------------------------------------------------------------- steps

function freeCheck(ctx: Ctx, label: string): void {
	const free = diskFreeKb(ctx.layout.root);
	ctx.disk.push({ step: label, free_kb: free });
	if (free < DISK_FLOOR_KB + STEP_MARGIN_KB)
		throw new Error(
			`disk: ${free} KiB free before ${label}, below the floor plus ${STEP_MARGIN_KB} KiB`,
		);
}

function step(
	ctx: Ctx,
	label: string,
	cmd: string,
	args: string[],
	opts: { cwd: string; marker: RegExp | null; env?: NodeJS.ProcessEnv },
): string {
	freeCheck(ctx, label);
	const marker = guardedStep(label, cmd, args, {
		cwd: opts.cwd,
		env: opts.env ?? ctx.env,
		logs: ctx.layout.logs,
		marker: opts.marker,
	});
	ctx.steps.push({ step: label, marker });
	return marker;
}

/**
 * The root's tools folder, which stands where Homebrew stood on PATH: in a
 * trace build a logging wrapper for every Homebrew tool and listed system
 * tool; otherwise a wrapper for each tool the candidate pin
 * holds, after its digest matches, and a probe that no other Homebrew tool
 * resolves.
 */
function hostTools(ctx: Ctx): void {
	if (ctx.trace) {
		traceSelfTest(ctx.layout);
		const n = writeTraceFolder(
			ctx.layout.tools,
			traceLog(ctx.layout),
			traceCandidates(),
		);
		ctx.steps.push({
			step: "host-tools",
			marker: `trace: ${n} logging wrappers for the Homebrew and listed system tools`,
		});
		return;
	}
	const pinned = candidateHostTools();
	for (const moved of movedHostTools(REPO_ROOT, pinned))
		console.log(`RAN|candidate-root|host tool ${moved}`);
	writeToolsFolder(ctx.layout.tools, pinned);
	ctx.tools = pinned;
	const declared = new Set(pinned.map((t) => t.name));
	const undeclared = traceCandidates(HOMEBREW_BIN, [])
		.map((c) => c.name)
		.filter((n) => !declared.has(n));
	const reachable = reachableFromHomebrew(undeclared, String(ctx.env.PATH));
	if (reachable.length > 0)
		throw new Error(
			`host-tools: ${reachable.length} undeclared Homebrew tools resolve on the root PATH`,
		);
	ctx.steps.push({
		step: "host-tools",
		marker: `${declared.size} declared host tools on PATH; ${undeclared.length} other Homebrew tools do not resolve`,
	});
}

/** A fetch of one commit: no alternates, no remote, no FETCH_HEAD; the tree must stay clean. */
function fetchSource(ctx: Ctx): void {
	const { src } = ctx.layout;
	mustRun("git", ["init", "-q", src]);
	mustRun("git", [
		"-C",
		src,
		"fetch",
		"-q",
		"--depth",
		"1",
		`file://${REPO_ROOT}`,
		ctx.commit,
	]);
	mustRun("git", ["-C", src, "checkout", "-q", "--detach", "FETCH_HEAD"]);
	mustRun("/bin/rm", [join(src, ".git/FETCH_HEAD")]);
	const head = mustRun("git", ["-C", src, "rev-parse", "HEAD"]).trim();
	if (head !== ctx.commit) throw new Error(`the root checked out ${head}`);
	const remotes = mustRun("git", ["-C", src, "remote"]).trim();
	if (remotes !== "" || existsSync(join(src, ".git/objects/info/alternates")))
		throw new Error("the root's repository has a remote or alternates");
	ctx.steps.push({
		step: "source",
		marker: `HEAD=${head}`,
	});
}

/** The pins of `commit`, read from its own baseline files and never from the working tree. */
export function commitPins(repo: string, commit: string): CommitPins {
	return {
		engine: commitEnginePin(repo, commit),
		pins: commitVendorPins(repo, commit),
	};
}

/** Why the engine archive in `inputs` and the tools in `vendor` are not exactly what a commit pins. */
export function inputFindings(
	want: CommitPins,
	inputs: string | null,
	vendor: string,
): { provided: number; findings: string[] } {
	const archives = inputs === null ? [] : digestTree(inputs);
	const vendored = digestTree(vendor);
	return {
		provided: archives.length + vendored.length,
		findings: [
			...(inputs === null ? [] : archiveFindings(want.engine, archives)),
			...vendoredPinFindings(want.pins, vendored),
		],
	};
}

/** Copy the vendored tools into the root and check both inputs against the commit it builds. */
function placeInputs(ctx: Ctx): void {
	const { src } = ctx.layout;
	mustRun("/bin/cp", [
		"-cRp",
		join(REPO_ROOT, VENDOR_DIR),
		join(src, VENDOR_DIR),
	]);
	const { provided, findings } = inputFindings(
		ctx,
		ctx.inputs,
		join(src, VENDOR_DIR),
	);
	if (findings.length > 0) throw new Error(findings.join("; "));
	ctx.steps.push({
		step: "inputs",
		marker: `inputs=${provided} findings=0`,
	});
}

function generateMirror(ctx: Ctx, inputs: string): void {
	const script = join(ctx.layout.root, "mirror-steps.sh");
	writeFileSync(script, NEUTRALIZE);
	step(
		ctx,
		"mirror",
		"/bin/bash",
		[script, ctx.layout.src, join(inputs, ENGINE_ARCHIVE), ctx.engine.commit],
		{ cwd: ctx.layout.src, marker: /^MIRROR_READY$/m },
	);
	const dirty = mustRun("git", [
		"-C",
		ctx.layout.src,
		"status",
		"--porcelain",
		"--untracked-files=no",
	]).trim();
	if (dirty !== "")
		throw new Error("the mirror steps changed a tracked file of the root");
}

/** The engine build script: the release's own engine step (`scripts/lib/host-app.sh`); `set -eo pipefail` as build-release.sh, whose sourced helpers read unset variables. */
export function engineScript(src: string): string {
	return `set -eo pipefail
REPO_ROOT="${src}"
source "${src}/scripts/lib/version-utils.sh"
source "${src}/scripts/lib/host-app.sh"
VERSION=$(get_version "${src}/public/stable/version.json")
VERSION_SEMVER=$(get_version_semver "$VERSION")
echo "VERSION_SEMVER=$VERSION_SEMVER"
source "${src}/scripts/lib/zig-sdk-workaround.sh"
cd "${src}/${TREE}"
setup_zig_sdk_workaround
echo "SDK_WORKAROUND=\${ZIG_SDK_WORKAROUND_ACTIVE:-off}"
yen_build_engine "$VERSION_SEMVER"
teardown_zig_sdk_workaround
echo ENGINE_READY
`;
}

/** The host step's options in a root, with the tools folder of a trace build. */
export function hostOptions(
	withoutEngine: boolean,
	tracedTools: string | null,
): string[] {
	return [
		...(withoutEngine ? ["--without-engine"] : []),
		"--clean",
		"--disk-margin-gib",
		"3",
		...(tracedTools === null ? [] : ["--trace-tools", tracedTools]),
	];
}

/** The line with which `54` stamps a build with these options. */
export function stampLine(options: string[]): RegExp {
	return new RegExp(
		`^RAN\\|tracked-build\\|stamped host inputs files=\\d+ scratch=${scratchOption(options) ?? "none"}$`,
		"m",
	);
}

/** The host build script: the release's own host step (`yen_build_host`) on the root's tree and work folder. */
export function hostScript(src: string, work: string, extra: string[]): string {
	const args = [work, ...extra].map((a) => `'${a}'`).join(" ");
	return `set -eo pipefail
REPO_ROOT="${src}"
source "${src}/scripts/lib/host-app.sh"
yen_build_host ${args}
`;
}

function buildEngine(ctx: Ctx): void {
	const tree = join(ctx.layout.src, TREE);
	const zigEnv = {
		...ctx.env,
		ZIG_GLOBAL_CACHE_DIR: join(tree, ".yen-zig-global-cache"),
	};
	for (let attempt = 1; ; attempt++) {
		try {
			step(ctx, "engine-fetch", "zig", ["build", "--fetch=all"], {
				cwd: tree,
				marker: null,
				env: zigEnv,
			});
			break;
		} catch (error) {
			if (attempt >= 3) throw error;
			Bun.sleepSync(10000);
		}
	}
	const script = join(ctx.layout.root, "engine-steps.sh");
	writeFileSync(script, engineScript(ctx.layout.src));
	step(ctx, "engine-build", "/bin/bash", [script], {
		cwd: tree,
		marker: /^ENGINE_READY$/m,
		env: zigEnv,
	});
}

/** The rebuilt engine against the declaration, with the facts that explain a difference. */
function engineFacts(ctx: Ctx): Record<string, unknown> {
	const src = ctx.layout.src;
	const admission = admitEngine(src);
	const disk = engineOnDisk(src);
	const declared = JSON.parse(
		readFileSync(join(src, ENGINE_FILE), "utf8"),
	) as EngineDecl;
	const differ = disk.files
		.filter((f) => {
			const d = declared.files.find((x) => x.path === f.path);
			return !d || d.sha256 !== f.sha256 || d.size !== f.size;
		})
		.map((f) => f.path);
	const facts: Record<string, unknown> = {
		admission,
		files: disk.files,
		files_differing: differ,
	};
	const refused = [...admission.findings];
	if (differ.includes(ENGINE_LIBRARY)) {
		facts.library_difference = libraryDifference(ctx, declared);
		refused.push(...differenceFindings(facts.library_difference));
	}
	if (refused.length > 0)
		throw new Error(`engine refused: ${refused.join("; ")}`);
	return facts;
}

/** Path strings, section sizes and code bytes of the rebuilt library against the worktree's declared one. */
function libraryDifference(
	ctx: Ctx,
	declared: EngineDecl,
): Record<string, unknown> {
	const rebuilt = join(ctx.layout.src, declared.artifact, ENGINE_LIBRARY);
	const reference = join(REPO_ROOT, declared.artifact, ENGINE_LIBRARY);
	const canonical = canonicalCheckout();
	const zig = zigDir();
	return {
		path_strings: {
			declared: pathCounts(reference, {
				build_tree: join(canonical, TREE),
				zig,
			}),
			rebuilt: pathCounts(rebuilt, {
				build_tree: join(ctx.layout.src, TREE),
				zig,
			}),
		},
		code: codeDifferences(reference, rebuilt),
		sections: sectionDifferences(reference, rebuilt),
	};
}

function buildHost(ctx: Ctx): void {
	const script = join(ctx.layout.root, "host-steps.sh");
	const options = hostOptions(
		ctx.inputs === null,
		ctx.trace ? ctx.layout.tools : null,
	);
	writeFileSync(
		script,
		hostScript(ctx.layout.src, join(ctx.layout.root, HOST_WORK), options),
	);
	step(ctx, "host-build", "/bin/bash", [script], {
		cwd: ctx.layout.src,
		marker: stampLine(options),
	});
}

/** The digest of the root's host inputs, which must be this checkout's: every later tool judges the candidate against its own checkout. */
function requireSameInputs(ctx: Ctx): string {
	const root = hostInputs(ctx.layout.src).sha256;
	if (root !== hostInputs(REPO_ROOT).sha256)
		throw new Error(
			"the root's host inputs differ from this checkout's: run 86 in a checkout of the commit it builds",
		);
	return root;
}

/** The host inputs the build stamped, which must be the root's tree and this checkout's. */
function hostInputFacts(ctx: Ctx): WorkStamp {
	const stamp = JSON.parse(
		readFileSync(
			join(ctx.layout.root, HOST_WORK, stampFile("ReleaseLocal")),
			"utf8",
		),
	) as WorkStamp;
	if (stamp.sha256 !== requireSameInputs(ctx))
		throw new Error("the build's stamp is not the root's host inputs");
	return stamp;
}

/** The released library in the app of a build without the engine; a finding stops the build. */
function libraryFacts(ctx: Ctx): LibraryRecord {
	const facts = libraryRecord(
		staticApp(join(ctx.layout.root, HOST_BUNDLE), surfaces()),
		join(ctx.layout.root, HOST_WORK, RELEASE_DIR),
		vtPin(ctx.layout.src),
	);
	if (facts.findings.length > 0)
		throw new Error(`library refused: ${facts.findings.join("; ")}`);
	return facts;
}

function rootSteps(ctx: Ctx): Record<string, unknown> {
	hostTools(ctx);
	fetchSource(ctx);
	requireSameInputs(ctx);
	placeInputs(ctx);
	let engine: Record<string, unknown> | null = null;
	if (ctx.inputs !== null) {
		generateMirror(ctx, ctx.inputs);
		buildEngine(ctx);
		engine = engineFacts(ctx);
	}
	buildHost(ctx);
	const stamp = hostInputFacts(ctx);
	const bundle = join(ctx.layout.root, HOST_BUNDLE);
	const library = ctx.inputs === null ? { library: libraryFacts(ctx) } : {};
	const manifest = bundleManifest(bundle);
	const findings = hostToolFindings(ctx.tools, fileDigest);
	if (!ctx.trace && ctx.tools.length === 0)
		findings.push("the build recorded no host tools");
	if (findings.length > 0) throw new Error(findings.join("; "));
	return {
		bundle: {
			files: manifest.length,
			manifest_sha256: sha256(canonicalJson(manifest)),
			yen_commit: mustRun("/usr/bin/plutil", [
				"-extract",
				"YENCommit",
				"raw",
				join(bundle, "Contents/Info.plist"),
			]).trim(),
		},
		bundle_manifest: manifest,
		engine,
		...library,
		host_inputs: { files: stamp.files, sha256: stamp.sha256 },
	};
}

type Unregister = (dir: string) => string[];

/**
 * Run the build's steps, then remove the LaunchServices records under the root
 * whether they returned or threw (`lib/app-registration.ts` says why). Returns
 * the steps' value and the receipt field. A record that stays throws with its
 * path; when the steps threw too, both messages are kept.
 */
export function buildInCandidateRoot<T>(
	root: string,
	steps: () => T,
	unregister: Unregister = unregisterUnder,
): { value: T; field: string } {
	let value: T | undefined;
	let failure: Error | null = null;
	try {
		value = steps();
	} catch (error) {
		failure = error as Error;
	}
	let removed: string[];
	try {
		removed = unregister(root);
	} catch (error) {
		const left = (error as Error).message;
		throw new Error(failure ? `${failure.message}; ${left}` : left);
	}
	if (failure) throw failure;
	return {
		value: value as T,
		field: `unregistered=${removed.length} remaining=0`,
	};
}

// ---------------------------------------------------------------- modes

function prepare(): { layout: RootLayout; canonical: string } {
	const workArg = argValue("--work") ?? "";
	const work = checkWorkDir(workArg);
	const canonical = canonicalCheckout();
	const where = [
		...rootLocationFindings(rootIn(work, NAME), [
			{ label: "the worktree", path: REPO_ROOT },
			{ label: "the canonical checkout", path: canonical },
			{ label: "the home folder", path: homedir() },
		]),
		// The executables as built carry the root path; 08's as-built controls
		// fail when the release scanner reads it as a home folder.
		...scannerHomeFindings(
			[...new Set([rootIn(work, NAME), rootIn(resolve(workArg), NAME)])],
			scannerHomePattern(REPO_ROOT),
		),
	];
	if (where.length > 0) throw new Error(where.join("; "));
	const layout = layoutOf(createRoot(work, NAME));
	mkdirSync(layout.logs, { recursive: true });
	return { layout, canonical };
}

/**
 * Write the host tools of a trace build and return the file. A trace without
 * the engine stays in the root: the pins serve the engine build too, whose
 * tools such a trace never sees.
 */
export function keepTrace(
	repo: string,
	root: string,
	withoutEngine: boolean,
	record: string,
): string {
	if (withoutEngine) {
		const own = join(root, basename(CANDIDATE_HOST_TOOLS));
		writeFileSync(own, record);
		return own;
	}
	writeOrCheck(repo, [[CANDIDATE_HOST_TOOLS, record]], false);
	return CANDIDATE_HOST_TOOLS;
}

/** The receipt line's word for the terminal engine in the app. */
function terminalField(value: Record<string, unknown>): string {
	const { engine, library } = value as Pick<
		CandidateRecord,
		"engine" | "library"
	>;
	return library
		? `library=${library.version}`
		: `engine_library=${engine?.admission.library}`;
}

function buildMode(): void {
	const inputs = argValue("--inputs") ?? null;
	const withoutEngine = process.argv.includes("--without-engine");
	if ((inputs === null) !== withoutEngine)
		throw new Error("give either --inputs or --without-engine");
	const commit = mustRun("git", [
		"rev-parse",
		"--verify",
		`${argValue("--commit") ?? "HEAD"}^{commit}`,
	]).trim();
	// Read before the root exists, so a commit without its pins builds nothing.
	const wanted = commitPins(REPO_ROOT, commit);
	const packaged = packagedFindings(
		mustRun("git", ["-C", REPO_ROOT, "show", `${commit}:${VERSION_FILE}`]),
	);
	if (packaged.length > 0) throw new Error(packaged.join("; "));
	const missing = withoutEngine
		? []
		: declaredLibraryFindings(
				REPO_ROOT,
				JSON.parse(
					readFileSync(join(REPO_ROOT, ENGINE_FILE), "utf8"),
				) as EngineDecl,
			);
	if (missing.length > 0) throw new Error(missing.join("; "));
	const trace = process.argv.includes("--trace-tools");
	const { layout, canonical } = prepare();
	const env = rootEnv(layout, zigDir());
	const toolchain = toolchainFacts(env);
	checkCandidateToolchain(toolchain);
	const ctx: Ctx = {
		...wanted,
		layout,
		env,
		inputs: inputs === null ? null : realpathSync(inputs),
		commit,
		steps: [],
		tools: [],
		disk: [],
		trace,
	};
	const userCache = mustRun("/usr/bin/getconf", [
		"DARWIN_USER_CACHE_DIR",
	]).trim();
	const watched = watchedLocations(canonical, REPO_ROOT, userCache);
	const started = Date.now();
	const before = listAll(watched);
	const { value, field } = buildInCandidateRoot(layout.root, () =>
		rootSteps(ctx),
	);
	const isolation = isolationRows(watched, before, listAll(watched), {
		ms: started,
		needles: rootSpellings(layout.root),
	});
	const failures = isolationFailures(isolation);
	const rootKb = Number(
		mustRun("/usr/bin/du", ["-sk", layout.root]).trim().split(/\s+/)[0],
	);
	ctx.disk.push({ step: "end", free_kb: diskFreeKb(layout.root) });
	const record = {
		...value,
		commit,
		...(withoutEngine ? {} : { engine_pin: wanted.engine }),
		vendored_pins_sha256: vendoredPinsSha256(wanted.pins),
		deviations: withoutEngine ? LIBRARY_DEVIATIONS : CANDIDATE_DEVIATIONS,
		disk: { root_kb: rootKb, steps: ctx.disk },
		env_names: [...ENV_NAMES],
		evidence: "executed",
		host_tools: trace
			? "trace"
			: ctx.tools.map((t) => ({
					name: t.name,
					version: t.version,
				})),
		isolation,
		isolation_failures: failures,
		steps: ctx.steps,
		toolchain,
		unredirectable: UNREDIRECTABLE,
		unregistered: field,
	};
	writeFileSync(
		join(layout.root, "root.json"),
		JSON.stringify({ ...record, root: layout.root }, null, 1),
	);
	if (failures.length > 0) throw new Error(failures.join("; "));
	// A trace build pins the host tools; the receipt comes from a build that uses them.
	if (trace) {
		const out = keepTrace(
			REPO_ROOT,
			layout.root,
			withoutEngine,
			canonicalJson(traceRecord(layout)),
		);
		console.log(
			`RAN|candidate-root|trace commit=${commit.slice(0, 12)} steps=${ctx.steps.length} ${field} isolation_failures=0 out=${out}`,
		);
		return;
	}
	writeOrCheck(REPO_ROOT, [[CANDIDATE_RECORD, canonicalJson(record)]], false);
	console.log(
		`RAN|candidate-root|commit=${commit.slice(0, 12)} steps=${ctx.steps.length} ${terminalField(value)} bundle_files=${(value.bundle as { files: number }).files} host_inputs=${(value.host_inputs as { sha256: string }).sha256} root_kb=${rootKb} ${field} isolation_failures=0`,
	);
}

const APP_ARCHIVE = "YEN-candidate.tar";

interface PackReceipt {
	commit: string;
	host_inputs: { sha256: string };
	bundle: { manifest_sha256: string; files?: number };
}

/**
 * The tracked record of a pack: the receipt's commit, host inputs, bundle
 * digest and file count, and the digests of the tar and of the dSYMs' tar. 08
 * trusts the tar by it and the signing phase the dSYMs; it holds digests and
 * counts only, never a path.
 */
export function packRecord(
	record: PackReceipt,
	tarSha256: string,
	symbolsSha256: string,
) {
	return {
		commit: record.commit,
		files: record.bundle.files ?? 0,
		host_inputs: record.host_inputs.sha256,
		manifest_sha256: record.bundle.manifest_sha256,
		symbols_sha256: symbolsSha256,
		tar_sha256: tarSha256,
	};
}

/** Pack `names` of `folder` and return the archive's digest. */
function archive(tar: string, folder: string, names: string[]): string {
	packTar(tar, folder, names);
	return sha256(readFileSync(tar));
}

/**
 * The dSYMs beside the bundle and the name of their archive, from the list the
 * signing phase reads (`scripts/lib/build-paths.sh`); throws when one is
 * missing or is of another build than its executable.
 */
function bundleSymbols(bundle: string): { archive: string; names: string[] } {
	const r = spawnSync(
		"/bin/bash",
		[
			"-c",
			'set -eu; source "$1"; check_symbols "$2" "$3"; printf "%s\\n" "$CANDIDATE_SYMBOLS_ARCHIVE" "${STRIPPED_EXECUTABLES[@]#*|}"',
			"symbols",
			join(REPO_ROOT, "scripts/lib/build-paths.sh"),
			bundle,
			dirname(bundle),
		],
		{ encoding: "utf8" },
	);
	const [name, ...names] = r.stdout.split("\n").filter(Boolean);
	if (r.status !== 0 || !name || names.length === 0)
		throw new Error(`the pack needs the build's dSYMs: ${r.stderr.trim()}`);
	return { archive: name, names };
}

/**
 * Pack the receipt's bundle and, in a second archive, its dSYMs into `keep`
 * with their text file; returns the lines to print.
 */
export function packBundle(
	bundle: string,
	keep: string,
	record: PackReceipt,
): string[] {
	if (bundleDigest(bundle) !== record.bundle.manifest_sha256)
		throw new Error("the bundle in the root is not the recorded bundle");
	const symbols = bundleSymbols(bundle);
	mkdirSync(keep, { recursive: true });
	const products = dirname(bundle);
	const digest = archive(join(keep, APP_ARCHIVE), products, ["YEN.app"]);
	const symbolsDigest = archive(
		join(keep, symbols.archive),
		products,
		symbols.names,
	);
	writeFileSync(
		join(keep, "YEN-candidate.txt"),
		`sha256=${digest}\ncommit=${record.commit}\nhost_inputs=${record.host_inputs.sha256}\nbundle_manifest_sha256=${record.bundle.manifest_sha256}\nsymbols_sha256=${symbolsDigest}\n`,
	);
	return [
		`NOTE|candidate-root|keep a copy of YEN-candidate.tar, ${symbols.archive} and YEN-candidate.txt outside temporary storage: the guest runs install the signed copy made of this archive, and a rebuild does not give the same bytes`,
		`RAN|candidate-root|packed sha256=${digest}`,
		`RAN|candidate-root|packed symbols sha256=${symbolsDigest}`,
	];
}

function packMode(keep: string): void {
	const work = checkWorkDir(argValue("--work"));
	const record = JSON.parse(
		readFileSync(join(REPO_ROOT, CANDIDATE_RECORD), "utf8"),
	) as PackReceipt;
	const bundle = join(rootIn(work, NAME), HOST_BUNDLE);
	for (const line of packBundle(bundle, keep, record)) console.log(line);
	const packed = (name: string) => {
		const digest = fileDigest(join(keep, name));
		if (!digest) throw new Error(`the pack wrote no ${name}`);
		return digest;
	};
	writeFileSync(
		join(REPO_ROOT, PACK_RECORD),
		canonicalJson(
			packRecord(
				record,
				packed(APP_ARCHIVE),
				packed(bundleSymbols(bundle).archive),
			),
		),
	);
	console.log(`RAN|candidate-root|pack record ${PACK_RECORD}`);
}

/** Remove the root in `work` and the LaunchServices records under it; returns how many records went. */
export function removeCandidateRoot(
	work: string,
	unregister: Unregister = unregisterUnder,
): number {
	const root = rootIn(work, NAME);
	const refusals = removalRefusals(work, NAME, root);
	if (refusals.length > 0) throw new Error(refusals.join("; "));
	const removed = unregister(root).length;
	removeRoot(work, NAME, root);
	return removed;
}

function removeMode(): void {
	const work = checkWorkDir(argValue("--work"));
	const root = rootIn(work, NAME);
	const kb = Number(
		mustRun("/usr/bin/du", ["-sk", root]).trim().split(/\s+/)[0],
	);
	const removed = removeCandidateRoot(work);
	console.log(
		`RAN|candidate-root|removed unregistered=${removed} remaining=0 root_kb=${kb} free_after_kb=${diskFreeKb(work)}`,
	);
}

function main(): void {
	const keep = argValue("--pack");
	if (process.argv.includes("--engine-build")) {
		const built = buildDeclaredEngine(REPO_ROOT);
		console.log(
			`RAN|candidate-engine-build|version=${built.version} library=${built.sha256}`,
		);
	} else if (process.argv.includes("--engine-structure")) structureMode();
	else if (process.argv.includes("--remove")) removeMode();
	else if (keep) packMode(keep);
	else buildMode();
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|candidate-root|${(error as Error).message}`);
		process.exit(1);
	}
}
