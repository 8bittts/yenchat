// Extract the entry-point universe of the rebuild matrix from tracked sources
// (`_docs/16-rebuild.md` → Entry points): every `yen` CLI command, subcommand
// and flag, every shell-integration function, hook, feature and variable,
// every preference key, managed config key and Settings control, every native
// test suite, every manual check script, and every feature heading of the
// owner docs, the public manual and `public/llms.txt`.
//
// Each item names the files it came from, so a source change shows up as a
// diff of the generated sets. `tests/194-rebuild-entry-points.test.ts` runs
// the same extraction and fails when a committed set differs from it.
//
// Usage: bun scripts/rebuild/40-entry-universe.ts [--check]

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJsonl,
	machinePrivacyContext,
	privacyFindings,
	type Row,
} from "../lib/rebuild-data";
import {
	carryRetiredRows,
	DECISIONS_PATH,
	type Decision,
} from "../lib/rebuild-decisions";

/** Reads the files the extractors use, from a checkout or a fixture copy. */
/** A capture group of a regex match, or "" when it did not take part. */
function group(match: RegExpMatchArray, index: number): string {
	return match[index] ?? "";
}

export interface SourceTree {
	/** Repo-relative paths of the files under `dir`, sorted. */
	list(dir: string): string[];
	read(path: string): string;
	exists(path: string): boolean;
}

export interface UniverseSet {
	name: string;
	file: string;
	prefix: string;
	extract(tree: SourceTree): Row[];
}

const CLI_ENTRY = "yen-cli/bin/yen";
const CLI_COMMANDS = "yen-cli/commands/core";
const SHELL_DIR = "yen-terminal/customizations/shell-integration";
const SWIFT_SOURCES = "yen-terminal/overlays/macos/Sources";
const SWIFT_TESTS = "yen-terminal/overlays/macos/Tests";
const SETTINGS_DIR = `${SWIFT_SOURCES}/Features/Settings`;
const MANUAL_DIRS = ["scripts/manual", "scripts/native"];
const MANUAL_PAGE = "app/docs/docs-client.tsx";
const LLMS = "public/llms.txt";

/** Owner docs whose headings are entry points, and whether bold leads count. */
export const HEADING_DOCS: [string, boolean][] = [
	["_docs/01-architecture.md", true],
	["_docs/02-design-system.md", false],
	["_docs/04-security.md", false],
	["_docs/05-infrastructure.md", false],
	["_docs/09-quality.md", false],
	["_docs/11-speech-to-text.md", true],
	["_docs/12-commands.md", true],
	["_docs/13-desktop-features.md", true],
	["_docs/14-file-browser.md", true],
	["_docs/15-browser.md", true],
];

/** Every path the extractors read, for building a fixture copy. */
export const SOURCE_DIRS = [
	"yen-cli/bin",
	CLI_COMMANDS,
	"yen-cli/lib",
	SHELL_DIR,
	SWIFT_SOURCES,
	SWIFT_TESTS,
	...MANUAL_DIRS,
	"_docs",
	"app/docs",
	"public/llms.txt",
];

// ---------------------------------------------------------------------------
// Trees

function walk(root: string, dir: string): string[] {
	const full = join(root, dir);
	if (!existsSync(full)) return [];
	const out: string[] = [];
	for (const entry of readdirSync(full, { withFileTypes: true })) {
		const rel = `${dir}/${entry.name}`;
		if (entry.isDirectory()) out.push(...walk(root, rel));
		else if (entry.isFile()) out.push(rel);
	}
	return out;
}

/** A plain directory, such as a fixture copy: every file counts. */
export function directoryTree(root: string): SourceTree {
	return {
		list: (dir) => walk(root, dir).sort(),
		read: (path) => readFileSync(join(root, path), "utf8"),
		exists: (path) => existsSync(join(root, path)),
	};
}

/**
 * A git checkout: only tracked files count, so an untracked scratch file or
 * the generated mirror never enters the universe.
 */
export function gitTree(root: string): SourceTree {
	const result = spawnSync("git", ["-C", root, "ls-files", "-z"], {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
	if (result.status !== 0) throw new Error("git ls-files failed");
	const tracked = result.stdout.split("\0").filter((p) => p.length > 0);
	const set = new Set(tracked);
	return {
		list: (dir) =>
			tracked.filter((p) => p === dir || p.startsWith(`${dir}/`)).sort(),
		read: (path) => readFileSync(join(root, path), "utf8"),
		exists: (path) => set.has(path),
	};
}

// ---------------------------------------------------------------------------
// Shared helpers

/**
 * An ID key from free text: only the characters an ID allows. An underscore
 * becomes a dot, so `a_b` and `a-b` stay two keys.
 */
export function idKey(text: string): string {
	const key = text
		.replace(/_/g, ".")
		.replace(/[^A-Za-z0-9.-]+/g, "-")
		.replace(/^[^A-Za-z0-9]+/, "")
		.replace(/-+$/, "");
	if (key.length > 0) return key;
	return `x${Buffer.from(text).toString("hex")}`;
}

export function slug(text: string): string {
	return text
		.toLowerCase()
		.replace(/`/g, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

function basename(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

/** Collects items by ID; a second sighting adds its source, never a row. */
class ItemBag {
	private readonly items = new Map<string, Row>();

	add(id: string, fields: Row, source: string): void {
		const existing = this.items.get(id);
		if (!existing) {
			this.items.set(id, { ...fields, id, sources: [source] });
			return;
		}
		for (const [key, value] of Object.entries(fields)) {
			if (existing[key] !== value) {
				throw new Error(`id ${id} names two items (${key})`);
			}
		}
		const sources = existing.sources as string[];
		if (!sources.includes(source)) sources.push(source);
		sources.sort();
	}

	rows(owner: string): Row[] {
		return [...this.items.values()].map((row) => ({
			...row,
			owner,
			evidence: "source-inspected",
		}));
	}
}

// ---------------------------------------------------------------------------
// CLI

const WORD = /^[a-z][a-z0-9_-]*$/;
const FLAG = /^--?[A-Za-z0-9][A-Za-z0-9-]*$/;

/** The tokens of every `case` arm label in a shell script. */
export function caseArmTokens(text: string): string[] {
	const tokens: string[] = [];
	for (const line of text.split("\n")) {
		const match = line.match(/^\s*((?:"?[^\s()"]*"?\s*\|\s*)*"?[^\s()"]+"?)\)/);
		if (!match || line.includes("()")) continue;
		for (const raw of group(match, 1).split("|")) {
			const token = raw.trim().replace(/^"|"$/g, "");
			if (WORD.test(token) || FLAG.test(token)) tokens.push(token);
		}
	}
	return tokens;
}

/**
 * The words a script compares its first argument with in an if-test, such as
 * `if [[ "${1:-}" == "review" ]]`: a subcommand that no `case` arm names.
 */
export function ifTestTokens(text: string): string[] {
	const tokens: string[] = [];
	for (const m of text.matchAll(
		/^\s*(?:el)?if \[\[ "\$(?:\{1(?::-)?\}|1)" == "?([^"\s\]]+)"? \]\]/gm,
	)) {
		const token = group(m, 1);
		if (WORD.test(token)) tokens.push(token);
	}
	return tokens;
}

function functionBody(text: string, name: string): string {
	const start = text.indexOf(`\n${name}() {`);
	if (start < 0) throw new Error(`function ${name} not found`);
	// A body ends at a closing brace in column 0 followed by the next
	// top-level definition, never at a brace inside an emitted heredoc.
	const next = text
		.slice(start + 1)
		.search(/\n\}\n\n(?:[A-Za-z_]+\(\) \{|# =+\n|main )/);
	return text.slice(start, next < 0 ? undefined : start + 1 + next);
}

function addCliToken(
	bag: ItemBag,
	command: string,
	token: string,
	source: string,
): void {
	const kind = token.startsWith("-") ? "flag" : "word";
	bag.add(
		`ECL-${idKey(`${command}.${token}`)}`,
		{ command, kind, name: token },
		source,
	);
}

function extractCliEntry(tree: SourceTree, bag: ItemBag): void {
	const text = tree.read(CLI_ENTRY);
	for (const token of caseArmTokens(functionBody(text, "main"))) {
		if (token.startsWith("-")) addCliToken(bag, "yen", token, CLI_ENTRY);
		else
			bag.add(
				`ECL-${idKey(token)}`,
				{ command: token, kind: "command", name: token },
				CLI_ENTRY,
			);
	}
	const builtins = text.match(/^\s*commands\+=\(([a-z][^)$"]*)\)/m);
	if (!builtins) throw new Error("suggest_command builtins line not found");
	for (const name of group(builtins, 1).trim().split(/\s+/)) {
		bag.add(
			`ECL-${idKey(name)}`,
			{ command: name, kind: "command", name },
			CLI_ENTRY,
		);
	}
	for (const token of caseArmTokens(functionBody(text, "show_init"))) {
		addCliToken(bag, "init", token, CLI_ENTRY);
	}
	const aliases = text.match(/_YEN_ALIASES='([^']*)'/);
	if (!aliases) throw new Error("_YEN_ALIASES table not found");
	for (const line of group(aliases, 1).split("\n")) {
		const [fn] = line.trim().split(/\s+/);
		if (fn)
			bag.add(
				`ECL-init.wrapper.${idKey(fn)}`,
				{ command: "init", kind: "wrapper", name: fn },
				CLI_ENTRY,
			);
	}
}

function extractCli(tree: SourceTree): Row[] {
	const bag = new ItemBag();
	extractCliEntry(tree, bag);
	for (const path of tree.list(CLI_COMMANDS)) {
		const command = basename(path);
		bag.add(
			`ECL-${idKey(command)}`,
			{ command, kind: "command", name: command },
			path,
		);
		const text = tree.read(path);
		for (const token of [...caseArmTokens(text), ...ifTestTokens(text)]) {
			addCliToken(bag, command, token, path);
		}
	}
	return bag.rows("_docs/12-commands.md");
}

// ---------------------------------------------------------------------------
// Shell integration

const HOOK_PATTERNS: [RegExp, string | null][] = [
	[/\b(precmd|preexec|chpwd|zshexit)_functions\+?=\(([^)]*)\)/g, null],
	[/__yen_append_unique_hook\s+(\w+)\s+"(\w+)"/g, null],
	[/\bPROMPT_COMMAND\+?=\(?"?\s*(__yen_\w+)/g, "PROMPT_COMMAND"],
	[/__yen_ps0=.*?(__yen_\w+)/g, "PS0"],
];

function hookNames(text: string): string[] {
	const names: string[] = [];
	for (const [pattern, fixed] of HOOK_PATTERNS) {
		for (const match of text.matchAll(pattern)) {
			if (fixed) {
				names.push(`${fixed}:${group(match, 1)}`);
				continue;
			}
			const array = group(match, 1).endsWith("_functions")
				? group(match, 1)
				: `${group(match, 1)}_functions`;
			for (const fn of group(match, 2).match(/_+yen_[a-z_]+/g) ?? []) {
				names.push(`${array}:${fn}`);
			}
		}
	}
	return names;
}

function shellItems(text: string): [string, string][] {
	const items: [string, string][] = [];
	const fn = /^\s*(?:function\s+)?([A-Za-z][A-Za-z0-9_-]*)\s*(?:\(\))?\s*\{/gm;
	for (const match of text.matchAll(fn)) {
		if (/^(if|then|else|for|while|case|do)$/.test(group(match, 1))) continue;
		items.push(["function", group(match, 1)]);
	}
	for (const match of text.matchAll(/^\s*alias\s+'?([^'=\s]+)'?=/gm)) {
		items.push(["alias", group(match, 1)]);
	}
	for (const match of text.matchAll(
		/YEN_SHELL_FEATURES"?\s*==\s*\*"?([a-z-]+?)\*?"?\*/g,
	)) {
		items.push(["feature", group(match, 1).replace(/-$/, "")]);
	}
	for (const match of text.matchAll(/\bYEN_[A-Z0-9_]+/g)) {
		items.push(["variable", group(match, 0)]);
	}
	for (const name of hookNames(text)) items.push(["hook", name]);
	return items;
}

function extractShell(tree: SourceTree): Row[] {
	const bag = new ItemBag();
	for (const path of tree.list(SHELL_DIR)) {
		for (const [kind, name] of shellItems(tree.read(path))) {
			bag.add(`ESH-${kind}.${idKey(name)}`, { kind, name }, path);
		}
	}
	return bag.rows("_docs/12-commands.md");
}

// ---------------------------------------------------------------------------
// Preferences, managed config keys, Settings controls

const KEY_LITERAL =
	/\blet\s+(\w+)\s*(?::\s*String\s*)?=\s*"((?:com\.yenchat\.yen\.|YENNotification)[^"\\]*)"/g;
const IPC_BLOCK = /enum YENDistributedNotificationIdentifier\s*\{([^}]*)\}/;
const COMPUTED_KEY =
	/\bvar\s+\w*[Kk]ey\s*:\s*String\s*\{\s*"((?:com\.yenchat\.yen\.|YENNotification)[^"\\]*)\\\(/g;
const CONTROL =
	/\b(?:Section|Toggle|Picker|Stepper|LabeledContent|Button|ColorPicker|Slider)\(\s*"([^"\\]+)"|\btitle:\s*"([^"\\]+)"/g;
const CONTROL_FILES = [
	"SettingsStudioPanes.swift",
	"SettingsShortcutsPane.swift",
];

function preferenceKeys(text: string): string[] {
	const keys: string[] = [];
	const flat = text.replace(IPC_BLOCK, "").replace(/=\s*\n\s*"/g, '= "');
	for (const match of flat.matchAll(KEY_LITERAL)) {
		if (!/(UserInfo|Message)Key$/.test(group(match, 1)))
			keys.push(group(match, 2));
	}
	for (const match of flat.matchAll(COMPUTED_KEY))
		keys.push(`${group(match, 1)}<service>`);
	return keys;
}

function extractPreferenceKeys(tree: SourceTree, bag: ItemBag): void {
	for (const path of tree
		.list(SWIFT_SOURCES)
		.filter((p) => p.endsWith(".swift"))) {
		const text = tree.read(path);
		for (const key of preferenceKeys(text)) {
			bag.add(
				`EPR-defaults.${idKey(key)}`,
				{ kind: "defaults-key", name: key },
				path,
			);
		}
		const ipc = text.match(IPC_BLOCK);
		for (const match of (ipc ? group(ipc, 1) : "").matchAll(/"([^"]+)"/g) ??
			[]) {
			bag.add(
				`EPR-ipc.${idKey(group(match, 1))}`,
				{ kind: "distributed-notification", name: group(match, 1) },
				path,
			);
		}
	}
}

function extractManagedConfig(tree: SourceTree, bag: ItemBag): void {
	const path = `${SETTINGS_DIR}/SettingsController.swift`;
	const text = tree.read(path);
	const start = text.indexOf(
		"managedConfigSettings: [ManagedConfigSetting] = [",
	);
	const end = text.indexOf("managedConfigSettingsByKey", start);
	if (start < 0 || end < 0)
		throw new Error("managedConfigSettings table not found");
	const table = text.slice(start, end);
	for (const match of table.matchAll(
		/\.value\(\s*"([a-z0-9-]+)"|\bkey:\s*"([a-z0-9-]+)"/g,
	)) {
		const key = group(match, 1) || group(match, 2);
		bag.add(
			`EPR-config.${idKey(key)}`,
			{ kind: "managed-config-key", name: key },
			path,
		);
	}
}

function extractControls(tree: SourceTree, bag: ItemBag): void {
	for (const file of CONTROL_FILES) {
		const path = `${SETTINGS_DIR}/${file}`;
		for (const match of tree.read(path).matchAll(CONTROL)) {
			const label = group(match, 1) || group(match, 2);
			bag.add(
				`EPR-control.${slug(label)}`,
				{ kind: "settings-control", name: label },
				path,
			);
		}
	}
	const panel = tree.read(`${SETTINGS_DIR}/SettingsPanel.swift`);
	const panes = panel.match(
		/enum SettingsPane: String, CaseIterable \{([^}]*?)\n\n/,
	);
	if (!panes) throw new Error("SettingsPane enum not found");
	for (const match of group(panes, 1).matchAll(/case (\w+)/g)) {
		bag.add(
			`EPR-pane.${group(match, 1)}`,
			{ kind: "settings-pane", name: group(match, 1) },
			`${SETTINGS_DIR}/SettingsPanel.swift`,
		);
	}
}

function extractPreferences(tree: SourceTree): Row[] {
	const bag = new ItemBag();
	extractPreferenceKeys(tree, bag);
	extractManagedConfig(tree, bag);
	extractControls(tree, bag);
	return bag.rows("_docs/13-desktop-features.md");
}

// ---------------------------------------------------------------------------
// Native test suites and manual checks

const SUITE =
	/^(?:@[A-Za-z]+(?:\([^)\n]*\))?\s+)*(?:final\s+)?(?:class|struct)\s+([A-Za-z0-9_]+)([^{\n]*)/gm;

export function suiteNames(text: string): string[] {
	const names: string[] = [];
	for (const match of text.matchAll(SUITE)) {
		const [whole, name = "", rest = ""] = match;
		if (
			name.endsWith("Tests") ||
			rest.includes("XCTestCase") ||
			whole.includes("@Suite")
		) {
			names.push(name);
		}
	}
	return names;
}

function extractSuites(tree: SourceTree): Row[] {
	const rows: Row[] = [];
	const seen = new Set<string>();
	for (const path of tree
		.list(SWIFT_TESTS)
		.filter((p) => p.endsWith(".swift"))) {
		for (const suite of suiteNames(tree.read(path))) {
			const id = `ENS-${idKey(suite)}`;
			if (seen.has(id)) throw new Error(`suite ${suite} declared twice`);
			seen.add(id);
			rows.push({
				id,
				owner: "_docs/09-quality.md",
				evidence: "source-inspected",
				suite,
				file: path,
			});
		}
	}
	return rows;
}

function extractManualChecks(tree: SourceTree): Row[] {
	return MANUAL_DIRS.flatMap((dir) => tree.list(dir)).map((file) => ({
		id: `EMC-${idKey(basename(file))}`,
		owner: "_docs/09-quality.md",
		evidence: "source-inspected",
		file,
	}));
}

// ---------------------------------------------------------------------------
// Doc, manual and llms.txt headings

function headingItems(text: string, withLeads: boolean): [string, string][] {
	const items: [string, string][] = [];
	let inFence = false;
	for (const line of text.split("\n")) {
		if (line.startsWith("```")) inFence = !inFence;
		if (inFence) continue;
		const heading = line.match(/^(#{2,4})\s+(.+?)\s*$/);
		if (heading)
			items.push([`h${group(heading, 1).length}`, group(heading, 2)]);
		const lead = withLeads ? line.match(/^\*\*([^*]+?)\*\*/) : null;
		if (lead) items.push(["lead", group(lead, 1).replace(/[.:]$/, "").trim()]);
	}
	return items;
}

function addHeadings(
	bag: ItemBag,
	prefix: string,
	path: string,
	items: [string, string][],
): void {
	const counts = new Map<string, number>();
	for (const [kind, heading] of items) {
		const base = `${prefix}.${slug(heading)}`;
		const n = (counts.get(base) ?? 0) + 1;
		counts.set(base, n);
		const key = n === 1 ? base : `${base}-${n}`;
		bag.add(`EDH-${key}`, { doc: path, kind, heading }, path);
	}
}

function manualItems(text: string): [string, string][] {
	const items: [string, string][] = [];
	const pattern =
		/<DocSection id="[^"]*" title="([^"]+)"|<Steps title="([^"]+)"|<h3[^>]*>\s*([^<{]+?)\s*</g;
	for (const match of text.matchAll(pattern)) {
		if (group(match, 1)) items.push(["manual-section", group(match, 1)]);
		else if (group(match, 2))
			items.push(["manual-steps", group(match, 2).replace(/&apos;/g, "'")]);
		else items.push(["manual-heading", group(match, 3)]);
	}
	return items;
}

function extractHeadings(tree: SourceTree): Row[] {
	const rows: Row[] = [];
	for (const [path, withLeads] of HEADING_DOCS) {
		const bag = new ItemBag();
		const stem = basename(path).replace(/\.md$/, "");
		addHeadings(bag, stem, path, headingItems(tree.read(path), withLeads));
		rows.push(...bag.rows(path));
	}
	const pub = new ItemBag();
	addHeadings(pub, "manual", MANUAL_PAGE, manualItems(tree.read(MANUAL_PAGE)));
	addHeadings(pub, "llms", LLMS, headingItems(tree.read(LLMS), false));
	rows.push(...pub.rows("_docs/12-commands.md"));
	return rows.map(({ sources: _sources, ...row }) => row);
}

// ---------------------------------------------------------------------------
// Registry of generated sets

export const UNIVERSE_SETS: UniverseSet[] = [
	{
		name: "entry-cli",
		file: "rows/entry-cli.jsonl",
		prefix: "ECL",
		extract: extractCli,
	},
	{
		name: "entry-shell",
		file: "rows/entry-shell.jsonl",
		prefix: "ESH",
		extract: extractShell,
	},
	{
		name: "entry-preferences",
		file: "rows/entry-preferences.jsonl",
		prefix: "EPR",
		extract: extractPreferences,
	},
	{
		name: "entry-native-suites",
		file: "rows/entry-native-suites.jsonl",
		prefix: "ENS",
		extract: extractSuites,
	},
	{
		name: "entry-manual-checks",
		file: "rows/entry-manual-checks.jsonl",
		prefix: "EMC",
		extract: extractManualChecks,
	},
	{
		name: "entry-doc-headings",
		file: "rows/entry-doc-headings.jsonl",
		prefix: "EDH",
		extract: extractHeadings,
	},
];

function committedRows(tree: SourceTree, path: string): Row[] {
	if (!tree.exists(path)) return [];
	return tree
		.read(path)
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as Row);
}

function treeDecisions(tree: SourceTree): Decision[] {
	if (!tree.exists(DECISIONS_PATH)) return [];
	return (JSON.parse(tree.read(DECISIONS_PATH)) as { decisions: Decision[] })
		.decisions;
}

/**
 * The canonical text of every generated set, keyed by its `rebuild/` path.
 * A committed row whose item left the tree stays, retired, when a decision in
 * `rebuild/decisions.json` lists it; an item a decision lists that the tree
 * still has fails the extraction.
 */
export function universeTexts(tree: SourceTree): Map<string, string> {
	const out = new Map<string, string>();
	const decisions = treeDecisions(tree);
	for (const set of UNIVERSE_SETS) {
		const fresh = set.extract(tree);
		if (fresh.length === 0) throw new Error(`${set.name} extracted no items`);
		const path = `rebuild/${set.file}`;
		const { rows, findings } = carryRetiredRows({
			committed: committedRows(tree, path),
			decisions,
			fresh,
			kind: "record",
			set: set.name,
		});
		if (findings.length > 0) {
			throw new Error(findings.map((f) => f.problem).join("; "));
		}
		out.set(path, canonicalJsonl(rows));
	}
	return out;
}

function main(): void {
	const root = join(import.meta.dir, "../..");
	const texts = universeTexts(gitTree(root));
	const check = process.argv.includes("--check");
	const ctx = machinePrivacyContext();
	let stale = 0;
	let items = 0;
	for (const [path, text] of texts) {
		items += text.split("\n").filter(Boolean).length;
		const findings = privacyFindings(text, path, ctx);
		if (findings.length > 0) {
			throw new Error(`${path}: ${findings.map((f) => f.problem).join(", ")}`);
		}
		const current = existsSync(join(root, path))
			? readFileSync(join(root, path), "utf8")
			: null;
		if (current === text) continue;
		stale += 1;
		if (check) console.error(`STALE ${path}`);
		else writeFileSync(join(root, path), text);
	}
	if (check && stale > 0) {
		console.error(
			`FAIL|entry-universe|sets=${texts.size} items=${items} stale=${stale}`,
		);
		process.exit(1);
	}
	console.log(
		`RAN|entry-universe|sets=${texts.size} items=${items} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
