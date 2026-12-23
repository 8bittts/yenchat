import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// One word for one thing in every label YEN shows. "Pane" names the thing and
// "Split" stays only as the verb of making one. Each rename action has one
// title everywhere: "Rename Tab…" for the tab title, "Rename Pane…" for the pane
// label the split header shows, and Ghostty's own "Change Terminal Title…" for
// the engine's per-terminal title. A title that opens something ends in the
// ellipsis character. The compiler cannot see a wrong word, so these gates read
// the label positions of the main menu, YEN's own sources and the inherited host.

const root = process.cwd();
const sources = join(root, "yen-terminal/overlays/macos/Sources");
const inherited = join(root, "yen-app/inherited/macos/Sources");
const read = (path: string) => readFileSync(join(sources, path), "utf8");
const readInherited = (path: string) =>
	readFileSync(join(inherited, path), "utf8");
const swiftFiles = (dir: string) =>
	[...new Glob("**/*.swift").scanSync(dir)].sort();
const overlayFiles = swiftFiles(sources);
const inheritedFiles = swiftFiles(inherited);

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

// The inherited files also hold AppKit alerts and undo names, and a VoiceOver
// label there is the value a property returns.
const inheritedLabelPatterns = [
	new RegExp(String.raw`\bwithTitle: ${literal}`, "g"),
	new RegExp(String.raw`\bNSMenuItem\(\s*title: ${literal}`, "g"),
	new RegExp(String.raw`\b(?:messageText|informativeText) = ${literal}`, "g"),
	new RegExp(String.raw`\bundoAction: ${literal}`, "g"),
	new RegExp(String.raw`\bsetActionName\(${literal}`, "g"),
	new RegExp(
		String.raw`\.(?:help|accessibilityLabel|accessibilityHint|accessibilityValue)\(${literal}`,
		"g",
	),
	new RegExp(String.raw`\b(?:Button|Text|Label|Menu|Toggle)\(${literal}`, "g"),
	new RegExp(String.raw`\breturn ${literal}`, "g"),
];

function inheritedLabels(path: string): string[] {
	const text = readInherited(path);
	return inheritedLabelPatterns.flatMap((pattern) =>
		Array.from(text.matchAll(pattern), (match) =>
			// The words of the label, without its interpolated expressions.
			(match[1] ?? "").replace(/\\\(.*\)/g, ""),
		),
	);
}

describe("Pane names the thing in every label", () => {
	test("the scan finds labels in each source", () => {
		expect(xibTitles.length).toBeGreaterThan(50);
		for (const path of swiftLabelFiles) {
			expect(swiftLabels(path).length, path).toBeGreaterThan(0);
		}
		expect(inheritedFiles.length).toBeGreaterThan(50);
		expect(inheritedFiles.flatMap(inheritedLabels).length).toBeGreaterThan(40);
	});

	test("the main menu uses Split only as a verb", () => {
		expect(nounSplitLabels(xibTitles)).toEqual([]);
	});

	test("YEN's own and the inherited Swift labels use Split only as a verb", () => {
		const nouns = [
			...swiftLabelFiles.flatMap((path) =>
				nounSplitLabels(swiftLabels(path)).map((label) => `${path}: ${label}`),
			),
			...inheritedFiles.flatMap((path) =>
				nounSplitLabels(inheritedLabels(path)).map(
					(label) => `${path}: ${label}`,
				),
			),
		];
		expect(nouns).toEqual([]);
	});

	test("each Shortcuts row with a menu item uses that item's title", () => {
		const outlets = new Map(
			Array.from(
				read("App/AppDelegate.swift").matchAll(/^\s*"([^"]+)": (menu\w+),$/gm),
				(m) => [m[1] ?? "", m[2] ?? ""] as const,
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
			toggle_fullscreen: [
				"Toggle Full Screen",
				"Toggle Full Screen (Alternate)",
			],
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

	test("the name of a shortcut that can be recorded names no key", () => {
		const rows = Array.from(
			read("Features/Settings/KeybindRegistry.swift").matchAll(
				/\bkeybind\(\s*"[^"]+",\s*"([^"]+)"([^)]*)\)/g,
			),
			(m) => ({ name: m[1] ?? "", fixed: /editable: false/.test(m[2] ?? "") }),
		);
		expect(rows.length).toBeGreaterThan(60);
		const names = (fixed: boolean) =>
			rows
				.filter((row) => row.fixed === fixed)
				.map((row) => row.name)
				.filter((name) => /\b(Cmd|Ctrl|Alt|Option|Shift)\b/.test(name));
		expect(names(false)).toEqual([]);
		expect(names(true)).toEqual([
			"Previous Prompt (Cmd + Up)",
			"Next Prompt (Cmd + Down)",
		]);
	});

	test("Settings keeps each command that acts on a pane in the group Panes", () => {
		const groups = Array.from(
			read("Features/Settings/KeybindRegistry.swift").matchAll(
				/\bkeybind\(\s*"(\w*split\w*)[^"]*",\s*"[^"]+",\s*\.(\w+)/g,
			),
			(m) => [m[1], m[2]],
		);
		expect(groups.length).toBeGreaterThan(12);
		expect(groups.filter(([, group]) => group !== "splits")).toEqual([]);
	});
});

describe("each rename action has one title", () => {
	const allLabels = [
		...xibTitles,
		...swiftLabelFiles.flatMap(swiftLabels),
		...inheritedFiles.flatMap(inheritedLabels),
	];

	test("every rename label is one of the 3 titles", () => {
		const renames = allLabels.filter((label) =>
			/\brename\b|\bChange (?:\w+ )?(?:Title|Label)\b/i.test(label),
		);
		expect(renames.length).toBeGreaterThan(5);
		for (const label of renames) {
			expect(label).toMatch(
				/^(Rename Tab…|Rename Pane…|Change Terminal Title…?|Rename Tab|Rename Pane|Rename Pane: \\\(title\)|Opens this tab\. Use the Rename Tab action or the context menu to rename it\.|Finish or cancel the rename to return to the tab list\.)$/,
			);
		}
	});

	test("the palette's pane rename starts an inline edit", () => {
		const palette = read(
			"Features/Command Palette/TerminalCommandPalette.swift",
		);
		const catalog = read(
			"Features/Command Palette/TerminalCommandPaletteCatalog.swift",
		);
		expect(palette + catalog).toMatch(
			/func beginPaneRename\(\) \{\s*restoreSurfaceFocusThen \{\s*surfaceView\.beginSplitPaneLabelEdit\(\)/,
		);
		expect(palette + catalog).toContain("beginPaneRename()\n");
	});
});

describe("the ellipsis character", () => {
	test("ends each title of the main menu that opens something", () => {
		expect(xibTitles.filter((title) => title.includes("..."))).toEqual([]);
	});

	test("ends each such string of YEN's own and the inherited sources", () => {
		expect(overlayFiles.length).toBeGreaterThan(100);
		const dotted = overlayFiles.flatMap((path) =>
			read(path)
				.split("\n")
				.filter(
					(line) =>
						!line.trim().startsWith("//") &&
						/"[A-Z][^"\\]*[A-Za-z]\.\.\."/.test(line) &&
						!/logger|log\(/i.test(line),
				)
				.map((line) => `${path}: ${line.trim()}`),
		);
		const inheritedDotted = inheritedFiles.flatMap((path) =>
			inheritedLabels(path)
				.filter((label) => label.endsWith("..."))
				.map((label) => `${path}: ${label}`),
		);
		expect([...dotted, ...inheritedDotted]).toEqual([]);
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

describe("menu groups", () => {
	test("the palette writes the keys of a shortcut in the menu's order", () => {
		const menuOrder = ["⌃", "⌥", "⇧", "⌘"];
		const written = [
			...read(
				"Features/Command Palette/TerminalCommandPaletteCatalog.swift",
			).matchAll(/symbols: \[([^\]]+)\]/g),
		].map((match) => match[1]?.match(/(?<=")[^",](?=")/gu) ?? []);
		expect(written.length).toBeGreaterThan(4);
		for (const keys of written) {
			const modifiers = keys.filter((key) => menuOrder.includes(key));
			expect(modifiers, keys.join(" ")).toEqual(
				menuOrder.filter((key) => modifiers.includes(key)),
			);
		}
	});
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
});

describe("copy names what the app has", () => {
	test("the theme preview shows a yen command that exists", () => {
		const command = read("Features/Settings/SettingsStudioPreview.swift").match(
			/\("yen", [^)]*\), \(" ([a-z-]+)"/,
		)?.[1];
		expect(command, "the preview shows a yen command").toBeTruthy();
		expect(
			existsSync(join(root, "yen-cli/commands/core", command ?? "")),
			`yen ${command}`,
		).toBe(true);
	});
});
