import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// YEN 2.000 requires macOS 27 and builds only with a macOS 27 SDK, so the
// tracked host holds no window, helper or branch that only an earlier system
// could run. tests/420 holds the same contract for the overlays.

const repoRoot = process.cwd();
const read = (rel: string) => readFileSync(join(repoRoot, rel), "utf8");
const HOST = "yen-app/inherited/macos";
const OVERLAYS = "yen-terminal/overlays/macos";
const PBXPROJ = "yen-app/YEN.xcodeproj/project.pbxproj";

function filesUnder(rel: string, suffix: RegExp): string[] {
	return readdirSync(join(repoRoot, rel), {
		recursive: true,
		withFileTypes: true,
	})
		.filter((entry) => entry.isFile() && suffix.test(entry.name))
		.map((entry) =>
			join(entry.parentPath, entry.name).slice(repoRoot.length + 1),
		)
		.sort();
}

const hostSwift = filesUnder(HOST, /\.swift$/);
const compiled = [HOST, OVERLAYS].flatMap((dir) =>
	filesUnder(dir, /\.(swift|m|h|xib)$/),
);

/** Compiled files that name `symbol` as a whole word. */
function users(symbol: string): string[] {
	const word = new RegExp(`(^|[^A-Za-z0-9_])${symbol}([^A-Za-z0-9_]|$)`, "m");
	return compiled.filter((rel) => word.test(read(rel)));
}

describe("the tracked host holds no code for a macOS below 27", () => {
	test("the scan sees the inherited sources and every build targets macOS 27", () => {
		expect(hostSwift.length).toBeGreaterThan(100);
		const targets = [
			...read(PBXPROJ).matchAll(/MACOSX_DEPLOYMENT_TARGET = ([0-9.]+);/g),
		].map((match) => match[1]);
		expect(targets.length).toBeGreaterThan(0);
		expect([...new Set(targets)]).toEqual(["27.0"]);
	});

	test("no availability check and no compiler gate", () => {
		const gate =
			/#available\(|#unavailable\(|@available\(macOS|^\s*#(if|elseif) (compiler|swift)\(/;
		const hits = hostSwift.flatMap((rel) =>
			read(rel)
				.split("\n")
				.flatMap((line, index) =>
					gate.test(line) ? [`${rel}:${index + 1}: ${line.trim()}`] : [],
				),
		);
		expect(hits).toEqual([]);
	});

	test("titlebar tabs have one window class and one nib", () => {
		for (const symbol of [
			"TitlebarTabsVenturaTerminalWindow",
			"TerminalTabsTitlebarVentura",
		])
			expect(users(symbol)).toEqual([]);
		expect(
			filesUnder(HOST, /\.xib$/).filter((rel) => rel.includes("TabsTitlebar")),
		).toEqual([
			`${HOST}/Sources/Features/Terminal/Window Styles/TerminalTabsTitlebarTahoe.xib`,
		]);
		expect(
			read(`${HOST}/Sources/Features/Terminal/TerminalController.swift`),
		).toContain('case .tabs: "TerminalTabsTitlebarTahoe"');
		expect(read("scripts/lib/bundle-required-resources.txt")).not.toContain(
			"TerminalTabsTitlebarVentura",
		);
	});

	test("views call SwiftUI directly, with no backport layer", () => {
		expect(
			existsSync(join(repoRoot, HOST, "Sources/Helpers/Backport.swift")),
		).toBe(false);
		for (const symbol of [
			"backport",
			"Backport",
			"BackportGlass",
			"BackportKeyPressResult",
			"BackportPointerStyle",
			"BackportSelectionTextField",
			"BackportVisibility",
		])
			expect(users(symbol)).toEqual([]);
	});

	test("the search field keeps Shift+Return for the previous match and its text selection", () => {
		const view = read(`${HOST}/Sources/YEN/Surface View/SurfaceView.swift`);
		expect(view).toContain(".onKeyPress(.return, phases: .down)");
		expect(view).toContain("selection: $searchState.needle.selection");
		expect(view).toContain("TextSelection(range: textSelection)");
	});
});
