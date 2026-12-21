import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Version 2.000 moves the updater into one Updates section, the first section
// of Settings > General (`_docs/todos.md` → 2.000 trim). Nothing downloads
// before the user presses Download, installing takes Restart to Update, and
// the titlebar capsule and a badge on Check for Updates… are the only signals.
// Every file this contract reads must exist, so a moved or deleted file fails.

const repoRoot = process.cwd();
const update = "yen-terminal/overlays/macos/Sources/Features/Update";
const updateTests = "yen-terminal/overlays/macos/Tests/Update";

function read(rel: string): string {
	return readFileSync(join(repoRoot, rel), "utf8");
}

const model = () => read(`${update}/UpdateSettingsModel.swift`);
const modelTests = () => read(`${updateTests}/UpdateSettingsModelTests.swift`);

describe("the pure update functions compile outside the app", () => {
	test("the model file imports Foundation and Observation only", () => {
		const imports = model()
			.split("\n")
			.filter((line) => /^\s*(@testable\s+)?import\s/.test(line))
			.map((line) => line.trim());
		expect(imports.length).toBeGreaterThan(0);
		expect(imports).toEqual(["import Foundation", "import Observation"]);
	});

	const entryPoints: [string, string][] = [
		["UpdateSettingsPresentation", "static func make("],
		[
			"UpdateNotes",
			"static func plainText(description: String?, format: String?)",
		],
		[
			"UpdateSignal",
			"static func isVisible(kind: UpdateStateKind, userStarted: Bool, revealed: Bool)",
		],
		[
			"UpdateDownloadSize",
			"static func bytes(deltaLength: UInt64?, fullLength: UInt64?)",
		],
		["AutoUpdateConfig", "static func effective(_ rawValue: String?)"],
	];

	test("the 5 pure functions of the design exist", () => {
		const text = model();
		expect(entryPoints.length).toBe(5);
		for (const [type, signature] of entryPoints) {
			expect(text, type).toMatch(new RegExp(`(struct|enum) ${type}\\b`));
			expect(text, signature).toContain(signature);
		}
	});

	test("each pure function has native tests", () => {
		const tests = modelTests();
		expect(tests).toContain("import Testing");
		for (const call of [
			"UpdateSettingsPresentation",
			"UpdateNotes.plainText(",
			"UpdateSignal.isVisible(",
			"UpdateSignalGate()",
			"UpdateDownloadSize.bytes(",
			"AutoUpdateConfig.effective(",
			"UpdateSettingsModel(",
		]) {
			expect(tests, call).toContain(call);
		}
	});

	test("the section words are the operator's", () => {
		const text = model();
		for (const words of [
			'return "Check Now"',
			'return "Download"',
			'return "Cancel"',
			'return "Restart to Update"',
			'return "Try Again"',
			'"All Release Notes…"',
			'"Check for Updates Automatically"',
			'"Updates"',
			'"Set by auto-update in config.yen."',
			"YEN restarts and your sessions reattach. The update also installs when you quit YEN.",
			"YEN restarts and running programs end. The update also installs when you quit YEN.",
			"Once a day, YEN asks yen.chat for the newest version. It downloads nothing until you choose Download.",
			'"https://blog.yen.chat/releases"',
		]) {
			expect(text, words).toContain(words);
		}
	});

	test("auto-update = download acts as check", () => {
		expect(model()).toContain(
			'case "check", "download": return Effect(automaticChecks: true)',
		);
	});
});

const delegate = () => read(`${update}/UpdateDelegate.swift`);

/** The text from `marker` to the brace that closes the block opening after it. */
function block(text: string, marker: string): string {
	const start = text.indexOf(marker);
	expect(start, marker).toBeGreaterThanOrEqual(0);
	const open = text.indexOf("{", start);
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		if (text[i] === "{") depth++;
		if (text[i] === "}") depth--;
		if (depth === 0) return text.slice(start, i + 1);
	}
	throw new Error(`unclosed block after ${marker}`);
}

describe("the driver waits for the user at every step", () => {
	test("the feed address and the verify-copy guard stay as they are", () => {
		const text = delegate();
		expect(text).toContain('"https://yen.chat/stable/appcast.xml"');
		expect(text).toContain(
			'if updater.hostBundle.bundleIdentifier == "com.yenchat.yenverify" {',
		);
		expect(text).toContain(
			'"An update is available. Open YEN in Applications to install it."',
		);
	});

	test("Sparkle never asks for permission and never installs on its own", () => {
		const text = delegate();
		expect(text).not.toContain("willInstallUpdateOnQuit");
		expect(
			block(
				text,
				"func updaterShouldPromptForPermissionToCheck(forUpdates updater: SPUUpdater)",
			),
		).toContain("false");
	});

	test("YEN's driver shows no Sparkle window and holds the ready reply", () => {
		const driver = block(
			delegate(),
			"final class YENUpdateDriver: UpdateDriver",
		);
		expect(driver).toMatch(
			/override var hasUnobtrusiveTarget: Bool \{\s*true\s*\}/,
		);
		expect(driver).not.toContain("standard.");
		const ready = block(driver, "override func showReady(toInstallAndRelaunch");
		expect(ready).toContain("viewModel.state = .installing(");
		expect(ready).toContain("retryTerminatingApplication: { reply(.install) }");
		expect(ready.replace(/\{ reply\(\.install\) \}/g, "")).not.toContain(
			"reply(",
		);
		expect(driver).toContain("override func showUpdateInstalledAndRelaunched(");
	});
});

const overlays = "yen-terminal/overlays/macos/Sources";

function updateSources(): [string, string][] {
	const files = readdirSync(join(repoRoot, update)).filter((name) =>
		name.endsWith(".swift"),
	);
	expect(files.length).toBeGreaterThan(0);
	return files.map((name) => [name, read(`${update}/${name}`)]);
}

describe("Settings is the only update window", () => {
	test("no popover, sheet, modal alert or simulator is left in the update code", () => {
		for (const [name, text] of updateSources()) {
			for (const banned of [
				"UpdatePopoverView",
				"runModal",
				"beginSheet",
				"UpdateSimulator",
				".popover(",
				"NSAlert",
			]) {
				expect(text.includes(banned), `${name} holds ${banned}`).toBe(false);
			}
		}
	});

	test("nothing in the app turns on automatic downloads", () => {
		const delegate = read(`${overlays}/App/AppDelegate.swift`);
		expect(delegate).not.toContain("automaticallyDownloadsUpdates");
		expect(delegate).not.toContain("UpdateSimulator");
		expect(delegate).toContain("if let autoUpdate = config.autoUpdate {");
		expect(delegate).toContain(
			"AutoUpdateConfig.effective(autoUpdate.rawValue)",
		);
	});

	test("the in-content overlay is gone; a window without titlebar tabs has the menu badge only", () => {
		const view = read(`${overlays}/Features/Terminal/TerminalView.swift`);
		expect(view).not.toContain("UpdateOverlay");
		expect(view).not.toContain("updateOverlayIsVisible");
	});

	test("the capsule opens Settings on General and shows only after the reveal event", () => {
		const status = read(`${update}/UpdateTitlebarStatus.swift`);
		const tab = block(status, "struct UpdateTab: View");
		expect(tab).toContain("settings.signalVisible");
		expect(tab).toContain("settings.openSettings()");
		expect(tab).toContain("settings.capsule.capsuleText");
		const controller = read(`${update}/UpdateController.swift`);
		expect(controller).toContain(
			"SettingsController.shared.show(pane: .general)",
		);
		const delegate = read(`${overlays}/App/AppDelegate.swift`);
		expect(block(delegate, "func applicationDidBecomeActive(")).toContain(
			"settingsModel.appBecameActive()",
		);
		expect(
			read(`${overlays}/Features/Terminal/TerminalViewContainer.swift`),
		).toContain("settingsModel.windowOrTabOpened()");
	});

	test("Check for Updates… carries the badge", () => {
		const controller = read(`${update}/UpdateController.swift`);
		expect(controller).toContain(
			".badge = showsBadge ? .updates(count: 1) : nil",
		);
		expect(read(`${overlays}/App/AppDelegate.swift`)).toContain(
			"updateController.bindMenuBadge(to: menuCheckForUpdates)",
		);
	});

	test("the Updates section is the first section of General", () => {
		const panes = read(
			`${overlays}/Features/Settings/SettingsStudioPanes.swift`,
		);
		const general = block(panes, "struct SettingsGeneralPane: View");
		const form = block(
			general.slice(general.indexOf("var body: some View")),
			"SettingsStudioForm {",
		);
		const first = form.search(/\b(Section|SettingsUpdatesSection)\b/);
		expect(first).toBeGreaterThan(0);
		expect(form.slice(first)).toStartWith("SettingsUpdatesSection(");
		const section = block(panes, "struct SettingsUpdatesSection: View");
		expect(section).toContain(
			"Section(UpdateSettingsPresentation.sectionTitle)",
		);
		expect(section).toContain("UpdateSettingsPresentation.switchTitle");
		expect(section).toContain(
			"UpdateSettingsPresentation.allReleaseNotesTitle",
		);
		expect(section).toContain("$controller.automaticUpdateChecks");
		expect(section).not.toContain("WebView");
		expect(section).not.toContain("WKWebView");
		const settings = read(
			`${overlays}/Features/Settings/SettingsController.swift`,
		);
		expect(settings).toContain("var automaticUpdateChecks: Bool {");
	});

	test("the verify-copy fixture sits behind the delegate's bundle-id guard and touches no Sparkle call", () => {
		const controller = read(`${update}/UpdateController.swift`);
		const fixture = block(controller, "func applyVerifyFixture(");
		expect(fixture).toContain(
			'Bundle.main.bundleIdentifier == "com.yenchat.yenverify"',
		);
		expect(fixture).toContain('environment["YEN_UPDATE_FIXTURE"]');
		expect(fixture).not.toContain("updater.");
		const delegate = read(`${overlays}/App/AppDelegate.swift`);
		expect(delegate).toContain(
			"if !updateController.applyVerifyFixture() { updateController.startUpdater() }",
		);
	});
});
