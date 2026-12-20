// Audit the candidate clean root and run its negative controls
// (`_docs/16-rebuild.md` → Clean-root builds and maps → Candidate root).
//
// The audit applies the checks of `25-build-audit.ts` to a root that
// `86-candidate-root.ts` built: no path of a checkout, the home folder or a
// reference root in products, logs, dependency files, module maps,
// generated headers, the Xcode build description or Zig cache manifests; no
// symlink out of the root; no path argument outside the root and the
// declared toolchain; every Mach-O file and linked library in the reference
// release's link map; every bundle path in its resource list or an engine
// theme that `yen-app/engine-share.json` declares; no output older than its inputs; no compiled source outside the admission plan; and every
// engine header copy a byte copy of the engine's `include/` file.
// A vendored binary's UUIDs are judged against the root's input copy, whose
// digest must be the pin of the commit the root built; every other prebuilt
// copy against the release link map (`lib/build-maps.ts` candidateLinkMap).
//
// Usage:
//   bun scripts/rebuild/87-candidate-audit.ts --root <root-c> --other <root> [--other <root>]
//     [--scratch-only]
//   bun scripts/rebuild/87-candidate-audit.ts --root <root-c> --other <root> --controls --vt-header <file>
//   bun scripts/rebuild/87-candidate-audit.ts --root <root-c> --other <root> --toolchain-uuids --host-app <YEN.app>
//     Write rebuild/build/candidate/toolchain-uuids.json from the candidate
//     root and the tracked host build (54 ReleaseLocal) of the same tree:
//     each copied Mach-O file whose UUID differs from the release's, which
//     must have the same UUIDs in both builds (lib/toolchain-uuids.ts).
// Prints RAN|candidate-audit|... findings=0, or FAIL|candidate-audit|... reasons=<r,...> and exit 1.

import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson, type Row, sha256 } from "../lib/rebuild-data";
import { lastOrder, loadPlan } from "./53-tracked-host";
import { buildEnv, toolsFolder, xcodebuildArgs } from "./54-tracked-build";
import { unregisterUnder } from "./lib/app-registration";
import {
	type AuditFinding,
	absolutePathFindings,
	buildDescriptions,
	bundlePaths,
	compiledSwiftSources,
	type Forbidden,
	foreignHeaderFindings,
	linkMapFindings,
	pathCheckCounts,
	reasonsOf,
	resourceFindings,
	searchPathFindings,
	staleProductFindings,
	symlinkFindings,
	walkRoot,
	zigInputFindings,
} from "./lib/build-audit";
import {
	candidateLinkMap,
	declaredLinkMap,
	declaredResources,
	engineArchive,
	machoFacts,
	machoFiles,
	swiftPins,
	zigPackages,
} from "./lib/build-maps";
import {
	commitVendorPins,
	DECLARED_INPUTS,
	type DeclaredInputs,
	digestTree,
	rootVendoredMap,
	vendoredPinsSha256,
} from "./lib/build-root";
import { guardedStep } from "./lib/build-steps";
import { addedThemes } from "./lib/bundled-themes";
import {
	CANDIDATE_AUDIT,
	CANDIDATE_CONTROLS,
	candidateHeaderFindings,
	compiledSwiftAll,
	debugMapFacts,
	planSourceFindings,
} from "./lib/candidate-root-audit";
import {
	CANDIDATE_TOOLCHAIN,
	canonicalCheckout,
	HOST_BUNDLE,
	HOST_WORK,
} from "./lib/candidate-root-build";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, mustRun, REPO_ROOT } from "./lib/host";
import type { Toolchain } from "./lib/toolchain-cause";
import {
	TOOLCHAIN_UUIDS,
	type ToolchainUuids,
	toolchainUuidMap,
	toolchainUuidRecord,
} from "./lib/toolchain-uuids";

const ENGINE_TREE = "src/yen-terminal/ghostty";
const RESOLVED =
	"src/yen-app/YEN.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved";

function readJson<T>(path: string): T {
	return JSON.parse(readFileSync(join(REPO_ROOT, path), "utf8")) as T;
}

/** Every value of a repeated flag. */
function argValues(flag: string): string[] {
	const out: string[] = [];
	process.argv.forEach((a, i) => {
		const v = process.argv[i + 1];
		if (a === flag && v) out.push(v);
	});
	return out;
}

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
			...others.map((path) => ({ label: "a reference root", path })),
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
 * The vendor pins of the commit the root built, read from git objects; the
 * root's record must name the same pins, or the audit stops.
 */
function rootVendorPins(root: string): [string, string][] {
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
	return pins;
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

/** The reference toolchain of the release link map and the candidate's pinned toolchain. */
function auditToolchains(): { reference: Toolchain; host: Toolchain } {
	const t = readJson<{
		toolchain: { xcode: { build: string }; sdk: { build: string } };
	}>("rebuild/reference.json").toolchain;
	return {
		reference: { xcode_build: t.xcode.build, sdk_build: t.sdk.build },
		host: {
			xcode_build: CANDIDATE_TOOLCHAIN.xcode_build,
			sdk_build: CANDIDATE_TOOLCHAIN.sdk_build,
		},
	};
}

/** The Mach-O facts of a built YEN.app. */
function bundleMachos(bundle: string): ReturnType<typeof machoFacts>[] {
	return machoFiles(bundle, bundlePaths(bundle)).map((p) =>
		machoFacts(bundle, p),
	);
}

/** Write the toolchain UUID cause from the candidate root and the tracked host build. */
function toolchainUuidsMode(root: string, hostApp: string): void {
	const artifact = readJson<{ app: { macho: [] } }>(
		"rebuild/captures/reference-artifact.json",
	);
	const vendored = candidateLinkMap(
		declaredLinkMap(artifact),
		rootVendorPins(root),
		(path) => vendoredCopy(root, path),
	);
	const toolchains = auditToolchains();
	const record = toolchainUuidRecord({
		declared: vendored.declared,
		candidate: bundleMachos(join(root, HOST_BUNDLE)),
		trackedHost: bundleMachos(hostApp),
		reference: toolchains.reference,
		host: toolchains.host,
	});
	writeOrCheck(REPO_ROOT, [[TOOLCHAIN_UUIDS, canonicalJson(record)]], false);
	console.log(
		`RAN|candidate-audit|toolchain-uuids paths=${Object.keys(record.paths).length} out=${TOOLCHAIN_UUIDS}`,
	);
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
	vendored: ReturnType<typeof candidateLinkMap>;
} {
	const bundle = join(root, HOST_BUNDLE);
	const paths = bundlePaths(bundle);
	const machos = machoFiles(bundle, paths).map((p) => machoFacts(bundle, p));
	const artifact = readJson<{ app: { macho: [] } }>(
		"rebuild/captures/reference-artifact.json",
	);
	const released = declaredResources(
		readFileSync(
			join(REPO_ROOT, "rebuild/captures/reference-artifact-files.jsonl"),
			"utf8",
		),
	);
	const resources = [
		...released,
		...addedThemes(REPO_ROOT, released).map((t) => t.path),
	];
	const plan = loadPlan(join(root, "src"));
	const vendored = candidateLinkMap(
		declaredLinkMap(artifact),
		rootVendorPins(root),
		(path) => vendoredCopy(root, path),
	);
	const toolchain = toolchainUuidMap(
		vendored.declared,
		existsSync(join(REPO_ROOT, TOOLCHAIN_UUIDS))
			? readJson<ToolchainUuids>(TOOLCHAIN_UUIDS)
			: null,
		auditToolchains(),
	);
	return {
		machos,
		vendored,
		findings: [
			...symlinkFindings(root, links),
			...foreignHeaderFindings(root, files, ENGINE_TREE),
			...candidateHeaderFindings(root, files, ENGINE_TREE),
			...searchPathFindings(root, description, files, {
				read: scope.declared,
				userCache: scope.userCache,
			}),
			...zigInputFindings(root, files, scope.zig),
			...vendored.findings,
			...toolchain.findings,
			...linkMapFindings(machos, toolchain.declared),
			...resourceFindings(paths, resources),
			...staleProductFindings(root, description),
			...planSourceFindings(
				compiledSwiftAll(root, files),
				plan.plan,
				lastOrder(plan.admission),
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
	const description = buildDescriptions(root, files)[0];
	if (!description)
		throw new Error("the root holds no Xcode build description");
	const { findings, machos, vendored } = checksOf(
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
	const compiled = compiledSwiftSources(root, files);
	return {
		findings,
		record: {
			build_descriptions: buildDescriptions(root, files).length,
			bundle_paths: bundlePaths(join(root, HOST_BUNDLE)).length,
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
			engine_archive: engineArchive(root, description),
		},
	};
}

/** The dependency map: Zig packages, Swift pins, vendored digests and the engine pin. */
function dependencyMap(root: string): Row {
	const manifest = readJson<DeclaredInputs>(DECLARED_INPUTS);
	return {
		engine: {
			archive_sha256: manifest.engine.archive_sha256,
			baseline: readFileSync(
				join(root, "src/yen-terminal/.ghostty-baseline"),
				"utf8",
			)
				.split("\n")
				.find((l) => l.startsWith("upstream_commit=")),
			commit: manifest.engine.commit,
		},
		swift_packages: swiftPins(join(root, RESOLVED)),
		// What the root shipped, proven against its commit's pins; not the manifest's reference pins.
		vendored: rootVendoredMap(
			rootVendorPins(root),
			digestTree(join(root, "src", VENDOR_DIR)),
		),
		zig_packages_engine: zigPackages(join(root, ENGINE_TREE)),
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
	vtHeader: string,
): void {
	const header = join(root, PRODUCTS, "include/yen.h");
	const keep = join(root, "tmp", "yen.h.keep");
	const time = statSync(header).mtime;
	control(
		results,
		{
			name: "header-from-other-build",
			change:
				"the engine header the host compiles against is replaced by the libghostty-vt header of the release source",
			expected: "foreign-header",
		},
		audit,
		() => {
			copyFileSync(header, keep);
			copyFileSync(vtHeader, header);
			// The engine header's own time, so only its content differs (not stale-product).
			utimesSync(header, time, time);
		},
		() => {
			copyFileSync(keep, header);
			utimesSync(header, time, time);
			rmSync(keep);
		},
	);
	const resource = join(
		root,
		HOST_BUNDLE,
		"Contents/Resources/rebuild-undeclared.txt",
	);
	control(
		results,
		{
			name: "undeclared-resource",
			change:
				"a file the declared resource list does not hold is added to the bundle",
			expected: "undeclared-resource",
		},
		audit,
		() => writeFileSync(resource, "not declared\n"),
		() => rmSync(resource, { force: true }),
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
 * An incremental host build with HEADER_SEARCH_PATHS in a reference root.
 * Xcode keeps the setting in build.db and rewrites the dependency-scan files,
 * so the undo puts back an APFS clone of the whole DerivedData folder taken
 * before the build; the control's log goes to the work folder, outside the
 * root the audit reads.
 */
function settingControl(
	results: ControlResult[],
	root: string,
	other: string,
	audit: () => string[],
): void {
	const work = join(root, HOST_WORK);
	const dd = join(work, "dd");
	const outside = dirname(root);
	const keep = join(outside, "control-dd-keep");
	if (existsSync(keep)) throw new Error(`${keep} exists from an earlier run`);
	const args = xcodebuildArgs(work, "ReleaseLocal", "build");
	args[args.indexOf("-project") + 1] = join(root, "src/yen-app/YEN.xcodeproj");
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
				"an incremental host build sets HEADER_SEARCH_PATHS to a folder in a reference root",
			// Xcode records the setting in the new build description and build.db
			// (absolute-path) and passes it to the tasks as -I (search-path).
			expected: "absolute-path,search-path",
		},
		audit,
		() => {
			mkdirSync(join(outside, "control-logs"), { recursive: true });
			const cp = spawnSync("/bin/cp", ["-cRp", dd, keep]);
			if (cp.status !== 0) throw new Error(`cp -cRp exited ${cp.status}`);
			guardedStep("control-injected-setting", "/usr/bin/xcodebuild", args, {
				cwd: work,
				env: buildEnv(work, toolsFolder(work, join(root, "src"))),
				logs: join(outside, "control-logs"),
				marker: /\*\* BUILD SUCCEEDED \*\*/,
			});
		},
		() => {
			unregisterUnder(root);
			if (existsSync(keep)) {
				rmSync(dd, { recursive: true, force: true });
				renameSync(keep, dd);
			}
			unregisterUnder(root);
			unregisterUnder(outside);
		},
	);
}

function controlsMode(root: string, others: string[]): void {
	const vtHeader = argValue("--vt-header");
	if (!vtHeader || !existsSync(vtHeader))
		throw new Error("--vt-header <the libghostty-vt header> is required");
	const other = others[0];
	if (!other) throw new Error("--other is required");
	const audit = () => auditReasons(root, others);
	const baseline = audit();
	if (baseline.length > 0)
		throw new Error(
			`the root fails the audit before any control: ${baseline.join(",")}`,
		);
	mkdirSync(join(root, "tmp"), { recursive: true });
	const results: ControlResult[] = [];
	fileControls(results, root, audit, vtHeader);
	settingControl(results, root, other, audit);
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
	const hostApp = argValue("--host-app");
	if (process.argv.includes("--toolchain-uuids")) {
		if (!hostApp)
			throw new Error("--host-app <the tracked host YEN.app> is required");
		toolchainUuidsMode(root, realpathSync(hostApp));
	} else if (process.argv.includes("--controls")) controlsMode(root, others);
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
