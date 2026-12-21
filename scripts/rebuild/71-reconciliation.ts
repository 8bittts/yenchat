// Reconcile every source, inventory group and feature of the reference with
// the acceptance matrix (`_docs/16-rebuild.md` → Phase 1 exit records).
//
// Coverage is derived from the committed data, not written by hand:
//   - a fact row of the six source and bundle sets is covered through the one
//     inventory group that claims it (70-inventory-coverage.ts);
//   - a file tracked at `app.commit` under the product paths is covered through
//     the groups of the fact rows that name it, or through one attribution
//     rule below, which names a group or an exemption with its reason;
//   - a group is covered when it cites an acceptance row that is not
//     `not-applicable`, and exempt when it records only a decision to drop;
//   - a Ghostty or YEN baseline item is covered by its `ghostty-baseline` gap
//     row, or by the `reconciliation` parity row of its surface;
//   - a documented heading is covered by an entry acceptance row that cites it,
//     or exempt through `entry-exemptions`.
// The only hand-written parts are the attribution rules and the parity
// contracts. The check fails closed on any item with neither a row nor an
// exemption, on a rule that matches nothing, and on empty inputs.
//
// Usage: bun scripts/rebuild/71-reconciliation.ts [--check]
//   --check compares the set and the record with the committed bytes.

import {
	canonicalJson,
	canonicalJsonl,
	type Finding,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { isRetiredRow } from "../lib/rebuild-decisions";
import { keyOf } from "./22-baseline-compare";
import { type EntryData, readEntryData } from "./41-entry-coverage";
import { appCommit } from "./60-persisted-state";
import {
	type InventoryData,
	memberships,
	readInventoryData,
	ruleMatches,
} from "./70-inventory-coverage";
import {
	type BaselineEvidence,
	baselineEvidence,
	parityOutcome,
} from "./122-baseline-judges";
import { acceptanceRows, setRows, writeOrCheck } from "./lib/exit-data";
import { git, REPO_ROOT } from "./lib/host";
import { PRODUCT_PATHS } from "./lib/upgrade-shipping";

export const REC_ROWS = "rebuild/rows/reconciliation.jsonl";
export const REC_RECORD = "rebuild/exit/reconciliation.json";
const OWNER = "_docs/04-security.md";

/** The tracked roots whose files ship or build the app: the product paths plus the thumbnail helpers. */
export const TRACKED_ROOTS = [
	...PRODUCT_PATHS,
	"yen-pdfthumb/",
	"yen-svgthumb/",
	"yen-thumbcommon/",
	"yen-vidthumb/",
];
/** Rebuild data helpers live in `scripts/lib/` but are not part of the reference. */
const NOT_REFERENCE = /^scripts\/lib\/rebuild-[^/]*\.ts$/;

export const EXEMPTIONS = {
	"archived-code":
		"Archived source that no build, script or test reads; the plan retires archived code.",
	"not-in-product":
		"Read by no build of the app and run by no shipped code: repository metadata or the website.",
} as const;
type Exemption = keyof typeof EXEMPTIONS;

export interface Attribution {
	id: string;
	paths: string[];
	group?: string;
	exemption?: Exemption;
	reason: string;
}

/**
 * Tracked files no fact row names. Each rule gives them the group whose
 * behavior they serve, so they share its acceptance rows or its recorded
 * drop, or an exemption with its reason. A file must match exactly one rule.
 */
export const ATTRIBUTIONS: Attribution[] = [
	{
		id: "overlay-tooling",
		group: "INV-overlay-pipeline",
		paths: [
			"yen-terminal/apply-overlays.sh",
			"yen-terminal/.overlay-upstream-pairs.txt",
			"scripts/lib/overlay-data/app-delegate-hooks.txt",
			"scripts/lib/overlay-data/menu-shortcut-hooks.txt",
			"scripts/lib/overlay-data/retired-paths.tsv",
			"scripts/lib/overlay-files.sh",
			"scripts/lib/overlay-patch-*",
			"scripts/lib/overlay-plist.sh",
			"scripts/lib/overlay-recurrence-allowlist/**",
			"scripts/lib/overlay-rename-preflight.sh",
			"scripts/lib/overlay-verification.sh",
			"scripts/lib/patch-file.py",
			"scripts/lib/apple-script-action-policy.py",
			"scripts/lib/native-fullscreen-helper.py",
			"scripts/lib/remove-wrapper-sendable.py",
			"scripts/lib/rewrite-pbxproj-membership-exclusions.py",
			"scripts/lib/normalize-overlay-buildzig.py",
			"scripts/lib/ghostty-paths.sh",
		],
		reason:
			"The overlay driver, its patch runner, patch helpers, preflights and allowlists: the machinery that rewrites the mirror.",
	},
	{
		id: "branding-tooling",
		group: "INV-branding-steps",
		paths: [
			"scripts/lib/overlay-branding.sh",
			"scripts/lib/overlay-data/dependency-urls.sed",
			"scripts/lib/overlay-data/user-urls.sed",
		],
		reason:
			"The branding helpers and the URL rewrite tables the branding phase reads.",
	},
	{
		id: "engine-pin",
		group: "INV-engine-build-graph",
		paths: [
			"yen-terminal/.ghostty-baseline",
			"yen-terminal/VENDOR_INFO.txt",
			"scripts/lib/upstream.sh",
			"scripts/lib/release-vendor-window.sh",
			"scripts/lib/zig-toolchain.sh",
			"scripts/lib/zig-sdk-workaround.sh",
		],
		reason:
			"The engine source pin, its upstream coordinates and the Zig toolchain checks the engine build needs.",
	},
	{
		id: "vendored-tool-pins",
		group: "INV-vendored-tools",
		paths: [
			"yen-terminal/.btop-baseline",
			"yen-terminal/.fastfetch-baseline",
			"yen-terminal/.fd-baseline",
			"yen-terminal/.lazygit-baseline",
			"yen-terminal/.ripgrep-baseline",
			"scripts/lib/vendor-binary.sh",
			"scripts/lib/vendor-manifest.sh",
		],
		reason: "The pins and the vendor library of the bundled tools.",
	},
	{
		id: "file-browser-pins-and-helper-tests",
		group: "INV-file-browser",
		paths: [
			"yen-terminal/.yazi-baseline",
			"scripts/lib/build-thumb.sh",
			"yen-*thumb/README.md",
			"yen-*thumb/fixtures/**",
			"yen-*thumb/make-fixtures.swift",
			"yen-svgthumb/inspect.swift",
		],
		reason:
			"The yazi pin, the thumbnail helper build script, and the helpers' fixtures, fixture generators and notes, which the helper tests read.",
	},
	{
		id: "zmx-pin",
		group: "INV-zmx-sessions-binary",
		paths: ["yen-terminal/.zmx-baseline"],
		reason: "The zmx source pin that scripts/48-vendor-zmx.sh builds from.",
	},
	{
		id: "license-tooling",
		group: "INV-license-notices",
		paths: [
			"scripts/lib/third-party-components.ts",
			"scripts/lib/third-party-notices.sh",
		],
		reason: "The generator and the release check of the shipped notices.",
	},
	{
		id: "release-tooling",
		group: "INV-release-pipeline",
		paths: [
			"yen-terminal/.applescript-verified",
			"scripts/lib/build-release-phases/**",
			"scripts/lib/finalize-build-phases/**",
			"scripts/lib/units/**",
			"scripts/lib/artifact-url-domain-allowlist.txt",
			"scripts/lib/build-cleanup.sh",
			"scripts/lib/component-xcode-regression.sh",
			"scripts/lib/copy-on-select-compat.sh",
			"scripts/lib/finalize-cleanup.sh",
			"scripts/lib/fingerprint-allowlist.txt",
			"scripts/lib/gate-receipt.sh",
			"scripts/lib/gate-roster.txt",
			"scripts/lib/json-utils.py",
			"scripts/lib/mount-utils.sh",
			"scripts/lib/native-component-paths.sh",
			"scripts/lib/non-concurrency-*",
			"scripts/lib/privileged-*",
			"scripts/lib/python-utils.sh",
			"scripts/lib/release-constants.sh",
			"scripts/lib/required-app-bins.sh",
			"scripts/lib/select-release-deltas.py",
			"scripts/lib/signature-utils.sh",
			"scripts/lib/signing-constants.sh",
			"scripts/lib/sparkle-runtime-floor.sh",
			"scripts/lib/verify-check-only-copy.sh",
			"scripts/lib/verify-macos-floor.sh",
			"scripts/lib/verify-signed-file.sh",
			"scripts/lib/version-utils.sh",
			"scripts/lib/workflow-lock.sh",
			"scripts/lib/xcode-policy.sh",
			"scripts/lib/yen-cli-resolve.sh",
			"scripts/lib/zip-notify.sh",
		],
		reason:
			"The release build, finalize, sign, verify and gate scripts with their allowlists and unit lists.",
	},
	{
		id: "archived-settings",
		exemption: "archived-code",
		paths: ["yen-terminal/archive/**"],
		reason:
			"The archived 2025 Settings implementation; only the docs map names the folder.",
	},
	{
		id: "upstream-repository-metadata",
		exemption: "not-in-product",
		paths: [
			"yen-terminal/.agents/**",
			"yen-terminal/.github/**",
			"yen-terminal/.clang-format",
			"yen-terminal/.editorconfig",
			"yen-terminal/.envrc",
			"yen-terminal/.gitattributes",
			"yen-terminal/.gitmodules",
			"yen-terminal/.mailmap",
			"yen-terminal/.prettierignore",
		],
		reason:
			"Upstream repository metadata kept in the tracked folder: CI workflows, issue templates and editor settings that no build, vendor step or test reads.",
	},
	{
		id: "website-build-id",
		exemption: "not-in-product",
		paths: ["scripts/lib/web-build-id.ts"],
		reason:
			"The website build identifier that next.config.ts reads; the desktop app never runs it.",
	},
];

interface ParityContract {
	check: string;
	contract: string;
}

/** The parity contract of each baseline surface: what the candidate's capture must still list. */
export const PARITY: Record<string, ParityContract> = {
	"app-intent": {
		check: "automated",
		contract: "App Intents and entities",
	},
	applescript: { check: "automated", contract: "AppleScript commands" },
	cli: { check: "automated", contract: "Engine CLI actions" },
	config: { check: "automated", contract: "Config keys with their defaults" },
	"config-value": {
		check: "automated",
		contract: "Config values the app reads",
	},
	"default-keybind": { check: "automated", contract: "Default keybinds" },
	"keybind-action": { check: "automated", contract: "Keybind actions" },
	menu: { check: "automated", contract: "Menu items with their actions" },
	palette: { check: "automated", contract: "Command palette items" },
	theme: { check: "automated", contract: "Bundled themes" },
};

const SHARED_FIXTURE =
	"The candidate bundle and pristine Ghostty at the engine pin, captured by scripts/rebuild/20-baseline-capture.ts from an empty environment.";
const SHARED_EXPECTED =
	"Every item of this surface that YEN 1.313 and pristine Ghostty share, and that no ghostty-baseline row names, is in the candidate's capture with the value of rebuild/rows/baseline-yen.jsonl; scripts/rebuild/22-baseline-compare.ts reports no new gap.";
const YEN_ONLY_EXPECTED =
	"Every YEN-only item of this surface in rebuild/rows/baseline-yen.jsonl is in the candidate's capture with the same value and is reachable.";

export interface ReconData {
	commit: string;
	inventory: InventoryData;
	acceptance: Map<string, Row>;
	tracked: string[];
	ghostty: Row[];
	yen: Row[];
	gaps: Row[];
	entry: EntryData;
	/** The committed records the parity rows are judged by (`122-baseline-judges.ts`). */
	evidence: BaselineEvidence;
}

type Coverage = "covered" | "exempt" | "uncovered";
type Tally = Record<Coverage, number>;

function tally(): Tally {
	return { covered: 0, exempt: 0, uncovered: 0 };
}

/** Each baseline item's class: named by a gap row, shared by both apps, or YEN's own. */
export function baselineClasses(data: ReconData): {
	ghostty: Map<string, string>;
	yen: Map<string, string>;
} {
	const gapGhostty = new Set(data.gaps.map((row) => String(row.ghostty_id)));
	const gapYen = new Set(data.gaps.map((row) => String(row.yen_id)));
	const ghosttyKeys = new Set(data.ghostty.map(keyOf));
	const yenKeys = new Set(data.yen.map(keyOf));
	const ghostty = new Map<string, string>();
	for (const row of data.ghostty) {
		const id = String(row.id);
		if (gapGhostty.has(id)) ghostty.set(id, "gap");
		else ghostty.set(id, yenKeys.has(keyOf(row)) ? "shared" : "unpaired");
	}
	const yen = new Map<string, string>();
	for (const row of data.yen) {
		const id = String(row.id);
		if (gapYen.has(id)) yen.set(id, "gap");
		else yen.set(id, ghosttyKeys.has(keyOf(row)) ? "shared" : "yen-only");
	}
	return { ghostty, yen };
}

function surfaceOf(rows: Row[]): Map<string, Row> {
	return new Map(rows.map((row) => [String(row.id), row]));
}

/** The parity rows: one per surface and class that holds items, from the authored contracts, each judged by `122-baseline-judges.ts`. */
export function parityRows(data: ReconData): Row[] {
	const classes = baselineClasses(data);
	const yenById = surfaceOf(data.yen);
	const groups = new Map<string, Row[]>();
	for (const [id, cls] of classes.yen) {
		if (cls === "gap") continue;
		const row = yenById.get(id) as Row;
		const key = `${cls}|${row.surface}`;
		groups.set(key, [...(groups.get(key) ?? []), row]);
	}
	const rows: Row[] = [];
	for (const [key, members] of [...groups].sort()) {
		const [cls, surface] = key.split("|") as [string, string];
		const parity = PARITY[surface];
		if (!parity) continue;
		const executed = members.every((row) => row.evidence === "executed");
		rows.push({
			...parityOutcome(members, data.evidence),
			check: parity.check,
			comparison: cls,
			contract: `${parity.contract} ${cls === "shared" ? "that YEN shares with Ghostty" : "that only YEN has"} stay as 1.313 ships them`,
			evidence: executed ? "executed" : "source-inspected",
			expected: cls === "shared" ? SHARED_EXPECTED : YEN_ONLY_EXPECTED,
			fixture: SHARED_FIXTURE,
			id: `REC-${cls}.${surface}`,
			items: members.length,
			owner: OWNER,
			reference_evidence: "rebuild/rows/baseline-yen.jsonl",
			surface,
		});
	}
	return rows;
}

function isLive(row: Row | undefined): boolean {
	return row !== undefined && row.status !== "not-applicable";
}

/** Each group's coverage: a live acceptance row, else a recorded drop. */
export function groupCoverage(data: ReconData): Map<string, Coverage> {
	const out = new Map<string, Coverage>();
	for (const group of data.inventory.groups) {
		const cited = Array.isArray(group.acceptance) ? group.acceptance : [];
		const live = cited.some((id) => isLive(data.acceptance.get(String(id))));
		const drop = typeof group.drop === "string" && group.drop.trim() !== "";
		out.set(String(group.id), live ? "covered" : drop ? "exempt" : "uncovered");
	}
	return out;
}

const LINE_SUFFIX = /:\d+$/;

function collectPaths(value: unknown, tracked: Set<string>, out: Set<string>) {
	if (typeof value === "string") {
		const path = value.replace(LINE_SUFFIX, "");
		if (tracked.has(path)) out.add(path);
	} else if (Array.isArray(value)) {
		for (const item of value) collectPaths(item, tracked, out);
	}
}

/** The tracked files one fact row names in any field but its ID. */
function pathsOf(row: Row, tracked: Set<string>): Set<string> {
	const paths = new Set<string>();
	for (const [field, value] of Object.entries(row)) {
		if (field !== "id") collectPaths(value, tracked, paths);
	}
	return paths;
}

/** The groups of the fact rows that name each tracked file. */
export function namingGroups(data: ReconData): Map<string, Set<string>> {
	const tracked = new Set(data.tracked);
	const claims = memberships(data.inventory);
	const out = new Map<string, Set<string>>();
	for (const [set, rows] of data.inventory.facts) {
		for (const row of rows) {
			const groups = claims.get(`${set}:${row.id}`) ?? [];
			for (const path of pathsOf(row, tracked)) {
				out.set(path, new Set([...(out.get(path) ?? []), ...groups]));
			}
		}
	}
	return out;
}

function attributionMatches(rule: Attribution, path: string): boolean {
	return ruleMatches(
		{ set: "tracked", where: { path: rule.paths } },
		"tracked",
		{ path },
	);
}

function bestOf(states: Coverage[]): Coverage {
	if (states.includes("covered")) return "covered";
	return states.includes("exempt") ? "exempt" : "uncovered";
}

interface FileResult {
	tally: Tally;
	named: number;
	byRule: Record<string, number>;
	findings: Finding[];
}

function attributionShapeFindings(
	rules: Attribution[],
	groups: Map<string, Coverage>,
): Finding[] {
	const findings: Finding[] = [];
	for (const rule of rules) {
		const where = `attribution ${rule.id}`;
		if ((rule.group === undefined) === (rule.exemption === undefined)) {
			findings.push({
				where,
				problem: "names neither or both a group and an exemption",
			});
		}
		if (rule.group !== undefined && !groups.has(rule.group)) {
			findings.push({ where, problem: `names unknown group ${rule.group}` });
		}
		if (rule.exemption !== undefined && !(rule.exemption in EXEMPTIONS)) {
			findings.push({ where, problem: `unknown exemption ${rule.exemption}` });
		}
		if (rule.reason.trim().length < 20) {
			findings.push({ where, problem: "no reason" });
		}
	}
	return findings;
}

function ruleCoverage(
	rule: Attribution,
	groups: Map<string, Coverage>,
): Coverage {
	if (rule.exemption !== undefined) return "exempt";
	return groups.get(String(rule.group)) ?? "uncovered";
}

/** Every tracked file: named by a fact row, or matched by exactly one attribution rule. */
export function trackedFiles(
	data: ReconData,
	groups: Map<string, Coverage>,
	rules: Attribution[] = ATTRIBUTIONS,
): FileResult {
	const result: FileResult = {
		tally: tally(),
		named: 0,
		byRule: Object.fromEntries(rules.map((rule) => [rule.id, 0])),
		findings: attributionShapeFindings(rules, groups),
	};
	const naming = namingGroups(data);
	for (const path of data.tracked) {
		const matched = rules.filter((rule) => attributionMatches(rule, path));
		const named = naming.get(path);
		if (named) namedFile(path, named, matched, groups, result);
		else attributedFile(path, matched, groups, result);
	}
	for (const [id, count] of Object.entries(result.byRule)) {
		if (count > 0) continue;
		result.findings.push({
			where: `attribution ${id}`,
			problem: "matches no tracked file",
		});
	}
	return result;
}

/** A file a fact row names takes its groups' coverage; a rule on it is stale. */
function namedFile(
	path: string,
	named: Set<string>,
	matched: Attribution[],
	groups: Map<string, Coverage>,
	result: FileResult,
): void {
	result.named++;
	if (matched.length > 0) {
		result.findings.push({
			where: path,
			problem: `named by a fact row and also attributed by ${matched[0]?.id}`,
		});
	}
	const state = bestOf([...named].map((id) => groups.get(id) ?? "uncovered"));
	result.tally[state]++;
	if (state !== "uncovered") return;
	result.findings.push({
		where: path,
		problem: "its fact rows belong to no covered or exempt group",
	});
}

/** A file no fact row names needs exactly one attribution rule. */
function attributedFile(
	path: string,
	matched: Attribution[],
	groups: Map<string, Coverage>,
	result: FileResult,
): void {
	if (matched.length !== 1) {
		result.tally.uncovered++;
		result.findings.push({
			where: path,
			problem:
				matched.length === 0
					? "uncovered tracked file: no fact row names it and no attribution rule matches it"
					: `matched by ${matched.length} attribution rules`,
		});
		return;
	}
	const rule = matched[0] as Attribution;
	result.byRule[rule.id] = (result.byRule[rule.id] ?? 0) + 1;
	result.tally[ruleCoverage(rule, groups)]++;
}

interface FactResult {
	bySet: Record<string, Tally & { rows: number }>;
	findings: Finding[];
}

/** Every fact row through its one group. */
export function factRows(
	data: ReconData,
	groups: Map<string, Coverage>,
): FactResult {
	const claims = memberships(data.inventory);
	const result: FactResult = { bySet: {}, findings: [] };
	for (const [set, rows] of data.inventory.facts) {
		const entry = { rows: rows.length, ...tally() };
		if (rows.length === 0)
			result.findings.push({ where: set, problem: "empty fact set" });
		for (const row of rows) {
			const ids = claims.get(`${set}:${row.id}`) ?? [];
			const state: Coverage =
				ids.length === 1
					? (groups.get(ids[0] as string) ?? "uncovered")
					: "uncovered";
			entry[state]++;
			if (state === "uncovered") {
				result.findings.push({
					where: `${set}:${row.id}`,
					problem: `uncovered fact row (${ids.length} groups claim it)`,
				});
			}
		}
		result.bySet[set] = entry;
	}
	return result;
}

interface FeatureResult {
	counts: Record<string, Record<string, number>>;
	findings: Finding[];
}

function featureSide(
	side: string,
	classes: Map<string, string>,
	byId: Map<string, Row>,
	parity: Set<string>,
	result: FeatureResult,
): void {
	const counts: Record<string, number> = {
		items: classes.size,
		gap_row: 0,
		parity_row: 0,
		uncovered: 0,
	};
	for (const [id, cls] of classes) {
		if (cls === "gap") {
			counts.gap_row = (counts.gap_row ?? 0) + 1;
			continue;
		}
		const surface = String(byId.get(id)?.surface);
		if (parity.has(`${cls}|${surface}`)) {
			counts.parity_row = (counts.parity_row ?? 0) + 1;
			continue;
		}
		counts.uncovered = (counts.uncovered ?? 0) + 1;
		result.findings.push({
			where: id,
			problem: `uncovered ${side} feature (${cls} on ${surface}): no gap row and no parity row`,
		});
	}
	result.counts[side] = counts;
}

/**
 * A heading is covered by a live entry row that cites it; a retired row's
 * citations are history and cover nothing. A heading a product decision
 * removed is exempt through that decision.
 */
function documentedFeatures(entry: EntryData, result: FeatureResult): void {
	const cited = new Set(
		entry.acceptance
			.filter((row) => !isRetiredRow(row))
			.flatMap((row) =>
				Array.isArray(row.cites) ? row.cites.map(String) : [],
			),
	);
	const exempt = new Set(entry.exemptions.map((row) => String(row.item)));
	const headings = entry.universe.filter((row) =>
		String(row.id).startsWith("EDH-"),
	);
	const counts = {
		items: headings.length,
		covered: 0,
		exempt: 0,
		retired: 0,
		uncovered: 0,
	};
	for (const row of headings) {
		const id = String(row.id);
		if (isRetiredRow(row)) {
			counts.exempt++;
			counts.retired++;
		} else if (cited.has(id)) counts.covered++;
		else if (exempt.has(id)) counts.exempt++;
		else {
			counts.uncovered++;
			result.findings.push({
				where: id,
				problem:
					"uncovered documented feature: no entry row cites it and no exemption names it",
			});
		}
	}
	if (headings.length === 0)
		result.findings.push({
			where: "entry-doc-headings",
			problem: "no documented features",
		});
	result.counts.documented = counts;
}

/** Every baseline item and documented heading against its gap, parity or entry row. */
export function features(data: ReconData, rec: Row[]): FeatureResult {
	const result: FeatureResult = { counts: {}, findings: [] };
	if (data.ghostty.length === 0 || data.yen.length === 0) {
		result.findings.push({
			where: "baseline",
			problem: "empty baseline capture",
		});
	}
	const classes = baselineClasses(data);
	const parity = new Set(rec.map((row) => `${row.comparison}|${row.surface}`));
	featureSide(
		"ghostty",
		classes.ghostty,
		surfaceOf(data.ghostty),
		parity,
		result,
	);
	featureSide("yen", classes.yen, surfaceOf(data.yen), parity, result);
	documentedFeatures(data.entry, result);
	return result;
}

function groupFindings(groups: Map<string, Coverage>): Finding[] {
	const findings: Finding[] = [];
	if (groups.size === 0)
		findings.push({
			where: "inventory-groups",
			problem: "no inventory groups",
		});
	for (const [id, state] of groups) {
		if (state === "uncovered")
			findings.push({
				where: id,
				problem: "uncovered group: no live acceptance row and no recorded drop",
			});
	}
	return findings;
}

function sum(tallies: Tally[]): Tally {
	const out = tally();
	for (const t of tallies) {
		out.covered += t.covered;
		out.exempt += t.exempt;
		out.uncovered += t.uncovered;
	}
	return out;
}

const DEFINITIONS = {
	feature:
		"Every item of the Ghostty and YEN baseline captures (config keys, config values, keybind actions, default keybinds, menu and palette items, App Intents, AppleScript, engine CLI actions and themes) has a ghostty-baseline gap row or the parity row of its surface and class; every heading of the owner docs, the public manual and public/llms.txt is cited by a live entry acceptance row, exempt as no-contract, or retired by a product decision.",
	group:
		"Every inventory group cites at least one acceptance row whose status is not not-applicable, or records a decision to drop its members.",
	not_proven: [
		"That any acceptance row passes: every row is still pending, so reconciled means listed, not tested.",
		"That a row's contract fully describes its members: a group with one live row covers every member, and a parity row covers a whole surface.",
		"That an exempt or dropped item is safe to lose: the drop reasons and exemptions are reviewed text, not checks.",
		"Engine behavior that no fact row, baseline item or heading names, such as an engine code path the inventory reads only as a compiled file.",
		"Untracked inputs other than the generated mirror's compiled files and the six fact sets: for example the vendored binaries' own sources.",
	],
	source:
		"Every row of the six source and bundle fact sets belongs to exactly one inventory group that is covered or exempt, and every file tracked at app.commit under the product paths and the thumbnail helpers is named by such a fact row or matched by exactly one attribution rule that names a group or an exemption with its reason.",
};

export interface Reconciliation {
	findings: Finding[];
	rowsText: string;
	recordText: string;
	receipt: string;
}

/** The parity rows, the record and every finding, from committed data only. */
export function reconcile(
	data: ReconData,
	rec: Row[] = parityRows(data),
): Reconciliation {
	const groups = groupCoverage(data);
	const facts = factRows(data, groups);
	const files = trackedFiles(data, groups);
	const feats = features(data, rec);
	if (data.tracked.length === 0)
		files.findings.push({ where: "tracked", problem: "no tracked files" });
	const groupTally = tally();
	for (const state of groups.values()) groupTally[state]++;
	const findings = [
		...groupFindings(groups),
		...facts.findings,
		...files.findings,
		...feats.findings,
	];
	const rowsText = canonicalJsonl(rec);
	const factTotal = sum(Object.values(facts.bySet));
	const record = {
		app_commit: data.commit,
		definitions: DEFINITIONS,
		exemptions: EXEMPTIONS,
		features: feats.counts,
		groups: {
			...groupTally,
			exempt_ids: [...groups]
				.filter(([, s]) => s === "exempt")
				.map(([id]) => id)
				.sort(),
			groups: groups.size,
		},
		set_digest: sha256(rowsText),
		sources: {
			fact_rows: { by_set: facts.bySet, total: factTotal },
			tracked_files: {
				...files.tally,
				attributions: ATTRIBUTIONS.map((rule) => ({
					files: files.byRule[rule.id] ?? 0,
					id: rule.id,
					reason: rule.reason,
					target: rule.group ?? rule.exemption,
				})),
				files: data.tracked.length,
				named_by_fact_rows: files.named,
				roots: TRACKED_ROOTS,
			},
		},
	};
	const yenCounts = feats.counts.yen ?? {};
	const ghCounts = feats.counts.ghostty ?? {};
	const doc = feats.counts.documented ?? {};
	const receipt = [
		`fact_rows=${factTotal.covered + factTotal.exempt + factTotal.uncovered} covered=${factTotal.covered} exempt=${factTotal.exempt} uncovered=${factTotal.uncovered}`,
		`tracked=${data.tracked.length} covered=${files.tally.covered} exempt=${files.tally.exempt} uncovered=${files.tally.uncovered}`,
		`groups=${groups.size} covered=${groupTally.covered} exempt=${groupTally.exempt} uncovered=${groupTally.uncovered}`,
		`features=${(ghCounts.items ?? 0) + (yenCounts.items ?? 0) + (doc.items ?? 0)} uncovered=${(ghCounts.uncovered ?? 0) + (yenCounts.uncovered ?? 0) + (doc.uncovered ?? 0)}`,
		`findings=${findings.length}`,
	].join(" | ");
	return { findings, rowsText, recordText: canonicalJson(record), receipt };
}

/** The tracked files of the reference under the reconciled roots, from git objects. */
export function trackedAt(root: string, commit: string): string[] {
	return git(
		["ls-tree", "-r", "--name-only", commit, "--", ...TRACKED_ROOTS],
		root,
	)
		.split("\n")
		.filter((path) => path.length > 0 && !NOT_REFERENCE.test(path))
		.sort();
}

export function readReconData(root: string): ReconData {
	const commit = appCommit(root);
	return {
		commit,
		inventory: readInventoryData(root),
		acceptance: acceptanceRows(root),
		tracked: trackedAt(root, commit),
		ghostty: setRows(root, "baseline-ghostty"),
		yen: setRows(root, "baseline-yen"),
		gaps: setRows(root, "ghostty-baseline"),
		entry: readEntryData(root),
		evidence: baselineEvidence(root),
	};
}

function main(): void {
	const check = process.argv.includes("--check");
	const result = reconcile(readReconData(REPO_ROOT));
	for (const finding of result.findings)
		console.error(`FAIL ${finding.where}: ${finding.problem}`);
	const stale = writeOrCheck(
		REPO_ROOT,
		[
			[REC_ROWS, result.rowsText],
			[REC_RECORD, result.recordText],
		],
		check,
	);
	if (result.findings.length > 0 || (check && stale > 0)) {
		console.error(`FAIL|reconciliation|${result.receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|reconciliation|${result.receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
