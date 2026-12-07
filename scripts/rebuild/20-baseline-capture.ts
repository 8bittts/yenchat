// Capture the user-facing surfaces of pristine Ghostty and of YEN 1.313 for the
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
//          --ghostty-app <pristine Ghostty.app> --ghostty-source <pristine source tree>
//          --yen-app <YEN.app from the verified release DMG>
// The YEN source tree is this checkout's generated mirror and overlays, which
// must be unchanged since the reference app commit.

import {
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, join, relative } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	machinePrivacyContext,
	privacyFindings,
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
	parseKeybinds,
	parseList,
	parseMemberChecks,
	parseMenuNib,
	parsePaletteEntry,
	parseSdef,
	parseUnsupportedPaletteActions,
	type SourceConfigKey,
	sourceOnlyConfigKeys,
} from "./21-baseline-parse";
import {
	argValue,
	checkWorkDir,
	freshDir,
	git,
	mustRun,
	REPO_ROOT,
	run,
} from "./lib/host";
import { extractConfigKeys } from "./lib/host-surface";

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
	app: string;
	binary: string;
	resources: string;
	sources: string;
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
	input: AppInput,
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

function swiftFiles(root: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(root).sort()) {
		const path = join(root, name);
		if (statSync(path).isDirectory()) out.push(...swiftFiles(path));
		else if (name.endsWith(".swift")) out.push(path);
	}
	return out;
}

function findSwift(root: string, name: string): string {
	const hits = swiftFiles(root).filter((path) => basename(path) === name);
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

export function swiftReaders(sources: string): (key: string) => string[] {
	const files = swiftFiles(sources).map((path) => ({
		path: `macos/Sources/${relative(sources, path)}`,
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
	for (const [trigger, action] of fixed) {
		if (binds.has(trigger)) continue;
		rows.push(
			row(
				input,
				"default-keybind",
				{
					name: trigger,
					value: action,
					reachable: true,
					notes: "Fixed YEN shortcut handled before the engine",
				},
				"source-inspected",
				"yen-terminal/overlays/macos/Sources/Features/Settings/KeybindRegistry.swift",
			),
		);
	}
	return rows;
}

function menuRows(input: AppInput): Row[] {
	const nib = readFileSync(join(input.resources, "MainMenu.nib"));
	const rows = parseMenuNib(nib).map((item) =>
		row(input, "menu", item, "executed", "Contents/Resources/MainMenu.nib"),
	);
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
					`${input.side === "yen" ? "yen-terminal/ghostty/" : ""}macos/Sources/${relative(input.sources, path)}`,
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

function paletteRows(
	input: AppInput,
	keys: ConfigKey[],
	paletteSources: string,
): Row[] {
	const entries =
		keys.find((key) => key.key === "command-palette-entry")?.values ?? [];
	const unsupported = parseUnsupportedPaletteActions(
		readFileSync(findSwift(input.sources, "Ghostty.Command.swift"), "utf8"),
	);
	const rows: Row[] = [];
	const seen = new Set<string>();
	for (const value of entries) {
		const entry = parsePaletteEntry(value);
		const actionKey = entry.action.split(":")[0] as string;
		const name = seen.has(entry.action)
			? `${entry.action} (${entry.title})`
			: entry.action;
		seen.add(entry.action);
		const reachable = !unsupported.includes(actionKey);
		rows.push(
			row(
				input,
				"palette",
				{
					name,
					value: entry.title,
					reachable,
					notes: reachable
						? undefined
						: "Filtered on macOS by unsupportedActionKeys",
				},
				"executed",
				"+show-config --default (command-palette-entry)",
			),
		);
	}
	for (const [name, marker] of SWIFT_PALETTE) {
		if (!marker.test(paletteSources)) continue;
		rows.push(
			row(
				input,
				"palette",
				{ name, value: null, reachable: true },
				"source-inspected",
				"palette Swift sources",
			),
		);
	}
	return rows;
}

function yenPaletteRows(input: AppInput, catalog: string): Row[] {
	const pattern = /actionDescriptor\(\s*id: "([^"]+)",\s*title: "([^"]+)"/g;
	return [...catalog.matchAll(pattern)].map((m) =>
		row(
			input,
			"palette",
			{ name: `yen ${m[1]}`, value: m[2] as string, reachable: true },
			"source-inspected",
			"yen-terminal/overlays/macos/Sources/Features/Command Palette/TerminalCommandPaletteCatalog.swift",
		),
	);
}

/** Config properties and `contains(.member)` checks no Swift outside the config bridge reads. */
function consumers(sources: string): {
	props: Map<string, string>;
	used: Set<string>;
	checks: Set<string>;
} {
	const configPath = findSwift(sources, "Ghostty.Config.swift");
	const props = parseConfigProperties(readFileSync(configPath, "utf8"));
	const used = new Set<string>();
	const checks = new Set<string>();
	for (const path of swiftFiles(sources)) {
		if (path === configPath) continue;
		const text = readFileSync(path, "utf8");
		for (const prop of props.keys()) {
			if (new RegExp(`\\.${prop}\\b`).test(text)) used.add(prop);
		}
		for (const check of parseMemberChecks(text)) checks.add(check);
	}
	return { props, used, checks };
}

function consumerRows(
	input: AppInput,
	mine: ReturnType<typeof consumers>,
	upstream: ReturnType<typeof consumers>,
): Row[] {
	const rows: Row[] = [];
	for (const [prop, key] of upstream.props) {
		if (!upstream.used.has(prop)) continue;
		rows.push(
			row(
				input,
				"config-value",
				{
					name: `${key} (read by the app)`,
					value: null,
					reachable: mine.used.has(prop),
					notes: mine.used.has(prop)
						? undefined
						: `No Swift outside the config bridge reads ${prop}`,
				},
				"source-inspected",
				"macos/Sources (Swift readers of Ghostty.Config.swift properties)",
			),
		);
	}
	for (const check of upstream.checks) {
		const [prop, member] = check.split(".") as [string, string];
		const key = upstream.props.get(prop);
		if (!key) continue;
		rows.push(
			row(
				input,
				"config-value",
				{
					name: `${key} = ${member.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`,
					value: null,
					reachable: mine.checks.has(check),
					notes: mine.checks.has(check)
						? undefined
						: `No Swift checks ${check}`,
				},
				"source-inspected",
				"macos/Sources (Swift checks of option-set members)",
			),
		);
	}
	return rows;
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

function captureApp(
	input: AppInput,
	work: string,
	upstream: { cli: string[]; consumers: ReturnType<typeof consumers> } | null,
	extra: {
		fixed: Map<string, string>;
		paletteSources: string;
		catalog: string;
	},
): Capture {
	const receipts: Record<string, unknown> = {};
	const home = freshDir(work, `${input.side}-home`);
	const raw = freshDir(work, `${input.side}-raw`);
	const env = input.side === "yen" ? { YEN_CLI_SUPPORT_ACTIONS: "1" } : {};
	const version = mustCli(input, home, raw, ["+version"], receipts).split(
		"\n",
	)[0] as string;
	const help = mustCli(input, home, raw, ["+help"], receipts);
	const docs = mustCli(
		input,
		home,
		raw,
		["+show-config", "--default", "--docs"],
		receipts,
		env,
	);
	const keys = parseConfigDocs(docs);
	const configZig = readFileSync(
		join(input.sources, "../../src/config/Config.zig"),
		"utf8",
	);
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
		...parseList(mustCli(input, home, raw, ["+list-actions"], receipts)).map(
			(name) =>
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
			mustCli(
				input,
				home,
				raw,
				["+list-keybinds", "--default", "--plain"],
				receipts,
			),
			extra.fixed,
		),
		...menuRows(input),
		...paletteRows(input, keys, extra.paletteSources),
		...parseAppIntents(
			readFileSync(
				join(input.resources, "Metadata.appintents/extract.actionsdata"),
				"utf8",
			),
		).map((item) =>
			row(
				input,
				"app-intent",
				item,
				"executed",
				"Contents/Resources/Metadata.appintents/extract.actionsdata",
			),
		),
		...parseSdef(
			readFileSync(
				join(
					input.resources,
					input.side === "yen" ? "YEN.sdef" : "Ghostty.sdef",
				),
				"utf8",
			),
		).map((item) =>
			row(
				input,
				"applescript",
				item,
				"executed",
				"Contents/Resources scripting dictionary",
			),
		),
		...cliRows(input, home, help, receipts, upstream?.cli ?? []),
		...parseList(
			mustCli(input, home, raw, ["+list-themes", "--plain"], receipts),
			/ \(resources\)$/,
		).map((name) =>
			row(
				input,
				"theme",
				{ name, value: null, reachable: true },
				"executed",
				"+list-themes --plain",
			),
		),
	];
	if (input.side === "yen") rows.push(...yenPaletteRows(input, extra.catalog));
	applyBehaviorMarkers(rows, input.sources);
	const own = consumers(input.sources);
	rows.push(...consumerRows(input, own, upstream?.consumers ?? own));
	receipts.version = brandNormalize(version);
	return { rows, receipts };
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
		marker: /\bisAppleScriptActionAllowed\(/,
		label: "accepts only the automation allowlist",
	},
];

function applyBehaviorMarkers(rows: Row[], sources: string): void {
	const text = swiftFiles(sources)
		.map((path) => readFileSync(path, "utf8"))
		.join("\n");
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

function readReference(): {
	appCommit: string;
	enginePin: string;
	version: string;
	zon: string;
} {
	const ref = JSON.parse(readFileSync(join(REPO_ROOT, REFERENCE), "utf8"));
	const zon = ref.engine.manifests.find(
		(m: { path: string }) => m.path === "build.zig.zon",
	).sha256;
	return {
		appCommit: ref.app.commit,
		enginePin: ref.engine.commit,
		version: ref.release.version,
		zon,
	};
}

function checkInputs(
	ghosttySource: string,
	yenApp: string,
): ReturnType<typeof readReference> {
	const ref = readReference();
	if (sha256(readFileSync(join(ghosttySource, "build.zig.zon"))) !== ref.zon) {
		throw new Error(
			"--ghostty-source build.zig.zon does not match the pinned engine manifest",
		);
	}
	const plist = JSON.parse(
		mustRun("plutil", [
			"-convert",
			"json",
			"-o",
			"-",
			join(yenApp, "Contents/Info.plist"),
		]),
	);
	if (
		plist.CFBundleShortVersionString !== ref.version ||
		!ref.appCommit.startsWith(plist.YENCommit)
	) {
		throw new Error("--yen-app is not the reference release");
	}
	const baseline = readFileSync(
		join(REPO_ROOT, "yen-terminal/.ghostty-baseline"),
		"utf8",
	);
	if (!baseline.includes(`upstream_commit=${ref.enginePin}`))
		throw new Error("the generated mirror is not at the engine pin");
	const drift = git([
		"diff",
		"--name-only",
		ref.appCommit,
		"--",
		"yen-terminal/overlays",
		"yen-terminal/customizations",
		"scripts/lib/patches",
		"scripts/apply-overlays.sh",
	]);
	if (drift !== "")
		throw new Error(
			`overlays changed since the reference app commit:\n${drift}`,
		);
	return ref;
}

function writeChecked(path: string, text: string): void {
	const findings = privacyFindings(text, path, machinePrivacyContext());
	if (findings.length > 0)
		throw new Error(`${path}: ${findings.map((f) => f.problem).join(", ")}`);
	writeFileSync(join(REPO_ROOT, path), text);
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const ghosttyApp = argValue("--ghostty-app");
	const ghosttySource = argValue("--ghostty-source");
	const yenApp = argValue("--yen-app");
	if (!ghosttyApp || !ghosttySource || !yenApp)
		throw new Error(
			"--ghostty-app, --ghostty-source and --yen-app are required",
		);
	const ref = checkInputs(ghosttySource, yenApp);
	const yenSources = join(REPO_ROOT, "yen-terminal/ghostty/macos/Sources");
	const ghostty: AppInput = {
		side: "ghostty",
		app: ghosttyApp,
		binary: join(ghosttyApp, "Contents/MacOS/ghostty"),
		resources: join(ghosttyApp, "Contents/Resources"),
		sources: join(ghosttySource, "macos/Sources"),
	};
	const yen: AppInput = {
		side: "yen",
		app: yenApp,
		binary: join(yenApp, "Contents/MacOS/yen"),
		resources: join(yenApp, "Contents/Resources"),
		sources: yenSources,
	};
	const ghPalette = readFileSync(
		findSwift(ghostty.sources, "TerminalCommandPalette.swift"),
		"utf8",
	);
	const catalogPath = join(
		REPO_ROOT,
		"yen-terminal/overlays/macos/Sources/Features/Command Palette/TerminalCommandPaletteCatalog.swift",
	);
	const catalog = readFileSync(catalogPath, "utf8");
	const fixed = new Map(
		parseFixedShortcuts(
			readFileSync(
				join(
					REPO_ROOT,
					"yen-terminal/overlays/macos/Sources/Features/Settings/KeybindRegistry.swift",
				),
				"utf8",
			),
		).map((f) => [f.trigger, f.action]),
	);
	mkdirSync(work, { recursive: true });
	const gh = captureApp(ghostty, work, null, {
		fixed: new Map(),
		paletteSources: ghPalette,
		catalog: "",
	});
	const upstreamCli = gh.rows
		.filter((r) => r.surface === "cli")
		.map((r) => String(r.name));
	const yn = captureApp(
		yen,
		work,
		{ cli: upstreamCli, consumers: consumers(ghostty.sources) },
		{ fixed, paletteSources: catalog, catalog },
	);
	checkUnique(gh.rows, GHOSTTY_SET);
	checkUnique(yn.rows, YEN_SET);
	for (const surface of SURFACES) {
		if (
			!gh.rows.some((r) => r.surface === surface) ||
			!yn.rows.some((r) => r.surface === surface)
		) {
			throw new Error(`surface ${surface} is empty for one app`);
		}
	}
	const ghText = canonicalJsonl(gh.rows);
	const ynText = canonicalJsonl(yn.rows);
	writeChecked(GHOSTTY_SET, ghText);
	writeChecked(YEN_SET, ynText);
	writeChecked(
		MANIFEST,
		canonicalJson({
			schema: 1,
			engine_commit: ref.enginePin,
			yen_release: ref.version,
			ghostty: {
				build:
					"zig build -Doptimize=ReleaseFast -Dxcframework-target=native from the verified source archive",
				counts: counts(gh.rows),
				receipts: gh.receipts,
			},
			yen: {
				build: "Contents of the verified release DMG",
				counts: counts(yn.rows),
				receipts: yn.receipts,
			},
			// A row removed by hand from either list fails `tests/192`.
			sets: { [GHOSTTY_SET]: sha256(ghText), [YEN_SET]: sha256(ynText) },
		}),
	);
	console.log(
		`RAN|baseline-capture|ghostty=${gh.rows.length} yen=${yn.rows.length}`,
	);
}

if (import.meta.main) main();
