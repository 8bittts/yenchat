import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// A press on Download in the palette is the user's own action, as in the
// Updates section. The section's model records it, so the capsule shows the
// progress and a failed download is not silent. A row that moves Sparkle's
// state itself skips that record. The palette view needs the engine to
// compile, so this reads the source.

const catalog = readFileSync(
	join(
		process.cwd(),
		"yen-terminal/overlays/macos/Sources/Features/Command Palette/TerminalCommandPaletteCatalog.swift",
	),
	"utf8",
);

test("the palette's update rows run the Updates section's actions", () => {
	expect(catalog).toContain('id: "update:install"');
	expect(catalog).toContain('id: "update:cancel"');
	expect(catalog).not.toMatch(/state\.(confirm|cancel)\(\)/);
	expect(catalog).toMatch(/settingsModel\.run\(copy\.action\)/);
	expect(catalog).toMatch(/settingsModel\.run\(\.cancel\)/);
});
