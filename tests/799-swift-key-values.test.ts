import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const INHERITED = "yen-app/inherited/macos/Sources/YEN";
const OVERLAY = "yen-terminal/overlays/macos/Sources/YEN";
const KEY_NAMES =
	/\b(?:yen_input_(?:trigger|key|mods)\w*|YEN_(?:TRIGGER|KEY|MODS)_\w+)\b/g;

/** The engine's key types in a file, or in its part from `start` to `end`. */
function engineKeyNames(path: string, start?: string, end?: string) {
	const code = readFileSync(path, "utf8").replace(/^\s*\/\/.*$/gm, "");
	const from = start ? code.indexOf(start) : 0;
	const to = end ? code.indexOf(end, from) : code.length;
	expect(from).toBeGreaterThanOrEqual(0);
	expect(to).toBeGreaterThan(from);
	return [...new Set(code.slice(from, to).match(KEY_NAMES))].sort();
}

test("a key sequence names no key type of the engine", () => {
	expect(engineKeyNames(`${OVERLAY}/DirectEvents.swift`)).toEqual([]);
});

test("the modifier keys of a pane name no key type of the engine", () => {
	const view = `${INHERITED}/Surface View/SurfaceView_AppKit.swift`;
	expect(engineKeyNames(view)).toEqual([]);
});

test("the key of a menu names no key type of the engine", () => {
	const input = `${INHERITED}/Ghostty.Input.swift`;
	expect(
		engineKeyNames(input, "static func keyboardShortcut", "\n    }\n"),
	).toEqual([]);
	expect(
		engineKeyNames(input, "static let keyToEquivalent", "struct BindingFlags"),
	).toEqual([]);
});

test("the search finds the engine's key types", () => {
	expect(engineKeyNames(`${INHERITED}/Ghostty.Inspector.swift`)).toEqual([
		"yen_input_key_e",
		"yen_input_mods_e",
	]);
});
