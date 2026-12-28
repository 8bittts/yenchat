// Capture the user-facing surfaces of pristine Ghostty and of YEN 2.000 for the
// Ghostty feature baseline (`_docs/16-rebuild.md` → Ghostty feature baseline).
//
// Each app's surfaces come from what the built bundle reports wherever it can:
// CLI listing actions run from an empty environment with a temporary home,
// the compiled main menu, the App Intents metadata and the scripting
// dictionary. Swift-built menus and palette items, the YEN fixed shortcuts,
// and the config keys no Swift code reads come from the named sources and are
// labeled `source-inspected`. Raw output stays in the scratch work directory;
// only names, defaults and digests are committed.
//
// Usage: bun scripts/rebuild/20-baseline-capture.ts --work <scratch dir>
//          [--yen-app <YEN.app that 54-tracked-build.ts or 86 built from this checkout>]
//          [--ghostty-app <pristine Ghostty.app> --ghostty-source <pristine source tree>]
//        bun scripts/rebuild/20-baseline-capture.ts --check
// Each side is captured alone: Ghostty's when the engine pin moves, YEN's when
// the engine, the main menu or an App Intent changes. No app window opens.
// --check needs no build: it reads the source-inspected YEN items again and
// compares the recorded inputs of the rest with this checkout.

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import {
	type ConfigKey,
	type Item,
	parseAppIntents,
	parseCodeMenuTitles,
	parseConfigDocs,
	parseConfigProperties,
	parseFixedShortcuts,
	parseHelpActions,
	parseHiddenPaletteActions,
	parseKeybinds,
	parseList,
	parseMemberChecks,
	parseMenuNib,
	parsePaletteEntry,
	parseSdef,
	type SourceConfigKey,
	sourceOnlyConfigKeys,
} from "./21-baseline-parse";
import { builtInputs } from "./lib/built-inputs";
import { writeChecked } from "./lib/checked-write";
import {
	argValue,
	checkWorkDir,
	freshDir,
	mustRun,
	REPO_ROOT,
	run,
} from "./lib/host";
import { extractConfigKeys } from "./lib/host-surface";
import { INHERITED_DIR, MODEL_FILE, OVERLAYS } from "./lib/tracked-host";

export const GHOSTTY_SET = "rebuild/rows/baseline-ghostty.jsonl";
export const YEN_SET = "rebuild/rows/baseline-yen.jsonl";
export const MANIFEST = "rebuild/captures/baseline-capture.json";
const REFERENCE = "rebuild/reference.json";

export const SURFACES = [
	"config",
	"config-value",
	"keybind-action",
	"default-keybind",
	"menu",
	"palette",
	"app-intent",
	"applescript",
	"cli",
	"theme",
] as const;
export type Surface = (typeof SURFACES)[number];

export const SURFACE_OWNER: Record<Surface, string> = {
	config: "_docs/04-security.md",
	"config-value": "_docs/04-security.md",
	"keybind-action": "_docs/12-commands.md",
	"default-keybind": "_docs/12-commands.md",
	menu: "_docs/13-desktop-features.md",
	palette: "_docs/12-commands.md",
	"app-intent": "_docs/12-commands.md",
	applescript: "_docs/12-commands.md",
	cli: "_docs/12-commands.md",
	theme: "_docs/02-design-system.md",
};

const BRAND = /Ghostty|YEN(?![a-z])/g;
const BRAND_LOWER = /ghostty|(?<![a-z])yen(?![a-z])/g;

/** The product name replaced by `{app}`, so a renamed brand compares equal. */
export function brandNormalize(text: string): string {
	return text.replace(BRAND, "{app}").replace(BRAND_LOWER, "{app}");
}

/** The stable ID key of an item: readable when lossless, with a digest suffix otherwise. */
export function itemKey(surface: Surface, name: string): string {
	const norm = brandNormalize(name).replace(/^\+(?=[a-z])/, "");
	if (/^[a-z0-9_]+$/.test(norm) && !norm.includes("-")) {
		return `${surface}.${norm.replace(/_/g, "-")}`;
	}
	if (/^[A-Za-z0-9.-]+$/.test(norm)) return `${surface}.${norm}`;
	const slug = norm
		.replace(/\{app\}/g, "app")
		.replace(/[^A-Za-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48);
	return `${surface}.${slug || "x"}.${sha256(norm).slice(0, 8)}`;
}

interface AppInput {
	side: "ghostty" | "yen";
	binary: string;
	resources: string;
	/** The folders that hold the app's Swift sources, and the root their names are relative to. */
	sources: SwiftTree;
	/** `Config.zig` of the engine the app links. */
	configZig: string;
}

export interface SwiftTree {
	root: string;
	folders: string[];
}

/** The tracked Swift sources of the YEN app. */
export function yenTree(root: string): SwiftTree {
	return {
		root,
		folders: [OVERLAYS, INHERITED_DIR].map((d) =>
			join(root, d, "macos/Sources"),
		),
	};
}

interface Capture {
	rows: Row[];
	receipts: Record<string, unknown>;
}

interface Cli {
	stdout: string;
	status: number | null;
	stderr: string;
}

function cli(
	input: AppInput,
	home: string,
	args: string[],
	extra: Record<string, string> = {},
): Cli {
	const result = run(input.binary, args, {
		env: {
			HOME: home,
			CFFIXED_USER_HOME: home,
			PATH: "/usr/bin:/bin",
			NODE_ENV: "production",
			...extra,
		},
	});
	return result;
}

function mustCli(
	input: AppInput,
	home: string,
	work: string,
	args: string[],
	receipts: Record<string, unknown>,
	extra: Record<string, string> = {},
): string {
	const result = cli(input, home, args, extra);
	const label = `${input.side} ${args.join(" ")}`;
	if (result.status !== 0 || result.stdout.trim() === "") {
		throw new Error(
			`${label} exited ${result.status} with ${result.stdout.length} bytes`,
		);
	}
	writeFileSync(
		join(
			work,
			`${input.side}${args.join("_").replace(/[^a-z0-9_]+/g, "-")}.txt`,
		),
		result.stdout,
	);
	receipts[
		`${args.join(" ")}${Object.keys(extra).length ? ` (${Object.keys(extra).join(",")})` : ""}`
	] = {
		exit: result.status,
		lines: result.stdout.split("\n").length - 1,
		sha256: sha256(result.stdout),
	};
	return result.stdout;
}

function row(
	input: Pick<AppInput, "side">,
	surface: Surface,
	item: Item,
	evidence: "executed" | "source-inspected",
	source: string,
	documented: boolean | null = null,
): Row {
	const prefix = input.side === "ghostty" ? "GHB" : "YNB";
	const out: Row = {
		id: `${prefix}-${itemKey(surface, item.name)}`,
		owner: SURFACE_OWNER[surface],
		evidence,
		surface,
		name: item.name,
		value: item.value,
		reachable: item.reachable,
		documented,
		source,
	};
	if (item.notes) out.notes = item.notes;
	return out;
}

function swiftUnder(folder: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(folder).sort()) {
		const path = join(folder, name);
		if (statSync(path).isDirectory()) out.push(...swiftUnder(path));
		else if (name.endsWith(".swift")) out.push(path);
	}
	return out;
}

const swiftFiles = (tree: SwiftTree) => tree.folders.flatMap(swiftUnder);

const swiftText = (tree: SwiftTree) =>
	swiftFiles(tree)
		.map((path) => readFileSync(path, "utf8"))
		.join("\n");

function findSwift(tree: SwiftTree, name: string): string {
	const hits = swiftFiles(tree).filter((path) => basename(path) === name);
	if (hits.length !== 1)
		throw new Error(`${name}: ${hits.length} matches under the source tree`);
	return hits[0] as string;
}

// ---------------------------------------------------------------- surfaces

function configRows(input: AppInput, keys: ConfigKey[]): Row[] {
	return keys.map((key) => {
		// Each keybind and palette default is its own row in those surfaces.
		const multi = key.key === "keybind" || key.key === "command-palette-entry";
		const value = multi ? null : key.values.join("\n");
		return row(
			input,
			"config",
			{ name: key.key, value, reachable: true },
			"executed",
			"+show-config --default --docs",
			key.documented,
		);
	});
}

export const SOURCE_KEY_SOURCE =
	"src/config/Config.zig (the docs dump prints no line for this key)";

/**
 * Rows for the config keys the docs dump lacks (`sourceOnlyConfigKeys`).
 * `readers` lists the Swift files of the same tree that name the key as a
 * string literal, the config bridge's read of it.
 */
export function sourceConfigRows(
	side: "ghostty" | "yen",
	keys: SourceConfigKey[],
	readers: (key: string) => string[],
): Row[] {
	const input = { side } as AppInput;
	return keys.map((key) => {
		const read = readers(key.key);
		const notes = key.settable
			? `Its default (${key.default}) formats to no line in +show-config --default; read by ${read.join(", ") || "no Swift file"}`
			: `Its doc comment says it can't currently be set, and its default (${key.default}) formats to no line`;
		return row(
			input,
			"config",
			{ name: key.key, value: null, reachable: key.settable, notes },
			"source-inspected",
			SOURCE_KEY_SOURCE,
			key.documented,
		);
	});
}

function swiftReaders(sources: SwiftTree): (key: string) => string[] {
	const files = swiftFiles(sources).map((path) => ({
		path: relative(sources.root, path),
		text: readFileSync(path, "utf8"),
	}));
	return (key) =>
		files.filter((f) => f.text.includes(`"${key}"`)).map((f) => f.path);
}

function keybindRows(
	input: AppInput,
	text: string,
	fixed: Map<string, string>,
): Row[] {
	const binds = parseKeybinds(text);
	const rows: Row[] = [];
	for (const [trigger, action] of binds) {
		const app = fixed.get(trigger);
		const item: Item = app
			? {
					name: trigger,
					value: app,
					reachable: true,
					notes: `YEN handles this key before the engine; the engine default ${action} never runs`,
				}
			: { name: trigger, value: action, reachable: true };
		rows.push(
			row(
				input,
				"default-keybind",
				item,
				"executed",
				"+list-keybinds --default --plain",
			),
		);
	}
	return rows;
}

const REGISTRY = `${OVERLAYS}/macos/Sources/Features/Settings/KeybindRegistry.swift`;
const CATALOG = `${OVERLAYS}/macos/Sources/Features/Command Palette/TerminalCommandPaletteCatalog.swift`;

/** The keys YEN handles before the engine and the engine's list does not bind. */
function fixedKeybindRows(
	fixed: Map<string, string>,
	engineKeys: Set<string>,
): Row[] {
	return [...fixed]
		.filter(([trigger]) => !engineKeys.has(trigger))
		.map(([trigger, action]) =>
			row(
				{ side: "yen" },
				"default-keybind",
				{
					name: trigger,
					value: action,
					reachable: true,
					notes: "Fixed YEN shortcut handled before the engine",
				},
				"source-inspected",
				REGISTRY,
			),
		);
}

function menuRows(input: AppInput): Row[] {
	const nib = readFileSync(join(input.resources, "MainMenu.nib"));
	return parseMenuNib(nib).map((item) =>
		row(input, "menu", item, "executed", "Contents/Resources/MainMenu.nib"),
	);
}

function codeMenuRows(input: Pick<AppInput, "side" | "sources">): Row[] {
	const rows: Row[] = [];
	const contexts: [string, string][] = [
		["dock", "AppDelegate.swift"],
		["tab context", "TerminalWindow.swift"],
		["terminal context", "SurfaceView_AppKit.swift"],
	];
	for (const [label, file] of contexts) {
		const path = findSwift(input.sources, file);
		for (const title of parseCodeMenuTitles(readFileSync(path, "utf8"))) {
			rows.push(
				row(
					input,
					"menu",
					{ name: `${label} > ${title}`, value: null, reachable: true },
					"source-inspected",
					relative(input.sources.root, path),
				),
			);
		}
	}
	return rows;
}

// Palette items upstream builds in Swift rather than from config, with the
// marker that shows each one in a palette source file.
const SWIFT_PALETTE: [string, RegExp][] = [
	["Focus: <terminal title>", /title: "Focus: \\\(/],
	["Cancel or Skip Update", /"Cancel or Skip Update"/],
	["<update state> (update available)", /updateViewModel/],
];

function paletteRows(input: AppInput, keys: ConfigKey[]): Row[] {
	const entries =
		keys.find((key) => key.key === "command-palette-entry")?.values ?? [];
	const hiddenBy = parseHiddenPaletteActions(
		readFileSync(findSwift(input.sources, "Ghostty.Command.swift"), "utf8"),
	);
	const rows: Row[] = [];
	const seen = new Set<string>();
	for (const value of entries) {
		const entry = parsePaletteEntry(value);
		const name = seen.has(entry.action)
			? `${entry.action} (${entry.title})`
			: entry.action;
		seen.add(entry.action);
		const hidden = hiddenBy(entry.action);
		rows.push(
			row(
				input,
				"palette",
				{
					name,
					value: entry.title,
					reachable: !hidden,
					notes: hidden && `Filtered on macOS by ${hidden}`,
				},
				"executed",
				"+show-config --default (command-palette-entry)",
			),
		);
	}
	return rows;
}

function swiftPaletteRows(
	input: Pick<AppInput, "side">,
	paletteSources: string,
): Row[] {
	return SWIFT_PALETTE.filter(([, marker]) => marker.test(paletteSources)).map(
		([name]) =>
			row(
				input,
				"palette",
				{ name, value: null, reachable: true },
				"source-inspected",
				"palette Swift sources",
			),
	);
}

function yenPaletteRows(catalog: string): Row[] {
	const pattern = /actionDescriptor\(\s*id: "([^"]+)",\s*title: "([^"]+)"/g;
	return [...catalog.matchAll(pattern)].map((m) =>
		row(
			{ side: "yen" },
			"palette",
			{ name: `yen ${m[1]}`, value: m[2] as string, reachable: true },
			"source-inspected",
			CATALOG,
		),
	);
}

interface Consumers {
	props: Map<string, string>;
	used: Set<string>;
	checks: Set<string>;
}

/** Config properties and `contains(.member)` checks that Swift outside the config bridge reads. */
function consumers(sources: SwiftTree): Consumers {
	const configPath = findSwift(sources, "Ghostty.Config.swift");
	const props = parseConfigProperties(readFileSync(configPath, "utf8"));
	// The bridge's second half: the same properties, answered from the typed values.
	const typedPath = "/YEN/TypedConfig.swift";
	const used = new Set<string>();
	const checks = new Set<string>();
	for (const path of swiftFiles(sources)) {
		if (path === configPath || path.endsWith(typedPath)) continue;
		const text = readFileSync(path, "utf8");
		for (const prop of props.keys())
			if (new RegExp(`\\.${prop}\\b`).test(text)) used.add(prop);
		for (const check of parseMemberChecks(text)) checks.add(check);
	}
	return { props, used, checks };
}

const READERS =
	"macos/Sources (Swift readers of Ghostty.Config.swift properties)";
const CHECKS = "macos/Sources (Swift checks of option-set members)";
const READ_SUFFIX = " (read by the app)";
const memberName = (member: string) =>
	member.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** The config values the app's Swift reads: `key (read by the app)` and `key = member`. */
function readValues(c: Consumers): Map<string, string> {
	const out = new Map<string, string>();
	for (const [prop, key] of c.props)
		if (c.used.has(prop)) out.set(`${key}${READ_SUFFIX}`, READERS);
	for (const check of c.checks) {
		const [prop, member] = check.split(".") as [string, string];
		const key = c.props.get(prop);
		if (key) out.set(`${key} = ${memberName(member)}`, CHECKS);
	}
	return out;
}

/** Each config value Ghostty's app reads, and whether this app reads it too. */
function consumerRows(
	input: Pick<AppInput, "side" | "sources">,
	ghostty: Map<string, string>,
): Row[] {
	const mine = readValues(consumers(input.sources));
	return [...ghostty].map(([name, source]) =>
		row(
			input,
			"config-value",
			{
				name,
				value: null,
				reachable: mine.has(name),
				notes: mine.has(name)
					? undefined
					: "No Swift outside the config bridge reads it",
			},
			"source-inspected",
			source,
		),
	);
}

/** The config values Ghostty's app reads, from its committed list. */
function ghosttyReads(ghostty: Row[]): Map<string, string> {
	return new Map(
		ghostty
			.filter((r) => r.surface === "config-value")
			.map((r) => [String(r.name), String(r.source)]),
	);
}

function cliRows(
	input: AppInput,
	home: string,
	help: string,
	receipts: Record<string, unknown>,
	upstream: string[],
): Row[] {
	const listed = parseHelpActions(help);
	const rows = listed.map((name) =>
		row(
			input,
			"cli",
			{ name, value: "listed in +help", reachable: true },
			"executed",
			"+help",
		),
	);
	for (const name of upstream) {
		if (listed.includes(name)) continue;
		const probe = cli(input, home, [name, "--help"]);
		receipts[`probe ${name}`] = {
			exit: probe.status,
			stderr_sha256: sha256(probe.stderr),
		};
		const tier = /support-only/i.test(probe.stderr)
			? "support-only: hidden, runs with YEN_CLI_SUPPORT_ACTIONS=1"
			: /internal/i.test(probe.stderr)
				? "internal: hidden, runs only with YEN_CLI_INTERNAL_ACTIONS=1"
				: null;
		if (probe.status === 0 || !tier)
			throw new Error(`${name}: unexpected probe result ${probe.status}`);
		rows.push(
			row(
				input,
				"cli",
				{
					name,
					value: tier,
					reachable: false,
					notes: `Refused without the variable (exit ${probe.status})`,
				},
				"executed",
				`${name} --help without the tier variable`,
			),
		);
	}
	return rows;
}

/** Every row a run of the built app or a file of its bundle gives. */
function builtRows(
	input: AppInput,
	work: string,
	fixed: Map<string, string>,
	upstreamCli: string[],
): Capture {
	const receipts: Record<string, unknown> = {};
	const home = freshDir(work, `${input.side}-home`);
	const raw = freshDir(work, `${input.side}-raw`);
	const env = input.side === "yen" ? { YEN_CLI_SUPPORT_ACTIONS: "1" } : {};
	const list = (args: string[], extra: Record<string, string> = {}) =>
		mustCli(input, home, raw, args, receipts, extra);
	const version = list(["+version"]).split("\n")[0] as string;
	const help = list(["+help"]);
	const keys = parseConfigDocs(
		list(["+show-config", "--default", "--docs"], env),
	);
	const configZig = readFileSync(input.configZig, "utf8");
	const resource = (name: string) =>
		readFileSync(join(input.resources, name), "utf8");
	const rows: Row[] = [
		...configRows(input, keys),
		...sourceConfigRows(
			input.side,
			sourceOnlyConfigKeys(
				configZig,
				extractConfigKeys(configZig),
				new Set(keys.map((key) => key.key)),
			),
			swiftReaders(input.sources),
		),
		...parseList(list(["+list-actions"])).map((name) =>
			row(
				input,
				"keybind-action",
				{ name, value: null, reachable: true },
				"executed",
				"+list-actions",
			),
		),
		...keybindRows(
			input,
			list(["+list-keybinds", "--default", "--plain"]),
			fixed,
		),
		...menuRows(input),
		...paletteRows(input, keys),
		...parseAppIntents(resource("Metadata.appintents/extract.actionsdata")).map(
			(item) =>
				row(
					input,
					"app-intent",
					item,
					"executed",
					"Contents/Resources/Metadata.appintents/extract.actionsdata",
				),
		),
		...parseSdef(
			resource(input.side === "yen" ? "YEN.sdef" : "Ghostty.sdef"),
		).map((item) =>
			row(
				input,
				"applescript",
				item,
				"executed",
				"Contents/Resources scripting dictionary",
			),
		),
		...cliRows(input, home, help, receipts, upstreamCli),
		...parseList(list(["+list-themes", "--plain"]), / \(resources\)$/).map(
			(name) =>
				row(
					input,
					"theme",
					{ name, value: null, reachable: true },
					"executed",
					"+list-themes --plain",
				),
		),
	];
	applyBehaviorMarkers(rows, input.sources);
	receipts.version = brandNormalize(version);
	return { rows, receipts };
}

/**
 * Every YEN row that comes from tracked Swift: the fixed shortcuts, the menus
 * and palette items built in code, and the config values the app reads.
 * `engineKeys` are the triggers of the engine's own default list.
 */
export function yenSourceRows(
	root: string,
	ghostty: Row[],
	engineKeys: Set<string>,
): Row[] {
	const input = { side: "yen" as const, sources: yenTree(root) };
	const catalog = readFileSync(join(root, CATALOG), "utf8");
	return [
		...fixedKeybindRows(fixedShortcuts(root), engineKeys),
		...codeMenuRows(input),
		...swiftPaletteRows(input, catalog),
		...yenPaletteRows(catalog),
		...consumerRows(input, ghosttyReads(ghostty)),
	];
}

function fixedShortcuts(root: string): Map<string, string> {
	return new Map(
		parseFixedShortcuts(readFileSync(join(root, REGISTRY), "utf8")).map((f) => [
			f.trigger,
			f.action,
		]),
	);
}

// Behavior a bundle file cannot show: a Swift guard that narrows an item the
// dictionary or metadata still lists. A marker found in a tree's sources
// appends its label to that item's value there.
const BEHAVIOR_MARKERS: {
	surface: Surface;
	name: string;
	marker: RegExp;
	label: string;
}[] = [
	{
		surface: "applescript",
		name: "command perform action",
		marker: /guard let resolvedCommand = resolveAutomationCommand\(action\)/,
		label: "accepts only the automation allowlist",
	},
];

function applyBehaviorMarkers(rows: Row[], sources: SwiftTree): void {
	const text = swiftText(sources);
	for (const marker of BEHAVIOR_MARKERS) {
		const target = rows.find(
			(r) => r.surface === marker.surface && r.name === marker.name,
		);
		if (!target)
			throw new Error(`behavior marker target ${marker.name} not found`);
		if (!marker.marker.test(text)) continue;
		target.value = `${target.value ?? ""} [${marker.label}]`;
		target.evidence = "source-inspected";
		target.notes = `Swift guard ${marker.marker.source} narrows this item`;
	}
}

function counts(rows: Row[]): Record<string, number> {
	const out: Record<string, number> = {};
	for (const surface of SURFACES)
		out[surface] = rows.filter((r) => r.surface === surface).length;
	return out;
}

function checkUnique(rows: Row[], label: string): void {
	const seen = new Set<string>();
	for (const r of rows) {
		if (seen.has(String(r.id)))
			throw new Error(
				`${label}: duplicate id ${r.id} (${r.surface} ${r.name})`,
			);
		seen.add(String(r.id));
	}
}

const ENGINE_BASELINE = "yen-terminal/.ghostty-baseline";
const ENGINE_FILES = [
	"yen-terminal/prepare-engine.sh",
	"yen-terminal/overlays/build.zig",
];
const ENGINE_FOLDERS = ["scripts/lib/engine-prep", "yen-terminal/overlays/src"];
const INTENTS = "macos/Sources/Features/App Intents";

/** The app's engine: the upstream pin and every tracked file that changes the mirror. */
export function engineInput(root: string): string {
	const pin = readFileSync(join(root, ENGINE_BASELINE), "utf8");
	const commit = /^upstream_commit=([0-9a-f]{40})$/m.exec(pin)?.[1];
	const archive = /^source_archive_sha256=([0-9a-f]{64})$/m.exec(pin)?.[1];
	if (!commit || !archive)
		throw new Error(`${ENGINE_BASELINE} pins no commit or archive`);
	const folders = ENGINE_FOLDERS.flatMap((dir) => {
		const files = readdirSync(join(root, dir), {
			recursive: true,
			encoding: "utf8",
		})
			.map((name) => join(dir, name))
			.filter((path) => !/__pycache__|\.DS_Store$/.test(path))
			.filter((path) => statSync(join(root, path)).isFile());
		if (files.length === 0) throw new Error(`${dir} holds no engine input`);
		return files;
	});
	const rows = [...ENGINE_FILES, ...folders]
		.sort()
		.map((path) => `${path} ${sha256(readFileSync(join(root, path)))}`);
	const digest = sha256([commit, archive, ...rows].join("\n"));
	return `engine-${commit.slice(0, 12)}-${digest.slice(0, 16)}`;
}

/**
 * What the rows of a built YEN depend on and no Swift reader sees: the engine
 * build input, the main menu,
 * the scripting dictionary, the App Intents sources and the app version.
 */
export function yenInputs(root: string): Record<string, string> {
	const digest = (path: string) => sha256(readFileSync(join(root, path)));
	const model = JSON.parse(readFileSync(join(root, MODEL_FILE), "utf8")) as {
		settings: { YEN: { Release: { MARKETING_VERSION: string } } };
	};
	const intents = [OVERLAYS, INHERITED_DIR]
		.flatMap((d) => swiftUnder(join(root, d, INTENTS)))
		.map((path) => `${relative(root, path)} ${sha256(readFileSync(path))}`);
	return {
		app_intents: sha256(intents.join("\n")),
		engine: engineInput(root),
		main_menu: digest(`${OVERLAYS}/macos/Sources/App/MainMenu.xib`),
		scripting_dictionary: digest(`${OVERLAYS}/macos/YEN.sdef`),
		version: model.settings.YEN.Release.MARKETING_VERSION,
	};
}

interface Manifest {
	schema: 2;
	ghostty: Record<string, unknown>;
	yen: Record<string, unknown> & { inputs: Record<string, string> };
	sets: Record<string, string>;
}

const readText = (root: string, path: string) =>
	readFileSync(join(root, path), "utf8");
const readRows = (root: string, path: string) =>
	readText(root, path)
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as Row);

const SWIFT_SOURCED = (r: Row) =>
	r.evidence === "source-inspected" &&
	r.source !== SOURCE_KEY_SOURCE &&
	r.surface !== "applescript";

/** Why the committed YEN list is not the one this checkout gives; empty when it is. */
export function staleFindings(root: string): string[] {
	const yen = readRows(root, YEN_SET);
	const engineKeys = new Set(
		yen
			.filter(
				(r) => r.surface === "default-keybind" && r.evidence === "executed",
			)
			.map((r) => String(r.name)),
	);
	const now = canonicalJsonl(
		yenSourceRows(root, readRows(root, GHOSTTY_SET), engineKeys),
	).split("\n");
	const was = canonicalJsonl(yen.filter(SWIFT_SOURCED)).split("\n");
	const findings = [
		...now.filter((l) => !was.includes(l)).map((l) => `not in the list: ${l}`),
		...was.filter((l) => !now.includes(l)).map((l) => `no longer true: ${l}`),
	].map((f) => `${YEN_SET}: ${f.slice(0, 200)}`);
	const text = swiftText(yenTree(root));
	for (const m of BEHAVIOR_MARKERS) {
		const labeled = yen.some(
			(r) => r.name === m.name && String(r.value).endsWith(`[${m.label}]`),
		);
		if (labeled !== m.marker.test(text))
			findings.push(`${YEN_SET}: ${m.name} is stale: ${m.label}`);
	}
	const recorded = (JSON.parse(readText(root, MANIFEST)) as Manifest).yen
		.inputs;
	for (const [name, value] of Object.entries(yenInputs(root)))
		if (recorded[name] !== value)
			findings.push(
				`${MANIFEST}: ${name} changed since the capture; run this script with --yen-app`,
			);
	return findings;
}

function checkGhosttySource(source: string): string {
	const ref = JSON.parse(readText(REPO_ROOT, REFERENCE)) as {
		engine: { commit: string; manifests: { path: string; sha256: string }[] };
	};
	const zon = ref.engine.manifests.find((m) => m.path === "build.zig.zon");
	if (sha256(readFileSync(join(source, "build.zig.zon"))) !== zon?.sha256)
		throw new Error(
			"--ghostty-source build.zig.zon does not match the pinned engine manifest",
		);
	return ref.engine.commit;
}

/** The bundle must be a build of this checkout: the stamp of its work folder, its version and its dictionary say so. */
export function checkYenApp(app: string, inputs: Record<string, string>): void {
	const products = dirname(app);
	builtInputs(resolve(products, "../../../.."), basename(products));
	const plist = JSON.parse(
		mustRun("plutil", [
			"-convert",
			"json",
			"-o",
			"-",
			join(app, "Contents/Info.plist"),
		]),
	) as { CFBundleShortVersionString: string };
	if (plist.CFBundleShortVersionString !== inputs.version)
		throw new Error(
			`--yen-app is version ${plist.CFBundleShortVersionString}, this checkout is ${inputs.version}`,
		);
	const sdef = sha256(readFileSync(join(app, "Contents/Resources/YEN.sdef")));
	if (sdef !== inputs.scripting_dictionary)
		throw new Error("--yen-app holds another scripting dictionary");
}

function captureGhostty(work: string, app: string, source: string) {
	const commit = checkGhosttySource(source);
	const input: AppInput = {
		side: "ghostty",
		binary: join(app, "Contents/MacOS/ghostty"),
		resources: join(app, "Contents/Resources"),
		sources: { root: source, folders: [join(source, "macos/Sources")] },
		configZig: join(source, "src/config/Config.zig"),
	};
	const built = builtRows(input, work, new Map(), []);
	const palette = readFileSync(
		findSwift(input.sources, "TerminalCommandPalette.swift"),
		"utf8",
	);
	const rows = [
		...built.rows,
		...codeMenuRows(input),
		...swiftPaletteRows(input, palette),
		...consumerRows(input, readValues(consumers(input.sources))),
	];
	const record = {
		build:
			"zig build -Doptimize=ReleaseFast -Dxcframework-target=native from the verified source archive",
		engine_commit: commit,
	};
	return { rows, receipts: built.receipts, record };
}

function captureYen(work: string, app: string, ghostty: Row[]) {
	const inputs = yenInputs(REPO_ROOT);
	checkYenApp(app, inputs);
	const input: AppInput = {
		side: "yen",
		binary: join(app, "Contents/MacOS/yen"),
		resources: join(app, "Contents/Resources"),
		sources: yenTree(REPO_ROOT),
		configZig: join(REPO_ROOT, "yen-terminal/ghostty/src/config/Config.zig"),
	};
	const built = builtRows(
		input,
		work,
		fixedShortcuts(REPO_ROOT),
		ghostty.filter((r) => r.surface === "cli").map((r) => String(r.name)),
	);
	const engineKeys = new Set(
		built.rows
			.filter((r) => r.surface === "default-keybind")
			.map((r) => String(r.name)),
	);
	const rows = [
		...built.rows,
		...yenSourceRows(REPO_ROOT, ghostty, engineKeys),
	];
	return {
		rows,
		receipts: built.receipts,
		record: { build: "A build of the tracked host of this checkout", inputs },
	};
}

/** Commit one side's rows and its part of the record. */
function commitSide(
	side: "ghostty" | "yen",
	captured: { rows: Row[]; receipts: unknown; record: Record<string, unknown> },
	manifest: Manifest,
): void {
	const set = side === "ghostty" ? GHOSTTY_SET : YEN_SET;
	const { rows, receipts, record } = captured;
	checkUnique(rows, set);
	for (const surface of SURFACES)
		if (!rows.some((r) => r.surface === surface))
			throw new Error(`surface ${surface} is empty for ${side}`);
	const text = canonicalJsonl(rows);
	writeChecked(set, text);
	Object.assign(manifest, {
		[side]: { ...record, counts: counts(rows), receipts },
	});
	// A row removed by hand from either list fails `tests/192`.
	manifest.sets[set] = sha256(text);
}

function main(): void {
	if (process.argv.includes("--check")) {
		const findings = staleFindings(REPO_ROOT);
		for (const f of findings) console.error(`FAIL ${f}`);
		if (findings.length > 0) process.exit(1);
		console.log("RAN|baseline-capture|check findings=0");
		return;
	}
	const work = checkWorkDir(argValue("--work"));
	const ghosttyApp = argValue("--ghostty-app");
	const ghosttySource = argValue("--ghostty-source");
	const yenApp = argValue("--yen-app");
	if (Boolean(ghosttyApp) !== Boolean(ghosttySource))
		throw new Error("--ghostty-app and --ghostty-source go together");
	if (!ghosttyApp && !yenApp)
		throw new Error("--yen-app or --ghostty-app is required");
	const manifest = JSON.parse(readText(REPO_ROOT, MANIFEST)) as Manifest;
	manifest.schema = 2;
	if (ghosttyApp && ghosttySource)
		commitSide(
			"ghostty",
			captureGhostty(work, ghosttyApp, ghosttySource),
			manifest,
		);
	if (yenApp)
		commitSide(
			"yen",
			captureYen(work, yenApp, readRows(REPO_ROOT, GHOSTTY_SET)),
			manifest,
		);
	writeChecked(MANIFEST, canonicalJson(manifest));
	console.log(
		`RAN|baseline-capture|ghostty=${readRows(REPO_ROOT, GHOSTTY_SET).length} yen=${readRows(REPO_ROOT, YEN_SET).length}`,
	);
}

if (import.meta.main) main();
