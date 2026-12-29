import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
	brandingTree,
	declaredPaths,
	runBranding,
} from "./fixtures/branding-tree";

setDefaultTimeout(60_000);

// The app that ships is built from `yen-app/`, which reads
// `yen-app/inherited/` and `yen-terminal/overlays/macos/`. Gate 04 must read
// those sources: a check of `yen-terminal/ghostty/macos` passes on files that
// no shipped target compiles.

const repoRoot = join(import.meta.dir, "..");
const root = brandingTree(repoRoot);
const terminal = join(root, "yen-terminal");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const HOST = "../yen-app/inherited/macos";
const SHARED = "overlays/macos/Sources";
const HOST_SOURCES = [`${HOST}/Sources`, SHARED];
const PROJECT = "../yen-app/YEN.xcodeproj/project.pbxproj";
const PLIST = `${HOST}/YEN-Info.plist`;
const MENU = `${SHARED}/App/MainMenu.xib`;
const PERMISSION = `${SHARED}/Features/App Intents/IntentPermission.swift`;
const BASE_CONTROLLER = `${HOST}/Sources/Features/Terminal/BaseTerminalController.swift`;

/** The code of a shell file without its comment lines. */
function shellCode(path: string): string {
	return readFileSync(join(repoRoot, path), "utf8")
		.split("\n")
		.filter((l) => !l.trimStart().startsWith("#"))
		.join("\n");
}

const hostPaths = () =>
	declaredPaths(root)
		.map((p) => p.path)
		.filter((path) => !path.startsWith("ghostty/"));

/** One change to the tree, and the line the gate must print for it. */
type Fault = [path: string, change: (text: string) => string, issue: string];

const swap = (from: string, to: string) => (t: string) =>
	t.replaceAll(from, to);
const add = (line: string) => (t: string) => `${t}${line}\n`;
const addKey = (key: string) =>
	swap("</dict>\n</plist>", `<key>${key}</key><true/></dict>\n</plist>`);

/** Run the gate once on every fault, put the files back, and return the issues it did not print. */
function unreported(faults: Fault[]): string[] {
	const undo: (() => void)[] = [];
	try {
		for (const [path, change] of faults) {
			const at = join(terminal, path);
			const before = existsSync(at) ? readFileSync(at) : undefined;
			const text = before?.toString("utf8") ?? "";
			const after = change(text);
			expect(after, `${path}: the control changed nothing`).not.toBe(text);
			mkdirSync(dirname(at), { recursive: true });
			writeFileSync(at, after);
			undo.unshift(() => (before ? writeFileSync(at, before) : rmSync(at)));
		}
		const run = runBranding(root);
		expect(run.out).toMatch(/^RECEIPT gate=04-verify-branding .*result=FAIL/m);
		expect(run.status).not.toBe(0);
		return faults.map((f) => f[2]).filter((issue) => !run.out.includes(issue));
	} finally {
		for (const put of undo) put();
	}
}

test("neither the gate nor its path list names the generated macOS tree", () => {
	for (const file of [
		"scripts/04-verify-branding.sh",
		"scripts/lib/ghostty-paths.sh",
	])
		expect(
			shellCode(file).match(/ghostty\/(?:macos|images)[^\s"']*/g) ?? [],
			file,
		).toEqual([]);
});

test("every declared path outside the engine is a source the host builds from", () => {
	const paths = hostPaths();
	expect(paths.length).toBeGreaterThan(40);
	for (const path of paths)
		expect(path).toMatch(
			/^(?:\.\.\/yen-app\/|overlays\/macos\/|customizations\/icons\/)/,
		);
});

test("the gate passes on the host sources with no generated macOS tree on disk", () => {
	const run = runBranding(root);
	expect(run.out).toMatch(/^RECEIPT gate=04-verify-branding .*result=PASS/m);
	expect(run.out).toMatch(/^RAN\|upstream-path-manifest\|resolved=(\d+)\/\1$/m);
	expect(run.status).toBe(0);
});

test("the path check names each host path that is absent", () => {
	const missed: string[] = [];
	for (const path of hostPaths()) {
		const at = resolve(terminal, path);
		renameSync(at, `${at}.away`);
		const r = spawnSync(
			"/bin/bash",
			[
				"-c",
				'source "$1/scripts/lib/ghostty-paths.sh"; ghostty_paths_verify "$1/yen-terminal"',
				"verify",
				root,
			],
			{ encoding: "utf8" },
		);
		renameSync(`${at}.away`, at);
		if (r.status === 0 || !r.stdout.split("\n").includes(path))
			missed.push(path);
	}
	expect(missed).toEqual([]);
});

test("the gate fails when the host source folders are absent", () => {
	const folders = HOST_SOURCES.map((dir) => resolve(terminal, dir));
	for (const at of folders) renameSync(at, `${at}.away`);
	const run = runBranding(root);
	for (const at of folders) renameSync(`${at}.away`, at);
	for (const dir of HOST_SOURCES)
		expect(run.out).toContain(`missing (moved or removed): ${dir}\n`);
	expect(run.status).not.toBe(0);
});

test("without the engine, the gate still reads the host, and only when the run acknowledges the absent tree", () => {
	const known = { YEN_ALLOW_MISSING_VENDOR_TREE: "1" };
	const skip = "SKIP|generated-tree|the engine's branding|";
	const engine = declaredPaths(root).filter((p) =>
		p.path.startsWith("ghostty/"),
	);
	expect(engine.length).toBeGreaterThan(20);
	expect(runBranding(root, known).out).not.toContain(skip);

	// A tree that lost one file is no absent tree.
	const config = join(terminal, "ghostty/src/config/Config.zig");
	renameSync(config, `${config}.away`);
	const partial = runBranding(root, known);
	renameSync(`${config}.away`, config);
	expect(partial.out).toContain("removed): ghostty/src/config/Config.zig\n");
	expect(partial.status).not.toBe(0);

	const tree = join(terminal, "ghostty");
	const swift = resolve(terminal, SHARED, "App/AppDelegate.swift");
	const text = readFileSync(swift, "utf8");
	renameSync(tree, join(root, "engine.away"));
	try {
		const refused = runBranding(root);
		expect(refused.status).not.toBe(0);
		for (const { path } of engine)
			expect(refused.out).toContain(`(moved or removed): ${path}\n`);

		const run = runBranding(root, known);
		expect(run.out).toContain(skip);
		expect(run.out).toMatch(
			/^RAN\|upstream-path-manifest\|resolved=(\d+)\/\1$/m,
		);
		expect(run.out).toMatch(/^RAN\|guarded-subjects\|present=(\d+)\/\1$/m);
		expect(run.status, run.out).toBe(0);

		writeFileSync(swift, `${text}// https://yen.org/x\n`);
		const fault = runBranding(root, known);
		expect(fault.out).toContain("Found 1 incorrect URLs (yen.org)");
		expect(fault.status).not.toBe(0);
	} finally {
		writeFileSync(swift, text);
		renameSync(join(root, "engine.away"), tree);
	}
});

test("the gate names each changed string and each retired file of the host", () => {
	const faults: Fault[] = [
		// One ghost in each source folder: the gate must count both.
		[`${HOST}/Sources/Helpers/Fullscreen.swift`, add("// 👻"), "Found 2 ghost"],
		[`${SHARED}/App/AppDelegate.swift`, add("// 👻"), "Found 2 ghost"],
		[
			`${SHARED}/App/AppDelegate.swift`,
			add("// https://yen.org/x"),
			"Found 1 incorrect URLs (yen.org)",
		],
		[
			PLIST,
			swap("SUEnableAutomaticChecks", "SUEnableOther"),
			"Sparkle update defaults:",
		],
		[
			PLIST,
			addKey("NSScreenCaptureUsageDescription"),
			"NSScreenCaptureUsageDescription should be absent",
		],
		[
			PLIST,
			addKey("NSDockTilePlugIn"),
			"YEN-Info.plist still names a Dock tile plug-in",
		],
		[
			`${HOST}/Sources/Features/AppleScript/AppDelegate+AppleScript.swift`,
			swap("= resolveAutomationCommand(action)", "= anyCommand(action)"),
			"AppleScript perform action missing shared automation allowlist guard",
		],
		[
			PERMISSION,
			swap("config.commandPaletteEntries", "config.everyAction"),
			"Shared automation allowlist should resolve command palette entries",
		],
		[
			PERMISSION,
			swap("commands.filter(\\.isSupported)", "commands"),
			"Shared automation allowlist should drop unsupported command palette actions",
		],
		[
			PROJECT,
			swap("YEN.sdef", "Other.sdef"),
			"pbxproj missing YEN.sdef AppleScript resource reference",
		],
		[
			PROJECT,
			swap("INFOPLIST_PREPROCESS = NO", "INFOPLIST_PREPROCESS = YES"),
			"INFOPLIST_PREPROCESS = NO not found",
		],
		[
			PROJECT,
			(t) => t.replace(/version = \d+\.\d+\.\d+;/g, "version = 2.5.1;"),
			"below the audited floor",
		],
		[
			PROJECT,
			add("name = DockTilePlugin;"),
			"DockTilePlugin target is still in the Xcode project",
		],
		[
			PROJECT,
			swap("overlays/macos/Sources", "ghostty/macos/Sources"),
			"does not build from yen-terminal/overlays/macos/Sources",
		],
		[
			PROJECT,
			swap("path = inherited/macos/Sources;", "path = other/macos/Sources;"),
			"does not build from inherited/macos/Sources",
		],
		[
			MENU,
			add('selector="takeScreenshot:"'),
			"MainMenu.xib still wires the retired takeScreenshot: action",
		],
		[
			MENU,
			swap('selector="showSettings:"', 'selector="other:"'),
			"MainMenu.xib missing showSettings: action",
		],
		[
			BASE_CONTROLLER,
			add("// appDelegate.noSuchMethod("),
			"AppDelegate cross-file parity missing method called outside AppDelegate: noSuchMethod",
		],
		[
			BASE_CONTROLLER,
			swap("NSApp.invalidateRestorableState()", ""),
			"titleOverride does not invalidate app/window restorable state",
		],
		[
			`${HOST}/Sources/YEN/Surface View/SurfaceView.swift`,
			swap('"YEN_SURFACE_ID"', '"OTHER_ID"'),
			"Surface route env key missing in SurfaceView.swift",
		],
		[
			`${HOST}/Sources/Helpers/Extensions/NSPasteboard+Extension.swift`,
			swap("0o700", "0o755"),
			"missing temp-root permission hardening",
		],
		// The gate reads the size of the art behind the asset catalog's link.
		[
			"customizations/icons/icon_1024.png",
			() => "x\n",
			"AppIconImage too small",
		],
		...HOST_SOURCES.flatMap((dir) =>
			[
				"App/AppDelegate+Screenshot.swift",
				"App/AppDelegate+Layout.swift",
				"Features/Custom App Icon/DockTilePlugin.swift",
			].map(
				(file): Fault => [
					`${dir}/${file}`,
					add("x"),
					`in the host sources: ${dir}/${file}\n`,
				],
			),
		),
		[
			`${HOST}/Assets.xcassets/Alternate Icons`,
			add("x"),
			"Retired icon art is still in the asset catalog: Alternate Icons",
		],
		[
			"overlays/macos/Ghostty.sdef",
			add("x"),
			"Stale AppleScript dictionary path present (Ghostty.sdef)",
		],
	];
	expect(unreported(faults)).toEqual([]);
});

// Both faults raise the same issue, so each needs its own run.
test.each<[string, Fault]>([
	[
		"the dictionary names the upstream app",
		[
			"overlays/macos/YEN.sdef",
			add("<!-- Ghostty -->"),
			"AppleScript sdef / @objc class wiring mismatch",
		],
	],
	[
		"an AppleScript class loses its Objective-C name",
		[
			`${HOST}/Sources/Features/AppleScript/ScriptTab.swift`,
			swap("@objc(YENScriptTab)", "@objc(YENOther)"),
			"AppleScript sdef / @objc class wiring mismatch",
		],
	],
])("the gate fails when %s", (_, fault) => {
	expect(unreported([fault])).toEqual([]);
});
