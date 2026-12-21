import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	bumpChanges,
	dispositionFindings,
	REMOVED_BLOB,
} from "../scripts/rebuild/lib/host-bump";
import {
	MANIFEST_TSV,
	parseManifestTsv,
} from "../scripts/rebuild/lib/host-inherited";

// scripts/rebuild/35-inherited-bump.ts watches the upstream files that YEN's
// macOS overlays replace. The pair manifest watched the same files a second
// time; it now holds only the engine files, which 35 does not watch.

const root = join(import.meta.dir, "..");
const text = (rel: string) => readFileSync(join(root, rel), "utf8");
const manifest = parseManifestTsv(text(MANIFEST_TSV));

/** The macOS paths the pair manifest held when it last watched the app. */
const FORMER_PAIRS = [
	"macos/Assets.xcassets/AccentColor.colorset/Contents.json",
	"macos/Sources/App/AppDelegate.swift",
	"macos/Sources/App/MainMenu.xib",
	"macos/Sources/Features/About/AboutController.swift",
	"macos/Sources/Features/About/AboutView.swift",
	"macos/Sources/Features/App Intents/CommandPaletteIntent.swift",
	"macos/Sources/Features/App Intents/Entities/CommandEntity.swift",
	"macos/Sources/Features/App Intents/GetTerminalDetailsIntent.swift",
	"macos/Sources/Features/App Intents/GhosttyIntentError.swift",
	"macos/Sources/Features/App Intents/IntentPermission.swift",
	"macos/Sources/Features/App Intents/KeybindIntent.swift",
	"macos/Sources/Features/Command Palette/CommandPalette.swift",
	"macos/Sources/Features/Command Palette/TerminalCommandPalette.swift",
	"macos/Sources/Features/QuickTerminal/QuickTerminalRestorableState.swift",
	"macos/Sources/Features/QuickTerminal/QuickTerminalWindow.swift",
	"macos/Sources/Features/Splits/TerminalSplitTreeView.swift",
	"macos/Sources/Features/Terminal/TerminalRestorable.swift",
	"macos/Sources/Features/Terminal/TerminalView.swift",
	"macos/Sources/Features/Terminal/TerminalViewContainer.swift",
	"macos/Sources/Features/Update/UpdateController.swift",
	"macos/Sources/Features/Update/UpdateDelegate.swift",
	"macos/Tests/BenchmarkTests.swift",
	"macos/Tests/Ghostty/ConfigTests.swift",
	"macos/Tests/Ghostty/MenuShortcutManagerTests.swift",
	"macos/Tests/Ghostty/NormalizedMenuShortcutKeyTests.swift",
	"macos/Tests/Ghostty/ShellTests.swift",
	"macos/Tests/Helpers/TemporaryConfig.swift",
	"macos/Tests/Helpers/TransferablePasteboardTests.swift",
	"macos/Tests/NSPasteboardTests.swift",
	"macos/Tests/NSScreenTests.swift",
	"macos/Tests/Splits/SplitTreeTests.swift",
	"macos/Tests/Splits/TerminalSplitDropZoneTests.swift",
	"macos/Tests/Terminal/TerminalViewContainerTests.swift",
	"macos/Tests/Update/ReleaseNotesTests.swift",
	"macos/Tests/Update/UpdateStateTests.swift",
	"macos/Tests/Update/UpdateViewModelTests.swift",
];

const tree = (blobOf: (path: string, blob: string) => string | null) =>
	new Map(
		manifest.entries.flatMap(({ path, blob }) => {
			const now = blobOf(path, blob);
			return now === null ? [] : [[path, { mode: "100644", blob: now }]];
		}),
	) as Parameters<typeof bumpChanges>[0]["toTree"];

const bump = (toTree: ReturnType<typeof tree>) =>
	bumpChanges({
		entries: manifest.entries,
		scope: manifest.scope,
		fromTree: tree((_, blob) => blob),
		toTree,
		renames: [],
	});

describe("the inherited-file bump check covers the former app pairs", () => {
	test("an unchanged upstream tree reports nothing", () => {
		expect(bump(tree((_, blob) => blob))).toMatchObject({
			changes: [],
			findings: [],
		});
	});

	const NEW_BLOB = "f".repeat(40);
	for (const path of FORMER_PAIRS)
		test(`${path}: a change and a removal each need a disposition`, () => {
			const changed = bump(tree((p, b) => (p === path ? NEW_BLOB : b)));
			expect(dispositionFindings(changed.changes, [])).toEqual([
				`changed ${path} blob ${NEW_BLOB}: no disposition`,
			]);
			const removed = bump(tree((p, b) => (p === path ? null : b)));
			expect(dispositionFindings(removed.changes, [])).toEqual([
				`removed ${path} blob ${REMOVED_BLOB}: no disposition`,
			]);
		});
});

describe("the pair manifest", () => {
	const pairs = text("yen-terminal/.overlay-upstream-pairs.txt")
		.split("\n")
		.filter((line) => line.trim() && !line.startsWith("#"))
		.map((line) => line.split("\t")[0]);

	test("holds exactly the engine files that YEN replaces", () => {
		expect(pairs).toEqual([
			"build.zig",
			"src/build/LibtoolStep.zig",
			"src/build/main.zig",
		]);
	});

	test("and the bump check watch no file twice", () => {
		const watched = new Set(manifest.entries.map((e) => e.path));
		expect(pairs.filter((path) => watched.has(path ?? ""))).toEqual([]);
	});
});
