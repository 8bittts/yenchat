// Run the app's direct pane tests (`Direct*Tests`) and its typed
// settings beside the engine's (`TypedConfigTests`) without launching the app.
// It links the app's own Swift sources, YENKit and the direct library into one test
// tool, so a pane there runs behind the same view, factory and delegate as in the app.
//
// Usage: bun scripts/rebuild/135-vt-app-tests.ts <release-dir> <ignored-audit-dir> [filter]
//
// The tool has its own home, configuration and preferences, never activates and keeps
// its windows off the screen. SPARKLE_DIR names the folder of Sparkle.framework
// (default `tools/sparkle`).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
import { REPO_ROOT } from "./lib/host";

const INHERITED = join(REPO_ROOT, "yen-app/inherited/macos/Sources");
const OVERLAYS = join(REPO_ROOT, "yen-terminal/overlays/macos");
export const SUITES = [
	"Tests/Terminal/DirectSessionTests.swift",
	"Tests/Terminal/DirectSurfaceTests.swift",
	"Tests/Terminal/DirectWindowTests.swift",
	"Tests/Terminal/TypedConfigTests.swift",
].map((path) => join(OVERLAYS, path));
/** What the suites share. */
export const HELPERS = join(OVERLAYS, "Tests/Terminal/DirectAppTests.swift");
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

function toolFlags(root: string, includes: string[], sparkle: string) {
	return [
		...["-swift-version", "5", "-target", "arm64-apple-macosx27.0", "-Onone"],
		...["-D", "DEBUG", "-D", "YEN_VT_DEBUG", "-enable-bare-slash-regex"],
		...FEATURES.flatMap((name) => ["-enable-upcoming-feature", name]),
		...["-module-cache-path", join(root, "app-cache")],
		"-import-objc-header",
		join(INHERITED, "App/yen-bridging-header.h"),
		...[...includes, join(root, "engine/macos-arm64/Headers")].flatMap(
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
function installResources(contents: string) {
	const terminal = join(REPO_ROOT, "yen-terminal");
	const custom = join(terminal, "customizations");
	const cli = join(REPO_ROOT, "yen-cli");
	const resources = join(contents, "Resources");
	const share = join(terminal, "ghostty/zig-out/share");
	for (const [from, to] of [
		[join(share, "terminfo"), "terminfo"],
		[join(share, "yen/shell-integration"), "yen/shell-integration"],
		[join(cli, "bin/yen"), "bin/yen"],
		[join(cli, "lib"), "lib"],
		[join(custom, "vendor/zmx/zmx"), "bin/zmx"],
		[join(custom, "fonts"), "fonts"],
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
			YEN_TERMINAL_DIR: terminal,
			CUSTOMIZATIONS_DIR: custom,
			YEN_CLI_DIR: cli,
			VERSION_JSON: join(REPO_ROOT, "public/stable/version.json"),
			APP_PATH: join(contents, ".."),
		},
	});
}

function build(root: string, link: { includes: string[]; library: string }) {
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
	installResources(contents);
	installWindows(contents);
	const flags = toolFlags(root, link.includes, sparkle);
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
		HELPERS,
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

/** A tool can exit with 0 after skipping a test or before printing its final summary. */
function verifyAppTests(log: string, suite: Suite) {
	const lines = log.trimEnd().split(/\r?\n/);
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

/**
 * Runs one suite in its own process, because an engine pane of another suite makes the engine's app object.
 * It is an app of its own too, because macOS keeps the standard preferences by bundle identifier.
 */
async function runSuite(
	root: string,
	binary: string,
	suite: Suite,
	isFiltered: boolean,
) {
	const app = join(root, `${suite.name}.app`);
	execFileSync("/bin/cp", ["-Rc", resolve(binary, "../../.."), app]);
	writeFileSync(join(app, "Contents/Info.plist"), appTestPlist());
	const tool = join(app, "Contents/MacOS", basename(binary));
	const home = join(root, "app-home", suite.name);
	mkdirSync(home, { recursive: true });
	const config = join(home, "config.yen");
	writeFileSync(config, "");
	const names = suite.tests.map((test) => test.replace(/[()]/g, "\\$&"));
	// The whole suite runs without a filter, so that a test which this script does not know fails.
	const only = isFiltered ? `(?:${names.join("|")})` : "";
	const filter = `^AppTests\\.${suite.name}/${only}`;
	// Every test writes this one configuration file.
	const run = Bun.spawn([tool, "--no-parallel", "--filter", filter], {
		cwd: root,
		stdout: "pipe",
		stderr: "pipe",
		timeout: 300000,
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
	const [out, errors, status] = await Promise.all([
		new Response(run.stdout).text(),
		new Response(run.stderr).text(),
		run.exited,
	]);
	return { suite, status, log: `${out}${errors}` };
}

export async function runTests(root: string, binary: string, filter?: string) {
	const suites = selectSuites(filter);
	const results: Awaited<ReturnType<typeof runSuite>>[] = [];
	const work = async () => {
		for (let suite = suites.shift(); suite; suite = suites.shift()) {
			const result = await runSuite(root, binary, suite, Boolean(filter));
			console.log(result.log.trimEnd());
			results.push(result);
		}
	};
	await Promise.all([work(), work()]);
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
	const [input, parent, filter, ...extra] = process.argv.slice(2);
	assert(
		input && parent && !extra.length,
		"Expected release-dir audit-dir [filter]",
	);
	const { root, link } = await prepareDebug(input, parent);
	writeFileSync(
		join(root, "main.swift"),
		readFileSync(join(REPO_ROOT, "yen-vt/Debug/AppTests.swift")),
	);
	try {
		await runTests(root, build(root, link), filter);
	} finally {
		unregisterUnder(root);
	}
}
