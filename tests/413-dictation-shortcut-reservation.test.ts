import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Dictation is off by default, and its Option + Space event tap runs only while
// it is on. So the shortcut recorder reserves Option + Space only while
// Dictation is on; the other fixed YEN shortcuts stay reserved always.
// These contracts read the overlay sources, because nothing compiles here.

const macos = join(process.cwd(), "yen-terminal/overlays/macos");
const source = (path: string) => readFileSync(join(macos, path), "utf8");
const REGISTRY = "Sources/Features/Settings/KeybindRegistry.swift";

/** The text between the braces that open after `signature`, matched by depth. */
function body(text: string, signature: string): string {
	const start = text.indexOf(signature);
	expect(start, signature).toBeGreaterThanOrEqual(0);
	const open = text.indexOf("{", start + signature.length);
	let depth = 0;
	for (let index = open; index < text.length; index += 1) {
		if (text[index] === "{") depth += 1;
		if (text[index] === "}") {
			depth -= 1;
			if (depth === 0) return text.slice(open + 1, index);
		}
	}
	throw new Error(`unbalanced body after ${signature}`);
}

describe("Option + Space reservation", () => {
	test("the reserved set depends on whether Dictation is on", () => {
		const registry = source(REGISTRY);
		expect(registry).not.toMatch(/static let reservedFixedTriggers\b/);
		const reserved = body(
			registry,
			"static func reservedFixedTriggers(dictationEnabled: Bool) -> Set<KeyTrigger>",
		);
		expect(reserved).toContain("dictationEnabled");
		expect(reserved).toContain("dictationPushToTalkTriggers");
		expect(registry).toContain(
			'static let dictationPushToTalkAction = "yen_dictation_push_to_talk"',
		);
	});

	test("the recorder check reads the live Dictation choice", () => {
		const registry = source(REGISTRY);
		expect(registry).toContain(
			"static func validationError(\n        for trigger: KeyTrigger,\n        dictationEnabled: Bool = DictationEnablement.isEnabled\n    ) -> KeybindValidationError?",
		);
		const check = body(
			registry,
			"dictationEnabled: Bool = DictationEnablement.isEnabled\n    ) -> KeybindValidationError?",
		);
		expect(check).toContain(
			"reservedFixedTriggers(dictationEnabled: dictationEnabled)",
		);
	});

	test("native tests cover both states", () => {
		const tests = source("Tests/Settings/FixedShortcutCatalogTests.swift");
		expect(tests).toContain(
			"func optionSpaceIsReservedOnlyWhileDictationIsOn()",
		);
		expect(tests).toContain("dictationEnabled: false");
		expect(tests).toContain("dictationEnabled: true");
	});
});
