// Build the tracked host in one clean root from declared inputs
// (`_docs/16-rebuild.md` → Clean-root builds and maps → Candidate root).
//
// The root is `<work>/root-c` outside every checkout, with its own HOME,
// TMPDIR, Zig caches, DerivedData, Swift package and module caches, laid out
// and isolated as `24-clean-root.ts` lays out a reference root. Its source is
// a fetch of one commit of this repository with no alternates and no remote.
// The engine mirror comes from the verified engine archive through the same
// extract, agent-file, engine-preparation and version steps, and the release's own engine
// and host steps (`scripts/lib/host-app.sh`) build the engine library without
// the generated app and the host (ReleaseLocal) on that engine.
//
// Usage:
//   bun scripts/rebuild/86-candidate-root.ts --engine-structure [--check]
//     Write (or compare) the declared library's member and symbol facts.
//   bun scripts/rebuild/86-candidate-root.ts --work <dir> --inputs <dir> [--commit <sha>]
//     Build in <work>/root-c. The inputs folder holds exactly engine.tar.gz.
//     A root whose path the release scanner's HOME_FOLDER_REGEX matches is
//     refused (lib/scanner-home.ts), so no root goes under /Users.
//     With --build 2 here and at --pack, the receipt is the second build's root-2.json.
//     The root must have the candidate toolchain (CANDIDATE_TOOLCHAIN), not the
//     reference toolchain that declared-inputs.json declares, and its PATH
//     holds only the host tools the candidate pin lists (candidateHostTools).
//   bun scripts/rebuild/86-candidate-root.ts --work <dir> --inputs <dir> --commit <sha> --trace-tools
//     The same build with logging wrappers where Homebrew stood (24's trace);
//     writes the candidate pin rebuild/build/candidate/host-tools-trace.json,
//     not the receipt. The commit must hold this 54, which takes the wrappers.
//   bun scripts/rebuild/86-candidate-root.ts --work <dir> --pack <keep dir>
//     Pack the built app with its digest, commit and host inputs, and its dSYMs
//     in a second archive, which finalize-build.sh --app needs. The app archive
//     is an input of later guest runs: keep it outside temporary storage.
//   bun scripts/rebuild/86-candidate-root.ts --work <dir> --shader-cause --second <dir 2>
//     Write rebuild/build/candidate/engine-shader.json from the declared engine
//     library and the libraries of the first build and of the second build
//     (--build 2) in another folder (lib/engine-shader-cause.ts).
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
import { dirname, join, resolve } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { unregisterUnder } from "./lib/app-registration";
import {
	commitVendorPins,
	createRoot,
	DECLARED_INPUTS,
	type DeclaredInputs,
	digestTree,
	ENV_NAMES,
	fileDigest,
	HOMEBREW_BIN,
	type HostTool,
	hostToolFindings,
	inputFindings,
	layoutOf,
	type RootLayout,
	reachableFromHomebrew,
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
import {
	DISK_FLOOR_KB,
	diskFreeKb,
	guardedStep,
	type StepRecord,
} from "./lib/build-steps";
import { type Unregister, unregisterAfter } from "./lib/build-unregister";
import { buildFiles, packFile } from "./lib/candidate-builds";
import {
	admitEngine,
	ENGINE_LIBRARY,
	ENGINE_STRUCTURE,
	libraryStructure,
	type StructureRecord,
} from "./lib/candidate-root";
import {
	bundleManifest,
	CANDIDATE_DEVIATIONS,
	CANDIDATE_HOST_TOOLS,
	CANDIDATE_TOOLCHAIN,
	candidateHostTools,
	canonicalCheckout,
	checkCandidateToolchain,
	HOST_BUNDLE,
	HOST_WORK,
	movedHostTools,
	pathCounts,
	sectionDifferences,
} from "./lib/candidate-root-build";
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
import { codeDifferences, memberSection } from "./lib/engine-code";
import {
	ENGINE_SHADER,
	SHADER_MEMBER,
	SHADER_SECTION,
	shaderCauseRecord,
} from "./lib/engine-shader-cause";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, mustRun, REPO_ROOT } from "./lib/host";
import { hostInputs, stampFile, type WorkStamp } from "./lib/host-inputs";
import { traceLog, traceRecord, traceSelfTest } from "./lib/host-tools-trace";
import { scannerHomeFindings, scannerHomePattern } from "./lib/scanner-home";
import {
	ENGINE_FILE,
	ENGINE_SHARE_FILE,
	type EngineDecl,
	engineFindings,
	engineOnDisk,
} from "./lib/tracked-host";

const NAME = "c";
const VENDOR_DIR = "yen-terminal/customizations/vendor";
const TREE = "yen-terminal/ghostty";
/** Free space a step needs above the floor before it starts, in KiB. */
const STEP_MARGIN_KB = 3 * 1024 * 1024;

interface Ctx {
	layout: RootLayout;
	env: NodeJS.ProcessEnv;
	manifest: DeclaredInputs;
	inputs: string;
	commit: string;
	/** The vendored binaries' pins at `commit` (`commitVendorPins`). */
	pins: [string, string][];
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
	ctx.steps.push({ step: label, marker, product: null, sha256: null });
	return marker;
}

/**
 * The root's tools folder, which stands where Homebrew stood on PATH: in a
 * trace build a logging wrapper for every Homebrew tool and listed system
 * tool (24's trace); otherwise a wrapper for each tool the candidate pin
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
			product: null,
			sha256: null,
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
		product: null,
		sha256: null,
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
		product: null,
		sha256: null,
	});
}

/**
 * The engine archive against the manifest, and the vendored tools against
 * the pins of the commit the root builds (its baseline files): a candidate
 * ships the vendored files its commit pins, which a vendor update may have
 * moved past the reference's. Nothing else is provided.
 */
function placeInputs(ctx: Ctx): void {
	const { src } = ctx.layout;
	mustRun("/bin/cp", [
		"-cRp",
		join(REPO_ROOT, VENDOR_DIR),
		join(src, VENDOR_DIR),
	]);
	const archives = digestTree(ctx.inputs);
	const declared: DeclaredInputs = {
		...ctx.manifest,
		files: ctx.manifest.files.filter((f) => f.role === "engine-archive"),
	};
	const vendored = digestTree(join(src, VENDOR_DIR));
	const findings = [
		...inputFindings(declared, archives),
		...vendoredPinFindings(ctx.pins, vendored),
	];
	if (findings.length > 0) throw new Error(findings.join("; "));
	const provided = archives.length + vendored.length;
	ctx.steps.push({
		step: "inputs",
		marker: `inputs=${provided} findings=0`,
		product: null,
		sha256: null,
	});
}

function generateMirror(ctx: Ctx): void {
	const script = join(ctx.layout.root, "mirror-steps.sh");
	writeFileSync(script, NEUTRALIZE);
	step(
		ctx,
		"mirror",
		"/bin/bash",
		[
			script,
			ctx.layout.src,
			join(ctx.inputs, "engine.tar.gz"),
			ctx.manifest.engine.commit,
		],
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
	const share = engineFindings(
		src,
		JSON.parse(
			readFileSync(join(src, ENGINE_SHARE_FILE), "utf8"),
		) as EngineDecl,
	);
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
		share_findings: share,
	};
	if (differ.includes(ENGINE_LIBRARY))
		Object.assign(facts, libraryDifference(ctx, declared));
	if (admission.findings.length > 0 || share.length > 0)
		throw new Error(
			`engine refused: ${[...admission.findings, ...share].join("; ")}`,
		);
	return facts;
}

/** Path strings, section sizes and code bytes of the rebuilt library against the worktree's declared one. */
function libraryDifference(
	ctx: Ctx,
	declared: EngineDecl,
): Record<string, unknown> {
	const rebuilt = join(ctx.layout.src, declared.artifact, ENGINE_LIBRARY);
	const reference = join(REPO_ROOT, declared.artifact, ENGINE_LIBRARY);
	const want = declared.files.find((f) => f.path === ENGINE_LIBRARY);
	if (!existsSync(reference) || fileDigest(reference) !== want?.sha256)
		return { library_difference: "not compared: no declared library here" };
	const canonical = canonicalCheckout();
	const zig = zigDir();
	return {
		library_difference: {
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
		},
	};
}

function buildHost(ctx: Ctx): void {
	const script = join(ctx.layout.root, "host-steps.sh");
	writeFileSync(
		script,
		hostScript(ctx.layout.src, join(ctx.layout.root, HOST_WORK), [
			"--clean",
			"--disk-margin-gib",
			"3",
			...(ctx.trace ? ["--trace-tools", ctx.layout.tools] : []),
		]),
	);
	step(ctx, "host-build", "/bin/bash", [script], {
		cwd: ctx.layout.src,
		marker: ctx.trace
			? /^RAN\|tracked-build\|stamped host inputs files=\d+ scratch=--trace-tools$/m
			: /^RAN\|tracked-build\|stamped host inputs files=\d+ scratch=none$/m,
	});
}

/** The host inputs the build stamped, which must be the root's tree and this checkout's. */
function hostInputFacts(ctx: Ctx): WorkStamp {
	const stamp = JSON.parse(
		readFileSync(
			join(ctx.layout.root, HOST_WORK, stampFile("ReleaseLocal")),
			"utf8",
		),
	) as WorkStamp;
	const root = hostInputs(ctx.layout.src);
	const here = hostInputs(REPO_ROOT);
	if (stamp.sha256 !== root.sha256)
		throw new Error("the build's stamp is not the root's host inputs");
	if (root.sha256 !== here.sha256)
		throw new Error("the root's host inputs differ from this checkout's");
	return stamp;
}

function rootSteps(ctx: Ctx): Record<string, unknown> {
	hostTools(ctx);
	fetchSource(ctx);
	placeInputs(ctx);
	generateMirror(ctx);
	buildEngine(ctx);
	const engine = engineFacts(ctx);
	buildHost(ctx);
	const stamp = hostInputFacts(ctx);
	const bundle = join(ctx.layout.root, HOST_BUNDLE);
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
		host_inputs: { files: stamp.files, sha256: stamp.sha256 },
	};
}

/** Build in the root; its LaunchServices records go on every exit path (lib/build-unregister.ts). */
export function buildInCandidateRoot<T>(
	root: string,
	steps: () => T,
	unregister: Unregister = unregisterUnder,
): { value: T; field: string } {
	return unregisterAfter(root, steps, unregister);
}

// ---------------------------------------------------------------- modes

function prepare(): { layout: RootLayout; canonical: string } {
	const workArg = argValue("--work");
	if (!workArg) throw new Error("--work is required");
	const work = realpathSync(workArg);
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

function buildMode(): void {
	const inputs = argValue("--inputs");
	if (!inputs) throw new Error("--inputs is required");
	const { receipt } = buildFiles(argValue("--build"));
	const commit = mustRun("git", [
		"rev-parse",
		"--verify",
		`${argValue("--commit") ?? "HEAD"}^{commit}`,
	]).trim();
	const manifest = JSON.parse(
		readFileSync(join(REPO_ROOT, DECLARED_INPUTS), "utf8"),
	) as DeclaredInputs;
	// Read before the root exists, so a commit without its pins builds nothing.
	const pins = commitVendorPins(REPO_ROOT, commit);
	const trace = process.argv.includes("--trace-tools");
	const { layout, canonical } = prepare();
	const env = rootEnv(layout, zigDir());
	const toolchain = toolchainFacts(env);
	checkCandidateToolchain(toolchain);
	const ctx: Ctx = {
		layout,
		env,
		manifest,
		inputs: realpathSync(inputs),
		commit,
		pins,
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
		declared_inputs_sha256: sha256(canonicalJson(manifest)),
		vendored_pins_sha256: vendoredPinsSha256(pins),
		deviations: CANDIDATE_DEVIATIONS,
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
		writeOrCheck(
			REPO_ROOT,
			[[CANDIDATE_HOST_TOOLS, canonicalJson(traceRecord(ctx.layout))]],
			false,
		);
		console.log(
			`RAN|candidate-root|trace commit=${commit.slice(0, 12)} steps=${ctx.steps.length} ${field} isolation_failures=0 out=${CANDIDATE_HOST_TOOLS}`,
		);
		return;
	}
	writeOrCheck(REPO_ROOT, [[receipt, canonicalJson(record)]], false);
	console.log(
		`RAN|candidate-root|commit=${commit.slice(0, 12)} steps=${ctx.steps.length} engine_library=${(value.engine as { admission: { library: string } }).admission.library} bundle_files=${(value.bundle as { files: number }).files} host_inputs=${(value.host_inputs as { sha256: string }).sha256} root_kb=${rootKb} ${field} isolation_failures=0`,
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

/** Write a tar of `names` in `folder`, without the metadata a tar on macOS adds; returns its digest. */
function archive(tar: string, folder: string, names: string[]): string {
	const r = spawnSync(
		"/usr/bin/tar",
		["--no-mac-metadata", "--no-xattrs", "-cf", tar, "-C", folder, ...names],
		{ encoding: "utf8" },
	);
	if (r.status !== 0) throw new Error(`tar exited ${r.status}: ${r.stderr}`);
	const digest = fileDigest(tar);
	if (!digest) throw new Error(`the pack wrote no ${tar}`);
	return digest;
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
	if (
		sha256(canonicalJson(bundleManifest(bundle))) !==
		record.bundle.manifest_sha256
	)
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
	const work = realpathSync(argValue("--work") ?? "");
	const build = argValue("--build");
	const { receipt } = buildFiles(build);
	const pack = packFile(build);
	const record = JSON.parse(
		readFileSync(join(REPO_ROOT, receipt), "utf8"),
	) as PackReceipt;
	const bundle = join(rootIn(work, NAME), HOST_BUNDLE);
	for (const line of packBundle(bundle, keep, record)) console.log(line);
	const packed = (name: string) => {
		const digest = fileDigest(join(keep, name));
		if (!digest) throw new Error(`the pack wrote no ${name}`);
		return digest;
	};
	writeFileSync(
		join(REPO_ROOT, pack),
		canonicalJson(
			packRecord(
				record,
				packed(APP_ARCHIVE),
				packed(bundleSymbols(bundle).archive),
			),
		),
	);
	console.log(`RAN|candidate-root|pack record ${pack}`);
}

/**
 * Write the engine shader cause (`lib/engine-shader-cause.ts`) from the
 * declared engine library, the first build's (`--work`) and a second build's
 * in another folder (`--second`, `86 --build 2`). Each library's digest must
 * be the one its receipt or the declaration names.
 */
function shaderCauseMode(second: string): void {
	const roots = [argValue("--work") ?? "", second].map((w) =>
		rootIn(realpathSync(w), NAME),
	);
	if (roots[0] === roots[1]) throw new Error("the two builds share one folder");
	const decl = JSON.parse(
		readFileSync(join(REPO_ROOT, ENGINE_FILE), "utf8"),
	) as EngineDecl;
	const named = (files: { path: string; sha256: string }[]) =>
		files.find((f) => f.path === ENGINE_LIBRARY)?.sha256 ?? "";
	const receipt = (build: string | undefined) =>
		JSON.parse(
			readFileSync(join(REPO_ROOT, buildFiles(build).receipt), "utf8"),
		) as {
			commit: string;
			host_inputs: { sha256: string };
			toolchain: Record<string, string>;
			engine: { files: { path: string; sha256: string }[] };
		};
	const [one, two] = [receipt(undefined), receipt("2")];
	for (const key of ["xcode_build", "sdk_build", "zig"])
		if (one.toolchain[key] !== two.toolchain[key])
			throw new Error(`the second build's ${key} is not the first build's`);
	if (
		one.commit !== two.commit ||
		one.host_inputs.sha256 !== two.host_inputs.sha256
	)
		throw new Error("the second build is of another commit or host inputs");
	const libraries = {
		declared: named(decl.files),
		first: named(one.engine.files),
		second: named(two.engine.files),
	};
	const paths = {
		declared: join(REPO_ROOT, decl.artifact, ENGINE_LIBRARY),
		first: join(roots[0] as string, "src", decl.artifact, ENGINE_LIBRARY),
		second: join(roots[1] as string, "src", decl.artifact, ENGINE_LIBRARY),
	};
	for (const k of ["declared", "first", "second"] as const)
		if (fileDigest(paths[k]) !== libraries[k])
			throw new Error(`the ${k} library is not the one its record names`);
	const t = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as { toolchain: { xcode: { build: string }; sdk: { build: string } } };
	const section = (p: string) =>
		memberSection(p, SHADER_MEMBER, SHADER_SECTION);
	const record = shaderCauseRecord({
		declaredSection: section(paths.declared),
		rebuiltSection: section(paths.first),
		secondSection: section(paths.second),
		declaredToRebuilt: codeDifferences(paths.declared, paths.first),
		rebuiltToSecond: codeDifferences(paths.first, paths.second),
		libraries,
		reference: {
			xcode_build: t.toolchain.xcode.build,
			sdk_build: t.toolchain.sdk.build,
		},
		host: {
			xcode_build: CANDIDATE_TOOLCHAIN.xcode_build,
			sdk_build: CANDIDATE_TOOLCHAIN.sdk_build,
		},
	});
	record.second_build = {
		...record.second_build,
		commit: two.commit,
		host_inputs: two.host_inputs.sha256,
	};
	writeOrCheck(REPO_ROOT, [[ENGINE_SHADER, canonicalJson(record)]], false);
	console.log(
		`RAN|candidate-root|shader-cause differing_bytes=${record.differing_bytes} container=${record.container.offset}+${record.container.length} section_size=${record.section_size} second_build=equal out=${ENGINE_SHADER}`,
	);
}

function removeMode(): void {
	const work = realpathSync(argValue("--work") ?? "");
	const root = rootIn(work, NAME);
	const kb = Number(
		mustRun("/usr/bin/du", ["-sk", root]).trim().split(/\s+/)[0],
	);
	const removed = unregisterUnder(root).length;
	removeRoot(work, NAME, root);
	console.log(
		`RAN|candidate-root|removed unregistered=${removed} remaining=0 root_kb=${kb} free_after_kb=${diskFreeKb(work)}`,
	);
}

function main(): void {
	const keep = argValue("--pack");
	const second = argValue("--second");
	if (process.argv.includes("--engine-structure")) structureMode();
	else if (process.argv.includes("--shader-cause")) {
		if (!second)
			throw new Error("--second <the second build's work folder> is required");
		shaderCauseMode(second);
	} else if (process.argv.includes("--remove")) removeMode();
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
