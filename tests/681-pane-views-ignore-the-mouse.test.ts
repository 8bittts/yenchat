import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A pane publishes each mouse move, resize step and bell. The pane's frame, its
// header and its activity mark draw none of them, so none may run those views.
// This hosts the shipped views in a window that never opens, changes 1 published
// value at a time, and compares the drawing with views built after the change.

const inherited = "yen-app/inherited/macos/Sources";
const overlay = "yen-terminal/overlays/macos/Sources";
const fixtures = "tests/fixtures/pane-views";
const root = mkdtempSync(join(tmpdir(), "yen-pane-views-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The outline's gradient and effect types, without the settings around them. */
function borderTypes(): string {
	const path = `${overlay}/Features/Settings/SettingsPreferenceTypes.swift`;
	const source = readFileSync(path, "utf8");
	const start = source.indexOf("struct WindowBorderGradient: Equatable {");
	const end = source.indexOf("struct WindowBorderPreferenceState");
	expect(start).toBeGreaterThan(0);
	expect(end).toBeGreaterThan(start);
	const file = join(root, "BorderTypes.swift");
	writeFileSync(
		file,
		`import AppKit\nimport SwiftUI\n${source.slice(start, end)}`,
	);
	return file;
}

test("a pane's views run for what they draw and for nothing else", () => {
	// The header names a pane by its program, and this one gives it a known name.
	const program = join(root, "top");
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			"swiftc",
			"-swift-version",
			"5",
			"-suppress-warnings",
			"-D",
			"DEBUG",
			// Leaves the engine module out of the color helper.
			"-D",
			"DOCK_TILE_PLUGIN",
			"-module-name",
			"PaneViews",
			"-module-cache-path",
			join(root, "modules"),
			"-o",
			program,
			`${fixtures}/main.swift`,
			`${fixtures}/Stubs.swift`,
			borderTypes(),
			`${overlay}/Features/Splits/TerminalSplitTreeView.swift`,
			`${overlay}/Features/Splits/PaneActivity.swift`,
			`${overlay}/Features/Splits/SplitPaneLabelState.swift`,
			`${overlay}/Features/Terminal/WindowBorderOverlay.swift`,
			`${overlay}/Features/Terminal/WindowBorderEffectsView.swift`,
			`${overlay}/Features/Terminal/WindowBorderRenderingPolicy.swift`,
			`${overlay}/Helpers/InlineRenameField.swift`,
			`${overlay}/Helpers/NSResponder+FieldEditor.swift`,
			`${overlay}/Helpers/String+Trimmed.swift`,
			`${overlay}/Helpers/YENBrandColor.swift`,
			`${overlay}/Helpers/YENDesignTokens.swift`,
			`${inherited}/Features/Splits/SplitTree.swift`,
			`${inherited}/Features/Splits/SplitView.swift`,
			`${inherited}/Features/Splits/SplitView.Divider.swift`,
			`${inherited}/Helpers/Extensions/Array+Extension.swift`,
			`${inherited}/Helpers/Extensions/OSColor+Extension.swift`,
			`${inherited}/Helpers/Weak.swift`,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
	const ran = spawnSync(program, [], { encoding: "utf8" });
	expect(ran.status, ran.stderr).toBe(0);
	expect(ran.stdout.trim().split("\n")).toEqual([
		"mouse: same current pane=0 header=0",
		"grid: same current pane=0 header=0",
		"bell: changed current",
		"bell end: changed current",
		"title: changed current",
		"folder: changed current",
		"theme: changed current",
		"color: changed current",
		"color end: changed current",
		"focus: changed current",
		"theme of the other pane: changed current",
		"program: changed current",
		"exit: changed current",
		"compact: changed current",
		"comfortable: changed current",
		"swap: changed current",
		"title after the swap: changed current",
		'lit: spark=["right"] moving=true laps=[1] aura=1 pulsing=true',
		'lit after 50 mouse moves and 3 changes: spark=["right"] moving=true laps=[1] aura=1 pulsing=true',
		'lit after a focus change: spark=["left"] moving=true laps=[1] aura=1 pulsing=true',
	]);
}, 300_000);
