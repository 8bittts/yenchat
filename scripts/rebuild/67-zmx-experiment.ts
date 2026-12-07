// Build zmx from the signed libghostty-vt release source tarball, without the
// generated app tree (`_docs/16-rebuild.md` → zmx and linked engines).
//
// In a scratch build root outside the checkout: the pinned zmx archive, the
// recipe's own source edits (read from `scripts/48-vendor-zmx.sh`), and the
// verified release source tarball unpacked where the recipe's edited
// `build.zig.zon` looks for the engine. The build runs with `--system` over
// the verified dependency tarball plus zmx's own pinned packages, a fresh
// global cache, a scratch HOME and TMPDIR. The first attempt runs with the
// recipe's edits alone and must fail; the second adds
// `rebuild/zmx/release-module-name.patch` and must produce an arm64 zmx. A
// third build in a second root shows whether the output digest depends on
// the root. Every input path Zig recorded must lie in the build root, the
// system folder, Zig's own folders or the SDK.
//
// The committed record holds only facts that do not change between runs;
// the binary's digest and path go to `<work>/zmx-experiment-receipt.json`,
// which `69-zmx-replay.ts` reads.
//
// Usage: PATH=<zig 0.17 folder>:$PATH bun scripts/rebuild/67-zmx-experiment.ts --work <empty scratch> [--check]

import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { factsOf, surfaces } from "./68-linked-engines";
import { DISK_FLOOR_KB, diskFreeKb } from "./lib/budget-host";
import { writeOrCheck } from "./lib/exit-data";
import {
	argValue,
	checkWorkDir,
	freshDir,
	git,
	mustRun,
	REPO_ROOT,
	run,
} from "./lib/host";
import {
	classify,
	ENGINE_MARKERS,
	MARKER_SOURCES,
	markersIn,
} from "./lib/linked-engines";
import { releasePin } from "./lib/official-release";
import {
	type AccessProof,
	accessProof,
	depsName,
	fetchRelease,
	fetchZmxPackages,
	sourceName,
	stringsOf,
	systemFolder,
} from "./lib/zmx-build";
import {
	applyRecipeEdits,
	extractZmx,
	fetchZmxSource,
	RECIPE,
	recipeEdits,
	zmxPin,
} from "./lib/zmx-source";

export const EXPERIMENT_RECORD = "rebuild/zmx/experiment.json";
export const ADAPTATION_PATCH = "rebuild/zmx/release-module-name.patch";
export const RECEIPT_NAME = "zmx-experiment-receipt.json";
const ZIG_ARGS = ["build", "-Doptimize=ReleaseSafe", "-Dtarget=aarch64-macos"];
const SDK_ROOTS = {
	"sdk-xcode": "/Applications/Xcode.app",
	"sdk-clt": "/Library/Developer/CommandLineTools",
};

function minimumZig(zonPath: string): string {
	const v = /\.minimum_zig_version = "([^"]+)"/.exec(
		readFileSync(zonPath, "utf8"),
	)?.[1];
	if (!v) throw new Error(`${zonPath} has no minimum_zig_version`);
	return v;
}

function buildEnv(work: string, zig: string): NodeJS.ProcessEnv {
	const home = freshDir(work, "home");
	const tmp = freshDir(work, "tmp");
	return {
		NODE_ENV: "production",
		HOME: home,
		CFFIXED_USER_HOME: home,
		TMPDIR: `${tmp}/`,
		PATH: [dirname(zig), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
		LANG: "en_US.UTF-8",
		ZIG_GLOBAL_CACHE_DIR: freshDir(work, "zig-global-cache"),
	};
}

/** The checkout and the canonical checkout it belongs to; neither may hold the build root. */
function checkouts(): string[] {
	const common = realpathSync(
		resolve(REPO_ROOT, git(["rev-parse", "--git-common-dir"])),
	);
	return [REPO_ROOT, dirname(common)];
}

interface Prepared {
	root: string;
	tree: string;
	version: string;
}

/** Unpack zmx, apply the recipe's edits and unpack the release where the edited manifest points. */
function prepareTree(
	work: string,
	archive: string,
	source: string,
	version: string,
): Prepared {
	const pin = zmxPin();
	const root = freshDir(work, "zmx-exp");
	for (const checkout of checkouts())
		if (!relative(checkout, root).startsWith(".."))
			throw new Error(`build root ${root} is inside ${checkout}`);
	const tree = extractZmx(archive, root, pin);
	applyRecipeEdits(work, tree, `libghostty-vt-${version}`);
	const engine = join(tree, "yen-engine");
	mkdirSync(engine);
	mustRun("tar", ["-xzf", source, "-C", engine, "--strip-components", "1"]);
	const lib = readFileSync(join(engine, "LIB_VERSION"), "utf8").trim();
	if (lib !== version)
		throw new Error(`release LIB_VERSION is ${lib}, the pin is ${version}`);
	return { root, tree, version };
}

function zigBuild(tree: string, system: string, env: NodeJS.ProcessEnv) {
	return run(
		"zig",
		[...ZIG_ARGS, "--prefix", join(tree, "out-arm64"), "--system", system],
		{
			cwd: tree,
			env,
		},
	);
}

/** The first line Zig printed that names the failure, with scratch paths removed. */
export function failureLine(stderr: string, root: string): string {
	const line =
		stderr.split("\n").find((l) => /^(panic|error): /.test(l.trim())) ??
		stderr.split("\n")[0] ??
		"";
	return line.trim().split(root).join("<build root>");
}

function applyPatch(tree: string): void {
	const patch = join(REPO_ROOT, ADAPTATION_PATCH);
	mustRun("patch", ["-p1", "--dry-run", "-d", tree, "-i", patch]);
	mustRun("patch", ["-p1", "-d", tree, "-i", patch]);
}

interface Built {
	exe: string;
	digest: string;
}

function buildPatched(
	prepared: Prepared,
	system: string,
	env: NodeJS.ProcessEnv,
): Built {
	applyPatch(prepared.tree);
	const result = zigBuild(prepared.tree, system, env);
	const exe = join(prepared.tree, "out-arm64/bin/zmx");
	if (result.status !== 0 || !existsSync(exe))
		throw new Error(
			`patched build failed: ${failureLine(result.stderr, prepared.root)}`,
		);
	return { exe, digest: sha256(readFileSync(exe)) };
}

function outputFacts(exe: string, version: string): Record<string, unknown> {
	const strings = stringsOf(exe);
	const upstream = [
		...new Set(strings.filter((s) => /ghostty/i.test(s))),
	].sort();
	const archs = mustRun("lipo", ["-archs", exe]).trim();
	if (archs !== "arm64")
		throw new Error(`experiment zmx is ${archs}, not arm64`);
	return {
		archs,
		bytes: readFileSync(exe).length,
		engine_id_in_banner: strings.some((s) =>
			s.includes(`libghostty-vt-${version}`),
		),
		linked_engines: classify(
			factsOf(exe, "experiment zmx", "separate-process"),
			surfaces(),
		),
		cache_path_strings: strings.filter((s) => s.includes(".zig-cache/")).length,
		markers: markersIn(new Uint8Array(readFileSync(exe))),
		recipe_name_check: upstream.length > 0 ? "fails" : "passes",
		upstream_name_strings: upstream,
	};
}

function markerProof(tree: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const m of ENGINE_MARKERS) {
		const file = MARKER_SOURCES[m];
		if (!readFileSync(join(tree, "yen-engine", file), "utf8").includes(m))
			throw new Error(`marker ${m} is not in the release's ${file}`);
		out[m] = file;
	}
	return out;
}

const UNSTABLE_INPUTS = [
	{
		input: "the ghostty-vt Zig module of the release source tarball",
		why_unstable:
			"The stability promise of the pinned release covers the C ABI only; zmx imports Zig declarations (Terminal, formatter, Selection, Parser, color) that any release may rename or change.",
		breaks_when:
			"a libghostty-vt release changes a Zig declaration zmx uses, or renames the module",
		owner:
			"the /update-yen vendor phase owner (the operator), who bumps zmx and the library together",
		check:
			"scripts/rebuild/67-zmx-experiment.ts (the build fails) and 69-zmx-replay.ts (replay differs)",
	},
	{
		input: "the Zig toolchain",
		why_unstable:
			"PACKAGING-LIBGHOSTTY.md: each release requires one Zig major and minor version, and zmx pins its own minimum_zig_version.",
		breaks_when:
			"the release and zmx name different Zig minor versions, or the installed Zig differs",
		owner: "the /update-yen vendor phase owner (the operator)",
		check:
			"the toolchain preflight of 67-zmx-experiment.ts and scripts/lib/zig-toolchain.sh",
	},
];

function requireDisk(work: string): void {
	const free = diskFreeKb(work);
	if (free < DISK_FLOOR_KB + 4 * 1024 * 1024)
		throw new Error(
			`only ${Math.round(free / 1048576)} GiB free; the floor is 10 GiB plus 4 GiB for the build`,
		);
}

interface Run {
	attempt1: { exit: number | null; failure: string };
	first: Built;
	second: Built;
	access: AccessProof;
	output: Record<string, unknown>;
	markerFiles: Record<string, string>;
	packages: ReturnType<typeof fetchZmxPackages>;
	zigVersion: string;
	minimums: { release: string; zmx: string };
	release: ReturnType<typeof fetchRelease>;
}

function experiment(work: string): Run {
	requireDisk(work);
	const relPin = releasePin();
	const zig = mustRun("/bin/sh", ["-c", "command -v zig"]).trim();
	const zigVersion = mustRun(zig, ["version"]).trim();
	const release = fetchRelease(work, relPin, "minisign", [
		sourceName(relPin.version),
		depsName(relPin.version),
	]);
	const source = release.paths[sourceName(relPin.version)] as string;
	const deps = release.paths[depsName(relPin.version)] as string;
	const { archive } = fetchZmxSource(work, zmxPin());
	const env = buildEnv(work, zig);
	const a = prepareTree(work, archive, source, relPin.version);
	const minimums = {
		release: minimumZig(join(a.tree, "yen-engine/build.zig.zon")),
		zmx: minimumZig(join(a.tree, "build.zig.zon")),
	};
	if (zigVersion !== minimums.release || zigVersion !== minimums.zmx)
		throw new Error(
			`zig on PATH is ${zigVersion}; the release needs ${minimums.release} and zmx ${minimums.zmx}`,
		);
	const system = systemFolder(work, deps, relPin.version);
	const packages = fetchZmxPackages(
		readFileSync(join(a.tree, "build.zig.zon"), "utf8"),
		system,
		env,
		work,
	);
	const first = zigBuild(a.tree, system, env);
	if (first.status === 0)
		throw new Error(
			"the build without the adaptation succeeded; the patch is no longer needed",
		);
	const attempt1 = {
		exit: first.status,
		failure: failureLine(first.stderr, a.root),
	};
	const built = buildPatched(a, system, env);
	const b = prepareTree(work, archive, source, relPin.version);
	const second = buildPatched(b, system, {
		...env,
		ZIG_GLOBAL_CACHE_DIR: freshDir(work, "zig-global-cache"),
	});
	const access = accessProof(
		[join(a.tree, ".zig-cache"), String(env.ZIG_GLOBAL_CACHE_DIR)],
		{ "build-root": a.root, system, ...SDK_ROOTS },
		[...checkouts(), "yen-terminal/"],
	);
	if (access.inputs === 0 || access.outside.length > 0)
		throw new Error(
			`build inputs outside the allowed roots: ${access.outside.slice(0, 5).join(", ") || "(no inputs recorded)"}`,
		);
	return {
		attempt1,
		first: built,
		second,
		access,
		output: outputFacts(built.exe, relPin.version),
		markerFiles: markerProof(a.tree),
		packages,
		zigVersion,
		minimums,
		release,
	};
}

function record(r: Run): string {
	const pin = zmxPin();
	const patch = readFileSync(join(REPO_ROOT, ADAPTATION_PATCH));
	return canonicalJson({
		access: {
			by_root: r.access.by_root,
			forbidden: [
				"the checkout",
				"the canonical checkout",
				"any yen-terminal/ path",
			],
			inputs: r.access.inputs,
			manifests: r.access.manifests,
			outside: r.access.outside,
		},
		attempts: [
			{ adaptation: null, exit: r.attempt1.exit, failure: r.attempt1.failure },
			{
				adaptation: ADAPTATION_PATCH,
				adaptation_sha256: sha256(patch),
				exit: 0,
			},
		],
		build: {
			args: [
				...ZIG_ARGS,
				"--prefix",
				"<build root>/out-arm64",
				"--system",
				"<release deps and zmx packages>",
			],
			build_root: "a fresh scratch folder outside the checkout",
			engine_path:
				"<build root>/yen-engine, as the recipe's build.zig.zon edit names it",
			global_cache: "fresh and empty",
		},
		evidence: "executed",
		markers_in_release_source: r.markerFiles,
		output: {
			...r.output,
			sha256_note:
				"Not committed: the binary keeps one assert path under .zig-cache/o/<digest>/, and that digest differs between scratch folders, so the output digest changes from run to run.",
			sha256_same_in_two_roots: r.first.digest === r.second.digest,
		},
		packages: r.packages,
		recipe: {
			edits: recipeEdits(readFileSync(join(REPO_ROOT, RECIPE), "utf8")).length,
			file: RECIPE,
		},
		release: {
			files: r.release.files,
			sha256sums_trusted_comment: r.release.sums_comment,
			version: releasePin().version,
		},
		toolchain: {
			release_minimum_zig: r.minimums.release,
			zig: r.zigVersion,
			zmx_minimum_zig: r.minimums.zmx,
		},
		unstable_inputs: UNSTABLE_INPUTS,
		zmx: { commit: pin.source_commit, sha256: pin.source_tarball_sha256 },
	});
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const check = process.argv.includes("--check");
	const r = experiment(work);
	const keep = join(work, `zmx-experiment-${r.first.digest.slice(0, 12)}`);
	copyFileSync(r.first.exe, keep);
	writeFileSync(
		join(work, RECEIPT_NAME),
		canonicalJson({
			binary: keep,
			sha256: r.first.digest,
			second_root_sha256: r.second.digest,
		}),
	);
	const stale = writeOrCheck(
		REPO_ROOT,
		[[EXPERIMENT_RECORD, record(r)]],
		check,
	);
	const receipt = `inputs=${r.access.inputs} outside=${r.access.outside.length} attempt1_exit=${r.attempt1.exit} sha256=${r.first.digest} second_root_sha256=${r.second.digest} binary=${keep}`;
	if (check && stale > 0) {
		console.error(`FAIL|zmx-experiment|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|zmx-experiment|${receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
