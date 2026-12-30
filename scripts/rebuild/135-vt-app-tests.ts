// Run the app's direct pane tests (`Direct*Tests`), its settings and keys beside the
// engine's (`TypedConfigTests`, `AppKeysTests`) and the native suites that open panes,
// without launching the app.
// It links the app's own Swift sources, YENKit and the direct library into one test
// tool, so a pane there runs behind the same view, factory and delegate as in the app.
//
// Usage: bun scripts/rebuild/135-vt-app-tests.ts <release-dir> <ignored-audit-dir> [--direct-panes] [filter]
//
// --direct-panes makes direct panes and YEN's own configuration reader the default, as in 54.
// The tool has its own home, configuration and preferences, never activates and keeps
// its windows off the screen. SPARKLE_DIR names the folder of Sparkle.framework
// (default `tools/sparkle`).

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { paneTestNames, prepareDebug } from "./133-vt-pane";
import { unregisterUnder } from "./lib/app-registration";
import { provideShare } from "./lib/app-share";
import { REPO_ROOT } from "./lib/host";
import { pageBytes } from "./lib/render-compare";
import { type DebugLink, vtConditions } from "./lib/vt-debug";

const INHERITED = join(REPO_ROOT, "yen-app/inherited/macos/Sources");
const OVERLAYS = join(REPO_ROOT, "yen-terminal/overlays/macos");
export const SUITES = [
	"Tests/App/AppMenuShortcutControllerTests.swift",
	"Tests/App/IntentPermissionTests.swift",
	"Tests/Ghostty/ConfigTests.swift",
	"Tests/Ghostty/KeyboardShortcutTranslationTests.swift",
	"Tests/Sessions/RemoteCloseConfirmationTests.swift",
	"Tests/Sessions/RemotePanesContractTests.swift",
	"Tests/Sessions/RemotePanesTests.swift",
	"Tests/Settings/RemoteHostsPaletteContractTests.swift",
	"Tests/Settings/SettingsPaneTests.swift",
	"Tests/Settings/TabSidebarBehaviorTests.swift",
	"Tests/Settings/TabSidebarMetadataTests.swift",
	"Tests/Settings/TerminalCommandPaletteJumpTargetsModelTests.swift",
	"Tests/Settings/TerminalCommandPalettePresentationTests.swift",
	"Tests/Splits/LayoutPresetTests.swift",
	"Tests/Terminal/AppKeysTests.swift",
	"Tests/Terminal/ClosedPaneReleaseTests.swift",
	"Tests/Terminal/DirectFrameTests.swift",
	"Tests/Terminal/DirectMemoryTests.swift",
	"Tests/Terminal/DirectSessionTests.swift",
	"Tests/Terminal/DirectSurfaceTests.swift",
	"Tests/Terminal/DirectWindowTests.swift",
	"Tests/Terminal/NativeFullscreenTransitionTests.swift",
	"Tests/Terminal/ServiceNotificationResponseRoutingTests.swift",
	"Tests/Terminal/TerminalChromeAppearanceTests.swift",
	"Tests/Terminal/TerminalClipboardShortcutTests.swift",
	"Tests/Terminal/TerminalRestorableVersionTests.swift",
	"Tests/Terminal/TerminalViewContainerTests.swift",
	"Tests/Terminal/TypedConfigTests.swift",
].map((path) => join(OVERLAYS, path));
/** What the suites share. */
export const HELPERS = [
	"Tests/Helpers/KeptWindows.swift",
	"Tests/Helpers/TemporaryConfig.swift",
	"Tests/Sessions/RemoteContractFixtures.swift",
	"Tests/Settings/SettingsTestSupport.swift",
	"Tests/Terminal/DirectAppTests.swift",
].map((path) => join(OVERLAYS, path));
const FEATURES = [
	"DisableOutwardActorInference",
	"GlobalActorIsolatedTypesUsability",
	"InferIsolatedConformances",
	"InferSendableFromCaptures",
	"NonisolatedNonsendingByDefault",
];
export function appTestPlist() {
	return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.yenchat.vt-app-tests.${crypto.randomUUID()}</string>
<key>CFBundleExecutable</key><string>tests</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>2.0.0</string>
<key>LSUIElement</key><true/>
<key>NSAppleScriptEnabled</key><true/>
<key>OSAScriptingDefinition</key><string>YEN.sdef</string>
</dict></plist>
`;
}

/** The macOS app's Swift files, without its entry point. */
export function appSources() {
	const files = [INHERITED, join(OVERLAYS, "Sources")].flatMap((dir) =>
		[...new Bun.Glob("**/*.swift").scanSync({ cwd: dir })]
			.filter((file) => !/(^|\/)iOS\/|UIKit|^App\/main\.swift$/.test(file))
			.map((file) => join(dir, file)),
	);
	assert(files.length > 300, `Only ${files.length} app sources`);
	return files.sort();
}

function toolFlags(root: string, link: DebugLink, sparkle: string) {
	return [
		...["-swift-version", "5", "-target", "arm64-apple-macosx27.0", "-Onone"],
		...["-D", "DEBUG", "-enable-bare-slash-regex"],
		...vtConditions(link.isDefault).split(" "),
		...FEATURES.flatMap((name) => ["-enable-upcoming-feature", name]),
		...["-module-cache-path", join(root, "app-cache")],
		"-import-objc-header",
		join(INHERITED, "App/yen-bridging-header.h"),
		...[...link.includes, join(root, "engine/macos-arm64/Headers")].flatMap(
			(path) => ["-I", path],
		),
		...["-I", join(INHERITED, "Helpers"), "-F", sparkle],
	];
}

/** The app's windows, which the controllers load by name. */
function installWindows(contents: string) {
	const features = join(INHERITED, "Features");
	const windows = [...new Bun.Glob("**/*.xib").scanSync({ cwd: features })];
	assert(windows.length > 0, "No window files");
	for (const file of windows)
		execFileSync(
			"/usr/bin/ibtool",
			[
				...["--module", "YEN", "--target-device", "mac"],
				...["--minimum-deployment-target", "27.0", "--compile"],
				join(contents, "Resources", `${basename(file, ".xib")}.nib`),
				join(features, file),
			],
			{ stdio: ["ignore", "inherit", 2] },
		);
}

/** The bundle's terminfo, shell loaders, command line tool, session helper and fonts, installed as a build does. */
async function installResources(contents: string) {
	const terminal = join(REPO_ROOT, "yen-terminal");
	const custom = join(terminal, "customizations");
	const cli = join(REPO_ROOT, "yen-cli");
	const resources = join(contents, "Resources");
	const share = await provideShare();
	for (const [from, to] of [
		[join(share, "terminfo"), "terminfo"],
		[join(share, "yen/shell-integration"), "yen/shell-integration"],
		[join(cli, "bin/yen"), "bin/yen"],
		[join(cli, "lib"), "lib"],
		[join(custom, "vendor/zmx/zmx"), "bin/zmx"],
		[join(custom, "fonts"), "fonts"],
		[join(OVERLAYS, "YEN.sdef"), "YEN.sdef"],
	] as const)
		cpSync(from, join(resources, to), { recursive: true });
	execFileSync("/bin/bash", ["-c", 'set -e; source "$PHASE"'], {
		stdio: ["ignore", "inherit", 2],
		env: {
			NODE_ENV: "test",
			PATH: "/usr/bin:/bin",
			PHASE: join(
				REPO_ROOT,
				"scripts/lib/bundle-resource-phases/05-shell-integration.sh",
			),
			PROJECT_ROOT: REPO_ROOT,
			CUSTOMIZATIONS_DIR: custom,
			YEN_CLI_DIR: cli,
			VERSION_JSON: join(REPO_ROOT, "public/stable/version.json"),
			APP_PATH: join(contents, ".."),
		},
	});
}

async function build(root: string, link: DebugLink) {
	const sparkle = resolve(
		process.env.SPARKLE_DIR ?? join(REPO_ROOT, "tools/sparkle"),
	);
	assert(
		existsSync(join(sparkle, "Sparkle.framework")),
		"Set SPARKLE_DIR to the folder of Sparkle.framework",
	);
	const developer = execFileSync("/usr/bin/xcode-select", ["-p"], {
		encoding: "utf8",
	}).trim();
	const platform = join(developer, "Platforms/MacOSX.platform/Developer");
	const contents = join(root, "AppTests.app/Contents");
	const binary = join(contents, "MacOS/tests");
	mkdirSync(join(contents, "MacOS"), { recursive: true });
	writeFileSync(join(contents, "Info.plist"), appTestPlist());
	await installResources(contents);
	writeFileSync(join(contents, "Resources/frame-page"), pageBytes());
	installWindows(contents);
	const flags = toolFlags(root, link, sparkle);
	const run = (tool: string, args: string[]) =>
		execFileSync(tool, args, { cwd: root, stdio: ["ignore", "inherit", 2] });
	const list = join(root, "app-sources.rsp");
	writeFileSync(
		list,
		appSources()
			.map((file) => `"${file}"\n`)
			.join(""),
	);
	run("/usr/bin/clang", [
		...["-target", "arm64-apple-macosx27.0", "-fobjc-arc"],
		...["-c", join(INHERITED, "Helpers/ObjCExceptionCatcher.m")],
		...["-o", "objc.o"],
	]);
	run("/usr/bin/swiftc", [
		...flags,
		...["-parse-as-library", "-enable-testing", "-suppress-warnings"],
		...["-module-name", "YEN", "-emit-library", "-static", "-emit-module"],
		...["-emit-module-path", "YEN.swiftmodule", "-o", "libYEN.a", `@${list}`],
	]);
	run("/usr/bin/swiftc", [
		...flags,
		...["-module-name", "AppTests", "-I", root, "-L", root, "-lYEN"],
		...["-F", join(platform, "Library/Frameworks")],
		...["-I", join(platform, "usr/lib"), "-plugin-path"],
		join(
			developer,
			"Toolchains/XcodeDefault.xctoolchain/usr/lib/swift/host/plugins/testing",
		),
		...SUITES,
		...HELPERS,
		join(root, "main.swift"),
		"objc.o",
		join(root, "engine/macos-arm64/libyen-internal.a"),
		link.library,
		...["-lc++", "-lsqlite3"],
		...["Sparkle", "Testing", "Carbon"].flatMap((f) => ["-framework", f]),
		...[
			sparkle,
			join(platform, "Library/Frameworks"),
			join(platform, "usr/lib"),
		].flatMap((path) => ["-Xlinker", "-rpath", "-Xlinker", path]),
		...["-o", binary],
	]);
	return binary;
}

/** These suites use simple parameter lists. Refuse unfamiliar declarations. */
function appTestSignatures(source: string) {
	return paneTestNames(source).map((name) => {
		const declaration = new RegExp(`\\bfunc\\s+${name}\\s*\\(([^)]*)\\)`);
		const params = declaration.exec(source)?.[1]?.trim();
		assert(params !== undefined, `Missing test declaration: ${name}`);
		if (!params) return `${name}()`;
		const labels = params.split(",").map((param) => {
			const label = /^\s*(\w+)(?:\s+\w+)?\s*:/.exec(param)?.[1];
			assert(label, `Unreadable test parameter: ${param}`);
			return `${label}:`;
		});
		return `${name}(${labels.join("")})`;
	});
}

type Suite = { name: string; tests: string[] };

/** Each suite with the tests that the filter selects. */
function selectSuites(filter?: string): Suite[] {
	const pattern = filter ? new RegExp(filter) : undefined;
	assert.equal(new Set(SUITES).size, SUITES.length, "A suite is listed twice");
	const suites = SUITES.map((file) => {
		const name = basename(file, ".swift");
		const tests = appTestSignatures(readFileSync(file, "utf8")).filter(
			(test) => !pattern || pattern.test(`AppTests.${name}/${test}`),
		);
		assert(filter || tests.length, `${name} has no test`);
		return { name, tests };
	}).filter((suite) => suite.tests.length > 0);
	assert(suites.length, `No app test matches ${filter}`);
	return suites;
}

/**
 * A tool can exit with 0 after skipping a test or before printing its final summary.
 * All processes of a Mac share 511 terminals, so a suite must also leave none open.
 */
function verifyAppTests(log: string, suite: Suite) {
	const lines = log.trimEnd().split(/\r?\n/);
	const open = /^Open terminals: (\d+)$/.exec(lines.pop() ?? "")?.[1];
	assert(open, `${suite.name} did not print "Open terminals"`);
	assert.equal(open, "0", `${suite.name} left ${open} terminals open`);
	const total =
		/^✔ Test run with ([1-9]\d*) tests? in 1 suite passed after \d+(?:\.\d+)? seconds?\.$/.exec(
			lines.pop() ?? "",
		);
	assert(total, `The app tests of ${suite.name} did not finish`);
	const results = lines.join("\n");
	assert.doesNotMatch(
		results,
		/^\S+ (?:Test run with |(?:Test|Suite) .*\b(?:skipped|failed|recorded an issue)\b)/m,
	);
	const tests = Array.from(
		results.matchAll(
			/^✔ Test (\w+\([\w:]*\))(?: with ([1-9]\d*) test cases?)? passed after \d+(?:\.\d+)? seconds?\.$/gm,
		),
		([, signature, count]) => {
			assert(signature);
			if (/\(direct(?:First)?:\)$/.test(signature))
				assert.equal(count, "2", `Expected both backend cases: ${signature}`);
			return signature;
		},
	);
	const suites = Array.from(
		results.matchAll(/^✔ Suite (\w+) passed after \d+(?:\.\d+)? seconds?\.$/gm),
		(match) => match[1],
	);
	assert.equal(tests.length, Number(total[1]), "Incomplete app tests");
	assert.deepEqual(tests.sort(), suite.tests.sort(), "Unexpected app tests");
	assert.deepEqual(suites, [suite.name], "Unexpected app suites");
}

/** Runs one suite in its own process, because an engine pane of another suite makes the engine's app object. */
function runSuite(
	root: string,
	binary: string,
	suite: Suite,
	isFiltered: boolean,
) {
	const home = join(root, "app-home", suite.name);
	mkdirSync(home, { recursive: true });
	const config = join(home, "config.yen");
	writeFileSync(config, "");
	const names = suite.tests.map((test) => test.replace(/[()]/g, "\\$&"));
	// The whole suite runs without a filter, so that a test which this script does not know fails.
	const only = isFiltered ? `(?:${names.join("|")})` : "";
	const filter = `^AppTests\\.${suite.name}/${only}`;
	// Every test writes this one configuration file.
	const result = spawnSync(binary, ["--no-parallel", "--filter", filter], {
		cwd: root,
		encoding: "utf8",
		timeout: 600000,
		killSignal: "SIGKILL",
		env: {
			NODE_ENV: "test",
			PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
			HOME: home,
			CFFIXED_USER_HOME: home,
			TMPDIR: home,
			SHELL: "/bin/zsh",
			YEN_CONFIG_PATH: config,
			// Else a window opens at the size that an earlier run left in the shared domain.
			YEN_USER_DEFAULTS_SUITE: join(home, "preferences"),
			// The delegate repairs the configuration only outside a test host.
			XCTestBundlePath: "none",
		},
	});
	return {
		suite,
		status: result.status,
		log: `${result.stdout}${result.stderr}`,
	};
}

export function runTests(root: string, binary: string, filter?: string) {
	const results = selectSuites(filter).map((suite) => {
		const result = runSuite(root, binary, suite, Boolean(filter));
		console.log(result.log.trimEnd());
		return result;
	});
	const log = results.map((result) => result.log).join("");
	writeFileSync(join(root, "app-tests.log"), log);
	const failed = results.filter((result) => result.status !== 0);
	assert.deepEqual(
		failed.map((result) => result.suite.name),
		[],
		`App tests failed, see ${root}/app-tests.log`,
	);
	for (const result of results) verifyAppTests(result.log, result.suite);
	return log;
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const isDefault = args[2] === "--direct-panes";
	const [input, parent, filter, ...extra] = isDefault
		? args.toSpliced(2, 1)
		: args;
	assert(
		input && parent && !extra.length && !filter?.startsWith("-"),
		"Expected release-dir audit-dir [--direct-panes] [filter]",
	);
	const { root, link } = await prepareDebug(input, parent);
	writeFileSync(
		join(root, "main.swift"),
		readFileSync(join(REPO_ROOT, "yen-vt/Debug/AppTests.swift")),
	);
	try {
		runTests(root, await build(root, { ...link, isDefault }), filter);
	} finally {
		unregisterUnder(root);
	}
}
