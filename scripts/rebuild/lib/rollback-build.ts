// The steps that build the reference release from the rollback archive alone
// (`07-rollback-archive.ts`, `_docs/16-rebuild.md` → Rollback archive). They
// run inside the profile of `rollback-sandbox.ts`, in a root laid out as
// `24-clean-root.ts` lays out a reference root, and take the same build steps.
// What differs: each input comes from the archive, the Zig and Swift packages
// are placed in the root's empty caches before the step that would fetch them,
// and Xcode's own nested sandboxes are off, because macOS refuses a sandbox
// inside another.

import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { NEUTRALIZE } from "../24-clean-root";
import {
	type DeclaredInputs,
	digestTree,
	fileDigest,
	HOMEBREW_BIN,
	hostToolFindings,
	inputFindings,
	type RootLayout,
	reachableFromHomebrew,
	type ToolLocations,
	toolLocationFindings,
	traceCandidates,
	writeToolsFolder,
	zigGlobalCache,
} from "./build-root";
import { fileSha, guardedStep, type StepRecord } from "./build-steps";
import { PATHS } from "./rollback-archive";

const VENDOR_DIR = "yen-terminal/customizations/vendor";
const TREE = "yen-terminal/ghostty";
const APP = `src/${TREE}/zig-out/YEN.app`;

/** Where the engine's Zig packages are cached; build-release.sh uses the same folder. */
const ENGINE_CACHE = `${TREE}/.yen-zig-global-cache`;

export interface BuildCtx {
	layout: RootLayout;
	env: NodeJS.ProcessEnv;
	declared: DeclaredInputs;
	archive: string;
	sparkle: { revision: string; version: string; url: string; artifact: string };
	zigPackages: string[];
	steps: StepRecord[];
}

/** What each cache of the root held before the archive filled it, and after the build. */
export interface CacheFacts {
	/** Entries before the archive's packages were placed; a missing folder has none. */
	before: Record<string, number>;
	/** Zig packages unpacked for each build, by hash. */
	zig_packages: { engine: string[]; zmx: string[] };
}

export const XCODE_SHIM_ARGS = [
	"-IDEPackageSupportDisableManifestSandbox=YES",
	"-IDEPackageSupportDisablePluginExecutionSandbox=YES",
	"ENABLE_USER_SCRIPT_SANDBOXING=NO",
	"OTHER_SWIFT_FLAGS=$(inherited) -disable-sandbox",
] as const;

/** The root's xcodebuild: its home pinned as rootEnv pins it, and the nested sandboxes off. */
export function offlineShim(layout: RootLayout): string {
	const q = (s: string) => `'${s}'`;
	return `#!/bin/bash
export HOME=${q(layout.home)} CFFIXED_USER_HOME=${q(layout.home)} TMPDIR=${q(`${layout.tmp}/`)}
case " $* " in
  *" -create-xcframework "*|*" -version "*) exec /usr/bin/xcodebuild "$@" ;;
esac
exec /usr/bin/xcodebuild "$@" ${XCODE_SHIM_ARGS.map(q).join(" ")}
`;
}

function must(
	ctx: BuildCtx,
	cmd: string,
	args: string[],
	opts: { cwd?: string; env?: Record<string, string> } = {},
): string {
	const r = spawnSync(cmd, args, {
		cwd: opts.cwd ?? ctx.layout.root,
		env: { ...ctx.env, ...opts.env },
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
	});
	if (r.error) throw r.error;
	if (r.status !== 0)
		throw new Error(
			`${cmd} ${args[0] ?? ""} exited ${r.status}: ${(r.stderr ?? "").trim().slice(-400)}`,
		);
	return r.stdout ?? "";
}

function note(ctx: BuildCtx, step: string, marker: string): void {
	ctx.steps.push({ step, marker, product: null, sha256: null });
}

function step(
	ctx: BuildCtx,
	label: string,
	cmd: string,
	args: string[],
	opts: {
		cwd: string;
		marker: RegExp | null;
		product?: string;
		env?: Record<string, string>;
	},
): void {
	const marker = guardedStep(label, cmd, args, {
		cwd: opts.cwd,
		env: { ...ctx.env, ...opts.env },
		logs: ctx.layout.logs,
		marker: opts.marker,
	});
	const product = opts.product ?? null;
	if (product && !existsSync(join(ctx.layout.root, product)))
		throw new Error(`${label}: product ${product} is missing`);
	ctx.steps.push({
		step: label,
		marker,
		product,
		sha256: product ? fileSha(join(ctx.layout.root, product)) : null,
	});
}

/** The declared host tools only, each by its digest; no other Homebrew tool resolves. */
function hostTools(ctx: BuildCtx): void {
	writeToolsFolder(ctx.layout.tools, ctx.declared.host_tools);
	const declared = new Set(ctx.declared.host_tools.map((t) => t.name));
	const others = traceCandidates(HOMEBREW_BIN, [])
		.map((c) => c.name)
		.filter((n) => !declared.has(n));
	const reachable = reachableFromHomebrew(others, String(ctx.env.PATH));
	if (reachable.length > 0)
		throw new Error(
			`host-tools: ${reachable.length} undeclared Homebrew tools resolve on the root PATH`,
		);
	note(
		ctx,
		"host-tools",
		`${declared.size} declared host tools on PATH; ${others.length} other Homebrew tools do not resolve`,
	);
}

/** Unpack a packed bare repository and require it to hold the commit, with every object of it. */
function packedRepository(
	ctx: BuildCtx,
	tar: string,
	name: string,
	commit: string,
): string {
	const dir = join(ctx.layout.root, "repositories");
	mkdirSync(dir, { recursive: true });
	must(ctx, "/usr/bin/tar", ["-xf", join(ctx.archive, tar), "-C", dir]);
	const repo = join(dir, name);
	const found = must(ctx, "git", ["-C", repo, "cat-file", "-t", commit]).trim();
	if (found !== "commit") throw new Error(`${tar} holds no commit ${commit}`);
	must(ctx, "git", ["-C", repo, "fsck", "--full", "--no-dangling"]);
	return repo;
}

/** The app commit from the packed repository: no alternates, no remote, no FETCH_HEAD. */
function source(ctx: BuildCtx): void {
	const { src } = ctx.layout;
	const commit = ctx.declared.app_commit;
	const repo = packedRepository(ctx, PATHS.source, "source.git", commit);
	must(ctx, "git", ["init", "-q", src]);
	must(ctx, "git", [
		"-C",
		src,
		"fetch",
		"-q",
		"--depth",
		"1",
		`file://${repo}`,
		commit,
	]);
	must(ctx, "git", ["-C", src, "checkout", "-q", "--detach", "FETCH_HEAD"]);
	rmSync(join(src, ".git/FETCH_HEAD"));
	const head = must(ctx, "git", ["-C", src, "rev-parse", "HEAD"]).trim();
	if (head !== commit) throw new Error(`the root checked out ${head}`);
	note(ctx, "source", `HEAD=${head}`);
}

/** The release record, the vendored tools, the key and the two archives, each against the declared inputs. */
function inputs(ctx: BuildCtx): void {
	const { src } = ctx.layout;
	const record = ctx.declared.release_record.path;
	copyFileSync(join(ctx.archive, PATHS.record), join(src, record));
	must(ctx, "/bin/cp", [
		"-Rp",
		join(ctx.archive, PATHS.vendor),
		join(src, VENDOR_DIR),
	]);
	const key = readFileSync(join(ctx.archive, PATHS.key), "utf8");
	if (!/^[A-Za-z0-9+/=]{40,}$/.test(key))
		throw new Error("the archive's SUPublicEDKey is not a key");
	writeFileSync(
		join(src, "tools/sparkle/bin/generate_keys"),
		`#!/bin/bash\n[ "$1" = "-p" ] || exit 1\necho ${key}\n`,
		{ mode: 0o755 },
	);
	const provided = [
		...digestTree(join(ctx.archive, dirname(PATHS.engine))),
		...digestTree(join(src, VENDOR_DIR)).map((f) => ({
			name: `vendor/${f.name}`,
			sha256: f.sha256,
		})),
		{ name: record, sha256: fileSha(join(src, record)) },
		{ name: "SUPublicEDKey", sha256: sha256(key) },
	];
	const findings = inputFindings(ctx.declared, provided);
	if (findings.length > 0) throw new Error(findings.join("; "));
	note(ctx, "inputs", `inputs=${provided.length} findings=0`);
}

function mirror(ctx: BuildCtx): void {
	const script = join(ctx.layout.root, "mirror-steps.sh");
	writeFileSync(script, NEUTRALIZE);
	step(
		ctx,
		"mirror",
		"/bin/bash",
		[
			script,
			ctx.layout.src,
			join(ctx.archive, PATHS.engine),
			ctx.declared.engine.commit,
		],
		{ cwd: ctx.layout.src, marker: /^MIRROR_READY$/m },
	);
}

function entries(dir: string): number {
	return existsSync(dir) ? readdirSync(dir).length : 0;
}

/** Every cache a package could come from, before the archive fills it: each must be empty. */
function emptyCaches(ctx: BuildCtx): Record<string, number> {
	const { home, src, zmx } = ctx.layout;
	const swift = join(home, "Library/Caches/org.swift.swiftpm");
	const before = {
		"engine Zig cache": entries(join(src, ENGINE_CACHE)),
		"engine Zig packages": entries(join(src, TREE, "zig-pkg")),
		"home Zig cache": entries(join(home, ".cache/zig")),
		"zmx Zig cache": entries(join(zmx, "zig-global-cache")),
		"Swift package artifacts": entries(join(swift, "artifacts")),
		"Swift package repositories": entries(join(swift, "repositories")),
		"Xcode derived data": entries(
			join(home, "Library/Developer/Xcode/DerivedData"),
		),
	};
	const full = Object.entries(before).filter(([, n]) => n > 0);
	if (full.length > 0)
		throw new Error(
			`a cache of the new root is not empty: ${full.map(([k]) => k).join(", ")}`,
		);
	note(
		ctx,
		"empty-caches",
		`${Object.keys(before).length} package caches of the root hold no entry`,
	);
	return before;
}

/** Let Zig read each archived package into a cache; the hash it computes must be the package's name. */
function placeZigPackages(ctx: BuildCtx, cache: string, label: string): void {
	for (const hash of ctx.zigPackages) {
		const file = join(ctx.archive, PATHS.zigPackages, `${hash}.tar.gz`);
		const found = must(
			ctx,
			"zig",
			["fetch", "--cache-dir", join(ctx.layout.tmp, "zig-fetch"), file],
			{ env: { ZIG_GLOBAL_CACHE_DIR: cache } },
		).trim();
		if (found !== hash)
			throw new Error(`Zig computes ${found} for the archived package ${hash}`);
	}
	note(
		ctx,
		label,
		`${ctx.zigPackages.length} packages from the archive, each with the hash Zig computes`,
	);
}

/** The name SwiftPM gives a cached binary artifact: its URL with every other character as "_". */
export function artifactCacheName(url: string): string {
	return url.replace(/[^A-Za-z0-9]/g, "_");
}

/**
 * Serve the Swift package from the archive: git in the root's home reads the
 * package's URL from the packed repository, and SwiftPM finds the binary
 * artifact in the root's cache, where it checks the package's own checksum.
 */
function placeSwiftPackage(ctx: BuildCtx): void {
	const { home } = ctx.layout;
	const { revision, version, url, artifact } = ctx.sparkle;
	const repo = packedRepository(
		ctx,
		PATHS.swiftRepository,
		"Sparkle.git",
		revision,
	);
	const tag = must(ctx, "git", [
		"-C",
		repo,
		"rev-parse",
		`refs/tags/${version}`,
	]).trim();
	if (tag !== revision)
		throw new Error(`the packed Sparkle tag ${version} is ${tag}`);
	writeFileSync(
		join(home, ".gitconfig"),
		`[url "file://${repo}"]\n\tinsteadOf = ${url}\n`,
	);
	const cache = join(home, "Library/Caches/org.swift.swiftpm/artifacts");
	mkdirSync(cache, { recursive: true });
	copyFileSync(
		join(ctx.archive, PATHS.swiftArtifact),
		join(cache, artifactCacheName(artifact)),
	);
	note(
		ctx,
		"swift-package",
		`Sparkle ${version} at ${revision} from the archive`,
	);
}

/** Ask the tools where they keep their files, as 24-clean-root.ts asks them. */
function toolLocations(ctx: BuildCtx): ToolLocations {
	const { layout } = ctx;
	const printed = must(
		ctx,
		"xcodebuild",
		[
			"-target",
			"YEN",
			"-configuration",
			"ReleaseLocal",
			"-arch",
			"arm64",
			"-showBuildSettings",
			"-json",
		],
		{ cwd: join(layout.src, TREE, "macos") },
	);
	const settings = (
		JSON.parse(printed) as { buildSettings: Record<string, string> }[]
	)[0]?.buildSettings;
	if (!settings) throw new Error("xcodebuild printed no build settings");
	const cwd = join(layout.src, "yen-terminal");
	const zig = (env: Record<string, string>) => {
		const dir = zigGlobalCache(must(ctx, "zig", ["env"], { cwd, env }));
		if (!dir) throw new Error("zig env printed no global_cache_dir");
		return resolve(cwd, dir);
	};
	const swiftpm = join(layout.home, ".swiftpm");
	const links = existsSync(swiftpm)
		? readdirSync(swiftpm).filter((n) =>
				lstatSync(join(swiftpm, n)).isSymbolicLink(),
			)
		: [];
	const t: ToolLocations = {
		settings,
		zig: {
			"build-release": zig({
				ZIG_GLOBAL_CACHE_DIR: join(layout.src, ENGINE_CACHE),
			}),
			home: zig({}),
			zmx: zig({ ZIG_GLOBAL_CACHE_DIR: join(layout.zmx, "zig-global-cache") }),
		},
		swiftpm: Object.fromEntries(
			links.map((n) => [n, readlinkSync(join(swiftpm, n))]),
		),
		user_cache: must(ctx, "/usr/bin/getconf", ["DARWIN_USER_CACHE_DIR"]).trim(),
	};
	const findings = toolLocationFindings(t, layout.root);
	if (findings.length > 0) throw new Error(findings.join("; "));
	note(
		ctx,
		"tool-locations",
		"every tool location is inside the root or the per-user cache folder",
	);
	return t;
}

function packagesOf(tree: string): string[] {
	const dir = join(tree, "zig-pkg");
	if (!existsSync(dir)) throw new Error("the build unpacked no Zig package");
	return readdirSync(dir)
		.filter((n) => lstatSync(join(dir, n)).isDirectory())
		.sort();
}

function buildApp(ctx: BuildCtx): string[] {
	const tree = join(ctx.layout.src, TREE);
	const cache = join(ctx.layout.src, ENGINE_CACHE);
	placeZigPackages(ctx, cache, "engine-packages");
	step(ctx, "engine-fetch", "zig", ["build", "--fetch=all"], {
		cwd: tree,
		marker: null,
		env: { ZIG_GLOBAL_CACHE_DIR: cache },
	});
	const packages = packagesOf(tree);
	step(
		ctx,
		"app-build",
		"/bin/bash",
		[
			join(ctx.layout.src, "yen-terminal/customizations/build-release.sh"),
			"--build-only",
			"--skip-vendor",
		],
		{
			cwd: ctx.layout.src,
			marker: /^BUILD COMPLETE \(build-only\)$/m,
			product: `${APP}/Contents/MacOS/yen`,
		},
	);
	return packages;
}

/** The patch functions of 48-vendor-zmx.sh at the app commit, as a script of their own. */
export function zmxPatchScript(vendorScript: string, engineId: string): string {
	const body = (name: string) =>
		new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, "m").exec(vendorScript)?.[0];
	const patch = body("patch_zmx_source");
	const anchor = body("patch_anchor");
	if (!patch || !anchor)
		throw new Error(
			"48-vendor-zmx.sh no longer defines patch_zmx_source and patch_anchor",
		);
	return `set -euo pipefail\nENGINE_ID=${JSON.stringify(engineId)}\n${anchor}\n${patch}\npatch_zmx_source "$1"\necho ZMX_PATCHED\n`;
}

/** zmx as 24-clean-root.ts builds it: in the root, against a copy of the root's engine tree. */
function buildZmx(ctx: BuildCtx): string[] {
	const dir = ctx.layout.zmx;
	const cache = join(dir, "zig-global-cache");
	const { commit, build_input_id } = ctx.declared.zmx;
	mkdirSync(dir, { recursive: true });
	must(ctx, "/usr/bin/tar", ["-xzf", join(ctx.archive, PATHS.zmx), "-C", dir]);
	const tree = join(dir, `zmx-${commit}`);
	const script = join(dir, "zmx-patch.sh");
	const vendor = join(ctx.layout.src, "scripts/48-vendor-zmx.sh");
	writeFileSync(
		script,
		zmxPatchScript(readFileSync(vendor, "utf8"), build_input_id),
	);
	step(ctx, "zmx-patch", "/bin/bash", [script, tree], {
		cwd: dir,
		marker: /^ZMX_PATCHED$/m,
	});
	const engine = join(tree, "yen-engine");
	must(ctx, "/bin/cp", ["-cRp", join(ctx.layout.src, TREE), engine]);
	for (const out of [
		".zig-cache",
		"zig-out",
		"macos/build",
		".yen-zig-global-cache",
	])
		rmSync(join(engine, out), { recursive: true, force: true });
	placeZigPackages(ctx, cache, "zmx-packages");
	const env = { ZIG_GLOBAL_CACHE_DIR: cache };
	step(ctx, "zmx-fetch", "zig", ["build", "--fetch=all"], {
		cwd: tree,
		marker: null,
		env,
	});
	const product = `zmx/zmx-${commit}/out-arm64/bin/zmx`;
	step(
		ctx,
		"zmx-build",
		"zig",
		[
			"build",
			"-Doptimize=ReleaseSafe",
			"-Dtarget=aarch64-macos",
			"--prefix",
			join(tree, "out-arm64"),
		],
		{ cwd: tree, marker: null, product, env },
	);
	const archs = must(ctx, "/usr/bin/lipo", [
		"-archs",
		join(ctx.layout.root, product),
	]).trim();
	if (archs !== "arm64") throw new Error(`zmx is ${archs}, not arm64-only`);
	return packagesOf(tree);
}

function collect(ctx: BuildCtx): void {
	const { out, root, zmx } = ctx.layout;
	mkdirSync(out, { recursive: true });
	must(ctx, "/bin/cp", ["-cRp", join(root, APP), join(out, "YEN.app")]);
	must(ctx, "/bin/cp", [
		"-cp",
		join(zmx, `zmx-${ctx.declared.zmx.commit}/out-arm64/bin/zmx`),
		join(out, "zmx"),
	]);
}

/** Every step from the host tools to the output folder, from the archive alone. */
export function rollbackSteps(ctx: BuildCtx): {
	caches: CacheFacts;
	locations: ToolLocations;
} {
	hostTools(ctx);
	source(ctx);
	inputs(ctx);
	mirror(ctx);
	const before = emptyCaches(ctx);
	placeSwiftPackage(ctx);
	const locations = toolLocations(ctx);
	const engine = buildApp(ctx);
	const zmx = buildZmx(ctx);
	collect(ctx);
	const changed = hostToolFindings(ctx.declared.host_tools, fileDigest);
	if (changed.length > 0) throw new Error(changed.join("; "));
	return { caches: { before, zig_packages: { engine, zmx } }, locations };
}
