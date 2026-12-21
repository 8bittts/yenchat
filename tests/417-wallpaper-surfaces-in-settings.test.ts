import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Moving Wallpaper is a Settings row. Its errors, its loading state and its
// file chooser stay with that row: no app-modal alert, no app-modal panel and
// no panel in the middle of the screen. An error that happens while Settings
// is closed is kept as state, and the row shows it when Settings opens. The
// button grid has no row with a single button. These contracts read the
// sources; WallpaperControlsTests proves the state-to-row mapping natively.

const repoRoot = process.cwd();
const macos = "yen-terminal/overlays/macos";
const wallpaper = `${macos}/Sources/Features/MovingWallpaper`;
const extrasPath = `${macos}/Sources/Features/Settings/DesktopExtras.swift`;

function read(rel: string): string {
	return readFileSync(join(repoRoot, rel), "utf8");
}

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

function wallpaperSources(): Record<string, string> {
	const out: Record<string, string> = {};
	for (const name of readdirSync(join(repoRoot, wallpaper))) {
		if (name.endsWith(".swift")) out[name] = read(`${wallpaper}/${name}`);
	}
	out["DesktopExtras.swift"] = read(extrasPath);
	return out;
}

describe("Moving Wallpaper surfaces live in its Settings row", () => {
	const sources = wallpaperSources();

	test("the scan has the feature's files", () => {
		expect(Object.keys(sources).length).toBeGreaterThan(15);
		expect(sources["WallpaperManager.swift"]).toBeDefined();
	});

	test("no source raises an alert, an app-modal panel or a loading panel", () => {
		const hits: string[] = [];
		for (const [name, text] of Object.entries(sources)) {
			text.split("\n").forEach((line, index) => {
				if (/\bNSAlert\b|\brunModal\b|LoadingOverlay|showAlert\(/.test(line))
					hits.push(`${name}:${index + 1}`);
			});
		}
		expect(hits).toEqual([]);
		expect(
			existsSync(join(repoRoot, wallpaper, "LoadingOverlayView.swift")),
		).toBe(false);
	});

	test("the pipeline deletes the stale loading panel from the mirror", () => {
		const retired = read("scripts/lib/overlay-data/retired-paths.tsv")
			.trim()
			.split("\n")
			.map((row) => row.split("\t"))
			.filter(([group]) => group === "wallpaper-surfaces")
			.map(([, path]) => path);
		expect(retired).toEqual([
			"ghostty/macos/Sources/Features/MovingWallpaper/LoadingOverlayView.swift",
		]);
		expect(read("scripts/lib/overlay-phases/06-copy.sh")).toMatch(
			/^remove_overlay_retired_files wallpaper-surfaces$/m,
		);
	});

	test("the file chooser is a sheet on the Settings window", () => {
		const manager = sources["WallpaperManager.swift"] ?? "";
		const chooser = block(manager, "func selectFile(");
		expect(chooser).toContain("beginSheetModal(for: window)");
		expect(sources["DesktopExtras.swift"]).toContain(
			"SettingsController.shared.window",
		);
	});

	test("an error is the row's caution, with the action that fixes it", () => {
		const extras = sources["DesktopExtras.swift"] ?? "";
		const preference = block(extras, "struct MovingWallpaperPreference: View");
		expect(preference).toContain("SettingsStudioCaution(text: issue.text)");
		expect(preference).toContain("if let action = issue.action");
		const panes = read(
			`${macos}/Sources/Features/Settings/SettingsStudioPanes.swift`,
		);
		expect(panes).not.toMatch(/private struct SettingsStudioCaution\b/);
	});

	test("the loading state is the row's own secondary text", () => {
		const extras = sources["DesktopExtras.swift"] ?? "";
		const preference = block(extras, "struct MovingWallpaperPreference: View");
		expect(preference).toContain("WallpaperRowStatus.hint(");
		const status = sources["WallpaperControlsInput.swift"] ?? "";
		expect(status).toContain("var activity: WallpaperActivity?");
		expect(status).toContain("var issue: WallpaperIssue?");
	});

	test("nothing the engine restores at launch reaches the network", () => {
		const manager = sources["WallpaperManager.swift"] ?? "";
		for (const marker of [
			"private func restoreState()",
			"private func rebuildAllWindows()",
			"private func handleScreenChange()",
			"private func handleSpaceChange()",
			"private func handlePlaybackFailure(",
		]) {
			const body = block(manager, marker);
			expect(body, marker).not.toMatch(
				/playDemo|DemoWallpapers\.download|URLSession/,
			);
		}
		const store = sources["WallpaperPersistenceStore.swift"] ?? "";
		expect(store).not.toMatch(/URLSession|DemoWallpapers/);
	});

	test("the button grid has no row with a single button", () => {
		const extras = sources["DesktopExtras.swift"] ?? "";
		const rows = block(extras, "private struct WallpaperControlRows: View");
		const columns =
			block(rows, "private let columns").match(/GridItem\(/g)?.length ?? 0;
		const grid = block(rows, "LazyVGrid(");
		const buttons = grid.match(/\bcommand\(/g)?.length ?? 0;
		expect(columns).toBe(2);
		expect(buttons).toBeGreaterThan(columns);
		expect(
			buttons % columns === 1,
			`${buttons} buttons in ${columns} columns`,
		).toBe(false);
		const showing = block(rows, 'LabeledContent("Showing")');
		expect(showing).toContain('Button("Remove")');
	});

	test("the native suites that prove the row stay in the smoke lane", () => {
		const smoke = read("scripts/native/01-macos-smoke.sh");
		expect(smoke).toContain("-only-testing:YENTests/WallpaperControlsTests");
		const tests = read(
			`${macos}/Tests/MovingWallpaper/WallpaperControlsTests.swift`,
		);
		for (const name of [
			"anUnsupportedFileIsTheRowsCautionAndNoAlert",
			"eachIssueMapsToItsCautionAndAction",
			"theHintShowsTheLoadingStateWhileARequestRuns",
		])
			expect(tests, name).toContain(`func ${name}(`);
	});
});
