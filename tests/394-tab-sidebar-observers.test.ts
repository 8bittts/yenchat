import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";

// The floating tab sidebar observes windows only while its panel is open, and
// its handlers read the presentation mode from a property that the Settings
// change path updates, not from UserDefaults on each window move or resize.
// The docked mode needs none of these observers: every handler returns at once
// unless the floating panel is open.

const repoRoot = process.cwd();
const macos = join(repoRoot, "yen-terminal/overlays/macos");
const source = readFileSync(
	join(macos, "Sources/Features/TabSidebar/TabSidebarController.swift"),
	"utf8",
);

const HANDLERS = [
	"windowDidBecomeKey",
	"windowDidChangeFrame",
	"windowWillClose",
	"windowDidMiniaturize",
	"windowFullscreenStateDidChange",
	"applicationDidBecomeActive",
	"applicationDidResignActive",
];

describe("tab sidebar observers", () => {
	test("setup adds no window or app observer", () => {
		const setup = swiftBlock(source, "func setup()");
		expect(setup).not.toContain("addObserver");
	});

	test("handlers read the stored mode property, not UserDefaults", () => {
		for (const name of HANDLERS) {
			const body = swiftBlock(source, `@objc private func ${name}(`);
			expect(body).not.toContain("Self.presentationMode");
			expect(body).not.toContain("UserDefaults");
		}
		for (const name of ["syncHostsShowing", "transientPanelWindow"]) {
			const body = swiftBlock(source, `private func ${name}()`);
			expect(body).not.toContain("Self.presentationMode");
		}
	});

	test("the observers exist only while the floating panel is open", () => {
		const rule = swiftBlock(source, "static func observesWindows(");
		expect(rule).toMatch(/visible && mode == \.transient/);
		const sync = swiftBlock(source, "private func syncWindowObservers()");
		expect(sync).toContain(
			"Self.observesWindows(visible: visible, mode: currentMode)",
		);
		expect(sync).toContain("removeObserver(");
		expect(source).toMatch(
			/private\(set\) var visible: Bool = false \{\s*didSet \{[^}]*syncWindowObservers\(\)/,
		);
	});

	test("the anchor-only handler observes the anchor window alone", () => {
		const sync = swiftBlock(source, "private func syncWindowObservers()");
		expect(sync).toMatch(
			/name: NSWindow\.didMiniaturizeNotification,\s*object: anchorWindow/,
		);
	});

	test("the Settings change path updates the stored mode", () => {
		expect(swiftBlock(source, "func setPresentationMode(")).toContain(
			"currentMode = mode",
		);
		expect(
			swiftBlock(source, "func applyWorkspacePreferenceStateTransition("),
		).toContain("currentMode = state.tabSidebarPresentationMode");
	});

	test("native tests cover the observer rule", () => {
		const tests = readFileSync(
			join(macos, "Tests/Settings/TabSidebarPreferencesTests.swift"),
			"utf8",
		);
		expect(tests).toContain("TabSidebarController.observesWindows(");
		expect(tests).toContain("testingObservesWindows");
	});
});
