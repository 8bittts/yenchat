import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";

// Work that runs on every layout pass or every key press reads state the app
// already holds, and reads an event's characters at most once, only after the
// cheap modifier test. These are source contracts, read from the overlay
// because nothing compiles here.

const macos = join(process.cwd(), "yen-terminal/overlays/macos");
const read = (rel: string) => readFileSync(join(macos, rel), "utf8");

describe("the docked sidebar check on layout", () => {
	const sidebar = read(
		"Sources/Features/TabSidebar/TabSidebarController.swift",
	);

	test("the layout check reads the controller's state, not UserDefaults", () => {
		const check = swiftBlock(
			sidebar,
			"static func shouldShowDockedSidebar(in window: NSWindow?) -> Bool",
		);
		expect(check).toContain("shared.showsDockedSidebar(in: window)");
		const instance = swiftBlock(
			sidebar,
			"private func showsDockedSidebar(in window: NSWindow?) -> Bool",
		);
		for (const stored of [
			"UserDefaults",
			"Self.tabSidebarEnabled",
			"Self.presentationMode",
			"Self.persistentVisible",
			"tabSidebarEnabled",
			"persistentVisible",
		])
			expect(instance, stored).not.toContain(stored);
		expect(instance).toContain("currentEnabled");
		expect(instance).toContain("Self.showsDockedSidebar(");
	});

	test("the enabled state is kept current where the mode is", () => {
		expect(sidebar).toContain("private(set) var currentEnabled");
		const transition = swiftBlock(
			sidebar,
			"func applyWorkspacePreferenceStateTransition(",
		);
		expect(transition).toContain("currentEnabled = state.tabSidebarEnabled");
		const reload = swiftBlock(
			sidebar,
			"func testingReloadVisibleStateFromPreferences()",
		);
		expect(reload).toContain("currentEnabled = Self.tabSidebarEnabled");
		const initializer = swiftBlock(sidebar, "private override init()");
		expect(initializer).toContain("currentEnabled = Self.tabSidebarEnabled");
	});

	test("a native test covers the rule", () => {
		const tests = read("Tests/Settings/TabSidebarPreferencesTests.swift");
		expect(tests).toContain("TabSidebarController.showsDockedSidebar(");
	});
});

describe("the app key monitor reads characters once", () => {
	const app = read("Sources/App/AppDelegate.swift");
	const monitor = swiftBlock(app, "private func localEventKeyDown(");

	test("the characters are read in one place, after the modifier test", () => {
		expect(monitor.match(/charactersIgnoringModifiers\b(?!:)/g)?.length).toBe(
			1,
		);
		expect(monitor).toContain(
			"DisabledToggleHotkey.pressedKey(\n            modifierFlags: event.modifierFlags,\n            charactersIgnoringModifiers: { event.charactersIgnoringModifiers }",
		);
		const helper = read("Sources/Helpers/DisabledToggleHotkey.swift");
		const pressed = swiftBlock(helper, "static func pressedKey(");
		const modifiers = pressed.indexOf("[.command, .shift]");
		const characters = pressed.indexOf("charactersIgnoringModifiers()");
		expect(modifiers).toBeGreaterThan(0);
		expect(characters).toBeGreaterThan(modifiers);
		expect(swiftBlock(helper, "static func isToggleHotkey(")).toContain(
			"pressedKey(",
		);
	});

	test("a native test counts the reads", () => {
		const tests = read("Tests/Settings/TabSidebarBehaviorTests.swift");
		expect(tests).toContain("DisabledToggleHotkey.pressedKey(");
		expect(tests).toContain("reads += 1");
	});
});
