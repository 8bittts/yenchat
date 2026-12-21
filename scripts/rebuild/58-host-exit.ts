// The Phase 3 exit check (`_docs/16-rebuild.md` → Phase 3 exit check): one
// `HEX` row per requirement of the exit text, each proven from committed
// records or open with the run it needs.
//
// Usage:
//   bun scripts/rebuild/58-host-exit.ts [--check]
//   bun scripts/rebuild/58-host-exit.ts --signatures --work <54 work folder>
//   bun scripts/rebuild/58-host-exit.ts --control test-file --work <folder> --file <path> [--config Debug]
//   bun scripts/rebuild/58-host-exit.ts --control plist-key --work <folder> --key <key>
//   bun scripts/rebuild/58-host-exit.ts --menu-edit --work <folder> --from <title> --to <title>
//
// Without a mode flag the script reads committed data only, so --check runs
// offline. --signatures reads the code signatures of the host bundle the work
// folder holds and of the reference bundle with `codesign -d`. --control runs
// one named removal and records the exit check's failure on it: test-file
// reads the compiled test list of a `54 --drop-test` build, and plist-key
// removes one key from the host's Info.plist authority for one incremental
// ReleaseLocal build through 54 and restores the file. --menu-edit changes one
// menu title in the overlay's main menu for one incremental ReleaseLocal
// build through 54, restores it, and records what the bundle holds. The
// running verify copy row reads `verify_copy` in the runs file. No mode
// launches or executes anything inside a bundle.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { isRetiredRow } from "../lib/rebuild-decisions";
import { universeFiles } from "./37-admission-order";
import { lastOrder, loadPlan } from "./53-tracked-host";
import {
	compiledSwift,
	DROP_FILE,
	type DropBuild,
	type FullBuild,
	HOST_BUILD_FILE,
} from "./54-tracked-build";
import {
	DIFFERENCES_FILE,
	evaluate as evaluateBundle,
	type Recorded,
	SNAPSHOT_FILE,
	type Snapshot,
	type StructureDelta,
	toolchainCauseFindings,
	toolchainWrittenOut,
} from "./57-host-bundle";
import { offlineVerdict } from "./100-offline-matrix";
import { writeChecked } from "./lib/checked-write";
import { argValue, REPO_ROOT } from "./lib/host";
import {
	admissionCount,
	INFO_PLIST,
	MATRIX_SETS,
	type MatrixRow,
	matrixSummary,
	plistFindings,
	TEST_TARGETS,
	testListFindings,
	unplannedFiles,
	vtRuleFindings,
} from "./lib/host-exit";
import {
	ALIGN_DOCS,
	OWNER_DOC as DOCS_OWNER,
	docFindings,
	PUBLIC_SURFACES,
} from "./lib/host-exit-docs";
import {
	type CodeItem,
	codeItems,
	readBundle,
	type SignCause,
	signDifferences,
	signFindings,
} from "./lib/host-exit-sign";
import {
	type HostInputs,
	hostInputs,
	inputsProblem,
	workInputs,
} from "./lib/host-inputs";
import { OFFLINE_RECORD } from "./lib/offline-matrix";
import { restoreOnSignal } from "./lib/scratch-restore";
import type { ToolchainCause } from "./lib/toolchain-cause";
import {
	ENGINE_FILE,
	ENGINE_SHARE_FILE,
	type EngineDecl,
	engineFindings,
	expectedSwift,
	GROUPS,
	REF_TREE,
} from "./lib/tracked-host";

export const RUNS_FILE = "rebuild/tracked/host-exit-runs.json";
export const CAUSES_FILE = "rebuild/tracked/signature-causes.json";
export const RECORD_FILE = "rebuild/tracked/host-exit.json";
export const ROWS_FILE = "rebuild/rows/host-exit.jsonl";
const OWNER = "_docs/16-rebuild.md";
const REFERENCE_BUNDLE = `${REF_TREE}/zig-out/YEN.app`;
const HOST_APP = (config: string) => `dd/Build/Products/${config}/YEN.app`;
/** The host's Info.plist authority (`rebuild/tracked/project-model.json`, INFOPLIST_FILE). */
export const PLIST_AUTHORITY = "yen-app/inherited/macos/YEN-Info.plist";
/** The overlay's main menu, compiled in place by the host. */
export const MENU_SOURCE =
	"yen-terminal/overlays/macos/Sources/App/MainMenu.xib";
const MENU_GENERATED = `${REF_TREE}/macos/Sources/App/MainMenu.xib`;
const MENU_NIB = "Contents/Resources/MainMenu.nib";

export interface TestControl {
	file: string;
	configuration: string;
	marker: string | null;
	compiled: Record<string, number>;
	exit_lines: string[];
}

export interface PlistControl {
	key: string;
	receipt: string[];
	exit_lines: string[];
	restored: boolean;
}

export interface MenuEdit {
	file: string;
	from: string;
	to: string;
	receipt: string[];
	/** One run's wall time in seconds; a ballpark, its limiter not measured. */
	wall_seconds: number;
	runs: number;
	timing_limiter: string;
	nib_has_new_title: boolean;
	nib_has_old_title: boolean;
	generated_menu_unchanged: boolean;
	engine_files_verified: number;
	engine_unchanged: boolean;
	restored: boolean;
}

/** One launched verify copy, named by path suffix so the record holds no home path. */
export interface VerifyCopySide {
	bundle_id: string;
	executable: string;
	text_suffix: string;
	title: string;
	settings: string;
	home: string;
	config_path: string;
}

/** The guest observation of the menu-edit copy and the drop copy. */
export interface VerifyCopy {
	baseline: string;
	clone: string;
	setup_sheet: string;
	menu_edit: VerifyCopySide;
	drop: VerifyCopySide;
}

export interface Runs {
	signatures?: {
		built_at: { host: string; reference: string };
		/** The host inputs the host bundle was built from (54's stamp). */
		host_inputs?: HostInputs | undefined;
		host: CodeItem[];
		reference: CodeItem[];
	};
	test_file?: TestControl;
	plist_key?: PlistControl;
	menu_edit?: MenuEdit;
	verify_copy?: VerifyCopy;
}

function readJson<T>(root: string, path: string): T {
	return JSON.parse(readFileSync(join(root, path), "utf8")) as T;
}

function readJsonl<T>(root: string, path: string): T[] {
	return readFileSync(join(root, path), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as T);
}

function readRuns(root: string): Runs {
	return existsSync(join(root, RUNS_FILE))
		? readJson<Runs>(root, RUNS_FILE)
		: {};
}

function writeRuns(update: Partial<Runs>): void {
	const runs = { ...readRuns(REPO_ROOT), ...update };
	writeChecked(RUNS_FILE, canonicalJson(runs));
}

// ---------------------------------------------------------------------------
// Offline pieces the rows read

/** The committed Debug build-for-testing lists. */
function testBuild(root: string): Map<string, string[]> {
	const builds = readJson<{ builds: FullBuild[] }>(
		root,
		HOST_BUILD_FILE,
	).builds;
	const b = builds.find(
		(x) => x.configuration === "Debug" && x.action === "build-for-testing",
	);
	if (!b)
		throw new Error(`${HOST_BUILD_FILE}: no Debug build-for-testing build`);
	return new Map(Object.entries(b.compiled));
}

function expectedTests(root: string): Map<string, string[]> {
	const loaded = loadPlan(root);
	return expectedSwift(loaded.plan, lastOrder(loaded.admission));
}

/** The compiled lists with one file taken out, as a build without it would give. */
export function withoutFile(
	lists: Map<string, string[]>,
	file: string,
): Map<string, string[]> {
	return new Map([...lists].map(([t, l]) => [t, l.filter((p) => p !== file)]));
}

function snapshotPlist(root: string): {
	host: Record<string, string>;
	reference: Record<string, string>;
} {
	const snap = readJson<Snapshot>(root, SNAPSHOT_FILE);
	const keys = (list: Snapshot["host"]) =>
		list.find((e) => e.path === INFO_PLIST)?.plist_keys ?? {};
	return { host: keys(snap.host), reference: keys(snap.reference) };
}

function recordedDifferences(root: string): Recorded[] {
	return toolchainWrittenOut(
		readJson<{ differences: Recorded[] }>(root, DIFFERENCES_FILE).differences,
	);
}

/** Each matrix set's rows, read as the fields the summary needs. */
export function matrixSets(root: string): Map<string, MatrixRow[]> {
	return new Map(
		MATRIX_SETS.map((s) => [
			s,
			readJsonl<MatrixRow>(root, `rebuild/rows/${s}.jsonl`).filter(
				(r) => !isRetiredRow(r as unknown as Row),
			),
		]),
	);
}

// ---------------------------------------------------------------------------
// Rows

export interface HexRow extends Row {
	id: string;
	requirement: string;
	status: "proven" | "open";
	evidence: string;
	checks: string[];
	records: string[];
	facts: Record<string, unknown>;
	findings: string[];
	open_run: string | null;
	who: string | null;
}

export function hex(
	key: string,
	requirement: string,
	fields: Partial<HexRow> & { findings: string[] },
): HexRow {
	const proven = fields.open_run == null && fields.findings.length === 0;
	return {
		id: `HEX-${key}`,
		owner: OWNER,
		requirement,
		status: proven ? "proven" : "open",
		evidence: fields.evidence ?? "executed",
		checks: fields.checks ?? [],
		records: fields.records ?? [],
		facts: fields.facts ?? {},
		findings: fields.findings,
		open_run: fields.open_run ?? null,
		who: fields.who ?? null,
	};
}

const CHECK = "scripts/rebuild/58-host-exit.ts --check";

const RERECORD =
	"Build the host from this tree and record again: bun scripts/rebuild/54-tracked-build.ts --work <scratch> --through all --config ReleaseLocal --action build --clean, then bun scripts/rebuild/57-host-bundle.ts --snapshot --work <scratch> and bun scripts/rebuild/58-host-exit.ts --signatures --work <scratch>.";
const RERECORD_WHO =
	"A session that may build through 54-tracked-build.ts: no window opens, and the build needs 16 GiB of free disk.";

/**
 * The fields of a row that rests on a recorded bundle: the host inputs its
 * record names, and, when they are not this tree's, the build to record. A
 * record from other sources proves nothing about this tree, so its row is
 * open; it is not a failure, because only a build can close it.
 */
function bound(
	recorded: HostInputs | undefined,
	current: HostInputs,
): { facts: Record<string, unknown>; open: Partial<HexRow> } {
	const problem = inputsProblem(recorded, current);
	return {
		facts: {
			host_inputs: recorded?.sha256 ?? null,
			host_inputs_current: problem === null,
		},
		open: problem
			? { open_run: `${problem}. ${RERECORD}`, who: RERECORD_WHO }
			: {},
	};
}

/** What a recorded menu edit lacks to prove a build with no overlay step and no engine rebuild. */
export function menuFindings(m: MenuEdit | undefined): string[] {
	if (!m) return [`${RUNS_FILE}: no menu edit run`];
	const findings: string[] = [];
	if (
		!m.receipt.some((l) => l.startsWith("RAN|tracked-build|ReleaseLocal build"))
	)
		findings.push("menu edit: no passing 54 receipt");
	if (!m.nib_has_new_title)
		findings.push("menu edit: the built nib lacks the new title");
	if (!m.generated_menu_unchanged)
		findings.push(
			"menu edit: the generated tree's main menu changed, so an overlay step ran",
		);
	if (!m.engine_unchanged || m.engine_files_verified === 0)
		findings.push("menu edit: the engine artifact was not verified unchanged");
	if (!m.restored) findings.push("menu edit: the source was not restored");
	return findings;
}

function menuRow(runs: Runs): HexRow {
	const m = runs.menu_edit;
	const findings = menuFindings(m);
	return hex(
		"menu-edit-build",
		"Make a visible menu edit in the tracked host, built without applying app overlays or rebuilding the engine.",
		{
			findings,
			checks: [CHECK],
			records: [RUNS_FILE],
			facts: m
				? {
						file: m.file,
						from: m.from,
						to: m.to,
						wall_seconds: m.wall_seconds,
						runs: m.runs,
						timing_limiter: m.timing_limiter,
					}
				: {},
		},
	);
}

/** A fresh and an incremental drop build must each succeed without compiling the dropped source. */
export function dropFindings(builds: DropBuild[]): string[] {
	const findings: string[] = [];
	for (const mode of ["fresh", "incremental"]) {
		const b = builds.find((x) => x.mode === mode);
		if (!b) findings.push(`${DROP_FILE}: no ${mode} drop build`);
		else if (b.compiled_in.length > 0 || !b.marker?.includes("SUCCEEDED"))
			findings.push(
				`${DROP_FILE}: the ${mode} build still compiled ${b.path} or failed`,
			);
	}
	return findings;
}

function dropRow(root: string): HexRow {
	const builds = readJson<{ builds: DropBuild[] }>(root, DROP_FILE).builds;
	const findings = dropFindings(builds);
	return hex(
		"source-removal-build",
		"Remove a Swift source in the tracked host, built without applying app overlays or rebuilding the engine.",
		{
			findings,
			checks: [CHECK, "scripts/rebuild/54-tracked-build.ts --drop"],
			records: [DROP_FILE],
			facts: {
				path: builds[0]?.path ?? null,
				modes: builds.map((b) => b.mode),
			},
		},
	);
}

const VERIFY_BUNDLE = "com.yenchat.yenverify";
const VERIFY_EXECUTABLE = "yenverify";
const MENU_COPY_SUFFIX =
	"verify-menu-edit/YENVerify.app/Contents/MacOS/yenverify";
const DROP_COPY_SUFFIX = "verify-drop/YENVerify.app/Contents/MacOS/yenverify";

const VERIFY_OPEN =
	"Build the host ReleaseLocal bundle with the edit and with the removal (58 --menu-edit as recorded, 54 --drop), make each a com.yenchat.yenverify copy with scripts/manual/18-make-verify-copy.sh semantics, launch it with YEN_CONFIG_PATH and HOME redirected into a scratch fixture home, and observe the menu title and whether Settings is enabled.";

function copySideFindings(
	label: string,
	side: VerifyCopySide | undefined,
	want: { title: string; settings: string; suffix: string },
): string[] {
	if (!side) return [`verify copy: no ${label} observation`];
	const findings: string[] = [];
	if (side.bundle_id !== VERIFY_BUNDLE)
		findings.push(`verify copy: ${label} bundle id is not ${VERIFY_BUNDLE}`);
	if (side.executable !== VERIFY_EXECUTABLE)
		findings.push(
			`verify copy: ${label} executable is not ${VERIFY_EXECUTABLE}`,
		);
	if (side.text_suffix !== want.suffix)
		findings.push(`verify copy: ${label} text suffix is not the verify copy`);
	if (side.title !== want.title)
		findings.push(`verify copy: ${label} title is not the recorded menu title`);
	if (side.settings !== want.settings)
		findings.push(`verify copy: ${label} Settings is not ${want.settings}`);
	if (side.home !== "scratch" || side.config_path !== "scratch")
		findings.push(
			`verify copy: ${label} home or config is not a scratch fixture`,
		);
	return findings;
}

/** What a recorded guest observation lacks to prove the two running verify copies. */
export function verifyCopyFindings(runs: Runs): string[] {
	const v = runs.verify_copy;
	const menu = runs.menu_edit;
	if (!v) return [`${RUNS_FILE}: no verify copy observation`];
	if (!menu) return [`${RUNS_FILE}: no menu edit run`];
	const findings = [
		...copySideFindings("menu edit", v.menu_edit, {
			title: menu.to,
			settings: "enabled",
			suffix: MENU_COPY_SUFFIX,
		}),
		...copySideFindings("drop", v.drop, {
			title: menu.from,
			settings: "disabled",
			suffix: DROP_COPY_SUFFIX,
		}),
	];
	if (v.baseline !== "stopped")
		findings.push("verify copy: the baseline guest was not left stopped");
	if (v.clone !== "deleted")
		findings.push("verify copy: the disposable guest was not deleted");
	if (v.setup_sheet !== "not-answered")
		findings.push("verify copy: the welcome sheet was answered");
	return findings;
}

function runningCopyRow(runs: Runs): HexRow {
	const findings = verifyCopyFindings(runs);
	const observed = findings.length === 0 ? runs.verify_copy : undefined;
	return hex(
		"running-verify-copy",
		"Demonstrate the menu edit and the source removal in a running verify copy.",
		observed
			? {
					findings,
					evidence: "executed",
					checks: [CHECK],
					records: [RUNS_FILE],
					facts: {
						menu_title: observed.menu_edit.title,
						menu_settings: observed.menu_edit.settings,
						drop_title: observed.drop.title,
						drop_settings: observed.drop.settings,
					},
				}
			: {
					findings,
					evidence: "unverified",
					checks: [CHECK],
					records: [RUNS_FILE],
					open_run: VERIFY_OPEN,
					who: "The operator, on the operator's screen with the operator's agreement, or a guest run (17-guest-evaluation.ts) once a guest can show a window.",
				},
	);
}

function matrixRow(root: string): HexRow {
	const sets = matrixSets(root);
	const offline = offlineVerdict(root);
	const s = matrixSummary(
		sets,
		new Set([...offline.both, ...offline.recorded]),
	);
	return hex(
		"matrix-non-vt-rows",
		"Run every matrix row that does not depend on the VT backend against both builds on the same engine.",
		{
			findings: [...vtRuleFindings(sets), ...offline.findings],
			evidence: "source-inspected",
			checks: [CHECK, "scripts/rebuild/100-offline-matrix.ts --check"],
			records: [
				...MATRIX_SETS.map((x) => `rebuild/rows/${x}.jsonl`),
				OFFLINE_RECORD,
			],
			facts: {
				...s,
				answered_by_a_record: offline.recorded.length,
				offline_test_reads_no_product: offline.noProduct.length,
			},
			open_run:
				"Offline rows: done by 100-offline-matrix.ts, except the rows it counts as reading no product file and the row of the live site. Native rows: bun scripts/rebuild/54-tracked-build.ts --work <scratch> --through all --config Debug --action build-for-testing --clean, then xcodebuild test-without-building -project yen-app/YEN.xcodeproj -scheme YEN -destination platform=macOS,arch=arm64 -derivedDataPath <scratch>/dd with the 54 environment, and the reference lanes of 50-native-lanes.ts; signed-app, human and hardware rows run in the verify copy.",
			who: "The operator: native tests start the test host on the operator's screen and need the operator's agreement; no agent ran them.",
		},
	);
}

/** Which bundle row a 57 finding belongs to; a finding no pattern names goes to the resource-path row. */
const BUNDLE_PARTS: [string, RegExp][] = [
	["diff-info-plist", /plist:/],
	["diff-app-intents", /Metadata\.appintents/],
	[
		"diff-linked-libraries",
		/content:.*(\/MacOS\/|\/bin\/|\.framework\/Versions\/)/,
	],
];

/**
 * Paths of one kind that the comparison leaves neither equal nor equal under
 * a rule, and a kind with no path at all, so an empty list cannot pass.
 */
export function unsettledFindings(
	results: Map<string, string>,
	paths: string[],
	what: string,
): string[] {
	if (paths.length === 0) return [`no ${what} recorded`];
	return paths
		.filter((p) => results.get(p) !== "equal" && results.get(p) !== "rule")
		.map((p) => `${p}: neither equal nor equal under a rule`);
}

/** A recorded toolchain cause, the App Intents paths it lists, and what 57 finds against it. */
export interface ToolchainSettlement {
	cause: string;
	paths: string[];
	findings: string[];
}

export function settlementOf(
	key: string,
	cause: ToolchainCause,
	findings: string[],
): ToolchainSettlement {
	return { cause: key, paths: Object.keys(cause.json).sort(), findings };
}

/**
 * The App Intents paths the comparison leaves neither equal nor equal under a
 * rule. The candidate builds with another toolchain than the reference
 * bundle, so a path is also accepted when a toolchain cause lists it and 57
 * finds nothing against that cause; the row names each cause it rests on.
 */
export function appIntentsFindings(
	results: Map<string, string>,
	paths: string[],
	settled: ToolchainSettlement[],
): { findings: string[]; rests_on: { cause: string; paths: string[] }[] } {
	const findings = unsettledFindings(results, paths, "App Intents path");
	const out: string[] = [];
	const rests = new Map<string, string[]>();
	for (const f of findings) {
		const path = f.replace(/: neither equal nor equal under a rule$/, "");
		const s = settled.find((x) => x.paths.includes(path));
		if (!s || f === path) out.push(f);
		else if (s.findings.length > 0)
			out.push(
				`${path}: the toolchain cause ${s.cause} does not hold (${s.findings.length} finding${s.findings.length === 1 ? "" : "s"})`,
			);
		else rests.set(s.cause, [...(rests.get(s.cause) ?? []), path]);
	}
	return {
		findings: out,
		rests_on: [...rests].map(([cause, p]) => ({ cause, paths: p.sort() })),
	};
}

/**
 * The Mach-O paths whose linked libraries are not shown equal. A path the
 * comparison settles is equal. A path with a recorded structure difference
 * is equal in its libraries when that difference names none; the difference
 * itself, and whether its cause names it, is 57's finding.
 */
export function libraryFindings(
	results: Map<string, string>,
	paths: string[],
	deltas: Record<string, StructureDelta>,
): string[] {
	if (paths.length === 0) return ["no Mach-O path recorded"];
	const out: string[] = [];
	for (const p of paths) {
		const result = results.get(p);
		if (result === "equal" || result === "rule") continue;
		const libraries = deltas[p]?.libraries;
		if (!deltas[p]) out.push(`${p}: neither equal nor equal under a rule`);
		else if (libraries)
			out.push(
				`${p}: the linked libraries differ (${libraries.only_host.length} only in the host, ${libraries.only_reference.length} only in the reference)`,
			);
	}
	return out;
}

/** Each recorded toolchain cause with what 57 finds against it. */
function toolchainSettlements(
	root: string,
	snap: Snapshot,
): ToolchainSettlement[] {
	return readJson<{ differences: Recorded[] }>(
		root,
		DIFFERENCES_FILE,
	).differences.flatMap((r) =>
		r.toolchain
			? [
					settlementOf(
						r.key,
						r.toolchain,
						toolchainCauseFindings(root, snap, [r]),
					),
				]
			: [],
	);
}

export function bundlePart(finding: string): string {
	return (
		BUNDLE_PARTS.find(([, re]) => re.test(finding))?.[0] ??
		"diff-resource-paths"
	);
}

function bundleRows(
	root: string,
	current: HostInputs,
	deltasOver?: Record<string, StructureDelta>,
): HexRow[] {
	const { record, findings } = evaluateBundle(root);
	const snap = readJson<Snapshot>(root, SNAPSHOT_FILE);
	const tie = bound(snap.host_inputs, current);
	const hbn = readJsonl<{ path: string; result: string; causes: string[] }>(
		root,
		"rebuild/rows/host-bundle.jsonl",
	);
	const results = new Map(hbn.map((r) => [r.path, r.result]));
	const macho = snap.host.filter((e) => e.type === "macho").map((e) => e.path);
	const intents = [...results.keys()].filter((p) =>
		p.includes("/Metadata.appintents/"),
	);
	const own = (id: string) => findings.filter((f) => bundlePart(f) === id);
	const intentsJudged = appIntentsFindings(
		results,
		intents,
		toolchainSettlements(root, snap),
	);
	const records = [
		SNAPSHOT_FILE,
		DIFFERENCES_FILE,
		"rebuild/tracked/host-bundle.json",
		"rebuild/rows/host-bundle.jsonl",
	];
	const checks = [CHECK, "scripts/rebuild/57-host-bundle.ts --check"];
	return [
		hex("diff-info-plist", "Diff the two bundles' Info.plist keys.", {
			...tie.open,
			findings: own("diff-info-plist"),
			checks,
			records,
			facts: {
				...tie.facts,
				recorded_key_differences: hbn
					.flatMap((r) => r.causes)
					.filter((c) => c.startsWith("plist:")).length,
			},
		}),
		hex("diff-resource-paths", "Diff the two bundles' resource paths.", {
			...tie.open,
			findings: own("diff-resource-paths"),
			checks,
			records,
			facts: {
				...tie.facts,
				host_paths: record.host_paths,
				reference_paths: record.reference_paths,
				by_result: record.by_result,
			},
		}),
		hex("diff-app-intents", "Diff the two bundles' App Intents metadata.", {
			...tie.open,
			findings: [...own("diff-app-intents"), ...intentsJudged.findings],
			checks,
			records,
			facts: {
				...tie.facts,
				app_intents_paths: intents.length,
				rests_on: intentsJudged.rests_on,
			},
		}),
		hex("diff-linked-libraries", "Diff the two bundles' linked libraries.", {
			...tie.open,
			findings: [
				...own("diff-linked-libraries"),
				...libraryFindings(
					results,
					macho,
					deltasOver ?? snap.structure_deltas ?? {},
				),
			],
			checks: [...checks, "scripts/rebuild/56-tracked-ledger.ts --check"],
			records: [
				...records,
				HOST_BUILD_FILE,
				"rebuild/tracked/reference-build.json",
			],
			facts: {
				...tie.facts,
				macho_paths: macho.length,
				by_rule: record.by_rule,
				structure_differences: record.structure_differences,
			},
		}),
	];
}

/**
 * Every finding of a signature record against its causes. A finding that
 * names no difference key (no record, no code item, a bad cause) belongs to
 * each signature row, so no row passes on a record that proves nothing.
 */
export function signatureFindings(
	sig: Runs["signatures"],
	causes: SignCause[],
): string[] {
	if (!sig) return [`${RUNS_FILE}: no signature record`];
	const empty =
		sig.host.length === 0 || sig.reference.length === 0
			? ["signature record lists no code item"]
			: [];
	return [
		...empty,
		...signFindings(signDifferences(sig.host, sig.reference), causes),
	];
}

/** The findings of one signature row: those its pattern names, and those that name no difference key. */
export function signaturePart(all: string[], re: RegExp): string[] {
	return all.filter((f) => re.test(f) || !/(sig|ent|item):/.test(f));
}

function signatureRows(
	root: string,
	runs: Runs,
	current: HostInputs,
): HexRow[] {
	const sig = runs.signatures;
	const tie = bound(sig?.host_inputs, current);
	const causes = readJson<{ causes: SignCause[] }>(root, CAUSES_FILE).causes;
	const diffs = sig ? signDifferences(sig.host, sig.reference) : [];
	const all = signatureFindings(sig, causes);
	const part = (re: RegExp) => signaturePart(all, re);
	const count = (re: RegExp) => diffs.filter((d) => re.test(d.key)).length;
	const records = [RUNS_FILE, CAUSES_FILE];
	const facts = (re: RegExp) => ({
		...tie.facts,
		code_items: sig?.host.length ?? 0,
		differences: count(re),
		built_at: sig?.built_at ?? null,
	});
	return [
		hex("diff-entitlements", "Diff the two signed bundles' entitlements.", {
			...tie.open,
			findings: part(/ent:/),
			checks: [CHECK],
			records,
			facts: facts(/^ent:/),
		}),
		hex(
			"diff-designated-requirement",
			"Diff the two signed bundles' designated requirements.",
			{
				...tie.open,
				findings: part(/#requirement/),
				checks: [CHECK],
				records,
				facts: facts(/#requirement$/),
			},
		),
		hex(
			"diff-signing-identity",
			"Diff the two signed bundles' signing identifiers, team identifiers, signature kinds and flags, and their code items.",
			{
				...tie.open,
				findings: part(/#(identifier|signature|team|flags)|item:/),
				checks: [CHECK],
				records,
				facts: facts(/#(identifier|signature|team|flags)$|^item:/),
			},
		),
	];
}

/**
 * The committed test build must compile every admitted test file, and the
 * recorded control must have failed naming an admitted test file that the
 * check still misses when the committed build is replayed without it.
 */
export function testControlFindings(
	c: TestControl | undefined,
	expected: Map<string, string[]>,
	committed: Map<string, string[]>,
): string[] {
	const findings = testListFindings(expected, committed).map(
		(f) => `committed build: ${f}`,
	);
	if (!c) return [...findings, `${RUNS_FILE}: no test-file control run`];
	if (!c.exit_lines.some((l) => l.includes(c.file)))
		findings.push(
			"test-file control: the recorded run did not fail naming the file",
		);
	const replay = testListFindings(expected, withoutFile(committed, c.file));
	if (!replay.some((l) => l.includes(c.file)))
		findings.push(
			"test-file control: the check passes the committed build without the file",
		);
	if (!TEST_TARGETS.some((t) => (expected.get(t) ?? []).includes(c.file)))
		findings.push(`test-file control: ${c.file} is not an admitted test file`);
	return findings;
}

function testControlRow(root: string, runs: Runs): HexRow {
	const c = runs.test_file;
	const findings = testControlFindings(c, expectedTests(root), testBuild(root));
	return hex(
		"control-test-file",
		"Removing one test file from the target fails this exit.",
		{
			findings,
			checks: [CHECK, "tests/225-rebuild-host-exit.test.ts"],
			records: [RUNS_FILE, HOST_BUILD_FILE],
			facts: c
				? {
						file: c.file,
						configuration: c.configuration,
						marker: c.marker,
						compiled: c.compiled,
						exit_lines: c.exit_lines,
					}
				: {},
		},
	);
}

/**
 * The committed snapshot's Info.plist keys must match the reference's under
 * the recorded differences, and the recorded control must have failed naming
 * a key that the check still misses when the snapshot is replayed without it.
 */
export function plistControlFindings(
	c: PlistControl | undefined,
	keys: { host: Record<string, string>; reference: Record<string, string> },
	recorded: Recorded[],
): string[] {
	const findings = plistFindings(keys.host, keys.reference, recorded).map(
		(f) => `committed snapshot: ${f}`,
	);
	if (!c) return [...findings, `${RUNS_FILE}: no plist-key control run`];
	if (!c.exit_lines.some((l) => l.includes(`#${c.key}`)))
		findings.push(
			"plist-key control: the recorded run did not fail naming the key",
		);
	if (!c.restored)
		findings.push("plist-key control: the authority was not restored");
	const { [c.key]: _gone, ...rest } = keys.host;
	if (
		!plistFindings(rest, keys.reference, recorded).some((l) =>
			l.includes(`#${c.key}`),
		)
	)
		findings.push(
			"plist-key control: the check passes the committed snapshot without the key",
		);
	return findings;
}

function plistControlRow(root: string, runs: Runs): HexRow {
	const c = runs.plist_key;
	const findings = plistControlFindings(
		c,
		snapshotPlist(root),
		recordedDifferences(root),
	);
	return hex(
		"control-plist-key",
		"Removing one Info.plist key fails this exit.",
		{
			findings,
			checks: [CHECK, "tests/225-rebuild-host-exit.test.ts"],
			records: [RUNS_FILE, SNAPSHOT_FILE],
			facts: c
				? { key: c.key, receipt: c.receipt, exit_lines: c.exit_lines }
				: {},
		},
	);
}

/** Each file under a folder, relative to the repository root. */
export function filesUnder(root: string, folder: string): string[] {
	const full = join(root, folder);
	if (!existsSync(full)) return [];
	return readdirSync(full, { recursive: true, withFileTypes: true })
		.filter((d) => !d.isDirectory())
		.map((d) => relative(root, join(d.parentPath, d.name)))
		.sort();
}

function unplannedCheck(root: string): { walked: number; findings: string[] } {
	const planned = new Set(
		loadPlan(root).plan.flatMap((f) => (f.host ? [f.host] : [])),
	);
	return unplannedFiles(GROUPS, planned, (folder) => filesUnder(root, folder));
}

function admissionRow(root: string): HexRow {
	const host = readJsonl<{ path: string; class: string; host: string | null }>(
		root,
		"rebuild/rows/tracked-host.jsonl",
	);
	const matrix = universeFiles(root, false).map((f) => ({
		path: f.path,
		label: f.label,
		group: f.group,
	}));
	const c = admissionCount(host, matrix);
	const walk = unplannedCheck(root);
	return hex(
		"admission-count",
		"Count the admitted files against the matrix: every file in the host has a row, and no row marked retire has a file; every file under a synchronized group folder has a plan entry.",
		{
			findings: [...c.findings, ...walk.findings],
			evidence: "source-inspected",
			checks: [CHECK],
			records: [
				"rebuild/rows/tracked-host.jsonl",
				"rebuild/rows/source-files.jsonl",
				"rebuild/rows/inventory-groups.jsonl",
			],
			facts: {
				host_files: c.host_files,
				synchronized_files_walked: walk.walked,
				by_label: c.by_label,
				keep_rows: c.keep_rows,
				retire_rows: c.retire_rows,
			},
		},
	);
}

/** The three owner docs, the public surfaces and the rebuild owner doc, as text; a missing file is undefined. */
export function readDocTexts(root: string): Record<string, string | undefined> {
	const out: Record<string, string | undefined> = {};
	for (const p of [...ALIGN_DOCS, ...PUBLIC_SURFACES, DOCS_OWNER])
		out[p] = existsSync(join(root, p))
			? readFileSync(join(root, p), "utf8")
			: undefined;
	return out;
}

/**
 * The docs half is the offline check of the three owner docs and the public
 * surfaces; the gates half
 * is the gate run at the tip of the branch that changes them, which this row
 * names and does not rerun.
 */
export function alignRow(
	texts: Record<string, string | undefined>,
	exists: (path: string) => boolean,
): HexRow {
	const check = docFindings(texts, exists);
	return hex(
		"align-docs-gates",
		"Align architecture, build instructions and affected public docs, then run the declared gates.",
		{
			findings: check.findings,
			evidence: "source-inspected",
			checks: [CHECK, "tests/227-rebuild-host-docs.test.ts"],
			records: [...ALIGN_DOCS, DOCS_OWNER],
			facts: {
				docs: [...ALIGN_DOCS],
				citing_sentences: check.cites,
				rules:
					"Each citing sentence is present and links its anchor; every 16-rebuild.md anchor the docs cite exists and names one heading; every rebuild path and relative link they name exists; no clause about the tracked host says it ships.",
				gates:
					"The AGENTS.md gates ran at the branch tip of the change that aligned these docs; this row does not run them, and a later change needs its own gate run.",
				public_docs: `${check.surfaces} public surfaces (README.md, CONTRIBUTING.md, public/llms.txt, the homepage, the manual, the docs page and the legal page) describe the app that ships, and none names the tracked host, its packages, its library or its scripts. Whether each other statement is right is a reading, not this check.`,
			},
		},
	);
}

/**
 * The rows and their record. `over.current` replaces this tree's host inputs
 * and `over.deltas` the snapshot's structure differences, so a test can show
 * what a tree with other sources, or another snapshot, gives.
 */
export function evaluate(
	root: string,
	over: {
		current?: HostInputs;
		deltas?: Record<string, StructureDelta>;
	} = {},
): {
	rows: HexRow[];
	record: Record<string, unknown>;
} {
	const runs = readRuns(root);
	const current = over.current ?? hostInputs(root);
	const rows = [
		menuRow(runs),
		dropRow(root),
		runningCopyRow(runs),
		matrixRow(root),
		...bundleRows(root, current, over.deltas),
		...signatureRows(root, runs, current),
		testControlRow(root, runs),
		plistControlRow(root, runs),
		admissionRow(root),
		alignRow(readDocTexts(root), (p) => existsSync(join(root, p))),
	].sort((a, b) => a.id.localeCompare(b.id));
	const by: Record<string, number> = {};
	for (const r of rows) by[r.status] = (by[r.status] ?? 0) + 1;
	const record = {
		by_status: by,
		open: rows.filter((r) => r.status === "open").map((r) => r.id),
		other_inputs: otherInputs(rows),
		rows: rows.length,
		rows_sha256: sha256(canonicalJsonl(rows)),
	};
	return { rows, record };
}

// ---------------------------------------------------------------------------
// Runs that read a build

function hostApp(work: string, config = "ReleaseLocal"): string {
	const app = join(work, HOST_APP(config));
	if (!existsSync(app))
		throw new Error(
			`${app}: no host bundle; run 54-tracked-build.ts --config ${config} first`,
		);
	return app;
}

function plutilRaw(key: string, plist: string): string {
	const r = spawnSync(
		"/usr/bin/plutil",
		["-extract", key, "raw", "-o", "-", plist],
		{ encoding: "utf8" },
	);
	if (r.status !== 0) throw new Error(`plutil -extract ${key}: ${r.stderr}`);
	return r.stdout.trim();
}

function recordSignatures(work: string): void {
	const inputs = workInputs(REPO_ROOT, work, "ReleaseLocal");
	const snap = readJson<Snapshot>(REPO_ROOT, SNAPSHOT_FILE);
	const items = codeItems(
		snap.reference.filter((e) => e.type === "macho").map((e) => e.path),
	);
	const app = hostApp(work);
	const ref = join(REPO_ROOT, REFERENCE_BUNDLE);
	const host = readBundle(app, items);
	const reference = readBundle(ref, items);
	if (host.length === 0) throw new Error("no code item read");
	writeRuns({
		signatures: {
			built_at: {
				host: plutilRaw("YENCommit", join(app, INFO_PLIST)),
				reference: plutilRaw("YENCommit", join(ref, INFO_PLIST)),
			},
			host_inputs: inputs,
			host,
			reference,
		},
	});
	console.log(
		`RAN|host-exit|signatures items=${host.length} differences=${signDifferences(host, reference).length}`,
	);
}

function markerOf(log: string): string | null {
	return (
		/\*\* (?:TEST )?BUILD (?:SUCCEEDED|FAILED) \*\*/.exec(log)?.[0] ?? null
	);
}

function controlTestFile(work: string): void {
	const file = argValue("--file");
	if (!file)
		throw new Error("--control test-file needs --file <generated path>");
	const config = argValue("--config") ?? "Debug";
	const loaded = loadPlan(REPO_ROOT);
	const last = lastOrder(loaded.admission);
	const log = join(work, "logs", `${config}-build-for-testing-${last}.log`);
	if (!existsSync(log))
		throw new Error(
			`${log}: no build-for-testing log; run 54 --drop-test first`,
		);
	const compiled = compiledSwift(work, config, loaded);
	const lines = testListFindings(
		expectedSwift(loaded.plan, last),
		compiled,
	).map((f) => `FAIL|host-exit|test list: ${f}`);
	for (const l of lines) console.log(l);
	if (!lines.some((l) => l.includes(file))) {
		console.log(
			`FAIL|host-exit|control test-file: the check did not fail naming ${file}`,
		);
		process.exit(1);
	}
	writeRuns({
		test_file: {
			file,
			configuration: config,
			marker: markerOf(readFileSync(log, "utf8")),
			compiled: Object.fromEntries(
				[...compiled].map(([t, l]) => [t, l.length]),
			),
			exit_lines: lines,
		},
	});
	console.log(`RAN|host-exit|control test-file failed as required on ${file}`);
}

/** Replace a tracked file for one function call and restore its bytes: on success, on failure and when a signal ends the run. */
export function withScratchEdit<T>(
	path: string,
	edit: (text: string) => string,
	fn: () => T,
	root = REPO_ROOT,
): { value: T; restored: boolean } {
	const full = join(root, path);
	const original = readFileSync(full);
	const changed = edit(original.toString("utf8"));
	if (changed === original.toString("utf8"))
		throw new Error(`${path}: the scratch edit changes nothing`);
	const restore = () => writeFileSync(full, original);
	const settled = restoreOnSignal(restore);
	writeFileSync(full, changed);
	let value: T;
	try {
		value = fn();
	} finally {
		restore();
		settled();
	}
	const restored = sha256(readFileSync(full)) === sha256(original);
	if (!restored) throw new Error(`${path}: not restored`);
	return { value, restored };
}

function build54(work: string): { status: number; receipt: string[] } {
	const r = spawnSync(
		"bun",
		[
			join(REPO_ROOT, "scripts/rebuild/54-tracked-build.ts"),
			"--work",
			work,
			"--through",
			"all",
			"--config",
			"ReleaseLocal",
			"--action",
			"build",
		],
		{
			cwd: REPO_ROOT,
			encoding: "utf8",
			env: { ...process.env, NODE_ENV: "production" },
			maxBuffer: 256 * 1024 * 1024,
		},
	);
	const receipt = `${r.stdout}`
		.split("\n")
		.filter((l) => /^(RAN|FAIL)\|/.test(l));
	for (const l of receipt) console.log(l);
	if (r.status !== 0) console.log(r.stderr);
	return { status: r.status ?? -1, receipt };
}

function requireIncremental(work: string): void {
	if (!existsSync(join(work, HOST_APP("ReleaseLocal"))))
		throw new Error(
			`${work}: no earlier ReleaseLocal build; the run must be incremental`,
		);
}

/** Remove one top-level key from an XML property list's text. */
export function removePlistKey(text: string, key: string): string {
	const re = new RegExp(
		`\\n\\s*<key>${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</key>\\s*\\n\\s*<(string|true|false)\\s*/?>(?:[^<]*</\\1>)?`,
		"m",
	);
	if (!re.test(text))
		throw new Error(`no simple key ${key} in the property list`);
	return text.replace(re, "");
}

function plistKeysOf(app: string): Record<string, string> {
	const r = spawnSync(
		"/usr/bin/plutil",
		["-convert", "json", "-o", "-", join(app, INFO_PLIST)],
		{ encoding: "utf8" },
	);
	if (r.status !== 0) throw new Error(`plutil: ${r.stderr}`);
	const plist = JSON.parse(r.stdout) as Record<string, unknown>;
	return Object.fromEntries(
		Object.keys(plist)
			.sort()
			.map((k) => [k, `sha256:${sha256(canonicalJson(plist[k]))}`]),
	);
}

function controlPlistKey(work: string): void {
	const key = argValue("--key");
	if (!key) throw new Error("--control plist-key needs --key <key>");
	requireIncremental(work);
	const { value, restored } = withScratchEdit(
		PLIST_AUTHORITY,
		(t) => removePlistKey(t, key),
		() => build54(work),
	);
	if (value.status !== 0) throw new Error("the 54 build failed");
	const keys = snapshotPlist(REPO_ROOT);
	const lines = plistFindings(
		plistKeysOf(hostApp(work)),
		keys.reference,
		recordedDifferences(REPO_ROOT),
	).map((f) => `FAIL|host-exit|info plist: ${f}`);
	for (const l of lines) console.log(l);
	if (!lines.some((l) => l.includes(`#${key}`))) {
		console.log(
			`FAIL|host-exit|control plist-key: the check did not fail naming ${key}`,
		);
		process.exit(1);
	}
	writeRuns({
		plist_key: { key, receipt: value.receipt, exit_lines: lines, restored },
	});
	console.log(`RAN|host-exit|control plist-key failed as required on ${key}`);
}

function engineState(): { files: number; findings: string[]; stamp: string } {
	const decls = [ENGINE_FILE, ENGINE_SHARE_FILE].map((f) =>
		readJson<EngineDecl>(REPO_ROOT, f),
	);
	const findings = decls.flatMap((d) => engineFindings(REPO_ROOT, d));
	const stamp = decls
		.flatMap((d) => d.files.map((f) => `${d.artifact}/${f.path}`))
		.map((p) => `${p}:${statSync(join(REPO_ROOT, p)).mtimeMs}`)
		.join("\n");
	return {
		files: decls.reduce((n, d) => n + d.files.length, 0),
		findings,
		stamp: sha256(stamp),
	};
}

function fileStamp(path: string): string {
	const full = join(REPO_ROOT, path);
	return `${sha256(readFileSync(full))}:${statSync(full).mtimeMs}`;
}

function menuEdit(work: string): void {
	const from = argValue("--from");
	const to = argValue("--to");
	if (!from || !to || from === to)
		throw new Error("--menu-edit needs --from <title> --to <another title>");
	requireIncremental(work);
	const attr = (t: string) => `title="${t}"`;
	const edit = (text: string) => {
		if (text.split(attr(from)).length !== 2)
			throw new Error(`${MENU_SOURCE}: ${attr(from)} must occur once`);
		return text.replace(attr(from), attr(to));
	};
	const engineBefore = engineState();
	const menuBefore = fileStamp(MENU_GENERATED);
	const started = performance.now();
	const { value, restored } = withScratchEdit(MENU_SOURCE, edit, () =>
		build54(work),
	);
	const wall = Math.round((performance.now() - started) / 1000);
	if (value.status !== 0) throw new Error("the 54 build failed");
	const nib = readFileSync(join(hostApp(work), MENU_NIB));
	const engineAfter = engineState();
	const entry: MenuEdit = {
		file: MENU_SOURCE,
		from,
		to,
		receipt: value.receipt,
		wall_seconds: wall,
		runs: 1,
		timing_limiter: "not measured",
		nib_has_new_title: nib.includes(Buffer.from(to)),
		nib_has_old_title: nib.includes(Buffer.from(from)),
		generated_menu_unchanged: fileStamp(MENU_GENERATED) === menuBefore,
		engine_files_verified: engineAfter.files,
		engine_unchanged:
			engineAfter.findings.length === 0 &&
			engineBefore.findings.length === 0 &&
			engineAfter.stamp === engineBefore.stamp,
		restored,
	};
	writeRuns({ menu_edit: entry });
	console.log(
		`RAN|host-exit|menu edit wall_seconds=${wall} nib_new_title=${entry.nib_has_new_title} generated_unchanged=${entry.generated_menu_unchanged} engine_unchanged=${entry.engine_unchanged}`,
	);
}

// ---------------------------------------------------------------------------

function staleOutputs(outputs: [string, string][]): [string, string][] {
	return outputs.filter(
		([p, t]) =>
			!existsSync(join(REPO_ROOT, p)) ||
			readFileSync(join(REPO_ROOT, p), "utf8") !== t,
	);
}

function summary(rows: HexRow[], failing: number): string {
	const proven = rows.filter((r) => r.status === "proven").length;
	const other = otherInputs(rows).length;
	const inputs = other === 0 ? "current" : `changed(${other} rows)`;
	return `rows=${rows.length} proven=${proven} open=${rows.length - proven} failing=${failing} inputs=${inputs}`;
}

/** The rows whose record was made from other host inputs than this tree holds. */
export function otherInputs(rows: HexRow[]): string[] {
	return rows
		.filter((r) => r.facts.host_inputs_current === false)
		.map((r) => r.id);
}

/** The run passes only with rows, no row with a finding and no stale output; an open row is not a failure. */
export function verdict(
	rows: HexRow[],
	stale: number,
): { ok: boolean; failing: HexRow[] } {
	const failing = rows.filter((r) => r.findings.length > 0);
	return {
		ok: failing.length === 0 && stale === 0 && rows.length > 0,
		failing,
	};
}

function checkOrWrite(rows: HexRow[], record: Record<string, unknown>): void {
	const outputs: [string, string][] = [
		[ROWS_FILE, canonicalJsonl(rows)],
		[RECORD_FILE, canonicalJson(record)],
	];
	const check = process.argv.includes("--check");
	const stale = check ? staleOutputs(outputs) : [];
	const { ok, failing } = verdict(rows, stale.length);
	for (const r of failing)
		for (const f of r.findings) console.log(`FAIL|host-exit|${r.id}|${f}`);
	for (const [p] of stale) console.log(`FAIL|host-exit|${p}|stale`);
	if (!check) for (const [p, t] of outputs) writeChecked(p, t);
	const tail = check ? ` stale=${stale.length}` : "";
	console.log(
		`${ok ? "RAN" : "FAIL"}|host-exit|${summary(rows, failing.length)}${tail}`,
	);
	if (!ok) process.exit(1);
}

function main(): void {
	const work = argValue("--work");
	const control = argValue("--control");
	if (
		process.argv.includes("--signatures") ||
		control ||
		process.argv.includes("--menu-edit")
	) {
		if (!work) throw new Error("this mode needs --work <54 work folder>");
		if (process.argv.includes("--signatures")) recordSignatures(work);
		else if (control === "test-file") controlTestFile(work);
		else if (control === "plist-key") controlPlistKey(work);
		else if (control)
			throw new Error(`--control ${control}: use test-file or plist-key`);
		else menuEdit(work);
		return;
	}
	const docs = docFindings(readDocTexts(REPO_ROOT), (p) =>
		existsSync(join(REPO_ROOT, p)),
	);
	console.log(
		`RAN|host-exit|docs cites=${docs.cites} owner_links=${docs.links} named_paths=${docs.paths} findings=${docs.findings.length}`,
	);
	const { rows, record } = evaluate(REPO_ROOT);
	checkOrWrite(rows, record);
}

if (import.meta.main) main();
