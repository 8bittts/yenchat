import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Host files that nothing in the app calls. Each entry names the declarations
// that went with the file, so a new caller of an old name fails here too.

const repoRoot = process.cwd();
const HOST = "yen-app/inherited/macos/Sources";
const OVERLAYS = "yen-terminal/overlays/macos";

const compiled = [HOST, "yen-app/inherited/macos/Tests", OVERLAYS].flatMap(
	(dir) =>
		readdirSync(join(repoRoot, dir), { recursive: true, withFileTypes: true })
			.filter(
				(entry) => entry.isFile() && /\.(swift|m|h|xib)$/.test(entry.name),
			)
			.map((entry) => join(entry.parentPath, entry.name)),
);

const removed: [string, string[]][] = [
	[`${HOST}/Helpers/MetalView.swift`, ["MetalView", "MetalViewRepresentable"]],
	[
		`${HOST}/Helpers/Extensions/View+Extension.swift`,
		["innerShadow", "pointerStyleFromCursor"],
	],
	[
		`${HOST}/Features/Terminal/TerminalRestorableState+InteralState.swift`,
		["InternalState"],
	],
	[`${HOST}/Helpers/VibrantLayer.h`, ["VibrantLayer"]],
	[`${HOST}/Helpers/VibrantLayer.m`, ["VibrantLayer"]],
	// YEN's menu uses AppMenuShortcutController.
	[`${HOST}/YEN/Ghostty.MenuShortcutManager.swift`, ["MenuShortcutManager"]],
	// AboutController builds its window in code.
	[`${HOST}/Features/About/About.xib`, []],
	[
		`${OVERLAYS}/Sources/Helpers/NSApplicationActivationCompat.swift`,
		["yenActivateCompat"],
	],
];

describe("host files without a caller are gone", () => {
	test("the scan sees the host and overlay sources", () => {
		expect(compiled.length).toBeGreaterThan(400);
	});

	for (const [file, symbols] of removed) {
		test(`${file.split("/").at(-1)} and its declarations`, () => {
			expect(existsSync(join(repoRoot, file))).toBe(false);
			for (const symbol of symbols) {
				const word = new RegExp(
					`(^|[^A-Za-z0-9_])${symbol}([^A-Za-z0-9_]|$)`,
					"m",
				);
				expect(
					compiled.filter((path) => word.test(readFileSync(path, "utf8"))),
				).toEqual([]);
			}
		});
	}
});
