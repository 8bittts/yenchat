import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// YEN 2.000 is a reset: it reads stored state only in the form it writes
// itself. A value an earlier build stored in another form falls back to the
// default instead of being mapped.

const macos = join(process.cwd(), "yen-terminal/overlays/macos");
const read = (path: string) => readFileSync(join(macos, path), "utf8");

describe("overlays map no earlier stored form", () => {
	test("a Shortcuts command resolves only by its full action", () => {
		const permission = read(
			"Sources/Features/App Intents/IntentPermission.swift",
		);
		const entity = read(
			"Sources/Features/App Intents/Entities/CommandEntity.swift",
		);
		for (const source of [permission, entity]) {
			expect(source).not.toContain("allowLegacyActionKeyFallback");
			expect(source).not.toContain("legacyMatch");
		}
		expect(permission).toContain(
			"normalizedAutomationAction($0.action) == normalized",
		);
		expect(permission).not.toContain(
			"normalizedAutomationAction($0.actionKey)",
		);
	});

	test("the token menu reads only the display names it writes", () => {
		const menu = read("Sources/Features/TokenUsage/TokenUsageMenu.swift");
		expect(menu).not.toContain('"Plan limits"');
		expect(menu).toContain(
			"self = stored.flatMap(Self.init(rawValue:)) ?? .total",
		);
		expect(read("Tests/Settings/TokenPlanUsageTests.swift")).not.toContain(
			'"Plan limits"',
		);
	});
});
