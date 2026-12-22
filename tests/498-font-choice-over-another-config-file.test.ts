import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The engine reads ~/.config/yen/config before config.yen and adds every
// font-family line to one list, whose first entry is the main font. Settings
// writes only config.yen, so a font chosen there must still become the first.

const source = join(
	process.cwd(),
	"yen-terminal/overlays/macos/Sources/Features/Settings/ManagedConfigDocument.swift",
);
const root = mkdtempSync(join(tmpdir(), "yen-font-choice-"));
const binary = join(root, "merge");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const driver = `
import Foundation
let earlier = CommandLine.arguments[1]
let own = CommandLine.arguments[2]
let document = ManagedConfigDocument(
    settings: [.init(key: "font-family", value: CommandLine.arguments[3])],
    hasSelectedTheme: false,
    hasBackgroundImage: false
)
print(document.merged(intoExistingLines: own.components(separatedBy: "\\n"), after: earlier).joined(separator: "\\n"))
`;

beforeAll(() => {
	const main = join(root, "main.swift");
	writeFileSync(main, driver);
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			"swiftc",
			"-swift-version",
			"5",
			"-module-cache-path",
			join(root, "modules"),
			"-o",
			binary,
			source,
			main,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
}, 300_000);

/** `RepeatableString.parseCLI` in the engine's Config.zig: a value is added, an empty one clears. */
function engineFonts(...files: string[]): string[] {
	let fonts: string[] = [];
	for (const line of files.join("\n").split("\n")) {
		const value = /^font-family\s*=\s*"?([^"]*)"?$/.exec(line.trim())?.[1];
		if (value === undefined) continue;
		fonts = value === "" ? [] : [...fonts, value];
	}
	return fonts;
}

function choose(font: string, earlier: string, own: string): string {
	const ran = spawnSync(binary, [earlier, own, font], { encoding: "utf8" });
	expect(ran.status, ran.stderr).toBe(0);
	return ran.stdout.replace(/\n$/, "");
}

describe("a font chosen in Settings", () => {
	test.each([
		["config.yen names no font", "font-family = Menlo", "font-size = 13"],
		["config.yen names one too", "font-family = Menlo", "font-family = Monaco"],
		[
			"config.yen clears the list and names one",
			"font-family = Menlo",
			'font-family = ""\nfont-family = Monaco',
		],
		["config.yen only clears the list", "font-family = Menlo", "font-family ="],
		["no other file names a font", "", "font-family = Monaco"],
	])("is the main font when %s", (_name, earlier, own) => {
		expect(engineFonts(earlier, choose("Fira Code", earlier, own))[0]).toBe(
			"Fira Code",
		);
	});

	test("stays the main font when it is changed again", () => {
		const earlier = "font-family = Menlo";
		const first = choose("Fira Code", earlier, "font-size = 13");
		const second = choose("Hack", earlier, first);
		expect(engineFonts(earlier, second)).toEqual(["Hack"]);
		expect(second).toContain("font-size = 13");
	});

	test("keeps the fallback fonts of both files", () => {
		const earlier = "font-family = Menlo\nfont-family = Hiragino Sans";
		const own = "font-family = Symbols";
		expect(engineFonts(earlier, choose("Hack", earlier, own))).toEqual([
			"Hack",
			"Hiragino Sans",
			"Symbols",
		]);
	});

	test("collects no lines over several choices and a return to the default", () => {
		const earlier = "font-family = Menlo\nfont-family = Hiragino Sans";
		let own = "font-size = 13";
		for (const font of ["Fira Code", "Hack", "JetBrains Mono"]) {
			own = choose(font, earlier, own);
			expect(engineFonts(earlier, own)).toEqual([font, "Hiragino Sans"]);
			expect(own.split("\n")).toHaveLength(4);
		}
	});

	test("adds no clearing line when no other file names a font", () => {
		expect(choose("Hack", "", "font-family = Monaco\nfont-family = B")).toBe(
			"font-family = Hack\nfont-family = B",
		);
	});
});
