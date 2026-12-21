import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// "Pane" names the thing and "Split" stays only as the verb of making one, in
// the inherited host files as in YEN's own (`tests/431`). Nothing here
// compiles, so the contract reads the label positions of the Swift sources.

const inherited = join(process.cwd(), "yen-app/inherited/macos/Sources");
const read = (path: string) => readFileSync(join(inherited, path), "utf8");
const files = [...new Glob("**/*.swift").scanSync(inherited)].sort();

const literal = String.raw`"((?:[^"\\]|\\.)*)"`;
const labelPatterns = [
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
];

function labels(text: string): string[] {
	return labelPatterns.flatMap((pattern) =>
		Array.from(text.matchAll(pattern), (match) =>
			// The words of the label, without its interpolated expressions.
			(match[1] ?? "").replace(/\\\(.*\)/g, ""),
		),
	);
}

/** The strings a VoiceOver label property of `path` returns. */
function returned(path: string, property: string): string[] {
	const text = read(path);
	const start = text.indexOf(`private var ${property}: String {`);
	expect(start, `${path} ${property}`).toBeGreaterThanOrEqual(0);
	const indent = text.slice(text.lastIndexOf("\n", start) + 1, start);
	const end = text.indexOf(`\n${indent}}\n`, start);
	return Array.from(
		text
			.slice(start, end < 0 ? undefined : end)
			.matchAll(new RegExp(String.raw`\breturn ${literal}`, "g")),
		(match) => match[1] ?? "",
	);
}

const splitVerbs = /^Split (?:Right|Left|Down|Up)$/;
const surfaceView = read("YEN/Surface View/SurfaceView_AppKit.swift");
const base = read("Features/Terminal/BaseTerminalController.swift");
const terminalWindow = read(
	"Features/Terminal/Window Styles/TerminalWindow.swift",
);

describe("the inherited host files name a pane", () => {
	test("the scan finds the labels of the inherited files", () => {
		expect(files.length).toBeGreaterThan(50);
		expect(files.flatMap((path) => labels(read(path))).length).toBeGreaterThan(
			40,
		);
	});

	test("no label uses Split as a noun", () => {
		const nouns = files.flatMap((path) =>
			labels(read(path))
				.filter(
					(label) => /\bsplits?\b/i.test(label) && !splitVerbs.test(label),
				)
				.map((label) => `${path}: ${label}`),
		);
		expect(nouns).toEqual([]);
	});

	test("no label ends in 3 periods", () => {
		const dotted = files.flatMap((path) =>
			labels(read(path))
				.filter((label) => label.endsWith("..."))
				.map((label) => `${path}: ${label}`),
		);
		expect(dotted).toEqual([]);
	});

	test("the terminal context menu uses the main menu's titles", () => {
		const titles = labels(surfaceView);
		for (const title of [
			"Split Right",
			"Close Pane",
			"Rename Tab…",
			"Change Terminal Title…",
		]) {
			expect(titles, title).toContain(title);
		}
		expect(titles).not.toContain("Change Tab Title…");
	});

	test("the tab title sheet and the titlebar tab menu say Rename Tab", () => {
		expect(labels(base)).toContain("Rename Tab");
		expect(labels(base)).not.toContain("Change Tab Title");
		expect(labels(terminalWindow)).toContain("Rename Tab…");
		expect(labels(terminalWindow)).toContain("Reset Pane Zoom");
	});

	test("Edit > Undo names panes", () => {
		const undo = labels(base).filter((label) => /^(?:New|Move) /.test(label));
		expect(undo.sort()).toEqual([
			"Move Pane",
			"Move Pane",
			"Move Pane",
			"New Pane",
		]);
	});

	test("VoiceOver names the pane container and its divider", () => {
		expect(
			returned("Features/Splits/SplitView.swift", "splitViewLabel"),
		).toEqual(["Horizontal panes", "Vertical panes"]);
		expect(
			returned("Features/Splits/SplitView.Divider.swift", "axLabel"),
		).toEqual(["Horizontal pane divider", "Vertical pane divider"]);
	});
});
