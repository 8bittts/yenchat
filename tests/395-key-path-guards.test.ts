import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Every key equivalent of the focused pane and every key the app monitor sees
// runs these checks on the main thread, ahead of terminal key encoding. Each
// one tests the key and its modifiers first, and reads the arrow-key state,
// the menu shortcut registry or a stored setting only after a match.

const sources = join(process.cwd(), "yen-terminal/overlays/macos/Sources");
const read = (path: string) => readFileSync(join(sources, path), "utf8");

function body(source: string, signature: string): string {
	const start = source.indexOf(signature);
	expect(start, signature).toBeGreaterThanOrEqual(0);
	const open = source.indexOf("{", start + signature.length);
	let depth = 0;
	for (let index = open; index < source.length; index++) {
		if (source[index] === "{") depth++;
		if (source[index] === "}" && --depth === 0) {
			return source.slice(open, index + 1);
		}
	}
	throw new Error(`no closing brace for ${signature}`);
}

function before(text: string, first: string, second: string) {
	const a = text.indexOf(first);
	const b = text.indexOf(second);
	expect(a, first).toBeGreaterThanOrEqual(0);
	expect(b, second).toBeGreaterThanOrEqual(0);
	expect(a, `${first} before ${second}`).toBeLessThan(b);
}

describe("Command+D with an arrow", () => {
	const source = read("App/DirectionalSplitShortcut.swift");

	test("the arrow state is read in one injectable reader", () => {
		expect(source.match(/CGEventSource\.keyState/g)?.length).toBe(1);
		const reader = body(source, "static func isArrowKeyPressed(");
		expect(reader).toContain("CGEventSource.keyState(.combinedSessionState");
	});

	test("the event entry point builds no key set and calls no keyState", () => {
		const entry = body(
			source,
			"static func direction(\n        for event: NSEvent",
		);
		expect(entry).not.toContain("keyState");
		expect(entry).not.toContain("Set(");
		expect(entry).toContain("isKeyPressed: isKeyPressed");
		before(entry, "isARepeat", "resolve(");
	});

	test("modifiers, then the character, then the arrows", () => {
		const core = body(source, "static func resolve(");
		before(core, "== .command", "charactersIgnoringModifiers()");
		before(core, "charactersIgnoringModifiers()", "isKeyPressed(");
		before(core, '"d"', "isKeyPressed(");
	});
});

describe("YEN menu shortcut lookup", () => {
	const source = read("App/AppMenuShortcutController.swift");

	test("an event whose modifiers no indexed shortcut carries returns first", () => {
		const lookup = body(source, "func matchedYENMenuItem(for event: NSEvent)");
		before(lookup, "mayMatchIndexedShortcut(", "MenuShortcutKey(event:");
		before(lookup, "indexedModifierMasks", "MenuShortcutKey(event:");
	});

	test("the modifier index follows the registry", () => {
		expect(body(source, "func sync(config:")).toContain(
			"indexedModifierMasks.removeAll(keepingCapacity: true)",
		);
		const index = body(source, "private func index(_ menu: NSMenuItem");
		expect(index.match(/indexedModifierMasks\.insert\(/g)?.length).toBe(2);
	});
});

describe("app key monitor", () => {
	const source = read("App/AppDelegate.swift");
	const monitor = body(source, "private func localEventKeyDown(");

	test("no setting is read as an argument for every key", () => {
		expect(monitor).not.toContain("shouldConsumeDisabledToggleHotkey");
	});

	test("each disabled-toggle hotkey reads its setting only after the key matches", () => {
		for (const [controller, setting, name] of [
			["ScratchpadController", "scratchpadEnabled", "Scratchpad"],
			["TabSidebarController", "tabSidebarEnabled", "Tab Sidebar"],
		] as const) {
			const guarded = new RegExp(
				`if ${controller}\\.isToggleHotkey\\(\\s*charactersIgnoringModifiers: event\\.charactersIgnoringModifiers,\\s*modifierFlags: event\\.modifierFlags\\s*\\),\\s*consumeDisabledToggleHotkey\\(\\s*!${controller}\\.${setting},\\s*featureName: "${name}",`,
			);
			expect(monitor).toMatch(guarded);
			expect(monitor.match(new RegExp(`\\.${setting}\\b`, "g"))?.length).toBe(
				1,
			);
		}
	});
});
