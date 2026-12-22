// The acceptance rows of the matrix: which sets hold them, which depend on
// the terminal engine, and what kind of evidence each names
// (`_docs/16-rebuild.md` → Offline rows). Each function reads data it is
// given, so a test can hand it a fixture.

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
 * renderer, configuration layer, engine CLI or engine build. An offline test
 * of the tree's files does not run that code, so it says nothing about them.
 * Each entry names its reason.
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
