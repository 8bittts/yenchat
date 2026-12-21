import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Settings > Shortcuts makes the Quick Terminal shortcut global with one
// toggle, and asks for Accessibility in a row under it only while a global
// shortcut is set and the grant is missing. Nothing here compiles, so these
// contracts read the overlay sources; the native suite proves the mapping.

const repoRoot = process.cwd();
const sources = join(repoRoot, "yen-terminal/overlays/macos/Sources");
const tests = join(repoRoot, "yen-terminal/overlays/macos/Tests");
const read = (path: string) => readFileSync(join(sources, path), "utf8");

const shortcutsPath = "Features/Settings/SettingsShortcutsPane.swift";
const panesPath = "Features/Settings/SettingsStudioPanes.swift";
const settingsPath = "Features/Settings/SettingsController.swift";
const storePath = "Features/Settings/SettingsKeybindStore.swift";
const statePath = "Features/Settings/GlobalShortcutSettings.swift";

/** The text between the braces that open after `signature`, matched by depth. */
function body(source: string, signature: string): string {
	const start = source.indexOf(signature);
	expect(start, signature).toBeGreaterThanOrEqual(0);
	const open = source.indexOf("{", start + signature.length);
	let depth = 0;
	for (let index = open; index < source.length; index += 1) {
		if (source[index] === "{") depth += 1;
		if (source[index] === "}") {
			depth -= 1;
			if (depth === 0) return source.slice(open + 1, index);
		}
	}
	throw new Error(`unbalanced body after ${signature}`);
}

const systemReads = [
	"AXIsProcessTrusted",
	"yen_app_has_global_keybinds",
	"AppDelegate",
];

describe("Quick Terminal from any app", () => {
	test("the Shortcuts pane has one toggle row with the approved copy", () => {
		const pane = body(
			read(shortcutsPath),
			"struct SettingsShortcutsPane: View",
		);
		expect(pane.match(/\bToggle\(/g) ?? []).toHaveLength(1);
		const toggle = pane.slice(pane.indexOf("Toggle("));
		expect(toggle).toMatch(
			/SettingsStudioLabel\(\s*title: "Open Quick Terminal from Any App",\s*hint: "Uses the Quick Terminal shortcut while another app is active\. Needs Accessibility\."\s*\)/,
		);
		expect(pane).toContain("controller.setQuickTerminalOpensFromAnyApp(");
		expect(pane).toContain(".quickTerminalOpensFromAnyApp");
	});

	test("the toggle writes through the keybind store and the merger", () => {
		const setter = body(
			read(settingsPath),
			"func setQuickTerminalOpensFromAnyApp(_ isOn: Bool)",
		);
		expect(setter).toContain("keybinds.setGlobal(");
		const store = body(
			read(storePath),
			"func setGlobal(_ isGlobal: Bool, action: String)",
		);
		expect(store).toContain(".isGlobal = isGlobal");
		expect(store).toContain("host?.keybindEntriesDidChange()");
	});

	test("the row shows only from the pure mapping, and the mapping reads nothing", () => {
		const state = read(statePath);
		const make = body(state, "static func make(");
		for (const name of [
			"entries:",
			"configHasGlobalKeybinds:",
			"isAccessibilityTrusted:",
		]) {
			expect(state.slice(state.indexOf("static func make("))).toContain(name);
		}
		for (const call of systemReads) expect(make).not.toContain(call);
		const pane = body(
			read(shortcutsPath),
			"struct SettingsShortcutsPane: View",
		);
		expect(pane).toMatch(
			/if [a-zA-Z.]*showsAccessibilityRow \{\s*SettingsPermissionRow\(/,
		);
		expect(pane).toContain("controller.performAccessibilityPermissionAction()");
		for (const call of systemReads) expect(pane).not.toContain(call);
		// Settings reads macOS only in the helper, never in the controller file.
		const settings = read(settingsPath);
		for (const call of systemReads.slice(0, 2)) {
			expect(settings).not.toContain(call);
		}
		const refresh = body(settings, "func refreshGlobalShortcutAccessIfShown()");
		expect(refresh).toContain("GlobalShortcutAccess.live()");
		expect(refresh).toContain("selectedSettingsPane == .shortcuts");
		expect(
			body(settings, "private func refreshSystemOwnedStateAfterActivation()"),
		).toContain("refreshGlobalShortcutAccessIfShown()");
	});

	test("both panes draw the permission row from one shared view", () => {
		const panes = read(panesPath);
		expect(panes.match(/LabeledContent\(row\.name\)/g) ?? []).toHaveLength(1);
		const shared = body(panes, "struct SettingsPermissionRow: View");
		expect(shared).toContain(
			"SettingsStudioStatusLabel(isOK: row.status == .allowed, text: row.statusLabel)",
		);
		const dictation = body(panes, "struct SettingsDictationPane: View");
		expect(dictation).toContain("SettingsPermissionRow(");
		expect(dictation).not.toContain("private func permissionRow(");
		const shortcuts = read(shortcutsPath);
		expect(shortcuts).toContain(
			"DictationPermissionMenuPolicy.row(for: .accessibility, status: .denied)",
		);
	});

	test("native tests cover the mapping and the toggle's lines", () => {
		const suite = readFileSync(
			join(tests, "Settings/SettingsConfigMergeTests.swift"),
			"utf8",
		);
		for (const name of [
			"quickTerminalToggleWritesAndRemovesTheGlobalPrefix",
			"turningTheToggleOffRemovesAHandWrittenGlobalLine",
			"globalShortcutSettingsMapsConfigAndTrust",
		]) {
			expect(suite).toContain(`@Test func ${name}()`);
		}
	});
});
