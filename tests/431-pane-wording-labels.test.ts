import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The operator's wording decisions for 2.000: "Pane" names the thing in every
// label YEN owns, and "Split" stays only as the verb of making one. Each rename
// action has one title everywhere: "Rename Tab…" for the tab title, "Rename
// Pane…" for the pane label the split header shows, and Ghostty's own "Change
// Terminal Title…" for the engine's per-terminal title. Nothing here compiles,
// so the contract reads the label positions of the YEN-owned sources.

const sources = join(process.cwd(), "yen-terminal/overlays/macos/Sources");
const read = (path: string) => readFileSync(join(sources, path), "utf8");

const swiftLabelFiles = [
	"Features/Command Palette/TerminalCommandPaletteCatalog.swift",
	"Features/Command Palette/TerminalCommandPaletteTypes.swift",
	"Features/Command Palette/TerminalCommandPalette.swift",
	"Features/Settings/KeybindRegistry.swift",
	"Features/Settings/SettingsShortcutsPane.swift",
	"Features/Settings/SettingsStudioPanes.swift",
	"Features/Settings/SettingsPreferenceTypes.swift",
	"Features/Splits/TerminalSplitTreeView.swift",
	"Features/TabSidebar/TabSidebarView.swift",
	"Features/TabSidebar/TabSidebarController.swift",
	"Features/Scratchpad/ScratchpadMenuWiring.swift",
	"Features/About/AboutView.swift",
	"Features/About/AboutController.swift",
];

const literal = String.raw`"((?:[^"\\]|\\.)*)"`;
const swiftLabelPatterns = [
	new RegExp(
		String.raw`\b(?:title|description|subtitle|prompt):\s*${literal}`,
		"g",
	),
	new RegExp(
		String.raw`\b(?:Button|Text|Menu|Toggle|Section)\(${literal}`,
		"g",
	),
	new RegExp(
		String.raw`\.(?:help|accessibilityLabel|accessibilityHint|accessibilityValue)\(${literal}`,
		"g",
	),
	new RegExp(String.raw`\bkeybind\("[^"]*",\s*${literal}`, "g"),
	new RegExp(String.raw`\breturn ${literal}`, "g"),
	new RegExp(String.raw`\bcase \w+ = ${literal}`, "g"),
	new RegExp(String.raw`\brenameActionName = ${literal}`, "g"),
	new RegExp(String.raw`\bwindow\.title = ${literal}`, "g"),
	new RegExp(String.raw`\?\s*${literal}\s*:\s*${literal}`, "g"),
	new RegExp(String.raw`NSMenuItem\(\s*title: ${literal}`, "g"),
];

function swiftLabels(path: string): string[] {
	const text = read(path);
	return swiftLabelPatterns.flatMap((pattern) =>
		Array.from(text.matchAll(pattern), (match) =>
			match.slice(1).filter((group) => group !== undefined),
		).flat(),
	);
}

const xib = read("App/MainMenu.xib");
const xibTitles = Array.from(
	xib.matchAll(/\btitle="([^"]*)"/g),
	(match) => match[1] ?? "",
);

// Stored values and identifiers that only look like labels in the scan.
const notLabels = new Set([
	"focused-split", // WindowBorderScope raw value, a stored preference
	"each-split", // BackgroundImageScope raw value, a stored preference
]);
const sfSymbolName = /^[a-z0-9]+(?:\.[a-z0-9]+)+$/;
const splitVerbs = new Set([
	"Split Right",
	"Split Left",
	"Split Down",
	"Split Up",
]);

function nounSplitLabels(labels: string[]): string[] {
	return labels.filter(
		(label) =>
			/\bsplits?\b/i.test(label) &&
			!splitVerbs.has(label) &&
			!notLabels.has(label) &&
			!sfSymbolName.test(label),
	);
}

describe("Pane names the thing in every YEN-owned label", () => {
	test("the scan finds labels in each file", () => {
		expect(xibTitles.length).toBeGreaterThan(50);
		for (const path of swiftLabelFiles) {
			expect(swiftLabels(path).length, path).toBeGreaterThan(0);
		}
	});

	test("the main menu uses Split only as a verb", () => {
		expect(nounSplitLabels(xibTitles)).toEqual([]);
		for (const verb of [
			"Split Right",
			"Split Left",
			"Split Down",
			"Split Up",
		]) {
			expect(xibTitles).toContain(verb);
		}
		for (const title of [
			"Zoom Pane",
			"Select Previous Pane",
			"Select Next Pane",
			"Select Pane",
			"Select Pane Above",
			"Select Pane Below",
			"Select Pane Left",
			"Select Pane Right",
			"Resize Pane",
			"Equalize Panes",
		]) {
			expect(xibTitles, title).toContain(title);
		}
	});

	test("Swift labels use Split only as a verb", () => {
		for (const path of swiftLabelFiles) {
			expect(nounSplitLabels(swiftLabels(path)), path).toEqual([]);
		}
	});

	test("the Shortcuts list names the pane group and its entries", () => {
		const registry = read("Features/Settings/KeybindRegistry.swift");
		const pane = read("Features/Settings/SettingsShortcutsPane.swift");
		expect(pane).toContain('case splits = "Panes"');
		expect(registry).toContain('keybind("close_surface", "Close Pane"');
		expect(registry).toContain('keybind("new_split:right", "Split Right"');
		expect(registry).toContain('keybind("new_split:down", "Split Down"');
		expect(registry).toContain('keybind("goto_split:up", "Select Pane Above"');
		expect(registry).toContain(
			'keybind("goto_split:right", "Select Pane Right"',
		);
		expect(registry).not.toContain("(Navigate)");
	});

	test("each Shortcuts row with a menu item uses that item's title", () => {
		const outletOf = new Map(
			Array.from(
				read("App/AppDelegate.swift").matchAll(/^\s*(\w+): (menu\w+),?$/gm),
				(m) => [m[1] ?? "", m[2] ?? ""] as const,
			),
		);
		const outlets = new Map(
			Array.from(
				read("App/AppMenuShortcutController.swift").matchAll(
					/syncMenuShortcut\(config, action: "([^"]+)", menuItem: menuItems\.(\w+)\)/g,
				),
				(m) => [m[1] ?? "", outletOf.get(m[2] ?? "") ?? ""] as const,
			),
		);
		// Menu items whose shortcut the menu file or macOS holds.
		outlets.set("toggle_fullscreen", "menuToggleFullScreen");
		outlets.set("end_search", "menuHideFindBar");
		outlets.set("yen_show_settings", "menuSettings");
		outlets.set("yen_open_file_browser", "menuOpenFileBrowser");
		const menuTitle = (action: string) => {
			const id = xib.match(
				new RegExp(
					`<outlet property="${outlets.get(action)}" destination="([^"]+)"`,
				),
			)?.[1];
			return xib.match(
				new RegExp(`<menuItem title="([^"]*)"[^>]*\\bid="${id}"`),
			)?.[1];
		};
		const own: Record<string, string[]> = {
			// The menu's "Close" needs its noun in a flat list.
			close_surface: ["Close Pane"],
			// The menu title also spells out the shortcut.
			toggle_quick_terminal: ["Quick Terminal"],
			undo: ["Undo", "Reopen Closed Tab"],
			toggle_fullscreen: ["Toggle Full Screen", "Toggle Full Screen (Alt)"],
		};
		const rows = Array.from(
			read("Features/Settings/KeybindRegistry.swift").matchAll(
				/\bkeybind\(\s*"([^"]+)",\s*"([^"]+)"/g,
			),
			(m) => ({ action: m[1] ?? "", name: m[2] ?? "" }),
		).filter((row) => outlets.has(row.action));
		expect(rows.length).toBeGreaterThan(35);
		for (const { action, name } of rows) {
			const title = menuTitle(action);
			expect(title, action).toBeTruthy();
			expect(own[action] ?? [title], action).toContain(name);
		}
	});

	test("the sidebar's pin button uses the Settings words", () => {
		expect(read("Features/Settings/SettingsStudioPanes.swift")).toMatch(
			/case floating = "Floating"\s*case docked = "Docked"/,
		);
		const sidebar = read("Features/TabSidebar/TabSidebarView.swift");
		expect(sidebar).toContain(
			'? "Switch the tab sidebar to Floating" : "Switch the tab sidebar to Docked"',
		);
		expect(sidebar).toContain('? "Switch to Floating" : "Switch to Docked"');
		expect(
			swiftLabels("Features/TabSidebar/TabSidebarView.swift").filter((label) =>
				/transient|persistent|\bpin\b/i.test(label),
			),
		).toEqual([]);
	});

	test("the palette's border scope row names the pane", () => {
		const catalog = read(
			"Features/Command Palette/TerminalCommandPaletteCatalog.swift",
		);
		expect(catalog).toContain('title: "Window Border: Toggle Focused Pane"');
	});
});

describe("each rename action has one title", () => {
	const allLabels = [...xibTitles, ...swiftLabelFiles.flatMap(swiftLabels)];

	test("no retired rename title remains", () => {
		const retired = allLabels.filter((label) =>
			/Change Tab Title|Change Title|Rename Tab Title|Rename Terminal Title|Split Label|Rename split|Change Split/i.test(
				label,
			),
		);
		expect(retired).toEqual([]);
	});

	test("every rename label is one of the 3 titles", () => {
		const renames = allLabels.filter((label) =>
			/\brename\b|\bChange Terminal\b/i.test(label),
		);
		expect(renames.length).toBeGreaterThan(0);
		for (const label of renames) {
			expect(label).toMatch(
				/^(Rename Tab…|Rename Pane…|Change Terminal Title…|Rename Tab|Rename Pane|Rename Pane: \\\(title\)|Opens this tab\. Use the Rename Tab action or the context menu to rename it\.|Finish or cancel the rename to return to the tab list\.)$/,
			);
		}
	});

	test("the View menu names the tab and the terminal title", () => {
		const viewMenu =
			xib.match(/<menu key="submenu" title="View"[\s\S]*?<\/menu>/)?.[0] ?? "";
		expect(viewMenu).toMatch(
			/<menuItem title="Rename Tab…" id="iac-lh-Cl7">[\s\S]*?selector="changeTabTitle:"/,
		);
		expect(viewMenu).toMatch(
			/<menuItem title="Change Terminal Title…" id="24I-xg-qIq">[\s\S]*?selector="changeTitle:"/,
		);
	});

	test("the palette titles its 3 rename rows", () => {
		const catalog = read(
			"Features/Command Palette/TerminalCommandPaletteCatalog.swift",
		);
		const titleOf = (id: string) =>
			catalog.match(new RegExp(`id: "${id}",\\s*title: "([^"]*)"`))?.[1];
		expect(titleOf("terminal:rename-tab-title")).toBe("Rename Tab…");
		expect(titleOf("workspace:rename-split-label")).toBe("Rename Pane…");
		expect(titleOf("terminal:rename-terminal-title")).toBe(
			"Change Terminal Title…",
		);
	});

	test("the sidebar and the split header use the same words", () => {
		const sidebar = read("Features/TabSidebar/TabSidebarView.swift");
		expect(sidebar.match(/Button\("Rename Tab…"\)/g)?.length).toBe(2);
		expect(sidebar).toContain('renameActionName = "Rename Tab"');
		const header = read("Features/Splits/TerminalSplitTreeView.swift");
		expect(header).toContain('.help("Rename Pane…")');
		expect(header).toContain('.accessibilityLabel("Rename Pane: \\(title)")');
		expect(header).toContain('.accessibilityLabel("Rename Pane")');
	});

	test("the palette's pane rename starts an inline edit under a matching name", () => {
		const all = [
			read("Features/Command Palette/TerminalCommandPalette.swift"),
			read("Features/Command Palette/TerminalCommandPaletteCatalog.swift"),
		].join("\n");
		expect(all).not.toContain("presentSplitLabelRenamePrompt");
		expect(all).toMatch(
			/func beginPaneRename\(\) \{\s*restoreSurfaceFocusThen \{\s*surfaceView\.beginSplitPaneLabelEdit\(\)/,
		);
		expect(all).toContain("beginPaneRename()\n");
	});
});

function menuGroups(title: string): string[][] {
	const menu =
		xib.match(
			new RegExp(`<menu key="submenu" title="${title}"[\\s\\S]*?</menu>`),
		)?.[0] ?? "";
	const entries = Array.from(
		menu.matchAll(
			/<menuItem (isSeparatorItem="YES")?[^>]*?(?:title="([^"]*)")?[^>]*>/g,
		),
		(match) => (match[1] ? "|" : (match[2] ?? "")),
	);
	return entries
		.join("\n")
		.split("|")
		.map((group) => group.split("\n").filter(Boolean));
}

describe("menus and palette after the removals", () => {
	test("no View menu group holds 1 item", () => {
		const groups = menuGroups("View");
		// Toggle Tab Sidebar and Toggle Scratchpad are appended in code to the last group.
		const last = groups.at(-1) ?? [];
		last.push("Toggle Tab Sidebar", "Toggle Scratchpad");
		expect(groups.length).toBeGreaterThan(1);
		for (const group of groups) {
			expect(group.length, group.join(", ")).toBeGreaterThan(1);
		}
		for (const path of [
			"Features/TabSidebar/TabSidebarController.swift",
			"Features/Scratchpad/ScratchpadMenuWiring.swift",
		]) {
			expect(read(path), path).not.toContain(
				"viewMenu.addItem(NSMenuItem.separator())",
			);
		}
	});

	test("no File menu group in the xib holds 1 item", () => {
		// The layout items LayoutShortcutController inserts after Split Up form their own group of 10.
		const groups = menuGroups("File");
		expect(groups.flat()).toContain("Open File Browser");
		for (const group of groups) {
			expect(group.length, group.join(", ")).toBeGreaterThan(1);
		}
	});

	test("no menu item or palette row names a removed feature", () => {
		const removed =
			/Screenshot|btc\.email|Bitcoin|btop|fastfetch|lazygit|yengit|yen bios|yen web|Web Preview|Onboarding|Welcome to YEN|\bIDE\b|Pause Dictation/i;
		const labels = [
			...xibTitles,
			...swiftLabels(
				"Features/Command Palette/TerminalCommandPaletteCatalog.swift",
			),
			...swiftLabels(
				"Features/Command Palette/TerminalCommandPaletteTypes.swift",
			),
			...swiftLabels("Features/About/AboutView.swift"),
		];
		expect(labels.length).toBeGreaterThan(80);
		expect(labels.filter((label) => removed.test(label))).toEqual([]);
	});

	test("palette copy names only what the app has", () => {
		const catalog = read(
			"Features/Command Palette/TerminalCommandPaletteCatalog.swift",
		);
		const types = read(
			"Features/Command Palette/TerminalCommandPaletteTypes.swift",
		);
		expect(catalog).not.toContain("right-side");
		expect(types).not.toContain("and links");
		expect(types).not.toContain("settings:general:pane-labels");
		expect(types).toContain(
			'description: "Open Settings on the General pane, with the workspace and panes"',
		);
	});

	test("one palette row opens the Accessibility Display settings", () => {
		const catalog = read(
			"Features/Command Palette/TerminalCommandPaletteCatalog.swift",
		);
		expect(catalog).not.toContain('"window-border:reduce-motion"');
		expect(catalog).not.toContain(
			'"window-border:differentiate-without-color"',
		);
		expect(
			catalog.match(/id: "window-border:accessibility-display"/g)?.length,
		).toBe(1);
		expect(catalog).toContain(
			'title: "Window Border: Open Accessibility Display Settings"',
		);
	});
});

describe("About", () => {
	test("has a visible title, the 2.000 tagline and a brand-orange glow", () => {
		const controller = read("Features/About/AboutController.swift");
		const view = read("Features/About/AboutView.swift");
		expect(controller).toContain('window.title = "About YEN"');
		expect(controller).not.toContain('window.title = ""');
		expect(view).toContain('Text("Fast, native terminal.")');
		expect(view).not.toContain("feature-rich");
		expect(view).toContain(
			".shadow(color: Color.overlayAccent.opacity(0.16), radius: 5)",
		);
		expect(view).not.toMatch(/\.green\b/);
	});
});
