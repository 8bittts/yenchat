import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The engine offers palette rows for every platform. A row whose action the
// macOS app does not perform closes the palette and does nothing, so
// `YEN.Command.isSupported` must hide it.

const engine = "yen-app/inherited/macos/Sources/YEN";
const read = (name: string) =>
	readFileSync(join(process.cwd(), engine, name), "utf8");

const app = read("Ghostty.App.swift");
const command = read("Ghostty.Command.swift");

test("the app performs or hides the on-screen keyboard row", () => {
	expect(app).toContain("case YEN_ACTION_OPEN_CONFIG:");
	const performed = app.includes("case YEN_ACTION_SHOW_ON_SCREEN_KEYBOARD:");
	const hidden = command.includes('"show_on_screen_keyboard"');
	expect(performed || hidden).toBe(true);
});

test("the app performs or hides the config in a terminal row", () => {
	const performed = app.includes("YEN_ACTION_OPEN_CONFIG_NEW_WINDOW");
	const hidden = command.includes('"open_config:new_window"');
	expect(performed || hidden).toBe(true);
});
