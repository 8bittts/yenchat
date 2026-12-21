import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Dictation is off until the user turns it on, and Option + Space is free
// until then (`tests/413`). So the Shortcuts list shows the push-to-talk row
// only while Dictation is on; otherwise a user's own Option + Space reads as a
// duplicate of a shortcut that does nothing.

const macos = join(process.cwd(), "yen-terminal/overlays/macos");
const pane = readFileSync(
	join(macos, "Sources/Features/Settings/SettingsShortcutsPane.swift"),
	"utf8",
);
const native = readFileSync(
	join(macos, "Tests/Settings/SettingsShortcutsCatalogTests.swift"),
	"utf8",
);

describe("the Dictation Push-to-Talk row", () => {
	test("leaves the catalog while Dictation is off", () => {
		expect(pane).toContain(
			"static func build(from allEntries: [KeybindEntry], dictationEnabled: Bool = true) -> SettingsShortcutsCatalog {",
		);
		expect(pane).toContain(
			"dictationEnabled || $0.action != KeybindRegistry.dictationPushToTalkAction",
		);
	});

	test("the pane passes the live choice", () => {
		expect(pane).toMatch(
			/SettingsShortcutsCatalog\.build\(\s*from: controller\.keybindEntries,\s*dictationEnabled: controller\.dictationEnabled\s*\)/,
		);
	});

	test("a native test covers both states", () => {
		expect(native).toContain(
			"func thePushToTalkRowShowsOnlyWhileDictationIsOn()",
		);
	});
});
