// Compare two clean roots of the reference file by file, and run the
// build-side negative controls on one root (`_docs/16-rebuild.md` →
// Clean-root builds and maps).
//
// Only one built root fits on disk, so --record writes a root's bundle and zmx
// as a per-file manifest in the work folder (outside the root), before the
// root is removed; --compare then compares two manifests and writes every
// differing file and why (rebuild/build/root-compare.json).
//
// --controls: each control changes the root in one way, runs the whole audit
// (25-build-audit.ts) and requires it to fail for the expected reason, then
// undoes the change. Two controls build: a removed overlay source (two
// incremental build-release.sh --local builds), which also measures whether a
// deletion reaches the generated mirror, and a build setting that names the
// other root (an incremental xcodebuild), last because Xcode's build.db keeps
// that setting (rebuild/build/controls.json). Control logs go to the work
// folder, so a later audit does not read them.
//
// --rows writes the CRB rows from the two committed records.
//
// Usage: bun scripts/rebuild/26-root-compare.ts --work <dir> --name <a> --record
//        bun scripts/rebuild/26-root-compare.ts --work <dir> --compare
//        bun scripts/rebuild/26-root-compare.ts --work <dir> --name <a> --other-name <b> --controls --vt-header <vt.h>
//        bun scripts/rebuild/26-root-compare.ts --rows [--check]
// Prints RAN|root-record|..., RAN|root-compare|..., RAN|build-controls|... or RAN|clean-root-rows|..., or FAIL and exit 1.

import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { canonicalJson, canonicalJsonl, type Row } from "../lib/rebuild-data";
import { rowId } from "./25-build-audit";
import type { Reason } from "./lib/build-audit";
import {
	type BundleEntry,
	bundleManifest,
	compareManifests,
} from "./lib/build-compare";
import { BUILD_DIR, layoutOf, rootEnv, rootIn } from "./lib/build-root";
import { fileSha, guardedStep } from "./lib/build-steps";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, mustRun, REPO_ROOT } from "./lib/host";

export const COMPARE_RECORD = `${BUILD_DIR}/root-compare.json`;
export const CONTROLS_RECORD = `${BUILD_DIR}/controls.json`;
export const CRB_ROWS = "rebuild/rows/clean-root-builds.jsonl";
const OWNER = "_docs/16-rebuild.md";

interface CompareRecord {
	differing: { path: string; kind: string; why: string }[];
	zmx: { equal: boolean; why: string };
}

interface ControlsRecord {
	controls: { name: string; expected: string; reasons: string[] }[];
	removed_source: Row;
}

/**
 * One row per build-side control (did the audit fail for its reason) and per
 * file that differs between the two roots after signatures are removed, from
 * the committed records.
 */
export function crbRows(
	compare: CompareRecord,
	controls: ControlsRecord,
): Row[] {
	const rows: Row[] = [];
	for (const c of controls.controls)
		rows.push({
			evidence: "executed",
			id: rowId("CRB", "control", c.name),
			kind: "control",
			observed: c.reasons.length > 0 ? c.reasons.join(",") : "passed",
			owner: OWNER,
			result: c.reasons.includes(c.expected) ? "failed-as-expected" : "missed",
			subject: c.name,
			why: `expected ${c.expected}`,
		});
	for (const d of compare.differing)
		rows.push({
			evidence: "executed",
			id: rowId("CRB", "difference", d.path),
			kind: "difference",
			observed: d.kind,
			owner: OWNER,
			result: "differs",
			subject: d.path,
			why: d.why,
		});
	rows.push({
		evidence: "executed",
		id: "CRB-difference.zmx",
		kind: "difference",
		observed: "zmx",
		owner: OWNER,
		result: compare.zmx.equal ? "equal" : "differs",
		subject: "out/zmx",
		why: compare.zmx.why,
	});
	return rows;
}

function rowsMode(check: boolean): void {
	const read = <T>(p: string) =>
		JSON.parse(readFileSync(join(REPO_ROOT, p), "utf8")) as T;
	const rows = crbRows(
		read<CompareRecord>(COMPARE_RECORD),
		read<ControlsRecord>(CONTROLS_RECORD),
	);
	const stale = writeOrCheck(
		REPO_ROOT,
		[[CRB_ROWS, canonicalJsonl(rows)]],
		check,
	);
	if (check && stale > 0) throw new Error(`stale=${stale}`);
	console.log(
		`RAN|clean-root-rows|rows=${rows.length} ${check ? "stale=0" : `written=${stale}`}`,
	);
}
const ENGINE = "src/yen-terminal/ghostty";
const BUNDLE = `${ENGINE}/zig-out/YEN.app`;

interface RootManifest {
	name: string;
	bundle: BundleEntry[];
	zmx: { sha256: string; embeds_root: boolean };
}

function manifestPath(work: string, name: string): string {
	return join(work, `bundle-${name}.json`);
}

/** Record one root's bundle and zmx in the work folder, outside the root. */
function record(work: string, name: string): void {
	const root = rootIn(work, name);
	const scratch = join(root, "tmp");
	const bundle = bundleManifest(join(root, "out/YEN.app"), root, scratch);
	const zmx = join(root, "out/zmx");
	const data = readFileSync(zmx);
	const manifest: RootManifest = {
		name,
		bundle,
		zmx: {
			sha256: fileSha(zmx),
			embeds_root: [root, root.replace(/^\/private/, "")].some((r) =>
				data.includes(Buffer.from(r)),
			),
		},
	};
	writeFileSync(manifestPath(work, name), JSON.stringify(manifest));
	console.log(
		`RAN|root-record|name=${name} paths=${bundle.length} machos=${bundle.filter((e) => e.type === "macho").length} zmx_embeds_root=${manifest.zmx.embeds_root ? 1 : 0}`,
	);
}

function compare(work: string): void {
	const read = (n: string) =>
		JSON.parse(readFileSync(manifestPath(work, n), "utf8")) as RootManifest;
	const a = read("a");
	const b = read("b");
	const result = compareManifests(a.bundle, b.bundle);
	const zmxEqual = a.zmx.sha256 === b.zmx.sha256;
	const embeds = a.zmx.embeds_root || b.zmx.embeds_root;
	const out = {
		...result,
		evidence: "executed",
		method:
			"Each root's bundle is recorded before the root is removed: each Mach-O file by the digest of a scratch copy after codesign --remove-signature, with its UUIDs; each _CodeSignature/CodeResources is set aside; every other file by its digest, and a property list also as JSON, so a differing one names its keys.",
		zmx: {
			equal: zmxEqual,
			why: zmxEqual
				? "byte-identical"
				: embeds
					? "differs; zmx embeds its own root's absolute path"
					: "differs, and neither copy holds its root's path",
		},
	};
	writeOrCheck(REPO_ROOT, [[COMPARE_RECORD, canonicalJson(out)]], false);
	console.log(
		`RAN|root-compare|paths=${result.paths} compared=${result.files_compared} equal=${result.equal} differing=${result.differing.length} signature_files=${result.signature_files.length} zmx_equal=${zmxEqual ? 1 : 0}`,
	);
}

// ---------------------------------------------------------------- controls

interface ControlResult {
	name: string;
	change: string;
	expected: Reason;
	reasons: string[];
	build: string | null;
}

/** The whole audit of root a; returns the reasons it failed for (none when it passed). */
function auditReasons(a: string, b: string): string[] {
	const r = spawnSync(
		"bun",
		[
			join(REPO_ROOT, "scripts/rebuild/25-build-audit.ts"),
			"--root",
			a,
			"--other",
			b,
			"--name",
			"a",
			"--scratch-only",
		],
		{ encoding: "utf8", cwd: REPO_ROOT },
	);
	const text = `${r.stdout ?? ""}${r.stderr ?? ""}`;
	if (r.status === 0) {
		if (!/^RAN\|build-audit\|.* findings=0$/m.test(text))
			throw new Error("the audit passed without its receipt");
		return [];
	}
	const m = /^FAIL\|build-audit\|.* reasons=(\S+)$/m.exec(text);
	if (!m?.[1])
		throw new Error(`the audit failed without reasons: ${text.slice(-400)}`);
	return m[1].split(",");
}

function control(
	results: ControlResult[],
	spec: Omit<ControlResult, "reasons" | "build">,
	a: string,
	b: string,
	apply: () => string | null,
	undo: () => void,
): void {
	let build: string | null = null;
	try {
		build = apply();
		const reasons = auditReasons(a, b);
		results.push({ ...spec, reasons, build });
	} finally {
		undo();
	}
}

/** Copy a file back and give it the modification time it had before the control. */
function restore(keep: string, path: string, mtime: Date): void {
	copyFileSync(keep, path);
	utimesSync(path, mtime, mtime);
}

function fileControls(
	results: ControlResult[],
	a: string,
	b: string,
	vtHeader: string,
): void {
	const resource = join(a, BUNDLE, "Contents/Resources/rebuild-undeclared.txt");
	control(
		results,
		{
			name: "undeclared-resource",
			change:
				"a file the declared resource list does not hold is added to the bundle",
			expected: "undeclared-resource",
		},
		a,
		b,
		() => {
			writeFileSync(resource, "not declared\n");
			return null;
		},
		() => rmSync(resource, { force: true }),
	);
	const sparkle = join(
		a,
		BUNDLE,
		"Contents/Frameworks/Sparkle.framework/Versions/B/Sparkle",
	);
	const keep = join(a, "tmp", "Sparkle.keep");
	const sparkleTime = statSync(sparkle).mtime;
	control(
		results,
		{
			name: "stale-framework",
			change:
				"the embedded Sparkle binary is replaced by the copy of another Sparkle version that tools/sparkle holds",
			expected: "link-map-uuid",
		},
		a,
		b,
		() => {
			copyFileSync(sparkle, keep);
			copyFileSync(
				join(
					a,
					"src/tools/sparkle/Sparkle Test App.app/Contents/Frameworks/Sparkle.framework/Versions/B/Sparkle",
				),
				sparkle,
			);
			return null;
		},
		() => restore(keep, sparkle, sparkleTime),
	);
	const header = join(a, ENGINE, "macos/build/ReleaseLocal/include/yen.h");
	const headerKeep = join(a, "tmp", "yen.h.keep");
	const headerTime = statSync(header).mtime;
	control(
		results,
		{
			name: "header-from-other-build",
			change:
				"the engine header the app compiles against is replaced by the libghostty-vt header of the offline rebuild",
			expected: "foreign-header",
		},
		a,
		b,
		() => {
			copyFileSync(header, headerKeep);
			copyFileSync(vtHeader, header);
			return null;
		},
		() => restore(headerKeep, header, headerTime),
	);
	const link = join(a, ENGINE, "macos/build/other-root-link");
	control(
		results,
		{
			name: "symlink-into-other-root",
			change:
				"a symlink to the other root's output folder is added under the build products",
			expected: "symlink-leaves-root",
		},
		a,
		b,
		() => {
			symlinkSync(join(b, "out"), link);
			return null;
		},
		() => rmSync(link, { force: true }),
	);
}

/** An incremental xcodebuild of the app target with a header search path in the other root. */
function injectedSettingControl(
	results: ControlResult[],
	a: string,
	b: string,
	ctx: { env: NodeJS.ProcessEnv; logs: string },
): void {
	const before = new Set(
		mustRun("/bin/ls", [join(a, ENGINE, "macos/build/XCBuildData")]).split(
			"\n",
		),
	);
	control(
		results,
		{
			name: "build-setting-names-other-root",
			change:
				"an incremental xcodebuild of the YEN target sets HEADER_SEARCH_PATHS to a folder in the other root",
			expected: "search-path",
		},
		a,
		b,
		() =>
			guardedStep(
				"control-injected-setting",
				"xcodebuild",
				[
					"-target",
					"YEN",
					"-configuration",
					"ReleaseLocal",
					"-arch",
					"arm64",
					`HEADER_SEARCH_PATHS=$(inherited) ${join(b, "include")}`,
				],
				{
					cwd: join(a, ENGINE, "macos"),
					env: ctx.env,
					logs: ctx.logs,
					marker: /\*\* BUILD SUCCEEDED \*\*/,
				},
			),
		() => {
			// The audit reads the newest build description; set the injected one aside.
			const dir = join(a, ENGINE, "macos/build/XCBuildData");
			for (const name of mustRun("/bin/ls", [dir]).split("\n"))
				if (name && !before.has(name))
					rmSync(join(dir, name), { recursive: true, force: true });
		},
	);
}

const PROBE = "yen-terminal/overlays/macos/Sources/App/RebuildStaleProbe.swift";
const PROBE_MIRROR = PROBE.replace(
	"yen-terminal/overlays/",
	"yen-terminal/ghostty/",
);

/**
 * Add an overlay source and build, remove it and build again (both
 * build-release.sh --local). Records whether the mirror kept the file and
 * whether the compiler still read it, then requires the audit to fail with
 * stale-source.
 */
function removedSourceControl(
	results: ControlResult[],
	a: string,
	b: string,
	ctx: { env: NodeJS.ProcessEnv; logs: string },
): Row {
	const src = join(a, "src");
	const local = (label: string) =>
		guardedStep(
			label,
			"/bin/bash",
			[
				join(src, "yen-terminal/customizations/build-release.sh"),
				"--local",
				"--skip-vendor",
			],
			{
				cwd: src,
				env: ctx.env,
				logs: ctx.logs,
				marker: /^BUILD COMPLETE \(local\)$/m,
			},
		);
	writeFileSync(
		join(src, PROBE),
		'enum RebuildStaleProbe {\n\tstatic let name = "RebuildStaleProbe"\n}\n',
	);
	const added = local("control-source-added");
	const listed = (text: string) => text.includes("RebuildStaleProbe.swift");
	const fileLists = () =>
		mustRun("/usr/bin/find", [
			join(a, ENGINE, "macos/build"),
			"-name",
			"*.SwiftFileList",
		])
			.split("\n")
			.filter((p) => p.length > 0)
			.map((p) => readFileSync(p, "utf8"))
			.join("\n");
	const compiledAfterAdd = listed(fileLists());
	rmSync(join(src, PROBE));
	const fact: Row = {
		added_build: added,
		compiled_after_add: compiledAfterAdd,
	};
	control(
		results,
		{
			name: "removed-source",
			change:
				"an overlay Swift file is added and built, then removed from the overlays and built again with build-release.sh --local",
			expected: "stale-source",
		},
		a,
		b,
		() => {
			const marker = local("control-source-removed");
			fact.mirror_keeps_file = existsSync(join(src, PROBE_MIRROR));
			fact.compiled_after_remove = listed(fileLists());
			return marker;
		},
		() => {
			rmSync(join(src, PROBE_MIRROR), { force: true });
		},
	);
	return fact;
}

function controls(
	a: string,
	b: string,
	opts: { vtHeader: string; logs: string },
): void {
	const results: ControlResult[] = [];
	const baseline = auditReasons(a, b);
	if (baseline.length > 0)
		throw new Error(
			`root a fails the audit before any control: ${baseline.join(",")}`,
		);
	fileControls(results, a, b, opts.vtHeader);
	const zig = realpathSync(mustRun("/bin/sh", ["-c", "command -v zig"]).trim());
	mkdirSync(opts.logs, { recursive: true });
	const ctx = {
		env: rootEnv(layoutOf(a), zig.replace(/\/zig$/, "")),
		logs: opts.logs,
	};
	const removed = removedSourceControl(results, a, b, ctx);
	injectedSettingControl(results, a, b, ctx);
	const failedAsExpected = results.filter((r) =>
		r.reasons.includes(r.expected),
	);
	const record = {
		baseline_reasons: baseline,
		controls: results,
		evidence: "executed",
		removed_source: removed,
	};
	writeOrCheck(REPO_ROOT, [[CONTROLS_RECORD, canonicalJson(record)]], false);
	if (failedAsExpected.length !== results.length)
		throw new Error(
			`controls that did not fail for their reason: ${results
				.filter((r) => !r.reasons.includes(r.expected))
				.map((r) => `${r.name} (${r.reasons.join(",") || "passed"})`)
				.join("; ")}`,
		);
	console.log(
		`RAN|build-controls|controls=${results.length} failed_as_expected=${failedAsExpected.length} mirror_keeps_removed_file=${removed.mirror_keeps_file ? 1 : 0} compiled_after_remove=${removed.compiled_after_remove ? 1 : 0}`,
	);
}

function main(): void {
	if (process.argv.includes("--rows")) {
		rowsMode(process.argv.includes("--check"));
		return;
	}
	const workArg = argValue("--work");
	if (!workArg) throw new Error("--work <dir> is required");
	const work = realpathSync(workArg);
	if (process.argv.includes("--compare")) {
		compare(work);
		return;
	}
	const name = argValue("--name") ?? "";
	if (process.argv.includes("--record")) {
		record(work, name);
		return;
	}
	if (process.argv.includes("--controls")) {
		const vt = argValue("--vt-header");
		if (!vt || !existsSync(vt))
			throw new Error("--vt-header <vt.h> is required");
		const other = rootIn(work, argValue("--other-name") ?? "");
		controls(rootIn(work, name), other, {
			vtHeader: vt,
			logs: join(work, `control-logs-${name}`),
		});
		return;
	}
	throw new Error("--record, --compare, --controls or --rows is required");
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|root-compare|${(error as Error).message}`);
		process.exit(1);
	}
}
