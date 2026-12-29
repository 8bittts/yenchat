// bun scripts/rebuild/lib/vt-config-usage.ts writes the 2 tables: who applies each setting and each action today.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { ENGINE_DIR } from "../../lib/third-party-components";
import { REPO_ROOT } from "./host";
import { configFields } from "./vt-config-keys";
import {
	NOT_ON_MACOS,
	OPEN_ACTIONS,
	OPEN_KEYS,
	OPTED_OUT,
	type Open,
} from "./vt-open-answers";
import { ACTION_PROOFS, KEY_PROOFS, type Proof } from "./vt-proofs";

export const USAGE_FILE = "rebuild/vt-config-usage.json";
export const ACTIONS_FILE = "rebuild/vt-action-usage.json";

const HOST_CONFIG = "yen-app/inherited/macos/Sources/YEN/Ghostty.Config.swift";
const HOST = [
	HOST_CONFIG,
	"yen-terminal/overlays/macos/Sources/YEN/EngineBoundary.swift",
];

/** Loading the files uses these up. No later code reads them. */
const LOADING = /^(theme|config-file|config-default-files|link-url)$/;

type Use = "pane" | "host" | "loading" | "not on macOS";

export interface Usage {
	use: Use[];
	/** Engine files outside src/config, relative to src, and host files. */
	read: string[];
	/** The answer for a pane without the engine. */
	answer: Answer;
	/** File and symbol of the code that applies it. */
	by: string[];
	/** Who does the rest, and what. */
	owner?: string;
	need?: string;
	/** What the tests of a row that works show; vt-proofs.ts explains both words. */
	shows?: Proof["shows"];
	tests?: string[];
}

type Answer = "works" | "open" | "not on macOS" | "opted out";

const code = (path: string) =>
	readFileSync(path, "utf8").replace(/^\s*\/\/.*$/gm, "");

function engineFiles() {
	const root = join(REPO_ROOT, ENGINE_DIR, "src");
	return [...new Glob("**/*.zig").scanSync(root)]
		.filter((name) => !/^(config|cli|build|benchmark)\//.test(name))
		.sort()
		.map((name) => ({ name, text: code(join(root, name)) }));
}

const isGtk = (name: string) => /^(apprt\/gtk\/|os\/cgroup)/.test(name);

interface Source {
	name: string;
	text: string;
}

const PANE = "yen-vt/Sources/YenVT";
const APP = [
	"yen-app/inherited/macos/Sources",
	"yen-terminal/overlays/macos/Sources",
];

/** The code that uses settings, without the code that only parses or prints them. */
function swiftFiles() {
	const read = (root: string) =>
		[...new Glob("**/*.swift").scanSync(join(REPO_ROOT, root))]
			.sort()
			.map((name) => ({
				name: name.split("/").at(-1) ?? name,
				text: code(join(REPO_ROOT, root, name)),
			}));
	return {
		loader: read(PANE).filter(({ name }) =>
			/^Configuration(Arguments|Theme|Traversal)\.swift$/.test(name),
		),
		table: read(PANE).filter(({ name }) => name === "BindingTable.swift"),
		pane: read(PANE).filter(
			({ name }) => !/^(Configuration|Binding|CLI)/.test(name),
		),
		app: APP.flatMap(read).filter(
			({ name }) => !/^(Ghostty\.Config|TypedConfig)\.swift$/.test(name),
		),
	};
}

/** The function or property around a place in a file. */
function symbol(text: string, index: number) {
	const declared =
		/^(?: *(?:[@\w]+ )*(?:func (\w+)|(init)\b)| {0,4}(?:\w+ )*(?:var|let) (\w+))/gm;
	const last = [
		...text.slice(0, text.indexOf("\n", index)).matchAll(declared),
	].at(-1);
	return last?.slice(1).find(Boolean) ?? "";
}

const places = (files: Source[], pattern: RegExp) =>
	files.flatMap(({ name, text }) => {
		const found = pattern.exec(text);
		return found ? [`${name} ${symbol(text, found.index)}`.trim()] : [];
	});

const camel = (key: string) =>
	key.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());

/** How pane code reads the settings that have a type of their own. */
const OWN_TYPES: [RegExp, RegExp][] = [
	[/^font-(family|style)/, /\b(file|configuration)\.fonts\b/],
	[/^font-feature$/, /\.fontFeatures\b/],
	[/^font-variation/, /\.fontVariations\b/],
	[
		/^(background|foreground|palette|cursor-(color|text)|selection-(fore|back)ground)$/,
		/\bcolors\.paneTheme\b/,
	],
	[/^(keybind|key-remap)$/, /\bConfigurationBindings\((?!ConfigurationFile)/],
	[/^link(-url)?$/, /\bvalues\.linkUrl\b/],
	[/^shell-integration-features$/, /\bvalues\.shellFeatures\b/],
	[/^macos-option-as-alt$/, /\bfile\.optionAsAlt\b/],
];

function paneRead(key: string) {
	const own = OWN_TYPES.find(([keys]) => keys.test(key));
	if (own) return own[1];
	return new RegExp(`\\bvalues\\.${camel(key)}\\b`);
}

/** The property of the app's configuration that reads this key. */
function getters(key: string) {
	const text = code(join(REPO_ROOT, HOST_CONFIG));
	return text
		.split(/^(?= {8}var )/m)
		.filter((part) => part.includes(`"${key}"`))
		.flatMap((part) => /^ {8}var (\w+)/.exec(part)?.[1] ?? []);
}

const DIRECT = /^Direct(Surface|Events)\.swift$/;

function appliedBy(
	key: string,
	use: Use[],
	swift: ReturnType<typeof swiftFiles>,
) {
	// The first read only checks whether to cascade. The window takes both offsets later.
	if (/^window-position-[xy]$/.test(key)) {
		const argument = String.raw`\.setInitialWindowPosition\([^)]*\bderivedConfig\.${camel(key)}\b`;
		return places(swift.app, new RegExp(argument));
	}
	const names = [
		`"${key}"`,
		...getters(key).map((name) => `[cC]onfig[?!]?\\.${name}\\b`),
	];
	const app = places(swift.app, new RegExp(names.join("|")));
	if (/^(theme|config-)/.test(key))
		return places(swift.loader, new RegExp(names[0] ?? ""));
	// The window opens in full screen, whichever engine its pane has.
	// The engine turns `link-url` into a link while it loads.
	const drawn = use.includes("pane") || key === "link-url";
	if (!drawn || key === "fullscreen") return app;
	const settings = new RegExp(
		`${names.join("|")}|\\bsettings\\.${camel(key)}\\b`,
	);
	const direct = places(
		swift.app.filter((file) => DIRECT.test(file.name)),
		settings,
	);
	return [...places(swift.pane, paneRead(key)), ...direct];
}

const BASELINE = readFileSync(join(REPO_ROOT, "_docs/04-security.md"), "utf8");

/** `works` needs code that applies it, and every other answer needs a reason. */
export function answered(name: string, by: string[], list: Open[]) {
	if (OPTED_OUT.includes(name)) {
		assert(
			BASELINE.includes(`\`${name.replace(/^macos-.*/, "macos-icon")}`),
			`04-security.md does not record ${name}`,
		);
		return { answer: "opted out" as const, by };
	}
	const elsewhere = NOT_ON_MACOS[name];
	const open = list.find(({ names }) => names.includes(name));
	assert(!(elsewhere && open), `${name} has 2 answers`);
	if (elsewhere)
		return { answer: "not on macOS" as const, by: [], need: elsewhere };
	if (open) {
		assert(
			open.partly || by.length === 0,
			`${by} applies ${name}: remove it from vt-open-answers.ts`,
		);
		return { answer: "open" as const, by, owner: open.owner, need: open.need };
	}
	assert(
		by.length > 0,
		`No code applies ${name}: name its owner in vt-open-answers.ts`,
	);
	return { answer: "works" as const, by };
}

const TESTS = ["yen-vt/Tests", "yen-terminal/overlays/macos/Tests"];

/** The text of each Swift test file, by its name without the extension. */
const testFiles = new Map(
	TESTS.flatMap((root) =>
		[...new Glob("**/*.swift").scanSync(join(REPO_ROOT, root))].map(
			(name): [string, string] => [
				name.replace(/^.*\/|\.swift$/g, ""),
				code(join(REPO_ROOT, root, name)),
			],
		),
	),
);

function isTest(name: string) {
	const [file = "", method] = name.split(".");
	return new RegExp(
		`@Test(?:(?!\\bfunc\\b)[\\s\\S])*\\bfunc ${method}\\(`,
	).test(testFiles.get(file) ?? "");
}

/** A row that works names its tests; any other row has none. */
export function proven(name: string, answer: Answer, proofs: Proof[]) {
	const found = proofs.filter(({ names }) => names.includes(name));
	if (answer !== "works") {
		assert(found.length === 0, `${name} is ${answer}: vt-proofs.ts has it`);
		return {};
	}
	const [proof, another] = found;
	assert(proof, `No test proves ${name}: add it to vt-proofs.ts`);
	assert(!another, `${name} has 2 proofs`);
	for (const test of proof.tests) assert(isTest(test), `${test} is not a test`);
	return { shows: proof.shows, tests: proof.tests };
}

/** Where the engine and the host read each key, by a search of their sources. */
export function configUsage(): Record<string, Usage> {
	const engine = engineFiles();
	const swift = swiftFiles();
	const host = HOST.map((name) => ({
		name,
		text: code(join(REPO_ROOT, name)),
	}));
	return Object.fromEntries(
		configFields().map(({ key }) => {
			const field = key.includes("-")
				? new RegExp(`\\.@"${key}"`)
				: new RegExp(`onfig(_ptr)?\\.${key}\\b`);
			const inEngine = engine.filter(({ text }) => field.test(text));
			const inHost = host.filter(({ text }) => text.includes(`"${key}"`));
			const pane = inEngine.filter(({ name }) => !isGtk(name));
			const use: Use[] = [];
			if (pane.length > 0) use.push("pane");
			if (inHost.length > 0) use.push("host");
			if (LOADING.test(key)) use.push("loading");
			if (use.length === 0) {
				assert(inEngine.length > 0, `Nothing reads ${key}`);
				use.push("not on macOS");
			}
			const mac = use[0] === "not on macOS" ? inEngine : [...pane, ...inHost];
			const read = mac.map(({ name }) => name);
			if (use[0] === "not on macOS")
				return [key, { use, read, answer: "not on macOS", by: [] }];
			const by = appliedBy(key, use, swift);
			const row = answered(key, by, OPEN_KEYS);
			return [
				key,
				{ use, read, ...row, ...proven(key, row.answer, KEY_PROOFS) },
			];
		}),
	);
}

/** The names in the engine's `Action`, in its order. */
export function engineActions() {
	const source = code(join(REPO_ROOT, ENGINE_DIR, "src/input/Binding.zig"));
	const start = source.indexOf("pub const Action = union(enum) {");
	const body = source.slice(
		start,
		source.indexOf("\n    pub const ", start + 1),
	);
	return [...body.matchAll(/^ {4}(\w+)(?:: [^\n]+)?,$/gm)].flatMap(
		(match) => match[1] ?? [],
	);
}

/** What a direct pane does with each binding action. */
export function actionUsage() {
	const { pane, table } = swiftFiles();
	// A table takes an unbound key out, so no action reaches the pane.
	const files = [
		...pane.filter(({ name }) => /^HostPane\+/.test(name)),
		...table,
	];
	return Object.fromEntries(
		engineActions().map((name) => {
			const by = places(files, new RegExp(`"${name}"`));
			const row = answered(name, by, OPEN_ACTIONS);
			return [name, { ...row, ...proven(name, row.answer, ACTION_PROOFS) }];
		}),
	);
}

if (import.meta.main)
	for (const [path, table] of [
		[USAGE_FILE, configUsage()],
		[ACTIONS_FILE, actionUsage()],
	] as const)
		writeFileSync(
			join(REPO_ROOT, path),
			`${JSON.stringify(table, null, "\t")}\n`,
		);
