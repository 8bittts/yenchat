import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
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

const INHERITED = "../yen-app/inherited";
const HOST_SOURCES = [`${INHERITED}/macos/Sources`, "overlays/macos/Sources"];
const PROJECT = "../yen-app/YEN.xcodeproj/project.pbxproj";

/** The code of a shell file without its comment lines. */
function shellCode(path: string): string {
	return readFileSync(join(repoRoot, path), "utf8")
		.split("\n")
		.filter((l) => !l.trimStart().startsWith("#"))
		.join("\n");
}

const hostPaths = () =>
	declaredPaths(root).filter((p) => !p.path.startsWith("ghostty/"));

/** Run the gate with one file changed, then restore the file. */
function withText(
	path: string,
	change: (text: string) => string,
): { status: number; out: string } {
	const at = join(terminal, path);
	const before = readFileSync(at, "utf8");
	const after = change(before);
	expect(after, `${path}: the control changed nothing`).not.toBe(before);
	writeFileSync(at, after);
	try {
		return runBranding(root);
	} finally {
		writeFileSync(at, before);
	}
}

/** Run the gate with one extra file, then remove it. */
function withFile(path: string): { status: number; out: string } {
	const at = join(terminal, path);
	mkdirSync(dirname(at), { recursive: true });
	writeFileSync(at, "x\n");
	try {
		return runBranding(root);
	} finally {
		rmSync(at);
	}
}

function expectIssue(
	run: { status: number; out: string },
	issue: string,
): void {
	expect(run.out).toContain(issue);
	expect(run.out).toMatch(/^RECEIPT gate=04-verify-branding .*result=FAIL/m);
	expect(run.status).not.toBe(0);
}

describe("gate 04 reads the tracked host", () => {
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

	test("it passes on the host sources with no generated macOS tree on disk", () => {
		const run = runBranding(root);
		expect(run.out).toMatch(/^RECEIPT gate=04-verify-branding .*result=PASS/m);
		expect(run.out).toMatch(
			/^RAN\|upstream-path-manifest\|resolved=(\d+)\/\1$/m,
		);
		expect(run.status).toBe(0);
	});

	test("every declared path outside the engine is a source the host builds from", () => {
		const paths = hostPaths().map((p) => p.path);
		expect(paths.length).toBeGreaterThan(40);
		for (const path of paths)
			expect(path).toMatch(
				/^(?:\.\.\/yen-app\/|overlays\/macos\/|customizations\/icons\/)/,
			);
	});

	test("the path check names each host path that is absent", () => {
		const missed: string[] = [];
		for (const { path } of hostPaths()) {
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

	test("the gate fails when a host source folder is absent", () => {
		for (const dir of HOST_SOURCES) {
			const at = resolve(terminal, dir);
			renameSync(at, `${at}.away`);
			const run = runBranding(root);
			renameSync(`${at}.away`, at);
			expectIssue(run, `missing (moved or removed): ${dir}`);
		}
	}, 60_000);
});

describe("gate 04 fails when one checked string of the host changes", () => {
	const swap = (from: string, to: string) => (t: string) =>
		t.replaceAll(from, to);
	const controls: [string, string, (t: string) => string, string][] = [
		[
			"the inherited sources gain a ghost emoji",
			`${INHERITED}/macos/Sources/Helpers/Fullscreen.swift`,
			(t) => `${t}// 👻\n`,
			"Found 1 ghost emoji references",
		],
		[
			"the shared sources gain a ghost emoji",
			"overlays/macos/Sources/App/AppDelegate.swift",
			(t) => `${t}// 👻\n`,
			"Found 1 ghost emoji references",
		],
		[
			"the shared sources gain a wrong URL",
			"overlays/macos/Sources/App/AppDelegate.swift",
			(t) => `${t}// https://yen.org/x\n`,
			"Found 1 incorrect URLs (yen.org)",
		],
		[
			"Info.plist loses a Sparkle key",
			`${INHERITED}/macos/YEN-Info.plist`,
			swap("SUEnableAutomaticChecks", "SUEnableOther"),
			"Sparkle update defaults:",
		],
		[
			"Info.plist gains the screen-capture key",
			`${INHERITED}/macos/YEN-Info.plist`,
			swap(
				"<key>SUFeedURL</key>",
				"<key>NSScreenCaptureUsageDescription</key>",
			),
			"NSScreenCaptureUsageDescription should be absent",
		],
		[
			"the dictionary names the upstream app",
			"overlays/macos/YEN.sdef",
			(t) => `${t}<!-- Ghostty -->\n`,
			"AppleScript sdef / @objc class wiring mismatch",
		],
		[
			"an AppleScript class loses its Objective-C name",
			`${INHERITED}/macos/Sources/Features/AppleScript/ScriptTab.swift`,
			swap("@objc(YENScriptTab)", "@objc(YENOther)"),
			"AppleScript sdef / @objc class wiring mismatch",
		],
		[
			"an AppleScript runs any action by its name",
			`${INHERITED}/macos/Sources/Features/AppleScript/AppDelegate+AppleScript.swift`,
			swap(
				"guard let resolvedCommand = resolveAutomationCommand(action) else {",
				"guard let resolvedCommand = anyCommand(action) else {",
			),
			"AppleScript perform action missing shared automation allowlist guard",
		],
		[
			"the automation allowlist stops reading the command palette",
			"overlays/macos/Sources/Features/App Intents/IntentPermission.swift",
			swap("config.commandPaletteEntries", "config.everyAction"),
			"Shared automation allowlist should resolve command palette entries",
		],
		[
			"the automation allowlist keeps an unsupported command",
			"overlays/macos/Sources/Features/App Intents/IntentPermission.swift",
			swap("commands.filter(\\.isSupported)", "commands"),
			"Shared automation allowlist should drop unsupported command palette actions",
		],
		[
			"the host project bundles no dictionary",
			PROJECT,
			swap("YEN.sdef", "Other.sdef"),
			"pbxproj missing YEN.sdef AppleScript resource reference",
		],
		[
			"the host project preprocesses Info.plist",
			PROJECT,
			swap("INFOPLIST_PREPROCESS = NO", "INFOPLIST_PREPROCESS = YES"),
			"INFOPLIST_PREPROCESS = NO not found",
		],
		[
			"the host project pins an older Sparkle",
			PROJECT,
			swap("version = 2.9.6", "version = 2.5.1"),
			"below the audited floor",
		],
		[
			"the host project names the Dock tile target",
			PROJECT,
			(t) => `${t}name = DockTilePlugin;\n`,
			"DockTilePlugin target is still in the Xcode project",
		],
		[
			"Info.plist names a Dock tile plug-in",
			`${INHERITED}/macos/YEN-Info.plist`,
			swap("<key>SUFeedURL</key>", "<key>NSDockTilePlugIn</key>"),
			"YEN-Info.plist still names a Dock tile plug-in",
		],
		[
			"the menu gains the screenshot action",
			"overlays/macos/Sources/App/MainMenu.xib",
			swap('selector="showSettings:"', 'selector="takeScreenshot:"'),
			"MainMenu.xib still wires the retired takeScreenshot: action",
		],
		[
			"the host project stops reading the shared sources",
			PROJECT,
			swap(
				'path = "../yen-terminal/overlays/macos/Sources"',
				'path = "../yen-terminal/ghostty/macos/Sources"',
			),
			"does not build from yen-terminal/overlays/macos/Sources",
		],
		[
			"the host project stops reading the inherited sources",
			PROJECT,
			swap("path = inherited/macos/Sources;", "path = other/macos/Sources;"),
			"does not build from inherited/macos/Sources",
		],
		[
			"AppDelegate loses a method another file calls",
			`${INHERITED}/macos/Sources/Features/Terminal/BaseTerminalController.swift`,
			(t) => `${t}// appDelegate.noSuchMethod(\n`,
			"AppDelegate cross-file parity missing method called outside AppDelegate: noSuchMethod",
		],
		[
			"the menu loses the Settings action",
			"overlays/macos/Sources/App/MainMenu.xib",
			swap('selector="showSettings:"', 'selector="other:"'),
			"MainMenu.xib missing showSettings: action",
		],
		[
			"the surface loses its route key",
			`${INHERITED}/macos/Sources/YEN/Surface View/SurfaceView.swift`,
			swap('"YEN_SURFACE_ID"', '"OTHER_ID"'),
			"Surface route env key missing in SurfaceView.swift",
		],
		[
			"the clipboard helper loses its folder mode",
			`${INHERITED}/macos/Sources/Helpers/Extensions/NSPasteboard+Extension.swift`,
			swap("0o700", "0o755"),
			"missing temp-root permission hardening",
		],
		[
			"the tab title stops marking the state",
			`${INHERITED}/macos/Sources/Features/Terminal/BaseTerminalController.swift`,
			swap("NSApp.invalidateRestorableState()", ""),
			"titleOverride does not invalidate app/window restorable state",
		],
	];
	for (const [what, path, change, issue] of controls)
		test(what, () => {
			expectIssue(withText(path, change), issue);
		}, 30_000);
});

test("gate 04 fails when the icon behind the asset catalog is a stub", () => {
	expectIssue(
		withText("customizations/icons/icon_1024.png", () => "x\n"),
		"AppIconImage too small",
	);
}, 30_000);

describe("gate 04 fails when a retired file returns to the host", () => {
	const retired: [string, string][] = [
		[
			"App/AppDelegate+Screenshot.swift",
			"Retired AppDelegate+Screenshot.swift in the host sources",
		],
		[
			"App/AppDelegate+Layout.swift",
			"Retired AppDelegate+Layout.swift in the host sources",
		],
		[
			"Features/Custom App Icon/DockTilePlugin.swift",
			"Retired DockTilePlugin.swift in the host sources",
		],
	];
	for (const [path, issue] of retired)
		test(path, () => {
			for (const dir of HOST_SOURCES)
				expectIssue(withFile(`${dir}/${path}`), issue);
		}, 60_000);

	test("retired icon art and the upstream dictionary", () => {
		expectIssue(
			withFile(
				`${INHERITED}/macos/Assets.xcassets/Alternate Icons/Contents.json`,
			),
			"Retired icon art is still in the asset catalog: Alternate Icons",
		);
		rmSync(join(terminal, INHERITED, "macos/Assets.xcassets/Alternate Icons"), {
			recursive: true,
		});
		expectIssue(
			withFile("overlays/macos/Ghostty.sdef"),
			"Stale AppleScript dictionary path present (Ghostty.sdef)",
		);
	}, 60_000);
});
