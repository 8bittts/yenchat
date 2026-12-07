// Audit one built clean root and write its dependency and link maps
// (`_docs/16-rebuild.md` → Clean-root builds and maps).
//
// The audit fails on an absolute path of a checkout, the home folder or the
// other root in the root's products, build logs, dependency files, module
// maps, generated headers, Xcode build description and Zig cache manifests; on
// a symlink that leaves the root; on a search path outside the root and the
// declared toolchain; on a Mach-O file, linked library or prebuilt UUID the
// declared link map does not hold; on a bundle path the declared resource list
// does not hold (or a declared one that is missing); on a task output older
// than its inputs; on a compiled source a fresh build of the declared inputs
// does not have; and, for a root that links libghostty-vt, on a header version
// that differs from the version the linked library reports.
//
// The declared link map and resource list default to the reference release
// (rebuild/captures); the fresh source list is rebuild/build/compiled-sources.json.
//
// Usage: bun scripts/rebuild/25-build-audit.ts --root <root> --other <root> --name <a|b>
//          [--declare-fresh] [--rows] [--vt-slice <slice folder>] [--scratch-only]
// Prints RAN|build-audit|name=<n> findings=0 scanned=<n> machos=<n> ..., or FAIL|build-audit|<reasons> and exit 1.

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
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
	staleSourceFindings,
	symlinkFindings,
	walkRoot,
	zigInputFindings,
} from "./lib/build-audit";
import {
	declaredLinkMap,
	declaredResources,
	engineArchive,
	machoFacts,
	machoFiles,
	swiftPins,
	zigPackages,
} from "./lib/build-maps";
import {
	BUILD_DIR,
	DECLARED_INPUTS,
	type DeclaredInputs,
} from "./lib/build-root";
import { headerLibraryVersion } from "./lib/build-version";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, mustRun, REPO_ROOT } from "./lib/host";

export const FRESH_SOURCES = `${BUILD_DIR}/compiled-sources.json`;
export const DLM_ROWS = "rebuild/rows/dependency-link-map.jsonl";
const OWNER = "_docs/16-rebuild.md";
const BUNDLE = "src/yen-terminal/ghostty/zig-out/YEN.app";
const ENGINE_TREE = "src/yen-terminal/ghostty";

function readJson<T>(path: string): T {
	return JSON.parse(readFileSync(join(REPO_ROOT, path), "utf8")) as T;
}

/** Paths the root must not mention, and toolchain prefixes that may follow the home folder. */
function forbiddenAndAllowed(other: string): {
	forbidden: Forbidden[];
	allowed: string[];
	declared: string[];
	zig: string[];
	userCache: string;
} {
	const common = mustRun("git", ["rev-parse", "--git-common-dir"], {
		cwd: REPO_ROOT,
	}).trim();
	const canonical = dirname(realpathSync(resolve(REPO_ROOT, common)));
	const zigDir = dirname(
		realpathSync(mustRun("/bin/sh", ["-c", "command -v zig"]).trim()),
	);
	const developer = mustRun("xcode-select", ["-p"]).trim();
	const bunDir = dirname(realpathSync(process.execPath));
	return {
		forbidden: [
			{ label: "the worktree", path: REPO_ROOT },
			{ label: "the canonical checkout", path: canonical },
			{ label: "the other root", path: other },
			{ label: "the home folder", path: homedir() },
		],
		// The build description records PATH, which names the declared Zig and Bun folders.
		allowed: [zigDir, bunDir],
		// /usr/lib/swift is the system Swift runtime the Swift driver adds for back-deployment.
		// The cryptex mounts are the read-only system mounts where macOS keeps
		// Xcode's downloaded Metal toolchain; the build passes it as --toolchain-dir.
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
	machos: ReturnType<typeof machoFacts>[];
	compiled: string[];
}

/**
 * The fresh build's compiled Swift sources. --declare-fresh makes this root the fresh one;
 * otherwise the committed list must exist and match its digest, so the check never compares a list with itself.
 */
export function freshSourceList(
	path: string,
	declareFresh: boolean,
	compiled: string[],
): string[] {
	if (declareFresh) return compiled;
	if (!existsSync(path))
		throw new Error(
			`no fresh source list at ${path}; audit a fresh root with --declare-fresh first`,
		);
	const f = JSON.parse(readFileSync(path, "utf8")) as {
		sha256: string;
		sources: string[];
	};
	if (sha256(f.sources.join("\n")) !== f.sha256)
		throw new Error(
			`the fresh source list at ${path} does not match its digest`,
		);
	return f.sources;
}

function runAudit(
	root: string,
	other: string,
	vtSlice: string | null,
	declareFresh: boolean,
): Audit {
	const { files, links } = walkRoot(root);
	const { forbidden, allowed, declared, zig, userCache } =
		forbiddenAndAllowed(other);
	const abs = absolutePathFindings(root, files, [BUNDLE], forbidden, allowed);
	const descriptions = buildDescriptions(root, files);
	const description = descriptions[0];
	if (!description)
		throw new Error("the root holds no Xcode build description");
	const bundle = join(root, BUNDLE);
	const paths = bundlePaths(bundle);
	const machos = machoFiles(bundle, paths).map((p) => machoFacts(bundle, p));
	const artifact = readJson<{ app: { macho: [] } }>(
		"rebuild/captures/reference-artifact.json",
	);
	const resources = declaredResources(
		readFileSync(
			join(REPO_ROOT, "rebuild/captures/reference-artifact-files.jsonl"),
			"utf8",
		),
	);
	const compiled = compiledSwiftSources(root, files);
	const fresh = freshSourceList(
		join(REPO_ROOT, FRESH_SOURCES),
		declareFresh,
		compiled,
	);
	const version = vtSlice
		? headerLibraryVersion(
				join(root, "tmp"),
				join(vtSlice, "Headers"),
				join(vtSlice, "libghostty-vt.a"),
			)
		: null;
	const findings = [
		...abs.findings,
		...symlinkFindings(root, links),
		...foreignHeaderFindings(root, files, ENGINE_TREE),
		...searchPathFindings(root, description, files, {
			read: declared,
			userCache,
		}),
		...zigInputFindings(root, files, zig),
		...linkMapFindings(machos, declaredLinkMap(artifact)),
		...resourceFindings(paths, resources),
		...staleProductFindings(root, description),
		...staleSourceFindings(compiled, fresh),
		...(version?.finding
			? [
					{
						reason: "version-mismatch" as const,
						where: "vt-slice",
						detail: version.finding,
					},
				]
			: []),
	];
	const pathChecks = pathCheckCounts(root, description, files);
	for (const k of [
		"lines_task-store.msgpack",
		"lines_scan",
		"path_args",
		"zig_inputs",
	])
		if (!pathChecks[k])
			throw new Error(`the path checks read no ${k}: the scan set is empty`);
	const record: Row = {
		build_descriptions: descriptions.length,
		path_checks: pathChecks,
		bundle_paths: paths.length,
		compiled_swift_sources: compiled.length,
		declared_resources: resources.length,
		findings,
		links: links.length,
		machos: machos.length,
		reasons: reasonsOf(findings),
		scanned: abs.scanned,
		version_check: version ?? {
			not_applicable:
				"The reference links the engine through YENKit, not libghostty-vt, so no GHOSTTY_VT_VERSION header and library pair exists in this root.",
		},
	};
	return { findings, record, machos, compiled };
}

/** The dependency map: Zig packages, Swift pins, vendored digests and the engine pin. */
function dependencyMap(root: string): Row {
	const manifest = readJson<DeclaredInputs>(DECLARED_INPUTS);
	const resolved = mustRun("/usr/bin/find", [
		join(root, ENGINE_TREE, "macos"),
		"-name",
		"Package.resolved",
		"-not",
		"-path",
		"*/build/*",
	])
		.trim()
		.split("\n")
		.filter((l) => l.length > 0);
	const zmxTree = join(root, "zmx", `zmx-${manifest.zmx.commit}`);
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
		swift_packages: resolved.flatMap((p) => swiftPins(p)),
		vendored: manifest.files
			.filter((f) => f.role === "vendored")
			.map((f) => ({ path: f.name, sha256: f.sha256 })),
		zig_packages_engine: zigPackages(join(root, ENGINE_TREE)),
		zig_packages_zmx: zigPackages(zmxTree),
	};
}

/** A row id for a subject that may hold characters ids do not allow. */
export function rowId(prefix: string, kind: string, subject: string): string {
	const slug = subject
		.replace(/[^A-Za-z0-9.-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 60);
	return `${prefix}-${kind}.${slug}.${sha256(subject).slice(0, 10)}`;
}

function dlmRows(deps: Row, links: Audit["machos"], engine: Row | null): Row[] {
	const rows: Row[] = [];
	const base = { evidence: "executed", owner: OWNER };
	for (const name of deps.zig_packages_engine as string[])
		rows.push({
			...base,
			id: rowId("DLM", "zig.engine", name),
			kind: "zig-package",
			subject: name,
		});
	for (const name of deps.zig_packages_zmx as string[])
		rows.push({
			...base,
			id: rowId("DLM", "zig.zmx", name),
			kind: "zig-package",
			subject: name,
		});
	for (const pin of deps.swift_packages as Row[])
		rows.push({
			...base,
			id: rowId("DLM", "swift", String(pin.identity)),
			kind: "swift-package",
			revision: pin.revision,
			subject: pin.identity,
			version: pin.version,
		});
	for (const v of deps.vendored as Row[])
		rows.push({
			...base,
			id: rowId("DLM", "vendor", String(v.path)),
			kind: "vendored",
			sha256: v.sha256,
			subject: v.path,
		});
	const e = deps.engine as Row;
	rows.push({
		...base,
		archive: engine,
		id: "DLM-engine.pin",
		kind: "engine",
		sha256: e.archive_sha256,
		subject: e.commit,
	});
	for (const m of links)
		rows.push({
			...base,
			archs: m.archs,
			id: rowId("DLM", "macho", m.path),
			kind: "macho",
			linked: m.linked,
			rpaths: m.rpaths,
			subject: m.path,
			uuids: m.uuids,
		});
	return rows;
}

function main(): void {
	const rootArg = argValue("--root");
	const other = argValue("--other");
	const name = argValue("--name") ?? "";
	if (!rootArg || !other || !/^[a-z]$/.test(name))
		throw new Error("--root, --other and --name are required");
	const root = realpathSync(rootArg);
	const vtSlice = argValue("--vt-slice") ?? null;
	const audit = runAudit(
		root,
		other,
		vtSlice,
		process.argv.includes("--declare-fresh"),
	);
	const deps = dependencyMap(root);
	const description = buildDescriptions(root, walkRoot(root).files)[0] ?? "";
	const engine = engineArchive(root, description);
	const record: Row = {
		...audit.record,
		dependency_map: deps,
		engine_archive: engine,
		evidence: "executed",
		link_map: audit.machos,
		name,
	};
	const outputs: [string, string][] = [];
	if (!process.argv.includes("--scratch-only"))
		outputs.push([`${BUILD_DIR}/audit-${name}.json`, canonicalJson(record)]);
	if (process.argv.includes("--declare-fresh"))
		outputs.push([
			FRESH_SOURCES,
			canonicalJson({
				from_root: name,
				sha256: sha256(audit.compiled.join("\n")),
				sources: audit.compiled,
			}),
		]);
	if (process.argv.includes("--rows"))
		outputs.push([
			DLM_ROWS,
			canonicalJsonl(dlmRows(deps, audit.machos, engine)),
		]);
	writeOrCheck(REPO_ROOT, outputs, false);
	const receipt = `name=${name} scanned=${Object.values(audit.record.scanned as Record<string, number>).reduce((a, b) => a + b, 0)} links=${audit.record.links} machos=${audit.machos.length} bundle_paths=${audit.record.bundle_paths} compiled=${audit.compiled.length} path_args=${(audit.record.path_checks as Record<string, number>).path_args} zig_inputs=${(audit.record.path_checks as Record<string, number>).zig_inputs} zig_packages=${(deps.zig_packages_engine as string[]).length}+${(deps.zig_packages_zmx as string[]).length}`;
	if (audit.findings.length > 0) {
		for (const f of audit.findings)
			console.error(`FINDING|${f.reason}|${f.where}|${f.detail}`);
		console.error(
			`FAIL|build-audit|${receipt} findings=${audit.findings.length} reasons=${reasonsOf(audit.findings).join(",")}`,
		);
		process.exit(1);
	}
	console.log(`RAN|build-audit|${receipt} findings=0`);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|build-audit|${(error as Error).message}`);
		process.exit(1);
	}
}
