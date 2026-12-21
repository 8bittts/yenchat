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

	test("Cancel Update shows only while a check, an offer or a download can be cancelled", () => {
		const at = presentation.indexOf(
			"static func offersCancel(for state: UpdateState) -> Bool {",
		);
		expect(at).toBeGreaterThan(0);
		expect(
			presentation.slice(at, presentation.indexOf("\n    }\n", at)),
		).toMatch(
			/case \.checking, \.updateAvailable, \.downloading:\s*return true\s*default:\s*return false/,
		);
		expect(catalog).toMatch(
			/if Self\.offersCancel\(for: updateViewModel\.state\) \{\s*descriptors\.append\(\s*actionDescriptor\(\s*id: "update:cancel",\s*title: "Cancel Update"/,
		);
		expect(presentation).toContain(
			"let isCancellable = offersCancel(for: updateViewModel.state)",
		);
		expect(catalog).not.toContain("Cancel or Skip");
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

describe("palette rows that cannot act or show the wrong symbol", () => {
	test("the 2 palette-cycle rows leave the list in Match Theme mode", () => {
		expect(catalog).not.toContain("Unavailable in Match Theme mode");
		expect(catalog).toMatch(
			/colorMode == \.matchTheme \? \[\] : \[\s*\.init\(\s*id: "window-border:cycle-focused"[\s\S]*?id: "window-border:cycle-unfocused"/,
		);
	});

	test("Rename Tab… uses the pencil", () => {
		expect(catalog).toMatch(
			/title: "Rename Tab…",\s*description: "[^"]*",\s*leadingIcon: "pencil"/,
		);
	});
});
