import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Version 2.000 ships without the window screenshot (the 2.000 trim list).
// These contracts read the overlay sources and the scripts: the capture code,
// its menu item, its fixed Command-Shift-S shortcut, its palette action and its
// toast are gone, the shared toast routing keeps its own test, and the reference
// pipeline deletes the stale copy of every removed overlay file.

const repoRoot = process.cwd();
const macos = join(repoRoot, "yen-terminal/overlays/macos");

/** Every overlay file the removal deletes, as a path under `yen-terminal/overlays/`. */
const REMOVED_FILES = [
	"macos/Sources/App/AppDelegate+Screenshot.swift",
	"macos/Sources/Features/Terminal/ScreenshotToast.swift",
	"macos/Tests/Terminal/ScreenshotNotificationStatusTests.swift",
];

/** Text no overlay source or menu may hold once the screenshot is gone. */
const FORBIDDEN_TEXT: [RegExp, string][] = [
	[/\btakeScreenshot\b/, "the screenshot action"],
	[/\bmenuScreenshot\b/, "the screenshot menu outlet"],
	[/YEN-Screenshot-/, "a screenshot menu element id"],
	[/\byen_take_screenshot\b/, "the fixed screenshot shortcut"],
	[/"terminal:screenshot"/, "the screenshot palette action"],
	[/\byenScreenshot[A-Za-z]*/, "a screenshot notification or key"],
	[
		/\bScreenshot(?:Toast|Capture|Pixel|Clipboard|Output|Pasteboard)[A-Za-z]*/,
		"a screenshot type",
	],
	[/^import ScreenCaptureKit$/, "a ScreenCaptureKit import"],
	[/\bSC(?:ScreenshotManager|ShareableContent)\b/, "a ScreenCaptureKit call"],
];

function overlaySources(dir: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) Object.assign(out, overlaySources(full));
		else if (/\.(?:swift|xib)$/.test(entry.name))
			out[full.slice(macos.length + 1)] = readFileSync(full, "utf8");
	}
	return out;
}

function read(rel: string): string {
	return readFileSync(join(repoRoot, rel), "utf8");
}

function retiredPaths(group: string): string[] {
	return read("scripts/lib/overlay-data/retired-paths.tsv")
		.trim()
		.split("\n")
		.map((row) => row.split("\t"))
		.filter(([g]) => g === group)
		.map(([, path]) => path ?? "");
}

describe("Screenshot removal", () => {
	const sources = overlaySources(macos);

	test("the scan has a file set", () => {
		expect(Object.keys(sources).length).toBeGreaterThan(300);
		expect(Object.keys(sources)).toContain("Sources/App/MainMenu.xib");
	});

	test("no overlay source or menu holds the screenshot action, shortcut, toast or capture", () => {
		const hits: string[] = [];
		for (const [path, text] of Object.entries(sources)) {
			text.split("\n").forEach((line, index) => {
				for (const [pattern, label] of FORBIDDEN_TEXT) {
					if (pattern.test(line)) hits.push(`${path}:${index + 1} ${label}`);
				}
			});
		}
		expect(hits).toEqual([]);
	});

	test("every removed overlay file is gone", () => {
		expect(
			REMOVED_FILES.filter((rel) =>
				existsSync(join(repoRoot, "yen-terminal/overlays", rel)),
			),
		).toEqual([]);
	});

	test("the shared toast routing keeps its test for the hotkey and layout toasts", () => {
		const rel = "Tests/Terminal/TerminalToastPayloadTests.swift";
		expect(existsSync(join(macos, rel))).toBe(true);
		const text = readFileSync(join(macos, rel), "utf8");
		expect(text).toContain("struct TerminalToastPayloadTests {");
		expect(text).toContain("yenHotkeyDisabledWindowNumberKey");
		expect(text).toContain("yenLayoutStatusWindowNumberKey");
		const smoke = read("scripts/native/01-macos-smoke.sh");
		expect(smoke).toContain("-only-testing:YENTests/TerminalToastPayloadTests");
		expect(smoke).not.toContain("ScreenshotNotificationStatusTests");
	});

	test("the branding gate asserts the screenshot stays absent instead of requiring it", () => {
		const branding = read("scripts/04-verify-branding.sh");
		expect(branding).not.toContain("takeScreenshot action not in");
		expect(branding).not.toContain("MainMenu.xib missing takeScreenshot");
		expect(branding).toContain(
			'[ -f "ghostty/macos/Sources/App/AppDelegate+Screenshot.swift" ] && add_issue',
		);
		expect(branding).toMatch(
			/grep -q 'takeScreenshot' ghostty\/macos\/Sources\/App\/MainMenu\.xib && add_issue/,
		);
		expect(read("scripts/lib/ghostty-paths.sh")).not.toContain(
			"AppDelegate+Screenshot.swift",
		);
	});

	test("the reference pipeline deletes the stale copy of every removed overlay file", () => {
		expect(retiredPaths("screenshot").sort()).toEqual(
			REMOVED_FILES.map((rel) => `ghostty/${rel}`).sort(),
		);
		expect(read("scripts/lib/overlay-phases/06-copy.sh")).toMatch(
			/^remove_overlay_retired_files screenshot$/m,
		);
	});
});
