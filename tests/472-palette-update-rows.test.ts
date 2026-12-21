import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// An update downloads on one press and installs on another, so no palette row
// may promise both, and a state with nothing to confirm (checking,
// downloading, preparing) has no row that does nothing. Nothing here compiles,
// so this reads the source.

const palette = join(
	process.cwd(),
	"yen-terminal/overlays/macos/Sources/Features/Command Palette",
);
const catalog = readFileSync(
	join(palette, "TerminalCommandPaletteCatalog.swift"),
	"utf8",
);
const presentation = readFileSync(
	join(palette, "TerminalCommandPalettePresentation.swift"),
	"utf8",
);

describe("the palette's update row", () => {
	const start = presentation.indexOf(
		"static func updateActionCopy(for state: UpdateState) -> UpdateActionCopy? {",
	);
	const copy = presentation.slice(
		start,
		presentation.indexOf("\n    }\n", start),
	);

	test("exists only for a state its press moves on", () => {
		expect(start).toBeGreaterThan(0);
		expect(copy).toContain("case .updateAvailable:");
		expect(copy).toContain(
			"case let .installing(installing) where installing.appcastItem != nil:",
		);
		expect(copy).toMatch(/default:\s*return nil/);
		expect(copy.match(/^\s*case /gm)?.length).toBe(2);
	});

	test("names the step it takes, as the Updates section does", () => {
		expect(copy).toContain('title: "Download Update"');
		expect(copy).toContain("title: UpdateAction.restart.title");
		expect(catalog + presentation).not.toContain("Update YEN and Restart");
	});

	test("the row and its refresh key read the same copy", () => {
		expect(catalog).toContain(
			"if let copy = Self.updateActionCopy(for: updateViewModel.state) {",
		);
		expect(presentation).toContain(
			"let copy = updateActionCopy(for: updateViewModel.state)",
		);
		expect(catalog + presentation).not.toContain("isInstallable");
	});
});
