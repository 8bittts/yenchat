import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = process.cwd();
const nativeSmoke = readFileSync(
	join(repoRoot, "scripts/native/01-macos-smoke.sh"),
	"utf8",
);

describe("native selectable diff surface guardrails", () => {
	test("fast native smoke executes the regression suites", () => {
		expect(nativeSmoke).toContain(
			"-only-testing:YENTests/TerminalCommandPalettePresentationTests",
		);
	});
});
