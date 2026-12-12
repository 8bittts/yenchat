// Acceptance budgets for the libghostty rebuild (`_docs/16-rebuild.md` →
// Acceptance budgets). This file holds the budget definitions, the statistics,
// the stop-threshold rule, the row and record derivation and the checks that
// scripts/rebuild/89-budget-record.ts and tests/198 share. The harness scripts
// 80 to 83 measure; nothing here runs a command.

import type { Row } from "../../lib/rebuild-data";

export const SET_FILE = "rows/budgets.jsonl";
export const RECORD_PATH = "rebuild/budgets.json";
export const RUNS_DIR = "rebuild/budget-runs";
export const MIN_RUNS = 5;
export const OWNER_REBUILD = "_docs/16-rebuild.md";
export const OWNER_INFRA = "_docs/05-infrastructure.md";
export const OWNER_QUALITY = "_docs/09-quality.md";
export const OWNER_SECURITY = "_docs/04-security.md";

export const SCOPES = [
	"total",
	"engine-and-app",
	"bundled-tools",
	"zmx",
	"pipeline",
] as const;
export const FAMILIES = ["sizes", "history", "build", "runtime"] as const;
export const STATUSES = [
	"pending",
	"measured",
	"inconclusive",
	"blocked",
	"waived",
] as const;
export type Scope = (typeof SCOPES)[number];
export type Family = (typeof FAMILIES)[number];
export type Direction = "lower" | "higher";

/** The budgets the plan sentence names (`_docs/todos.md`, Phase 1, sixth checkbox). */
export const PLAN_ITEMS = [
	"cold build",
	"warm build",
	"one-file UI edit",
	"upstream bump",
	"patch interventions",
	"app size",
	"DMG size",
	"launch",
	"key latency",
	"scrolling",
	"memory",
	"idle CPU",
	"owned lines of non-product code",
	"upstream commits triaged per bump",
] as const;
export type PlanItem = (typeof PLAN_ITEMS)[number];

export const THRESHOLD_RULE =
	"lower is better: stop = worst run + max(relative x worst run, absolute); higher is better: stop = worst run - max(relative x worst run, absolute)";

export interface Tolerance {
	relative: number;
	absolute: number;
}

export interface BudgetDef {
	key: string;
	family: Family;
	metric: string;
	unit: string;
	scope: Scope;
	direction: Direction;
	plan_item: PlanItem;
	workload: string;
	fixture: string | null;
	measured_by: string;
	tolerance: Tolerance;
	owner: string;
}

/** One measured run of a family; `values` is keyed by budget key. */
export interface BudgetRun {
	index: number;
	reported: boolean;
	load_before: number[];
	load_after: number[];
	/** The highest 1-minute load sampled every 3 s during the timed steps; it includes the build's own threads. */
	load_max?: number;
	/** The most CPU (percent of one core) outside the step's own process tree at any 3 s poll: other work. */
	other_cpu_max?: number;
	/** Other work, mean over every 3 s poll of the run's timed steps. */
	other_cpu_mean?: number;
	/** Other work, mean over the 15 s before the run, which gated its start. */
	other_cpu_start?: number;
	/** The disk floor the watchdog held, free disk when the run started, and the lowest free disk any poll saw. */
	disk_floor_kb?: number;
	disk_free_start_kb?: number;
	disk_free_trough_kb?: number;
	values: Record<string, number>;
	errors: number;
	receipt: string;
}

export interface Limiter {
	limiter: string;
	evidence: string;
}

/** A committed run file under rebuild/budget-runs/. */
export interface RunFile {
	family: Family;
	label: "measured" | "smoke";
	evidence: "executed";
	harness: { script: string; sha256: string };
	cores: number;
	runs: BudgetRun[];
	limiters: Record<string, Limiter>;
	blocked: Record<string, string>;
	notes: string[];
	/** Why the family stopped before every row had its runs; such a short row stays pending with this reason. */
	stopped?: string;
}

// Bundled tools in Contents/Resources/bin of the reference release, apart
// from zmx, which has its own rows. The sizes harness fails when the bundle
// holds a tool this list lacks, or lacks one it names.
export const VENDORED_TOOLS = [
	"btop",
	"fastfetch",
	"fd",
	"lazygit",
	"rg",
	"ya",
	"yazi",
] as const;
export const YEN_HELPERS = [
	"browse",
	"yen",
	"yen-pdfthumb",
	"yen-quicklook",
	"yen-svgthumb",
	"yen-vidthumb",
	"yen-yazi-edit",
] as const;

const SIZE_TOLERANCE: Tolerance = { relative: 0.1, absolute: 1048576 };
const TOOL_TOLERANCE: Tolerance = { relative: 0.1, absolute: 262144 };
const BUILD_TOLERANCE: Tolerance = { relative: 0.25, absolute: 10 };
const LINES_TOLERANCE: Tolerance = { relative: 0.1, absolute: 200 };

const DMG_WORKLOAD =
	"bun scripts/rebuild/80-budget-sizes.ts --work <scratch> --dmg <yen-1313.dmg> --runs 5";
const DMG_FIXTURE =
	"the release DMG pinned in rebuild/reference.json (release.sha256), mounted read-only";
const BUILD_WORKLOAD =
	"bun scripts/rebuild/82-budget-build.ts --work <scratch> --engine-archive <verified archive> --runs 5";
const BUILD_FIXTURE =
	"a clone of app.commit with public/stable/version.json from release.record_commit, the verified engine archive and the vendored tools of that commit, in scratch with its own HOME, Zig caches and DerivedData";
const RUNTIME_WORKLOAD =
	"bun scripts/rebuild/83-budget-runtime.ts --work <scratch> --dmg <yen-1313.dmg> --runs 5";
const RUNTIME_FIXTURE =
	"the signed verify copy (com.yenchat.yenverify) of the release DMG, launched with open -g against a short CFFIXED_USER_HOME fixture whose zsh prints a fixed 32 MiB file of 80-byte lines (every eighth one colored) 8 times, reads 40 keys sent 100 ms apart and then sleeps; the first window is the guarded new window event, because open -g creates none; persistent sessions off";
const HISTORY_WORKLOAD =
	"bun scripts/rebuild/81-budget-history.ts --ghostty-repo <blobless clone> --zmx-repo <blobless clone> --runs 5";
const HISTORY_FIXTURE =
	"git history reachable from app.commit, and upstream clones that hold every recorded pin";

function sizeDef(
	key: string,
	metric: string,
	scope: Scope,
	plan: PlanItem,
	measuredBy: string,
	tolerance: Tolerance = SIZE_TOLERANCE,
): BudgetDef {
	return {
		key,
		family: "sizes",
		metric,
		unit: "bytes",
		scope,
		direction: "lower",
		plan_item: plan,
		workload: DMG_WORKLOAD,
		fixture: DMG_FIXTURE,
		measured_by: measuredBy,
		tolerance,
		owner: OWNER_INFRA,
	};
}

function toolDefs(): BudgetDef[] {
	const one = (name: string, kind: string) =>
		sizeDef(
			`size-tool-${name}`,
			`Contents/Resources/bin/${name} (${kind})`,
			"bundled-tools",
			"app size",
			"logical bytes of the file",
			TOOL_TOLERANCE,
		);
	return [
		...VENDORED_TOOLS.map((n) => one(n, "vendored third-party tool")),
		...YEN_HELPERS.map((n) => one(n, "YEN-owned helper")),
	];
}

function sizeDefs(): BudgetDef[] {
	const files = "sum of logical bytes of the regular files";
	return [
		sizeDef(
			"size-dmg",
			"Release DMG",
			"total",
			"DMG size",
			"bytes of the DMG file",
		),
		sizeDef("size-app", "YEN.app, everything", "total", "app size", files),
		sizeDef(
			"size-app-without-tools",
			"YEN.app without Contents/Resources/bin",
			"engine-and-app",
			"app size",
			files,
		),
		sizeDef(
			"size-app-executable",
			"Contents/MacOS/yen, the app with the engine statically linked",
			"engine-and-app",
			"app size",
			"logical bytes of the file; the engine and the app share this one binary, so they are not separable here",
		),
		sizeDef(
			"size-frameworks",
			"Contents/Frameworks (Sparkle)",
			"engine-and-app",
			"app size",
			files,
		),
		sizeDef(
			"size-plugins",
			"Contents/PlugIns (Dock tile plug-in)",
			"engine-and-app",
			"app size",
			files,
		),
		sizeDef(
			"size-resources-other",
			"Contents/Resources without bin",
			"engine-and-app",
			"app size",
			files,
		),
		sizeDef(
			"size-tools-vendored",
			"Contents/Resources/bin vendored third-party tools, without zmx",
			"bundled-tools",
			"app size",
			files,
		),
		sizeDef(
			"size-tools-yen-helpers",
			"Contents/Resources/bin YEN-owned helpers",
			"bundled-tools",
			"app size",
			files,
		),
		...toolDefs(),
		sizeDef(
			"size-zmx",
			"Contents/Resources/bin/zmx",
			"zmx",
			"app size",
			"logical bytes of the file",
			TOOL_TOLERANCE,
		),
		sizeDef(
			"size-zmx-source-archive",
			"zmx upstream source archive at the pinned commit",
			"zmx",
			"upstream bump",
			"bytes of the archive whose SHA-256 rebuild/reference.json pins",
			TOOL_TOLERANCE,
		),
		sizeDef(
			"size-zig-toolchain",
			"The pinned Zig toolchain that builds the engine and zmx",
			"zmx",
			"cold build",
			"sum of logical bytes under the directory of the zig executable on PATH, after zig version equals reference.toolchain.zig",
		),
	];
}

function linesDef(
	key: string,
	metric: string,
	scope: Scope,
	globs: string,
): BudgetDef {
	return {
		key,
		family: "history",
		metric,
		unit: "lines",
		scope,
		direction: "lower",
		plan_item: "owned lines of non-product code",
		workload: HISTORY_WORKLOAD,
		fixture: HISTORY_FIXTURE,
		measured_by: `non-blank lines at app.commit of ${globs}`,
		tolerance: LINES_TOLERANCE,
		owner: OWNER_REBUILD,
	};
}

/** Globs of the owned non-product code, by budget key; the first match wins. */
export const OWNED_LINE_GLOBS: Record<string, string[]> = {
	"lines-zmx-recipe": ["scripts/48-vendor-zmx.sh"],
	"lines-overlay-pipeline": [
		"yen-terminal/apply-overlays.sh",
		"yen-terminal/.overlay-upstream-pairs.txt",
		"scripts/lib/overlay-*",
		"scripts/lib/overlay-phases/**",
		"scripts/lib/overlay-data/**",
		"scripts/lib/patches/**",
	],
	"lines-build-release": [
		"yen-terminal/customizations/*.sh",
		"yen-terminal/overlays/build.zig",
		"yen-terminal/overlays/src/build/**",
		"scripts/0*-*.sh",
		"scripts/13-scan-artifact-fingerprints.sh",
		"scripts/lib/build-*",
		"scripts/lib/build-release-phases/**",
		"scripts/lib/finalize-build-phases/**",
		"scripts/lib/bundle-resource-phases/**",
		"scripts/lib/zig-*",
		"scripts/lib/xcode-*",
	],
	"lines-vendor": [
		"scripts/1*-*.sh",
		"scripts/40-vendor-parity-snapshot.sh",
		"scripts/lib/vendor-*",
		".agents/skills/update-yen/**",
	],
};

function maintenanceDefs(): BudgetDef[] {
	const g = (key: string) => (OWNED_LINE_GLOBS[key] ?? []).join(", ");
	return [
		linesDef(
			"lines-overlay-pipeline",
			"Owned lines of the overlay, branding and patch pipeline",
			"pipeline",
			g("lines-overlay-pipeline"),
		),
		linesDef(
			"lines-build-release",
			"Owned lines of the build, signing and release scripts",
			"pipeline",
			g("lines-build-release"),
		),
		linesDef(
			"lines-vendor",
			"Owned lines of the vendor update scripts and the update skill",
			"pipeline",
			g("lines-vendor"),
		),
		linesDef(
			"lines-zmx-recipe",
			"Owned lines of the zmx build recipe",
			"zmx",
			g("lines-zmx-recipe"),
		),
		linesDef(
			"lines-total",
			"Owned lines of non-product code, all of the above",
			"total",
			"the union of the four groups",
		),
	];
}

/** Paths whose change inside an engine bump commit counts as a patch intervention. */
export const INTERVENTION_GLOBS = [
	"yen-terminal/overlays/**",
	"yen-terminal/customizations/notices/**",
	"yen-terminal/apply-overlays.sh",
	"yen-terminal/.overlay-upstream-pairs.txt",
	"scripts/lib/overlay-*",
	"scripts/lib/overlay-phases/**",
	"scripts/lib/overlay-data/**",
	"scripts/lib/patches/**",
	"scripts/48-vendor-zmx.sh",
];

export const VT_PATHS = [
	"include/ghostty/vt",
	"src/input",
	"src/simd",
	"src/terminal",
	"src/unicode",
];

function historyDef(
	key: string,
	metric: string,
	unit: string,
	scope: Scope,
	plan: PlanItem,
	measuredBy: string,
	tolerance: Tolerance,
): BudgetDef {
	return {
		key,
		family: "history",
		metric,
		unit,
		scope,
		direction: "lower",
		plan_item: plan,
		workload: HISTORY_WORKLOAD,
		fixture: HISTORY_FIXTURE,
		measured_by: measuredBy,
		tolerance,
		owner: OWNER_SECURITY,
	};
}

function historyDefs(): BudgetDef[] {
	const perBump =
		"one value per engine bump commit (a change of upstream_commit in yen-terminal/.ghostty-baseline), the latest 20 reachable from app.commit";
	return [
		historyDef(
			"bump-upstream-commits",
			"Upstream engine commits triaged per bump",
			"commits",
			"pipeline",
			"upstream commits triaged per bump",
			`git rev-list --count <old>..<new> in the upstream clone; ${perBump}`,
			{ relative: 1, absolute: 10 },
		),
		historyDef(
			"bump-vt-commits",
			"Upstream engine commits per bump that touch the VT paths",
			"commits",
			"pipeline",
			"upstream commits triaged per bump",
			`git rev-list --count <old>..<new> -- ${VT_PATHS.join(" ")}; ${perBump}`,
			{ relative: 1, absolute: 5 },
		),
		historyDef(
			"bump-patch-interventions",
			"Patch-pipeline files changed in an engine bump commit",
			"files",
			"pipeline",
			"patch interventions",
			`files of the bump commit matching ${INTERVENTION_GLOBS.join(", ")}; ${perBump}`,
			{ relative: 0.5, absolute: 2 },
		),
		historyDef(
			"bump-zmx-upstream-commits",
			"Upstream zmx commits triaged per zmx source pin bump",
			"commits",
			"zmx",
			"upstream commits triaged per bump",
			"git rev-list --count <old>..<new> in the zmx clone, one value per change of source_commit in yen-terminal/.zmx-baseline reachable from app.commit",
			{ relative: 1, absolute: 10 },
		),
	];
}

/** The overlay SwiftUI file the one-file UI edit appends a comment line to. */
export const EDIT_FILE =
	"yen-terminal/overlays/macos/Sources/Features/Settings/SettingsStudioPanes.swift";

function buildDef(
	key: string,
	metric: string,
	scope: Scope,
	plan: PlanItem,
	measuredBy: string,
): BudgetDef {
	return {
		key,
		family: "build",
		metric,
		unit: "seconds",
		scope,
		direction: "lower",
		plan_item: plan,
		workload: BUILD_WORKLOAD,
		fixture: BUILD_FIXTURE,
		measured_by: measuredBy,
		tolerance: BUILD_TOLERANCE,
		owner: OWNER_INFRA,
	};
}

function buildDefs(): BudgetDef[] {
	const smoke = (flag: string) =>
		`wall time of yen-terminal/customizations/build-release.sh ${flag} --skip-vendor with YEN_PREBUILD_COMPONENT_GATE_MODE=off in the clone, the command scripts/native/01-macos-smoke.sh ${flag} runs; exit 0 and a new zig-out/YEN.app with its executable required`;
	const zmx =
		"wall time of zig build -Doptimize=ReleaseSafe -Dtarget=aarch64-macos on the pinned zmx source patched by patch_zmx_source from scripts/48-vendor-zmx.sh, against a clone of the overlay-applied engine tree, as that script builds it; an arm64 zmx executable required";
	return [
		buildDef(
			"build-cold-total",
			"Cold build, app and zmx",
			"total",
			"cold build",
			"build-cold-app plus build-cold-zmx of the same run",
		),
		buildDef(
			"build-cold-app",
			"Cold build of the engine and app",
			"engine-and-app",
			"cold build",
			`${smoke("--build-only")}, on a generated tree rebuilt untimed from the verified archive by the bump-engine-steps sequence, as a vendor update leaves it, with only its fetched Zig packages (zig-pkg) kept, so no download is timed; the build empties both Zig caches and the scratch HOME's Xcode DerivedData, and the harness empties that DerivedData first as well`,
		),
		buildDef(
			"build-cold-zmx",
			"Cold build of zmx",
			"zmx",
			"cold build",
			`${zmx}, with an empty Zig global cache and a fresh build tree`,
		),
		buildDef(
			"build-cold-tools",
			"Cold build of the YEN-owned compiled helpers (yen-pdfthumb, yen-svgthumb, yen-vidthumb)",
			"bundled-tools",
			"cold build",
			"wall time of each helper's own build.sh in the clone, run in sequence; the app build runs the same scripts, so this time is also inside build-cold-app; the vendored tools have no build step, because they enter as digest-pinned release assets",
		),
		buildDef(
			"build-warm-total",
			"Warm rebuild with no change, app and zmx",
			"total",
			"warm build",
			"build-warm-app plus build-warm-zmx of the same run",
		),
		buildDef(
			"build-warm-app",
			"Warm rebuild of the engine and app with no change",
			"engine-and-app",
			"warm build",
			`${smoke("--local")}, at once after the cold build`,
		),
		buildDef(
			"build-warm-zmx",
			"Warm rebuild of zmx with no change",
			"zmx",
			"warm build",
			`${zmx}, again in the same tree with the same cache`,
		),
		buildDef(
			"build-edit-app",
			"Rebuild after a one-file UI edit",
			"engine-and-app",
			"one-file UI edit",
			`${smoke("--local")} after one comment line is appended to ${EDIT_FILE} (a different line each run); the file is restored afterwards`,
		),
		buildDef(
			"bump-engine-steps",
			"Engine update steps of one upstream bump, without the network",
			"pipeline",
			"upstream bump",
			"wall time to extract the verified engine archive, run neutralize_vendored_agent_files from scripts/10-update-ghostty.sh, yen-terminal/apply-overlays.sh and scripts/02-sync-versions.sh in a fresh tracked tree of app.commit; the replay that scripts/rebuild/05-source-inventory.ts proves equal to the generated tree",
		),
		buildDef(
			"bump-total",
			"Machine work of one upstream bump, engine steps and the zmx rebuild",
			"total",
			"upstream bump",
			"bump-engine-steps plus build-cold-zmx of the same run; the vendor phase builds no app of its own (_docs/05-infrastructure.md), and the review of upstream commits is human time that no record holds",
		),
	];
}

function runtimeDef(
	key: string,
	metric: string,
	unit: string,
	direction: Direction,
	plan: PlanItem,
	measuredBy: string,
	tolerance: Tolerance,
): BudgetDef {
	return {
		key,
		family: "runtime",
		metric,
		unit,
		scope: "engine-and-app",
		direction,
		plan_item: plan,
		workload: RUNTIME_WORKLOAD,
		fixture: RUNTIME_FIXTURE,
		measured_by: measuredBy,
		tolerance,
		owner: OWNER_QUALITY,
	};
}

function runtimeDefs(): BudgetDef[] {
	return [
		runtimeDef(
			"launch-first-window",
			"Launch: process start to the first on-screen window",
			"milliseconds",
			"lower",
			"launch",
			"the process start time from sysctl KERN_PROC_PID to the first CGWindowList poll (every 2 ms) that shows an on-screen layer-0 window at least 200 by 100 points owned by that pid",
			{ relative: 0.2, absolute: 50 },
		),
		runtimeDef(
			"launch-open-to-window",
			"Launch: the open command to the first on-screen window",
			"milliseconds",
			"lower",
			"launch",
			"the same window poll, timed from the moment before /usr/bin/open runs; includes Launch Services",
			{ relative: 0.2, absolute: 50 },
		),
		runtimeDef(
			"key-latency-send-key",
			"Key latency proxy: an AppleScript send key event to the byte read by the shell",
			"milliseconds",
			"lower",
			"key latency",
			"median of 40 keys per run: the send time of a compiled NSAppleScript `send key` to the copy's path, to the shell's $EPOCHREALTIME after read -k 1 returns; covers Apple Event dispatch, the engine key encoder and the PTY; leaves out the HID path, the window server, the NSEvent route and drawing the echo",
			{ relative: 0.25, absolute: 2 },
		),
		runtimeDef(
			"scroll-throughput",
			"Scrolling: 8 prints of a 32 MiB file through the pane",
			"MiB/s",
			"higher",
			"scrolling",
			"8 times the file's bytes, divided by the shell's $EPOCHREALTIME around those cats to the pane's tty; one print is about 0.14 s, and the write returns only after the terminal has read all but the PTY buffer",
			{ relative: 0.2, absolute: 1 },
		),
		runtimeDef(
			"memory-after-workload",
			"Memory: physical footprint of the app after the workload",
			"MiB",
			"lower",
			"memory",
			"footprint -f bytes <pid> (phys_footprint) after the print and the keys",
			{ relative: 0.2, absolute: 10 },
		),
		runtimeDef(
			"idle-cpu",
			"Idle CPU of the app with one idle window",
			"percent of one core",
			"lower",
			"idle CPU",
			"CPU time of the pid from ps -o time over a 30 s window that starts 5 s after the workload, while the shell sleeps",
			{ relative: 0.5, absolute: 0.5 },
		),
	];
}

export const BUDGETS: BudgetDef[] = [
	...sizeDefs(),
	...maintenanceDefs(),
	...historyDefs(),
	...buildDefs(),
	...runtimeDefs(),
];

export function budgetId(key: string): string {
	return `BUD-${key}`;
}

// ---------------------------------------------------------------- statistics

export function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	if (sorted.length % 2 === 1) return sorted[mid] as number;
	return ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

/** Round a reported number: whole units for counts and bytes, else 3 decimals. */
export function roundFor(unit: string, value: number): number {
	if (["bytes", "lines", "commits", "files"].includes(unit))
		return Math.round(value);
	return Math.round(value * 1000) / 1000;
}

/** The stop threshold: the worst run moved by the tolerated regression. */
export function stopThreshold(
	direction: Direction,
	worst: number,
	tolerance: Tolerance,
): number {
	const step = toleratedStep(worst, tolerance);
	return direction === "lower" ? worst + step : worst - step;
}

// ---------------------------------------------------------------- rows

export interface Measurement {
	values: number[];
	/** The 1-minute load at the start and the end of each counted run. */
	loads: number[];
	/** Other work during each counted run, when the family samples it: the peak and the mean. */
	otherCpu: number[];
	otherCpuMean: number[];
	cores: number;
	limiter: Limiter | null;
	file: string;
	blocked: string | null;
	/** The family's stop reason, when it stopped early. */
	stopped: string | null;
}

/** The reported values of one budget across a run file, with their loads. */
export function measurementFor(
	def: BudgetDef,
	file: RunFile | null,
	path: string,
): Measurement | null {
	if (!file) return null;
	const blocked = file.blocked[def.key] ?? null;
	const runs = file.runs.filter(
		(run) => run.reported && run.errors === 0 && def.key in run.values,
	);
	if (runs.length === 0 && !blocked) return null;
	return {
		values: runs.map((run) => run.values[def.key] as number),
		loads: runs.flatMap((run) => [
			run.load_before[0] ?? Number.NaN,
			run.load_after[0] ?? Number.NaN,
		]),
		otherCpu: runs.flatMap((run) =>
			run.other_cpu_max === undefined ? [] : [run.other_cpu_max],
		),
		otherCpuMean: runs.flatMap((run) =>
			run.other_cpu_mean === undefined ? [] : [run.other_cpu_mean],
		),
		cores: file.cores,
		limiter: file.limiters[def.key] ?? null,
		file: path,
		blocked,
		stopped: file.stopped ?? null,
	};
}

function baseRow(def: BudgetDef): Row {
	return {
		id: budgetId(def.key),
		owner: def.owner,
		metric: def.metric,
		unit: def.unit,
		scope: def.scope,
		family: def.family,
		direction: def.direction,
		plan_item: def.plan_item,
		workload: def.workload,
		fixture: def.fixture,
		measured_by: def.measured_by,
		tolerated_regression: { ...def.tolerance },
		threshold_rule: THRESHOLD_RULE,
		note: ROW_NOTES[def.key] ?? null,
	};
}

/** Facts a reader of one row needs that its numbers do not show. */
export const ROW_NOTES: Record<string, string> = {
	"build-warm-app":
		"The warm build is not a no-op: a local build of the reference compiles the Swift module whole each time, so swift-frontend does about the same work as in the one-file edit.",
	"build-edit-app":
		"On the reference the one-file edit costs the same as the warm build: the local build compiles the Swift module whole with and without the edit, so the cost of the edit alone cannot be separated here. The edit is applied and required in the generated tree each run.",
};

const EMPTY_MEASUREMENT = {
	runs: null,
	values: null,
	median: null,
	range: null,
	host_load: null,
	cores: null,
	limiter: null,
	limiter_evidence: null,
	stop_threshold: null,
	measurement: null,
};

/** Why a family's rows are still pending; the runtime family needs the operator. */
export const PENDING_REASONS: Record<Family, string> = {
	sizes: "not measured yet: run 80-budget-sizes.ts",
	history: "not measured yet: run 81-budget-history.ts",
	build: "not measured yet: the build family runs on a quiet machine",
	runtime: "screen locked; needs the operator at the Mac",
};

const NO_LIMIT = "operator: no limit";
const NO_STOP =
	"operator: no stop; the measured range is wider than the tolerated regression";

/**
 * Operator decisions that close a row with no numeric stop.
 * The harness still invents no threshold. A later measured row is left alone.
 * `operator: no limit` closes a short history row.
 * `operator: no stop` closes a runtime row whose five runs are wider than its tolerance.
 */
export const OPERATOR_WAIVERS: Record<string, string> = {
	"bump-zmx-upstream-commits": NO_LIMIT,
	"key-latency-send-key": NO_STOP,
	"scroll-throughput": NO_STOP,
	"idle-cpu": NO_STOP,
};

function applyWaiver(def: BudgetDef, row: Row): Row {
	const reason = OPERATOR_WAIVERS[def.key];
	if (!reason || row.status !== "inconclusive") return row;
	const stated = String(row.status_reason);
	const shortHistory = stated.includes(`fewer than ${MIN_RUNS}`);
	const wideRange = stated.startsWith("range ");
	const allowed =
		(reason === NO_LIMIT && shortHistory) || (reason === NO_STOP && wideRange);
	if (!allowed) return row;
	return {
		...row,
		status: "waived",
		status_reason: reason,
		stop_threshold: null,
	};
}

function pendingRow(def: BudgetDef, reason?: string): Row {
	return {
		...baseRow(def),
		...EMPTY_MEASUREMENT,
		evidence: "unverified",
		status: "pending",
		status_reason: reason ?? PENDING_REASONS[def.family],
	};
}

function blockedRow(def: BudgetDef, m: Measurement): Row {
	return {
		...baseRow(def),
		...EMPTY_MEASUREMENT,
		measurement: m.file,
		evidence: "unverified",
		status: "blocked",
		status_reason: m.blocked,
	};
}

/** The tolerated regression of a row whose worst run is `worst`. */
export function toleratedStep(worst: number, tolerance: Tolerance): number {
	return Math.max(Math.abs(worst) * tolerance.relative, tolerance.absolute);
}

function inconclusiveReason(
	def: BudgetDef,
	m: Measurement,
	values: number[],
	worst: number,
): string | null {
	if (m.values.length < MIN_RUNS)
		return `${m.values.length} reported runs, fewer than ${MIN_RUNS}`;
	if (!m.limiter) return "no limiter was named from a probe run";
	if (m.loads.some((load) => !Number.isFinite(load)))
		return "a run has no host load";
	// A timing spread wider than the regression it should catch is noise that
	// cannot set a threshold. Sizes repeat exactly, and the history runs are
	// different bumps, so their spread describes the work, not the measurement.
	if (def.family !== "build" && def.family !== "runtime") return null;
	const spread = Math.max(...values) - Math.min(...values);
	const step = toleratedStep(worst, def.tolerance);
	if (spread > step)
		return `range ${roundFor(def.unit, spread)} ${def.unit} is wider than the tolerated regression ${roundFor(def.unit, step)} ${def.unit}`;
	return null;
}

function measuredRow(def: BudgetDef, m: Measurement): Row {
	const values = m.values.map((v) => roundFor(def.unit, v));
	const min = Math.min(...values);
	const max = Math.max(...values);
	const worst = def.direction === "lower" ? max : min;
	const reason = inconclusiveReason(def, m, values, worst);
	return {
		...baseRow(def),
		runs: values.length,
		values,
		median: roundFor(def.unit, median(values)),
		range: [min, max],
		host_load: {
			one_minute_max: Math.max(...m.loads),
			one_minute_min: Math.min(...m.loads),
			...(m.otherCpu.length > 0
				? {
						other_work_cpu_percent_max: Math.max(...m.otherCpu),
						other_work_cpu_percent_peak_range: [
							Math.min(...m.otherCpu),
							Math.max(...m.otherCpu),
						],
					}
				: {}),
			...(m.otherCpuMean.length > 0
				? {
						other_work_cpu_percent_mean_range: [
							Math.min(...m.otherCpuMean),
							Math.max(...m.otherCpuMean),
						],
					}
				: {}),
		},
		cores: m.cores,
		limiter: m.limiter?.limiter ?? null,
		limiter_evidence: m.limiter?.evidence ?? null,
		stop_threshold: reason
			? null
			: roundFor(def.unit, stopThreshold(def.direction, worst, def.tolerance)),
		measurement: m.file,
		evidence: "executed",
		status: reason ? "inconclusive" : "measured",
		status_reason: reason,
	};
}

/** The row of one budget from its family's run file (or none yet). */
export function budgetRow(def: BudgetDef, m: Measurement | null): Row {
	if (!m) return pendingRow(def);
	if (m.blocked) return blockedRow(def, m);
	// A family stopped by the host keeps its short rows pending, with the
	// runs it has in the run file, rather than calling them inconclusive.
	if (m.stopped && m.values.length < MIN_RUNS)
		return pendingRow(
			def,
			`${m.stopped}; ${m.values.length} valid runs of ${MIN_RUNS} in ${m.file}`,
		);
	return applyWaiver(def, measuredRow(def, m));
}

export function deriveRows(
	files: Map<Family, { file: RunFile; path: string }>,
): Row[] {
	return BUDGETS.map((def) => {
		const entry = files.get(def.family);
		return budgetRow(
			def,
			entry ? measurementFor(def, entry.file, entry.path) : null,
		);
	});
}

/**
 * harness: no timing row has run; partial: some timing rows ran and others are
 * still pending; incomplete: nothing is pending, but a row does not close
 * (inconclusive, blocked, or a gap); measured: every row closes. A measured
 * row has an owner and a numeric stop. A waived row has an owner, no numeric
 * stop and an operator reason. Only measured closes Phase 1.
 */
export const STAGES = ["harness", "partial", "incomplete", "measured"] as const;
export type Stage = (typeof STAGES)[number];

export function stageOf(rows: Row[]): Stage {
	if (!rows.some((row) => row.status === "pending"))
		return rows.every(closesBudget) ? "measured" : "incomplete";
	const timing = rows.filter(
		(row) => row.family === "build" || row.family === "runtime",
	);
	return timing.every((row) => row.status === "pending")
		? "harness"
		: "partial";
}

function ownedRow(row: Row): boolean {
	return typeof row.owner === "string" && row.owner.trim().length > 0;
}

function waivedRow(row: Row): boolean {
	return (
		row.status === "waived" &&
		row.stop_threshold === null &&
		Object.values(OPERATOR_WAIVERS).includes(String(row.status_reason))
	);
}

/** A row that meets the plan item: measured with a numeric stop, or waived with none. */
export function closesBudget(row: Row): boolean {
	if (!ownedRow(row)) return false;
	if (row.status === "measured") {
		return (
			typeof row.stop_threshold === "number" &&
			Number.isFinite(row.stop_threshold)
		);
	}
	return waivedRow(row);
}

// ---------------------------------------------------------------- checks

const isNum = (v: unknown): v is number =>
	typeof v === "number" && Number.isFinite(v);

function nonEmpty(v: unknown): boolean {
	return typeof v === "string" && v.trim().length > 0;
}

/** The plan names each budget; every plan item needs a row. */
export function coverageFindings(rows: Row[]): string[] {
	const out: string[] = [];
	for (const item of PLAN_ITEMS) {
		if (!rows.some((row) => row.plan_item === item))
			out.push(`no row for the plan budget "${item}"`);
	}
	const has = (scope: Scope, family: Family) =>
		rows.some((row) => row.scope === scope && row.family === family);
	for (const family of ["sizes", "build"] as const) {
		for (const scope of [
			"bundled-tools",
			"zmx",
			"engine-and-app",
			"total",
		] as const) {
			if (!has(scope, family))
				out.push(`no ${scope} row in the ${family} family`);
		}
	}
	if (
		!rows.some(
			(row) =>
				row.scope === "zmx" &&
				row.plan_item === "upstream commits triaged per bump",
		)
	)
		out.push("no zmx row for the upstream source pin");
	return out;
}

function rangeOk(row: Row): boolean {
	const range = row.range as unknown;
	return (
		Array.isArray(range) &&
		range.length === 2 &&
		isNum(range[0]) &&
		isNum(range[1]) &&
		range[0] <= range[1]
	);
}

function loadOk(row: Row): boolean {
	const load = row.host_load as Record<string, unknown> | null;
	return (
		!!load &&
		isNum(load.one_minute_min) &&
		isNum(load.one_minute_max) &&
		isNum(row.cores) &&
		(row.cores as number) > 0
	);
}

function thresholdOk(row: Row): boolean {
	const stop = row.stop_threshold;
	const mid = row.median;
	if (!isNum(stop) || !isNum(mid)) return false;
	return row.direction === "lower" ? stop > mid : stop < mid;
}

/** A measured row must carry every field that makes its number a result. */
export function measuredRowFindings(row: Row): string[] {
	const id = String(row.id);
	const checks: [boolean, string][] = [
		[
			isNum(row.runs) && (row.runs as number) >= MIN_RUNS,
			`runs below ${MIN_RUNS}`,
		],
		[
			Array.isArray(row.values) && row.values.length === row.runs,
			"values do not match runs",
		],
		[isNum(row.median), "no median"],
		[rangeOk(row), "no range"],
		[loadOk(row), "no host load or core count"],
		[nonEmpty(row.limiter) && nonEmpty(row.limiter_evidence), "no limiter"],
		[
			thresholdOk(row),
			"stop threshold missing or not on the regress side of the median",
		],
		[nonEmpty(row.measurement), "no measurement file"],
		[row.evidence === "executed", "a measured row is not executed"],
	];
	return checks.filter(([ok]) => !ok).map(([, problem]) => `${id}: ${problem}`);
}

function unmeasuredRowFindings(row: Row, stage: string): string[] {
	const id = String(row.id);
	const out: string[] = [];
	if (row.status === "pending" && stage === "measured")
		out.push(`${id}: pending in the measured stage`);
	if (!nonEmpty(row.status_reason))
		out.push(`${id}: ${row.status} without a reason`);
	if (row.stop_threshold !== null)
		out.push(`${id}: a ${row.status} row has a stop threshold`);
	const executedOk = row.status === "inconclusive" || row.status === "waived";
	if (!executedOk && row.evidence === "executed")
		out.push(`${id}: ${row.status} row claims executed evidence`);
	return out;
}

/** Every finding that keeps the set from standing as the Phase 1 budgets. */
export function rowFindings(rows: Row[], stage: string): string[] {
	const out = [...coverageFindings(rows)];
	if (stageOf(rows) !== stage)
		out.push(`stage is ${stage} but the rows say ${stageOf(rows)}`);
	if (stage === "measured")
		for (const row of rows)
			if (!closesBudget(row))
				out.push(
					`${String(row.id)}: ${String(row.status)} without an owner and a numeric stop threshold in the measured stage`,
				);
	for (const row of rows) {
		if (row.status === "measured") out.push(...measuredRowFindings(row));
		else out.push(...unmeasuredRowFindings(row, stage));
	}
	return out;
}
