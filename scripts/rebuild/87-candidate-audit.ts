// Audit the candidate clean root and run its negative controls
// (`_docs/16-rebuild.md` → Clean-root builds and maps → Candidate root).
//
// The audit reads a root that `86-candidate-root.ts` built: no path of a
// checkout, the home folder or another root in products, logs, dependency
// files, module maps, generated headers, the Xcode build description or Zig
// cache manifests; no symlink out of the root; no path argument outside the root and the
// declared toolchain; every linked library macOS's own or in the bundle; no
// output older than its inputs; no compiled source outside the host's plan;
// and every engine header copy a byte copy of the engine's `include/` file.
// In a root without the engine, the files and the link of the released library
// must be the pinned release's.
// A vendored binary's UUIDs are judged against the root's input copy, whose
// digest must be the pin of the commit the root built (`lib/build-maps.ts`
// vendoredCopies). Which files the bundle holds is judged by the release's
// own gates in `08-candidate-gates.ts`.
//
// Usage:
//   bun scripts/rebuild/87-candidate-audit.ts --root <root-c> --other <root> [--other <root>]
//     [--scratch-only]
//   bun scripts/rebuild/87-candidate-audit.ts --root <root-c> --other <root> --controls --vt-header <file>
//     (a root without the engine takes no --vt-header)
// Prints RAN|candidate-audit|... findings=0, or FAIL|candidate-audit|... reasons=<r,...> and exit 1.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson, type Row, sha256 } from "../lib/rebuild-data";
import { catalogTargets, loadPlan } from "./53-tracked-host";
import { buildEnv, toolsFolder, xcodebuildArgs } from "./54-tracked-build";
import { unregisterUnder } from "./lib/app-registration";
import {
	type AuditFinding,
	absolutePathFindings,
	buildDescriptions,
	bundlePaths,
	type Forbidden,
	foreignHeaderFindings,
	linkFindings,
	pathCheckCounts,
	reasonsOf,
	searchPathFindings,
	staleProductFindings,
	symlinkFindings,
	walkRoot,
	zigInputFindings,
} from "./lib/build-audit";
import {
	engineArchive,
	machoFacts,
	machoFiles,
	swiftPins,
	vendoredCopies,
	zigPackages,
} from "./lib/build-maps";
import {
	commitEnginePin,
	commitVendorPins,
	digestTree,
	rootVendoredMap,
	vendoredPinsSha256,
} from "./lib/build-root";
import { guardedStep } from "./lib/build-steps";
import {
	BUILT_TARGETS,
	CANDIDATE_AUDIT,
	CANDIDATE_CONTROLS,
	candidateHeaderFindings,
	compiledSwiftAll,
	debugMapFacts,
	engineHeaderControl,
	type HeaderControl,
	libraryAuditFindings,
	linkedLibrary,
	releasedHeaderControl,
	releasedPin,
	sourceListFindings,
} from "./lib/candidate-root-audit";
import {
	bundleDigest,
	canonicalCheckout,
	HOST_BUNDLE,
	HOST_WORK,
} from "./lib/candidate-root-build";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, argValues, mustRun, REPO_ROOT } from "./lib/host";
import { shaderLibrary, shaderSlice } from "./lib/shader-library";
import { expectedSwift, trackedSources } from "./lib/tracked-host";
import { STATIC_DIR } from "./lib/vt-pin";
import { staticLink } from "./lib/vt-static";

const ENGINE_TREE = "src/yen-terminal/ghostty";
const RESOLVED =
	"src/yen-app/YEN.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved";

interface Scope {
	forbidden: Forbidden[];
	allowed: string[];
	declared: string[];
	zig: string[];
	userCache: string;
}

/** Paths the root must not mention, and the toolchain folders it may. */
function scopeOf(others: string[]): Scope {
	const zigDir = dirname(
		realpathSync(mustRun("/bin/sh", ["-c", "command -v zig"]).trim()),
	);
	const developer = mustRun("xcode-select", ["-p"]).trim();
	const bunDir = dirname(realpathSync(process.execPath));
	return {
		forbidden: [
			{ label: "the worktree", path: REPO_ROOT },
			{ label: "the canonical checkout", path: canonicalCheckout() },
			...others.map((path) => ({ label: "another root", path })),
			{ label: "the home folder", path: homedir() },
		],
		allowed: [zigDir, bunDir],
		declared: [
			developer,
			zigDir,
			"/Library/Developer/CommandLineTools",
			"/usr/lib/swift",
			"/var/run/com.apple.security.cryptexd/mnt",
		],
		zig: [zigDir, developer],
		userCache: mustRun("getconf", ["DARWIN_USER_CACHE_DIR"]).trim(),
	};
}

interface Audit {
	findings: AuditFinding[];
	record: Row;
}

/** The vendored folder of the fetched source, where 86 places the inputs it checked. */
const VENDOR_DIR = "yen-terminal/customizations/vendor";

/**
 * The commit the root built and its vendor pins, read from git objects; the
 * root's record must name the same pins, or the audit stops.
 */
function rootPins(root: string): {
	commit: string;
	vendored: [string, string][];
} {
	const record = JSON.parse(readFileSync(join(root, "root.json"), "utf8")) as {
		commit?: string;
		vendored_pins_sha256?: string;
	};
	if (!record.commit) throw new Error("the root's record names no commit");
	const pins = commitVendorPins(REPO_ROOT, record.commit);
	if (record.vendored_pins_sha256 !== vendoredPinsSha256(pins))
		throw new Error(
			"the root's record names other vendored pins than its commit's baselines",
		);
	return { commit: record.commit, vendored: pins };
}

/** The root's input copy of a vendored binary (path under the vendor folder), or null. */
function vendoredCopy(root: string, path: string) {
	const dir = join(root, "src", VENDOR_DIR);
	if (!existsSync(join(dir, path))) return null;
	return {
		sha256: sha256(readFileSync(join(dir, path))),
		uuids: machoFacts(dir, path).uuids,
	};
}

function checksOf(
	root: string,
	files: string[],
	links: string[],
	description: string,
	scope: Scope,
): {
	findings: AuditFinding[];
	machos: ReturnType<typeof machoFacts>[];
	vendored: ReturnType<typeof vendoredCopies>;
	/** Every Swift source the compiler read. */
	compiled: string[];
	/** Every path of the bundle. */
	paths: string[];
} {
	const bundle = join(root, HOST_BUNDLE);
	const paths = bundlePaths(bundle);
	const machos = machoFiles(bundle, paths).map((p) => machoFacts(bundle, p));
	const src = join(root, "src");
	const expected = expectedSwift(
		trackedSources(src),
		catalogTargets(loadPlan(src).model),
	);
	const vendored = vendoredCopies(machos, rootPins(root).vendored, (path) =>
		vendoredCopy(root, path),
	);
	const library = releasedPin(root);
	const compiled = compiledSwiftAll(root, files);
	return {
		machos,
		vendored,
		compiled,
		paths,
		findings: [
			...symlinkFindings(root, links),
			...foreignHeaderFindings(root, files, ENGINE_TREE),
			...candidateHeaderFindings(root, files, ENGINE_TREE),
			...(library ? libraryAuditFindings(root, description, library) : []),
			...searchPathFindings(root, description, files, {
				read: scope.declared,
				userCache: scope.userCache,
			}),
			...zigInputFindings(root, files, scope.zig),
			...vendored.findings,
			...linkFindings(machos, paths),
			...staleProductFindings(root, description),
			...sourceListFindings(
				compiled,
				BUILT_TARGETS.flatMap((t) => expected.get(t) ?? []),
			),
		],
	};
}

function runAudit(root: string, scope: Scope): Audit {
	const { files, links } = walkRoot(root);
	const abs = absolutePathFindings(
		root,
		files,
		[HOST_BUNDLE],
		scope.forbidden,
		scope.allowed,
		["logs/", `${HOST_WORK}/logs/`],
	);
	const descriptions = buildDescriptions(root, files);
	const description = descriptions[0];
	if (!description)
		throw new Error("the root holds no Xcode build description");
	const { findings, machos, vendored, compiled, paths } = checksOf(
		root,
		files,
		links,
		description,
		scope,
	);
	findings.unshift(...abs.findings);
	const pathChecks = pathCheckCounts(root, description, files);
	for (const k of [
		"lines_task-store.msgpack",
		"lines_scan",
		"path_args",
		"zig_inputs",
	])
		if (!pathChecks[k])
			throw new Error(`the path checks read no ${k}: the scan set is empty`);
	return {
		findings,
		record: {
			build_descriptions: descriptions.length,
			bundle_manifest_sha256: bundleDigest(join(root, HOST_BUNDLE)),
			bundle_paths: paths.length,
			compiled_swift_sources: compiled.length,
			debug_map: debugMapFacts(
				join(root, HOST_BUNDLE, "Contents/MacOS/yen"),
				root,
			),
			findings,
			links: links.length,
			link_map: machos,
			machos: machos.length,
			path_checks: pathChecks,
			reasons: reasonsOf(findings),
			scanned: abs.scanned,
			dependency_map: dependencyMap(root),
			vendored_copies: vendored.accepted,
			engine_archive: releasedPin(root)
				? linkedLibrary(root, description)
				: engineArchive(root, description),
		},
	};
}

/** The dependency map: Zig packages, Swift pins, vendored digests and the engine pin. */
function dependencyMap(root: string): Row {
	const pins = rootPins(root);
	const library = releasedPin(root);
	return {
		...(library
			? { library: library.macos }
			: {
					engine: commitEnginePin(REPO_ROOT, pins.commit),
					zig_packages_engine: zigPackages(join(root, ENGINE_TREE)),
				}),
		swift_packages: swiftPins(join(root, RESOLVED)),
		// What the root shipped, proven against its commit's pins.
		vendored: rootVendoredMap(
			pins.vendored,
			digestTree(join(root, "src", VENDOR_DIR)),
		),
	};
}

function receipt(record: Row): string {
	const scanned = Object.values(
		record.scanned as Record<string, number>,
	).reduce((a, b) => a + b, 0);
	const checks = record.path_checks as Record<string, number>;
	return `scanned=${scanned} links=${record.links} machos=${record.machos} bundle_paths=${record.bundle_paths} compiled=${record.compiled_swift_sources} path_args=${checks.path_args} zig_inputs=${checks.zig_inputs}`;
}

function auditMode(root: string, others: string[]): void {
	const audit = runAudit(root, scopeOf(others));
	const record = { ...audit.record, evidence: "executed" };
	if (audit.findings.length > 0) {
		for (const f of audit.findings)
			console.error(`FINDING|${f.reason}|${f.where}|${f.detail}`);
		console.error(
			`FAIL|candidate-audit|${receipt(record)} findings=${audit.findings.length} reasons=${reasonsOf(audit.findings).join(",")}`,
		);
		process.exit(1);
	}
	if (!process.argv.includes("--scratch-only"))
		writeOrCheck(REPO_ROOT, [[CANDIDATE_AUDIT, canonicalJson(record)]], false);
	console.log(`RAN|candidate-audit|${receipt(record)} findings=0`);
}

// ---------------------------------------------------------------- controls

interface ControlResult {
	name: string;
	change: string;
	/** The reasons, joined by commas in sorted order, the control must fail for. */
	expected: string;
	reasons: string[];
	/** Each finding as `<reason> <root-relative path>`. */
	findings: string[];
}

/** The findings of the last audit run, as `<reason> <root-relative path>`. */
let lastFindings: string[] = [];

/** The whole audit as a separate run; the reasons it failed for, none when it passed. */
function auditReasons(root: string, others: string[]): string[] {
	const r = spawnSync(
		"bun",
		[
			join(REPO_ROOT, "scripts/rebuild/87-candidate-audit.ts"),
			"--root",
			root,
			...others.flatMap((o) => ["--other", o]),
			"--scratch-only",
		],
		{ encoding: "utf8", cwd: REPO_ROOT, maxBuffer: 256 * 1024 * 1024 },
	);
	const text = `${r.stdout ?? ""}${r.stderr ?? ""}`;
	lastFindings = [
		...new Set(
			[...text.matchAll(/^FINDING\|([^|]+)\|([^|]+)\|/gm)].map(
				(m) => `${m[1]} ${m[2]}`,
			),
		),
	].sort();
	if (r.status === 0) {
		if (!/^RAN\|candidate-audit\|.* findings=0$/m.test(text))
			throw new Error("the audit passed without its receipt");
		return [];
	}
	const m = /^FAIL\|candidate-audit\|.* reasons=(\S+)$/m.exec(text);
	if (!m?.[1])
		throw new Error(`the audit failed without reasons: ${text.slice(-400)}`);
	return m[1].split(",");
}

function control(
	results: ControlResult[],
	spec: Omit<ControlResult, "reasons" | "findings">,
	audit: () => string[],
	apply: () => void,
	undo: () => void,
): void {
	try {
		apply();
		const reasons = audit();
		results.push({ ...spec, reasons, findings: lastFindings });
	} finally {
		undo();
	}
}

const PRODUCTS = `${HOST_WORK}/dd/Build/Products/ReleaseLocal`;

function fileControls(
	results: ControlResult[],
	root: string,
	audit: () => string[],
	header: HeaderControl,
): void {
	control(
		results,
		{
			name: "header-from-other-build",
			change: header.change,
			expected: "foreign-header",
		},
		audit,
		header.apply,
		header.undo,
	);
	const link = join(root, PRODUCTS, "checkout-link");
	control(
		results,
		{
			name: "symlink-into-checkout",
			change:
				"a symlink to the worktree's engine mirror is added under the build products",
			expected: "symlink-leaves-root",
		},
		audit,
		() => symlinkSync(join(REPO_ROOT, "yen-terminal/ghostty"), link),
		() => rmSync(link, { force: true }),
	);
}

/**
 * Run `steps` with an APFS clone of `dir` at `keep`, and put the clone back in
 * its place whether they return or throw.
 */
export function withClone(dir: string, keep: string, steps: () => void): void {
	if (existsSync(keep)) throw new Error(`${keep} exists from an earlier run`);
	const cp = spawnSync("/bin/cp", ["-cRp", dir, keep]);
	if (cp.status !== 0) {
		rmSync(keep, { recursive: true, force: true });
		throw new Error(`cp -cRp exited ${cp.status}`);
	}
	try {
		steps();
	} finally {
		rmSync(dir, { recursive: true, force: true });
		renameSync(keep, dir);
	}
}

/** The arguments with which the root's own build ran. */
export function hostArgs(root: string, work: string): string[] {
	const pin = releasedPin(root);
	const src = join(root, "src");
	if (pin) {
		const shader = join(
			src,
			"yen-vt/YenShader.xcframework",
			shaderSlice,
			shaderLibrary,
		);
		const link = staticLink(join(work, STATIC_DIR), pin.version, shader);
		return xcodebuildArgs(work, "ReleaseLocal", "build", undefined, link);
	}
	const args = xcodebuildArgs(work, "ReleaseLocal", "build");
	args[args.indexOf("-project") + 1] = join(src, "yen-app/YEN.xcodeproj");
	return args;
}

/**
 * An incremental host build with HEADER_SEARCH_PATHS in another root.
 * Xcode keeps the setting in build.db and rewrites the dependency-scan files,
 * so it runs inside `withClone` of the whole DerivedData folder; the control's
 * log goes to the work folder, outside the root the audit reads.
 */
function settingControl(
	results: ControlResult[],
	root: string,
	other: string,
	audit: () => string[],
): void {
	const work = join(root, HOST_WORK);
	const outside = dirname(root);
	const args = hostArgs(root, work);
	args.splice(
		args.length - 1,
		0,
		`HEADER_SEARCH_PATHS=$(inherited) ${join(other, "include")}`,
	);
	control(
		results,
		{
			name: "build-setting-names-other-root",
			change:
				"an incremental host build sets HEADER_SEARCH_PATHS to a folder in another root",
			// Xcode records the setting in the new build description and build.db
			// (absolute-path) and passes it to the tasks as -I (search-path).
			expected: "absolute-path,search-path",
		},
		audit,
		() => {
			mkdirSync(join(outside, "control-logs"), { recursive: true });
			guardedStep("control-injected-setting", "/usr/bin/xcodebuild", args, {
				cwd: work,
				env: buildEnv(work, toolsFolder(work, join(root, "src"))),
				logs: join(outside, "control-logs"),
				marker: /\*\* BUILD SUCCEEDED \*\*/,
			});
		},
		() => unregisterUnder(root),
	);
}

function vtHeader(): string {
	const header = argValue("--vt-header");
	if (!header || !existsSync(header))
		throw new Error("--vt-header <the libghostty-vt header> is required");
	return header;
}

function controlsMode(root: string, others: string[]): void {
	const other = others[0];
	if (!other) throw new Error("--other is required");
	const header = releasedPin(root)
		? releasedHeaderControl(root)
		: engineHeaderControl(root, PRODUCTS, vtHeader());
	const audit = () => auditReasons(root, others);
	const baseline = audit();
	if (baseline.length > 0)
		throw new Error(
			`the root fails the audit before any control: ${baseline.join(",")}`,
		);
	mkdirSync(join(root, "tmp"), { recursive: true });
	const results: ControlResult[] = [];
	fileControls(results, root, audit, header);
	try {
		withClone(
			join(root, HOST_WORK, "dd"),
			join(dirname(root), "control-dd-keep"),
			() => settingControl(results, root, other, audit),
		);
	} finally {
		unregisterUnder(root);
		unregisterUnder(dirname(root));
	}
	const after = audit();
	const wrong = results.filter((r) => r.reasons.join(",") !== r.expected);
	writeOrCheck(
		REPO_ROOT,
		[
			[
				CANDIDATE_CONTROLS,
				canonicalJson({
					after_reasons: after,
					baseline_reasons: baseline,
					bundle_manifest_sha256: bundleDigest(join(root, HOST_BUNDLE)),
					controls: results,
					evidence: "executed",
					rule: "Each control must fail the whole audit for its expected reason and no other, and the audit must pass again once the control is undone.",
				}),
			],
		],
		false,
	);
	if (wrong.length > 0 || after.length > 0)
		throw new Error(
			`controls that did not fail for their reason alone: ${wrong.map((r) => `${r.name} (${r.reasons.join(",") || "passed"})`).join("; ") || "none"}; after=${after.join(",") || "pass"}`,
		);
	console.log(
		`RAN|candidate-controls|controls=${results.length} failed_as_expected=${results.length} after=pass`,
	);
}

function main(): void {
	const rootArg = argValue("--root");
	const others = argValues("--other");
	if (!rootArg || others.length === 0)
		throw new Error("--root and at least one --other are required");
	const root = realpathSync(rootArg);
	if (process.argv.includes("--controls")) controlsMode(root, others);
	else auditMode(root, others);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|candidate-audit|${(error as Error).message}`);
		process.exit(1);
	}
}
