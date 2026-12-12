// The offline checks of the Phase 3 exit (`_docs/16-rebuild.md` → Phase 3
// exit check): the admission count against the matrix, the compiled test
// list of a host build, the Info.plist keys of a host bundle against the
// reference, and the matrix rows that do not depend on the VT backend. Each
// function reads data it is given, so a test can hand it a fixture.

import {
	compareBundles,
	differenceFindings,
	type Recorded,
	type SnapEntry,
} from "../57-host-bundle";

// ---------------------------------------------------------------------------
// Admission count

/** A file of the tracked host: a `THA` row of `rebuild/rows/tracked-host.jsonl`. */
export interface HostRow {
	path: string;
	class: string;
	host: string | null;
}

/** A matrix row that decides a source: its inventory label through its `INV` group. */
export interface MatrixFile {
	path: string;
	label: string;
	group: string;
}

export interface AdmissionCount {
	host_files: number;
	by_label: Record<string, number>;
	keep_rows: number;
	retire_rows: number;
	findings: string[];
}

function bump(map: Record<string, number>, key: string): void {
	map[key] = (map[key] ?? 0) + 1;
}

/**
 * Join the host's files with the matrix: a host file with no matrix row or
 * with an unlabeled one, a file in the host whose row says retire, and a
 * keep row with no file in the host each fail. A file the host lists without
 * a host path (an alias it leaves out) is not in the host.
 */
export function admissionCount(
	host: HostRow[],
	matrix: MatrixFile[],
): AdmissionCount {
	const byPath = new Map(matrix.map((m) => [m.path, m]));
	const inHost = new Set(host.filter((h) => h.host).map((h) => h.path));
	const findings: string[] = [];
	const byLabel: Record<string, number> = {};
	for (const h of host) {
		if (!h.host) continue;
		const m = byPath.get(h.path);
		if (!m || m.label === "none")
			findings.push(`${h.path}: in the host with no matrix row`);
		else if (m.label === "retire")
			findings.push(
				`${h.path}: in the host, but its row ${m.group} says retire`,
			);
		bump(byLabel, m?.label ?? "none");
	}
	for (const m of matrix)
		if (m.label === "keep" && !inHost.has(m.path))
			findings.push(
				`${m.path}: its row ${m.group} says keep, but the host has no file`,
			);
	return {
		host_files: inHost.size,
		by_label: byLabel,
		keep_rows: matrix.filter((m) => m.label === "keep").length,
		retire_rows: matrix.filter((m) => m.label === "retire").length,
		findings,
	};
}

// ---------------------------------------------------------------------------
// Compiled test list

export const TEST_TARGETS = ["YENTests", "YENUITests"];

/** Each admitted test file a build did not compile, and each file it compiled that is not admitted. */
export function testListFindings(
	expected: Map<string, string[]>,
	compiled: Map<string, string[]>,
	targets: string[] = TEST_TARGETS,
): string[] {
	const out: string[] = [];
	for (const t of targets) {
		const want = expected.get(t) ?? [];
		const have = new Set(compiled.get(t) ?? []);
		if (want.length === 0) out.push(`${t}: no admitted test file`);
		for (const f of want)
			if (!have.has(f)) out.push(`${t}: ${f} is admitted but was not compiled`);
		for (const f of have)
			if (!want.includes(f))
				out.push(`${t}: ${f} was compiled but is not admitted`);
	}
	return out;
}

// ---------------------------------------------------------------------------
// Info.plist keys

export const INFO_PLIST = "Contents/Info.plist";

/**
 * Compare a host bundle's Info.plist keys with the recorded reference keys
 * under the recorded differences that name an Info.plist key: a key the host
 * lacks, adds or changes without a recorded cause fails, naming the key.
 */
export function plistFindings(
	hostKeys: Record<string, string>,
	referenceKeys: Record<string, string>,
	recorded: Recorded[],
): string[] {
	const entry = (keys: Record<string, string>): SnapEntry => ({
		path: INFO_PLIST,
		type: "plist",
		plist_keys: keys,
	});
	const outcomes = compareBundles([entry(hostKeys)], [entry(referenceKeys)]);
	const own = recorded.filter((r) => r.key.startsWith(`plist:${INFO_PLIST}#`));
	return differenceFindings(outcomes, own);
}

// ---------------------------------------------------------------------------
// Matrix rows and the VT backend

/** The acceptance sets of the matrix, each row with a `check` and a `reference_evidence`. */
export const MATRIX_SETS = [
	"entry-identity",
	"entry-ide-flags",
	"entry-privacy",
	"entry-sessions",
	"entry-shell-cli",
	"entry-workspace",
	"ghostty-baseline",
	"inventory-acceptance",
	"upstream-vt",
];

/**
 * Rows whose behavior the terminal engine produces: its parser and replies,
 * renderer, configuration layer, engine CLI or engine build. A direct
 * backend replaces that code, so a Phase 3 comparison on the same engine
 * says nothing about them. Each entry names its reason.
 */
export interface VtRule {
	set: string;
	/** Every row of the set, rows of these surfaces, or these row IDs. */
	all?: true | undefined;
	surfaces?: string[] | undefined;
	ids?: string[] | undefined;
	reason: string;
}

export const VT_RULES: VtRule[] = [
	{
		set: "upstream-vt",
		all: true,
		reason: "An upstream libghostty-vt commit: the VT library's own behavior.",
	},
	{
		set: "ghostty-baseline",
		surfaces: ["config", "config-value", "default-keybind", "theme"],
		reason:
			"A configuration key, value, default keybind or theme that the engine's configuration layer parses and applies.",
	},
	{
		set: "entry-identity",
		ids: [
			"EID-colorterm",
			"EID-da1",
			"EID-da2",
			"EID-term",
			"EID-terminfo",
			"EID-xtversion",
		],
		reason:
			"A terminal identity the engine answers or declares: a device-attributes or version reply, TERM, COLORTERM or the terminfo entry.",
	},
	{
		set: "inventory-acceptance",
		ids: [
			"IAC-clipboard-confirmation",
			"IAC-config-default-overrides",
			"IAC-config-file-compat",
			"IAC-engine-build-graph",
			"IAC-engine-cli-actions",
			"IAC-engine-shell-resources",
			"IAC-locale-palette",
			"IAC-renderer-text",
			"IAC-right-click-selection",
			"IAC-secure-keyboard-entry",
			"IAC-terminal-inspector",
		],
		reason:
			"Behavior the engine produces: OSC 52 parsing, the configuration layer, the engine build or CLI, engine command titles, text rendering, selection, password-prompt detection or the inspector.",
	},
];

function ruleMatches(rule: VtRule, row: MatrixRow): boolean {
	if (rule.all) return true;
	if (rule.surfaces) return rule.surfaces.includes(String(row.surface));
	return rule.ids?.includes(row.id) ?? false;
}

/** A rule's ID that names no row of its set, and a rule whose set is not in the matrix. */
export function vtRuleFindings(sets: Map<string, MatrixRow[]>): string[] {
	const out: string[] = [];
	for (const rule of VT_RULES) {
		const rows = sets.get(rule.set);
		if (!rows) {
			out.push(`VT rule for ${rule.set}: no such matrix set`);
			continue;
		}
		const ids = new Set(rows.map((r) => r.id));
		for (const id of rule.ids ?? [])
			if (!ids.has(id)) out.push(`VT rule for ${rule.set}: ${id} names no row`);
		if (!rows.some((r) => ruleMatches(rule, r)))
			out.push(`VT rule for ${rule.set}: matches no row`);
	}
	return out;
}

export interface MatrixRow {
	id: string;
	check: string | null;
	reference_evidence: string | null;
	surface?: string | undefined;
}

/** The reason a row depends on the VT backend, or null. */
export function vtReason(set: string, row: MatrixRow): string | null {
	const rule = VT_RULES.find((r) => r.set === set && ruleMatches(r, row));
	return rule ? rule.reason : null;
}

/** The kind of existing test a row's reference evidence names. */
export function coverage(row: MatrixRow): string {
	const ev = row.reference_evidence ?? "";
	if (/^tests\/.+\.(test|policy|prod|integration)\.tsx?$/.test(ev))
		return "offline-test";
	if (ev.startsWith("yen-terminal/overlays/macos/Tests/")) return "native-test";
	if (ev.startsWith("rebuild/")) return "reference-record";
	return "none";
}

export interface MatrixSummary {
	rows: number;
	vt_dependent: number;
	independent: number;
	by_area: Record<string, number>;
	by_coverage: Record<string, number>;
	by_check: Record<string, number>;
	/** Independent rows whose test has run against the host build. */
	run_against_host: number;
}

/**
 * Count the matrix rows that do not depend on the VT backend, by area (set),
 * by the kind of test that covers them and by their check, and those whose
 * test ran on both builds' files (`ran`, from 100-offline-matrix.ts). The
 * native tests need a launched test host.
 */
export function matrixSummary(
	sets: Map<string, MatrixRow[]>,
	ran: ReadonlySet<string> = new Set(),
): MatrixSummary {
	const out: MatrixSummary = {
		rows: 0,
		vt_dependent: 0,
		independent: 0,
		by_area: {},
		by_coverage: {},
		by_check: {},
		run_against_host: 0,
	};
	for (const [set, rows] of sets) {
		for (const row of rows) {
			out.rows++;
			if (vtReason(set, row)) {
				out.vt_dependent++;
				continue;
			}
			out.independent++;
			if (ran.has(row.id)) out.run_against_host++;
			bump(out.by_area, set);
			bump(out.by_coverage, coverage(row));
			bump(out.by_check, row.check ?? "none");
		}
	}
	return out;
}

// ---------------------------------------------------------------------------
// Files under a synchronized group with no plan entry

/** A synchronized group folder of the host project (`GROUPS` in `lib/tracked-host.ts`). */
export interface GroupFolder {
	key: string;
	folder: string;
}

/** Finder's folder metadata, which Xcode does not build. */
const IGNORED = new Set([".DS_Store"]);

/**
 * Every file under each synchronized group folder that no plan entry names
 * as its host path. The host compiles such a file with no admission row, and
 * only a 54 build would notice, so it fails here, offline. `list` returns
 * each file under a folder as a path relative to the repository root.
 */
export function unplannedFiles(
	groups: GroupFolder[],
	planned: Set<string>,
	list: (folder: string) => string[],
): { walked: number; findings: string[] } {
	let walked = 0;
	const findings: string[] = [];
	for (const g of groups) {
		const files = list(g.folder).filter(
			(p) => !IGNORED.has(p.split("/").pop() as string),
		);
		if (files.length === 0)
			findings.push(
				`${g.folder}: the synchronized group ${g.key} holds no file`,
			);
		walked += files.length;
		for (const p of files)
			if (!planned.has(p))
				findings.push(
					`${p}: under the synchronized group ${g.key} with no host-admission row; a shipping fix that adds a YEN-owned file must be admitted before the host builds`,
				);
	}
	return { walked, findings };
}
