// Build the reference app and zmx in one clean root from the declared-inputs
// manifest (`_docs/16-rebuild.md` → Clean-root builds and maps).
//
// The root is a new folder outside every checkout with its own HOME, TMPDIR,
// Zig global and local caches, DerivedData, Swift package cache, module cache
// and output folder. The source is a shallow fetch of the app commit (no
// alternates, no remote), the mirror is generated from the verified engine
// archive the way a vendor update does, and the app is built by
// build-release.sh. The operator's build caches and the checkouts are listed
// before and after (names, counts, sizes); a file written there during the
// build that holds the root's path fails the run, and other changes are
// recorded with their counts.
//
// Usage:
//   bun scripts/rebuild/24-clean-root.ts --manifest [--check]
//     Write (or compare) rebuild/build/declared-inputs.json from the reference
//     pins and the vendored tree.
//   bun scripts/rebuild/24-clean-root.ts --work <dir> --inputs <dir> --name <a|b> [--vendor <dir>]
//     Creates <work>/root-<name> with its marker and builds there. The inputs
//     folder holds exactly engine.tar.gz and zmx.tar.gz. --vendor names the
//     vendored folder (default: the live one); --manifest takes it too.
//   bun scripts/rebuild/24-clean-root.ts --work <dir> --inputs <dir> --name <t> --trace-tools
//     Builds with a folder of logging wrappers in place of Homebrew on PATH and
//     writes rebuild/build/host-tools-trace.json: the host tools the build ran,
//     each with its version line and digest. --manifest then declares them.
//   bun scripts/rebuild/24-clean-root.ts --work <dir> --name <a|b> --remove
//     Removes <work>/root-<name> only when it is a folder holding the marker.
// Prints RAN|clean-root|name=<n> steps=<n> inputs=<n> isolation_failures=0 ..., or FAIL and exit 1.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { unregisterUnder } from "./lib/app-registration";
import {
	attributeChanges,
	BUILD_DIR,
	createRoot,
	DECLARED_INPUTS,
	type DeclaredInputs,
	declaredInputsFrom,
	digestTree,
	ENV_NAMES,
	fileDigest,
	HOMEBREW_BIN,
	HOST_TOOLS_TRACE,
	type HostTool,
	hostToolFindings,
	inputFindings,
	type LocationListing,
	layoutOf,
	listingChanges,
	listLocation,
	type ProvidedInput,
	type ReferencePins,
	type RootLayout,
	reachableFromHomebrew,
	recordableLocations,
	recordableName,
	removeRoot,
	rootEnv,
	rootIn,
	rootLocationFindings,
	type ToolLocations,
	toolLocationFindings,
	traceCandidates,
	tracedNames,
	watchedLocations,
	writeToolsFolder,
	writeTraceFolder,
	zigGlobalCache,
} from "./lib/build-root";
import {
	DISK_FLOOR_KB,
	diskFreeKb,
	fileSha,
	guardedStep,
	type StepRecord,
} from "./lib/build-steps";
import { type Unregister, unregisterAfter } from "./lib/build-unregister";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, gitShow, mustRun, REPO_ROOT } from "./lib/host";

const VENDOR_DIR = "yen-terminal/customizations/vendor";
const APP = "src/yen-terminal/ghostty/zig-out/YEN.app";

/**
 * The vendored folder the root takes: `--vendor <dir>`, or the live vendor
 * folder. A reference root takes the reference's vendored files; either way
 * each pinned binary must carry its pin from rebuild/reference.json.
 */
function vendorDir(): string {
	const arg = argValue("--vendor");
	if (arg === undefined) return join(REPO_ROOT, VENDOR_DIR);
	if (!existsSync(arg) || !statSync(arg).isDirectory())
		throw new Error(`--vendor ${arg} is not a folder`);
	return realpathSync(arg);
}

function reference(): ReferencePins {
	return JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as ReferencePins;
}

function sparkleKey(): string {
	const artifact = JSON.parse(
		readFileSync(
			join(REPO_ROOT, "rebuild/captures/reference-artifact.json"),
			"utf8",
		),
	) as { app: { info_plist: { SUPublicEDKey: string } } };
	const key = artifact.app.info_plist.SUPublicEDKey;
	if (!/^[A-Za-z0-9+/=]{40,}$/.test(key))
		throw new Error("the reference artifact has no SUPublicEDKey");
	return key;
}

/** The canonical checkout: the folder that holds the shared git directory. */
function canonicalCheckout(): string {
	const common = mustRun("git", ["rev-parse", "--git-common-dir"], {
		cwd: REPO_ROOT,
	}).trim();
	return dirname(realpathSync(resolve(REPO_ROOT, common)));
}

/** The host tools the committed trace record lists, or null when there is none. */
function tracedTools(): HostTool[] | null {
	const path = join(REPO_ROOT, HOST_TOOLS_TRACE);
	if (!existsSync(path)) return null;
	return (JSON.parse(readFileSync(path, "utf8")) as { tools: HostTool[] })
		.tools;
}

/** The manifest from the repository; without a trace record it fails, unless the caller is the trace build. */
function manifestFromRepo(allowNoTrace = false): DeclaredInputs {
	const tools = tracedTools();
	if (tools === null && !allowNoTrace)
		throw new Error(
			`${HOST_TOOLS_TRACE} is missing; build once with --trace-tools to declare the host tools`,
		);
	const ref = reference();
	const record = gitShow(ref.release.record_commit, ref.release.record_path);
	return declaredInputsFrom(
		ref,
		sha256(record),
		digestTree(vendorDir()).map((f) => ({
			path: f.name,
			sha256: f.sha256,
		})),
		sha256(sparkleKey()),
		tools ?? [],
	);
}

// ---------------------------------------------------------------- isolation

type Watched = ReturnType<typeof watchedLocations>;

export function listAll(watched: Watched): Map<string, LocationListing | null> {
	return new Map(watched.map((w) => [w.label, listLocation(w.path)]));
}

export interface IsolationRow {
	location: string;
	present: boolean;
	entries_before: number;
	entries_after: number;
	added: number;
	removed: number;
	changed: number;
	named_changes: string[];
	/** Files under added or changed entries written during the build. */
	written_files: number;
	/** Of those, the files that hold the root's path. */
	files_naming_root: number;
}

export function isolationRows(
	watched: Watched,
	before: Map<string, LocationListing | null>,
	after: Map<string, LocationListing | null>,
	since: { ms: number; needles: string[] },
): IsolationRow[] {
	return watched.map((w) => {
		const b = before.get(w.label) ?? null;
		const a = after.get(w.label) ?? null;
		const c = listingChanges(b, a);
		const all = [...c.added, ...c.removed, ...c.changed];
		const who = attributeChanges(
			w.path,
			[...c.added, ...c.changed],
			since.ms,
			since.needles,
		);
		return {
			...who,
			location: w.label,
			present: a !== null,
			entries_before: b?.size ?? 0,
			entries_after: a?.size ?? 0,
			added: c.added.length,
			removed: c.removed.length,
			changed: c.changed.length,
			named_changes: all.filter((n) => recordableName(n, w.names)).sort(),
		};
	});
}

/**
 * The per-user cache folder follows neither HOME nor TMPDIR; Xcode writes its
 * plug-in and SDK stat caches there. Every other location fails when a file
 * written there during the build holds the root's path. A change no written
 * file attributes to the root is another process on the shared Mac; the row
 * keeps its counts.
 */
export const UNREDIRECTABLE = "per-user cache folder";

export function isolationFailures(rows: IsolationRow[]): string[] {
	return rows
		.filter((r) => r.location !== UNREDIRECTABLE)
		.filter((r) => r.files_naming_root > 0)
		.map(
			(r) =>
				`${r.location}: ${r.files_naming_root} of ${r.written_files} files written during the build hold the root's path`,
		);
}

/** The root's path as a file may hold it: given, resolved, and with or without /private. */
export function rootSpellings(root: string): string[] {
	const out = new Set([root]);
	for (const p of [...out]) {
		if (p.startsWith("/private/")) out.add(p.slice("/private".length));
		else out.add(`/private${p}`);
	}
	return [...out];
}

// ---------------------------------------------------------------- steps

interface Ctx {
	layout: RootLayout;
	env: NodeJS.ProcessEnv;
	manifest: DeclaredInputs;
	inputs: string;
	steps: StepRecord[];
}

function step(
	ctx: Ctx,
	label: string,
	cmd: string,
	args: string[],
	opts: { cwd: string; marker: RegExp | null; product?: string },
): void {
	const marker = guardedStep(label, cmd, args, {
		cwd: opts.cwd,
		env: { ...ctx.env, ...zigCache(ctx, label) },
		logs: ctx.layout.logs,
		marker: opts.marker,
	});
	const product = opts.product ?? null;
	const full = product ? join(ctx.layout.root, product) : null;
	if (full && !existsSync(full))
		throw new Error(`${label}: product ${product} is missing`);
	ctx.steps.push({
		step: label,
		marker,
		product,
		sha256: full && !full.endsWith(".app") ? fileSha(full) : null,
	});
}

/** Zig's global cache per step family; build-release.sh uses the in-tree one. */
function zigCache(ctx: Ctx, label: string): Record<string, string> {
	if (label.startsWith("zmx"))
		return { ZIG_GLOBAL_CACHE_DIR: join(ctx.layout.zmx, "zig-global-cache") };
	if (label === "engine-fetch")
		return {
			ZIG_GLOBAL_CACHE_DIR: join(
				ctx.layout.src,
				"yen-terminal/ghostty/.yen-zig-global-cache",
			),
		};
	return {};
}

/** A shallow fetch of the app commit: no alternates, no remote, no FETCH_HEAD. */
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
		ctx.manifest.app_commit,
	]);
	mustRun("git", ["-C", src, "checkout", "-q", "--detach", "FETCH_HEAD"]);
	rmSync(join(src, ".git/FETCH_HEAD"));
	const head = mustRun("git", ["-C", src, "rev-parse", "HEAD"]).trim();
	if (head !== ctx.manifest.app_commit)
		throw new Error(`the root checked out ${head}`);
	ctx.steps.push({
		step: "source",
		marker: `HEAD=${head}`,
		product: null,
		sha256: null,
	});
}

/** The release record, the vendored tools and the Sparkle key, each checked against the manifest. */
function placeInputs(ctx: Ctx): void {
	const { src } = ctx.layout;
	const m = ctx.manifest;
	writeFileSync(
		join(src, m.release_record.path),
		gitShow(m.release_record.commit, m.release_record.path),
	);
	mustRun("/bin/cp", ["-cRp", vendorDir(), join(src, VENDOR_DIR)]);
	// The root's HOME has no keychain, so generate_keys -p prints the key the
	// released Info.plist carries; the build's key checks still compare it.
	writeFileSync(
		join(src, "tools/sparkle/bin/generate_keys"),
		`#!/bin/bash\n[ "$1" = "-p" ] || exit 1\necho ${sparkleKey()}\n`,
		{ mode: 0o755 },
	);
	const provided: ProvidedInput[] = [
		...digestTree(ctx.inputs),
		...digestTree(join(src, VENDOR_DIR)).map((f) => ({
			name: `vendor/${f.name}`,
			sha256: f.sha256,
		})),
		{
			name: m.release_record.path,
			sha256: fileSha(join(src, m.release_record.path)),
		},
		{ name: "SUPublicEDKey", sha256: sha256(sparkleKey()) },
	];
	const findings = inputFindings(m, provided);
	if (findings.length > 0) throw new Error(findings.join("; "));
	ctx.steps.push({
		step: "inputs",
		marker: `inputs=${provided.length} findings=0`,
		product: null,
		sha256: null,
	});
}

export const NEUTRALIZE = `set -euo pipefail
export YEN_TERMINAL="$1/yen-terminal"
for fn in write_atomic_text_file neutralize_vendored_agent_files; do
  body="$(/usr/bin/sed -n "/^$fn() {/,/^}/p" "$1/scripts/10-update-ghostty.sh")"
  [ -n "$body" ] || { echo "ERROR: $fn not found" >&2; exit 1; }
  eval "$body"
done
mkdir -p "$1/.extract"
tar -xzf "$2" -C "$1/.extract"
mv "$1/.extract/ghostty-$3" "$1/yen-terminal/ghostty"
rmdir "$1/.extract"
neutralize_vendored_agent_files
(cd "$1/yen-terminal" && bash apply-overlays.sh)
(cd "$1" && bash scripts/02-sync-versions.sh)
echo "MIRROR_READY"
`;

/** The mirror as a vendor update leaves it: extract, strip agent files, overlays, version stamp. */
/** Run a tool under the root's environment and return its output, or throw. */
function toolOutput(
	cmd: string,
	args: string[],
	cwd: string,
	env: NodeJS.ProcessEnv,
): string {
	const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
	if (r.status !== 0)
		throw new Error(`${cmd} ${args[0] ?? ""} exited ${r.status}`);
	return r.stdout ?? "";
}

/**
 * Ask the tools where they keep their files under the root's environment,
 * and fail when any of them answers outside the root (or, for Xcode's own
 * caches, outside the per-user cache folder).
 */
function toolLocations(ctx: Ctx): ToolLocations {
	const { env, layout } = ctx;
	const engine = join(layout.src, "yen-terminal/ghostty");
	const settings = (
		JSON.parse(
			toolOutput(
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
				join(engine, "macos"),
				env,
			),
		) as { buildSettings: Record<string, string> }[]
	)[0]?.buildSettings;
	if (!settings) throw new Error("xcodebuild printed no build settings");
	const zigCwd = join(layout.src, "yen-terminal");
	const zigEnv = (extra: Record<string, string>) => {
		const dir = zigGlobalCache(
			toolOutput("zig", ["env"], zigCwd, { ...env, ...extra }),
		);
		if (!dir) throw new Error("zig env printed no global_cache_dir");
		// zig env prints the folder relative to where it ran.
		return resolve(zigCwd, dir);
	};
	const swiftpm = join(layout.home, ".swiftpm");
	const links = existsSync(swiftpm)
		? Object.fromEntries(
				readdirSync(swiftpm)
					.filter((n) => lstatSync(join(swiftpm, n)).isSymbolicLink())
					.map((n) => [n, readlinkSync(join(swiftpm, n))]),
			)
		: {};
	const t: ToolLocations = {
		settings,
		zig: {
			"build-release": zigEnv(zigCache(ctx, "engine-fetch")),
			home: zigEnv({}),
			zmx: zigEnv(zigCache(ctx, "zmx-build")),
		},
		swiftpm: links,
		user_cache: toolOutput(
			"/usr/bin/getconf",
			["DARWIN_USER_CACHE_DIR"],
			layout.root,
			env,
		).trim(),
	};
	const findings = toolLocationFindings(t, layout.root);
	if (findings.length > 0) throw new Error(findings.join("; "));
	ctx.steps.push({
		step: "tool-locations",
		marker:
			"every tool location is inside the root or the per-user cache folder",
		product: null,
		sha256: null,
	});
	return t;
}

// ---------------------------------------------------------------- host tools

export function traceLog(ctx: Ctx): string {
	return join(ctx.layout.logs, "host-tools.log");
}

/** The first line a tool prints for --version, or a note when it prints none. */
function versionLine(path: string): string {
	const r = spawnSync(path, ["--version"], {
		encoding: "utf8",
		timeout: 10_000,
		env: { NODE_ENV: "production", PATH: "/usr/bin:/bin" },
	});
	const line = `${r.stdout ?? ""}\n${r.stderr ?? ""}`
		.split("\n")
		.map((l) => l.trim())
		.find((l) => l.length > 0);
	return line ?? "(no --version output)";
}

/** Prove the trace wrappers log: one wrapper run in the root's temp folder must leave its name. */
export function traceSelfTest(ctx: Ctx): void {
	const dir = join(ctx.layout.tmp, "trace-self-test");
	const log = join(dir, "log");
	writeTraceFolder(join(dir, "bin"), log, [
		{ name: "probe", real: "/usr/bin/true" },
	]);
	spawnSync("/bin/bash", ["-c", "probe"], {
		env: { NODE_ENV: "production", PATH: join(dir, "bin") },
	});
	if (!existsSync(log) || tracedNames(readFileSync(log, "utf8")).probe !== 1)
		throw new Error("host-tools: the trace wrapper did not log its run");
	rmSync(dir, { recursive: true, force: true });
}

/**
 * The root's tools folder, which stands where Homebrew stood on PATH: in a
 * trace build a logging wrapper for every Homebrew tool and listed system
 * tool; otherwise a wrapper for each declared tool only, after its digest
 * matches, and a probe that no other Homebrew tool resolves.
 */
function hostTools(ctx: Ctx, trace: boolean): void {
	const dir = ctx.layout.tools;
	if (trace) {
		traceSelfTest(ctx);
		const n = writeTraceFolder(dir, traceLog(ctx), traceCandidates());
		ctx.steps.push({
			step: "host-tools",
			marker: `trace: ${n} logging wrappers for the Homebrew and listed system tools`,
			product: null,
			sha256: null,
		});
		return;
	}
	writeToolsFolder(dir, ctx.manifest.host_tools);
	const declared = new Set(ctx.manifest.host_tools.map((t) => t.name));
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

/** After the build: a declared tool that changed during it fails the run. */
function recheckHostTools(ctx: Ctx): void {
	const findings = hostToolFindings(ctx.manifest.host_tools, fileDigest);
	if (findings.length > 0) throw new Error(findings.join("; "));
}

/** The trace build's record: the tools the build ran, each declared by name, file, version line and digest. */
export function traceRecord(ctx: Ctx): Record<string, unknown> {
	const log = traceLog(ctx);
	const calls = tracedNames(existsSync(log) ? readFileSync(log, "utf8") : "");
	const candidates = traceCandidates();
	const tools = Object.keys(calls).map((name) => {
		const c = candidates.find((x) => x.name === name);
		if (!c)
			throw new Error(`host-tools: traced ${name} is no longer on this Mac`);
		return {
			name,
			path: c.real,
			sha256: fileDigest(c.real) ?? "",
			version: versionLine(c.real),
		};
	});
	return {
		calls,
		evidence: "executed",
		not_seen:
			"A call by absolute path bypasses the wrappers, and Xcode runs its own tools from its folders; a system tool outside the listed ones is not logged.",
		system_tools_listed: traceCandidates("/nonexistent").map((c) => c.real),
		tools,
		wrapped: candidates.length,
	};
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
}

/**
 * --fetch=all fetches lazy dependencies too; one package host sometimes
 * refuses, so try three times, 10 s apart (82-budget-build.ts).
 */
function fetchPackages(ctx: Ctx, label: string, cwd: string): void {
	for (let attempt = 1; ; attempt++) {
		try {
			step(ctx, label, "zig", ["build", "--fetch=all"], { cwd, marker: null });
			return;
		} catch (error) {
			if (attempt >= 3) throw error;
			Bun.sleepSync(10000);
		}
	}
}

function buildApp(ctx: Ctx): void {
	const tree = join(ctx.layout.src, "yen-terminal/ghostty");
	fetchPackages(ctx, "engine-fetch", tree);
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
}

/** zmx as 48-vendor-zmx.sh builds it, in the root instead of its fixed path. */
function buildZmx(ctx: Ctx): void {
	const dir = ctx.layout.zmx;
	mkdirSync(dir, { recursive: true });
	mustRun("tar", ["-xzf", join(ctx.inputs, "zmx.tar.gz"), "-C", dir]);
	const tree = join(dir, `zmx-${ctx.manifest.zmx.commit}`);
	const text = readFileSync(
		join(ctx.layout.src, "scripts/48-vendor-zmx.sh"),
		"utf8",
	);
	const fn = /^patch_zmx_source\(\) \{[\s\S]*?^\}/m.exec(text)?.[0];
	const anchor = /^patch_anchor\(\) \{[\s\S]*?^\}/m.exec(text)?.[0];
	if (!fn || !anchor)
		throw new Error(
			"48-vendor-zmx.sh no longer defines patch_zmx_source and patch_anchor",
		);
	const script = join(dir, "zmx-patch.sh");
	writeFileSync(
		script,
		`set -euo pipefail\nENGINE_ID=${JSON.stringify(ctx.manifest.zmx.build_input_id)}\n${anchor}\n${fn}\npatch_zmx_source "$1"\necho ZMX_PATCHED\n`,
	);
	step(ctx, "zmx-patch", "/bin/bash", [script, tree], {
		cwd: dir,
		marker: /^ZMX_PATCHED$/m,
	});
	mustRun("/bin/cp", [
		"-cRp",
		join(ctx.layout.src, "yen-terminal/ghostty"),
		join(tree, "yen-engine"),
	]);
	for (const out of [
		".zig-cache",
		"zig-out",
		"macos/build",
		".yen-zig-global-cache",
	])
		rmSync(join(tree, "yen-engine", out), { recursive: true, force: true });
	fetchPackages(ctx, "zmx-fetch", tree);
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
		{
			cwd: tree,
			marker: null,
			product: `zmx/zmx-${ctx.manifest.zmx.commit}/out-arm64/bin/zmx`,
		},
	);
	const archs = mustRun("lipo", [
		"-archs",
		join(tree, "out-arm64/bin/zmx"),
	]).trim();
	if (archs !== "arm64") throw new Error(`zmx is ${archs}, not arm64-only`);
}

/** Every step that writes the root, from the host tools to the output folder. */
function rootSteps(ctx: Ctx, trace: boolean): ToolLocations {
	hostTools(ctx, trace);
	fetchSource(ctx);
	placeInputs(ctx);
	generateMirror(ctx);
	const locations = toolLocations(ctx);
	buildApp(ctx);
	buildZmx(ctx);
	collectOutputs(ctx);
	if (!trace) recheckHostTools(ctx);
	return locations;
}

/** Build in the root; its LaunchServices records go on every exit path (lib/build-unregister.ts). */
export function buildInRoot(
	ctx: Ctx,
	trace: boolean,
	steps: () => ToolLocations = () => rootSteps(ctx, trace),
	unregister: Unregister = unregisterUnder,
): { value: ToolLocations; field: string } {
	return unregisterAfter(ctx.layout.root, steps, unregister);
}

/** The products in the root's output folder, as APFS clones. */
function collectOutputs(ctx: Ctx): void {
	const { out, root } = ctx.layout;
	mkdirSync(out, { recursive: true });
	mustRun("/bin/cp", ["-cRp", join(root, APP), join(out, "YEN.app")]);
	mustRun("/bin/cp", [
		"-cp",
		join(ctx.layout.zmx, `zmx-${ctx.manifest.zmx.commit}/out-arm64/bin/zmx`),
		join(out, "zmx"),
	]);
}

// ---------------------------------------------------------------- toolchain

export function toolchainFacts(env: NodeJS.ProcessEnv): Record<string, string> {
	const out = (cmd: string, args: string[]) =>
		mustRun(cmd, args, { env }).trim();
	const xcode = out("/usr/bin/xcodebuild", ["-version"]);
	return {
		zig: out("zig", ["version"]),
		xcode_build: /Build version (\S+)/.exec(xcode)?.[1] ?? "",
		sdk_build: out("/usr/bin/xcrun", [
			"--sdk",
			"macosx",
			"--show-sdk-build-version",
		]),
		sdk_version: out("/usr/bin/xcrun", [
			"--sdk",
			"macosx",
			"--show-sdk-version",
		]),
		swift:
			/swiftlang-[\d.]+/.exec(out("/usr/bin/swift", ["--version"]))?.[0] ?? "",
	};
}

export function checkToolchain(
	facts: Record<string, string>,
	m: DeclaredInputs,
): void {
	for (const key of ["zig", "xcode_build", "sdk_build"] as const) {
		if (facts[key] !== m.toolchain[key])
			throw new Error(
				`toolchain ${key} is ${facts[key]}; the manifest declares ${m.toolchain[key]}`,
			);
	}
}

// ---------------------------------------------------------------- main

export const DEVIATIONS = [
	"build-release.sh runs with --build-only: no Developer ID signature, notarization, DMG or upload; the build signs ad hoc, as the documented local build does.",
	"build-release.sh runs with --skip-vendor: the vendor gate (14-vendor.sh --check) is a vendor-update script; the builder instead requires every vendored file to carry its declared digest.",
	"YEN_PREBUILD_COMPONENT_GATE_MODE=off: the pre-build component gate runs native tests that launch a test host, which this harness may not do on a shared Mac.",
	"tools/sparkle/bin/generate_keys prints the SUPublicEDKey the released Info.plist carries, because the root's HOME has no keychain; the build's key checks still compare the app against it.",
	"zmx builds in the root, not at the fixed path 48-vendor-zmx.sh uses for a reproducible digest, so its output digest is recorded, not compared with the pin; the app bundles the pinned vendored zmx, as the release does.",
	"The mirror comes from the verified engine archive through the extract, agent-file, overlay and version steps of a vendor update, not from 10-update-ghostty.sh, which is a vendor-update script.",
];

export function zigDir(): string {
	const exe = mustRun("/bin/sh", ["-c", "command -v zig"]).trim();
	return dirname(exe);
}

function rootRecordPath(name: string): string {
	return `${BUILD_DIR}/root-${name}.json`;
}

function manifestMode(): void {
	const check = process.argv.includes("--check");
	const stale = writeOrCheck(
		REPO_ROOT,
		[[DECLARED_INPUTS, canonicalJson(manifestFromRepo())]],
		check,
	);
	if (check && stale > 0) throw new Error(`stale=${stale}`);
	console.log(
		`RAN|clean-root-manifest|${check ? "stale=0" : `written=${stale}`}`,
	);
}

/** Parse --name, --root, --inputs and --other, and refuse a root in the wrong place. */
function prepareRoot(): {
	name: string;
	layout: RootLayout;
	inputs: string;
	canonical: string;
} {
	const name = argValue("--name") ?? "";
	if (!/^[a-z]$/.test(name)) throw new Error("--name <one letter> is required");
	const workArg = argValue("--work");
	const inputs = argValue("--inputs");
	if (!workArg || !inputs) throw new Error("--work and --inputs are required");
	const work = realpathSync(workArg);
	const canonical = canonicalCheckout();
	const forbidden = [
		{ label: "the worktree", path: REPO_ROOT },
		{ label: "the canonical checkout", path: canonical },
		{ label: "the home folder", path: homedir() },
	];
	const where = rootLocationFindings(rootIn(work, name), forbidden);
	if (where.length > 0) throw new Error(where.join("; "));
	const layout = layoutOf(createRoot(work, name));
	mkdirSync(layout.logs, { recursive: true });
	return { name, layout, inputs: realpathSync(inputs), canonical };
}

/** Remove a root this builder created; refuses a path without its marker or outside --work. */
function removeMode(): void {
	const work = argValue("--work");
	const name = argValue("--name") ?? "";
	if (!work) throw new Error("--work is required");
	const root = rootIn(realpathSync(work), name);
	const kb = Number(
		mustRun("/usr/bin/du", ["-sk", root]).trim().split(/\s+/)[0],
	);
	const before = diskFreeKb(work);
	// A record can come back while the root waits for its audit; remove it before the folder goes.
	const removed = unregisterUnder(root).length;
	removeRoot(work, name, root);
	console.log(
		`RAN|clean-root-remove|name=${name} unregistered=${removed} remaining=0 root_kb=${kb} free_before_kb=${before} free_after_kb=${diskFreeKb(work)}`,
	);
}

/** The committed manifest, which must equal the one the repository derives; a trace build ignores the host tools it is about to declare. */
function committedManifest(trace: boolean): DeclaredInputs {
	const committed = JSON.parse(
		readFileSync(join(REPO_ROOT, DECLARED_INPUTS), "utf8"),
	) as DeclaredInputs;
	const strip = (m: DeclaredInputs) =>
		canonicalJson(trace ? { ...m, host_tools: [] } : m);
	if (strip(committed) !== strip(manifestFromRepo(trace)))
		throw new Error(
			`${DECLARED_INPUTS} is stale; run --manifest and review the change`,
		);
	if (!trace && !Array.isArray(committed.host_tools))
		throw new Error(`${DECLARED_INPUTS} declares no host tools`);
	return committed;
}

function main(): void {
	if (process.argv.includes("--manifest")) {
		manifestMode();
		return;
	}
	if (process.argv.includes("--remove")) {
		removeMode();
		return;
	}
	const trace = process.argv.includes("--trace-tools");
	const { name, layout, inputs, canonical } = prepareRoot();
	const committed = committedManifest(trace);
	const env = rootEnv(layout, zigDir());
	const toolchain = toolchainFacts(env);
	checkToolchain(toolchain, committed);
	const freeBefore = diskFreeKb(layout.root);
	if (freeBefore < DISK_FLOOR_KB + 6 * 1024 * 1024)
		throw new Error(
			`host disk: ${Math.round(freeBefore / 1048576)} GiB free; a root needs the 10 GiB floor plus 6 GiB`,
		);
	const userCache = mustRun("/usr/bin/getconf", [
		"DARWIN_USER_CACHE_DIR",
	]).trim();
	const watched = watchedLocations(canonical, REPO_ROOT, userCache);
	const started = Date.now();
	const before = listAll(watched);
	const ctx: Ctx = {
		layout,
		env,
		manifest: committed,
		inputs,
		steps: [],
	};
	const { value: locations, field: unregistered } = buildInRoot(ctx, trace);
	const after = listAll(watched);
	const isolation = isolationRows(watched, before, after, {
		ms: started,
		needles: rootSpellings(layout.root),
	});
	writeFileSync(
		join(layout.logs, "isolation-names.json"),
		JSON.stringify(
			watched.map((w) => ({
				label: w.label,
				changes: listingChanges(
					before.get(w.label) ?? null,
					after.get(w.label) ?? null,
				),
			})),
			null,
			1,
		),
	);
	const failures = isolationFailures(isolation);
	const rootKb = Number(
		mustRun("/usr/bin/du", ["-sk", layout.root]).trim().split(/\s+/)[0],
	);
	const record = {
		declared_inputs_sha256: sha256(canonicalJson(committed)),
		deviations: DEVIATIONS,
		disk: {
			free_after_kb: diskFreeKb(layout.root),
			free_before_kb: freeBefore,
			root_kb: rootKb,
		},
		env_names: [...ENV_NAMES],
		host_tools: trace ? "trace" : committed.host_tools.map((t) => t.name),
		tool_locations: recordableLocations(locations, layout.root),
		evidence: "executed",
		isolation,
		isolation_failures: failures,
		isolation_rule:
			"tool_locations is the positive evidence: each tool names its folders inside the root, or Xcode's own caches inside the per-user cache folder. The operator's caches are listed before and after as counts; on a shared Mac other sessions write them, so a changed entry is judged by content: a file written during the build that holds the root's path fails the run.",
		name,
		steps: ctx.steps,
		toolchain,
		unredirectable: UNREDIRECTABLE,
	};
	// The root keeps its own copy with paths for the audit; the committed one has none.
	writeFileSync(
		join(layout.root, "root.json"),
		JSON.stringify({ ...record, root: layout.root }, null, 1),
	);
	if (failures.length > 0) throw new Error(failures.join("; "));
	// A trace build declares the host tools; the root records come from builds that use them.
	writeOrCheck(
		REPO_ROOT,
		trace
			? [[HOST_TOOLS_TRACE, canonicalJson(traceRecord(ctx))]]
			: [[rootRecordPath(name), canonicalJson(record)]],
		false,
	);
	const unattributed = isolation.filter(
		(r) =>
			r.location !== UNREDIRECTABLE &&
			r.added + r.removed + r.changed > 0 &&
			r.files_naming_root === 0,
	).length;
	console.log(
		`RAN|clean-root|name=${name} steps=${ctx.steps.length} inputs=${committed.files.length} isolation_failures=0 changed_without_root_path=${unattributed} per_user_cache_changed=${isolation.find((r) => r.location === UNREDIRECTABLE)?.changed ?? 0} root_kb=${rootKb} ${unregistered} out=${trace ? HOST_TOOLS_TRACE : rootRecordPath(name)}`,
	);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|clean-root|${(error as Error).message}`);
		process.exit(1);
	}
}
