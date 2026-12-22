import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The first window builds the Settings model. The theme catalog lists every
// theme file (about 1,246 in the bundle), and only an open Settings window or
// a window border that follows the theme reads it, so the launch path lists no
// theme folder and Settings builds the catalog once, off the main thread, when
// it first opens.

const macos = join(process.cwd(), "yen-terminal/overlays/macos");
const settings = join(macos, "Sources/Features/Settings");
const read = (name: string) => readFileSync(join(settings, name), "utf8");
const controller = read("SettingsController.swift");
const store = read("SettingsThemeCatalogStore.swift");
const catalog = read("SettingsThemeCatalog.swift");

function body(source: string, signature: string): string {
	const start = source.indexOf(signature);
	expect(start, signature).toBeGreaterThanOrEqual(0);
	const open = source.indexOf("{", start + signature.length);
	let depth = 0;
	for (let index = open; index < source.length; index++) {
		if (source[index] === "{") depth++;
		if (source[index] === "}" && --depth === 0) {
			return source.slice(open, index + 1);
		}
	}
	throw new Error(`no closing brace for ${signature}`);
}

describe("the Settings model reads no theme folder at launch", () => {
	test("init reads the config once and builds no catalog", () => {
		const init = body(controller, "private init()");
		expect(init.match(/loadConfig\w*\(\)/g)).toEqual([
			"loadConfigWhileHidden()",
		]);
		const read = body(controller, "private func loadConfigWhileHidden()");
		expect(read.match(/loadConfig\(\)/g)?.length).toBe(1);
		for (const call of [
			"refreshThemeContextFromDisk",
			"refreshSelectedThemeFromConfig",
			"loadThemes",
			"themeCatalog.load",
			"currentSnapshot",
		]) {
			expect(init, call).not.toContain(call);
		}
	});

	test("the selected theme resolves only for an open window or a theme border", () => {
		const gate = body(controller, "private var themeCatalogIsNeeded: Bool");
		expect(gate).toContain("window?.isVisible == true");
		expect(gate).toContain("windowBorderColorMode == .matchTheme");
		const refresh = body(
			controller,
			"private func refreshResolvedActiveThemeInfo(",
		);
		expect(refresh).toMatch(
			/^\{\s*guard themeCatalogIsNeeded else \{ return \}/,
		);
	});

	test("a reload while Settings is closed lists themes only for a theme border", () => {
		const reload = body(
			controller,
			"private func handleExternalConfigReload()",
		);
		const closed = reload.slice(0, reload.indexOf("return\n"));
		expect(closed).toContain("guard window?.isVisible == true else {");
		expect(closed).toContain(
			"reloadThemeCatalog: windowBorderColorMode == .matchTheme",
		);
	});

	test("opening Settings starts one catalog load off the main thread", () => {
		const show = body(controller, "func show(pane: SettingsPane?)");
		const start = show.indexOf("themeCatalog.loadIfNeeded()");
		expect(start).toBeGreaterThan(0);
		expect(start).toBeLessThan(show.indexOf("windowController.bringToFront"));

		const loadIfNeeded = body(store, "func loadIfNeeded()");
		expect(loadIfNeeded).toContain(
			"guard !hasSnapshot, loadTask == nil else { return }",
		);
		expect(loadIfNeeded).toContain("loadAsync()");
		expect(body(store, "func loadAsync()")).toContain("Task.detached");
	});

	test("the visible-session refresh waits for that load instead of scanning again", () => {
		const schedule = body(store, "func scheduleReloadIfNeeded(");
		expect(schedule).toMatch(/^\{\s*if !force, loadTask != nil \{ return \}/);
		const resolve = body(store, "func refreshResolvedActiveThemeInfo(");
		const wait = resolve.indexOf(
			"if !hasSnapshot, loadTask != nil, !forceRefreshSnapshot { return }",
		);
		expect(wait).toBeGreaterThan(0);
		expect(wait).toBeLessThan(resolve.indexOf("currentSnapshot("));
		expect(body(store, "private func apply(")).toContain("hasSnapshot = true");
	});

	test("the launch path never calls the catalog build", () => {
		const terminal = readFileSync(
			join(macos, "Sources/Features/Terminal/TerminalView.swift"),
			"utf8",
		);
		const delegate = readFileSync(
			join(macos, "Sources/App/AppDelegate.swift"),
			"utf8",
		);
		for (const source of [terminal, delegate]) {
			expect(source).not.toMatch(/loadThemes|themeCatalog|buildSnapshot/);
		}
	});

	test("a native test can count catalog builds in Debug", () => {
		const build = body(
			catalog,
			"directoryState: ThemeCatalogDirectoryState\n    ) -> ThemeCatalogSnapshot",
		);
		expect(build).toMatch(
			/#if DEBUG\n\s+metricsLock\.lock\(\)\n\s+snapshotBuildCount \+= 1/,
		);
		expect(catalog).toContain("static var _testSnapshotBuildCount: Int");

		const native = readFileSync(
			join(macos, "Tests/Settings/SettingsThemeCatalogLaunchTests.swift"),
			"utf8",
		);
		expect(native).toContain(
			"SettingsThemeCatalog._testSnapshotBuildCount == 0",
		);
		expect(native).toContain(
			"SettingsThemeCatalog._testSnapshotBuildCount == 1",
		);
		expect(native).toContain(
			"NotificationCenter.default.post(name: .yenConfigDidReload",
		);
		expect(native).toContain("controller.show(pane: .appearance)");
	});
});
