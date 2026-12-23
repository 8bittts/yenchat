import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import { SwiftProgram } from "./fixtures/swift-program";

// The engine reads ~/.config/yen/config before config.yen. Settings shows what
// both files say and writes only config.yen, so a font or an image chosen there
// must win over the other file. YEN also joins both files into one text that the
// engine loads from another folder, so a relative path must become absolute.

const program = new SwiftProgram(
	[
		"yen-terminal/overlays/macos/Sources/Features/Settings/ManagedConfigDocument.swift",
	],
	() => `
import Foundation
let arguments = CommandLine.arguments
switch arguments[1] {
case "read": print(try ManagedConfigFile.readWithAbsolutePaths(arguments[2]) ?? "none", terminator: "")
case "save":
    let key = arguments[2], value = arguments[3]
    let document = ManagedConfigDocument(
        settings: value.isEmpty ? [] : [.init(key: key, value: value)],
        hasSelectedTheme: false,
        hasBackgroundImage: key == "background-image" && !value.isEmpty,
        unchangedKeys: arguments[4] == "changed" ? [] : [key]
    )
    print(document.merged(
        intoExistingLines: ManagedConfigDocument.lines(of: arguments[6]), after: arguments[5]
    ).joined(separator: "\\n"), terminator: "")
default: fatalError()
}
`,
);

/** config.yen after Settings saved a value, or no value, for a key. */
const save = (
	key: string,
	value: string,
	earlier: string,
	own: string,
	state: "changed" | "unchanged" = "changed",
) => program.run(["save", key, value, state, earlier, own]);

/**
 * The values of a key as the engine reads both files: each one is added, and an
 * empty one clears the list (`RepeatableString.parseCLI` in Config.zig,
 * `parseIntoField` in cli/args.zig). A key with 1 value uses the last.
 */
function engineValues(key: string, ...files: string[]): string[] {
	let values: string[] = [];
	for (const line of files.join("\n").split("\n")) {
		const [, name, value] = /^([a-z-]+)\s*=\s*"?([^"]*)"?$/.exec(line) ?? [];
		if (name !== key) continue;
		values = value ? [...values, value] : [];
	}
	return values;
}

describe("a font chosen in Settings", () => {
	const fonts = (...names: string[]) =>
		names.map((name) => `font-family = ${name}`).join("\n");

	test.each([
		["config.yen names no font", fonts("Menlo"), "font-size = 13", []],
		["config.yen names one too", fonts("Menlo"), fonts("Monaco"), ["Monaco"]],
		["config.yen clears the list", fonts("Menlo"), fonts('""', "Monaco"), []],
		["config.yen only clears the list", fonts("Menlo"), "font-family =", []],
		[
			"both files name a fallback font",
			fonts("Menlo", "Hiragino Sans"),
			fonts("Symbols"),
			["Hiragino Sans", "Symbols"],
		],
	])("is the main font when %s", (_name, earlier, own, fallbacks) => {
		const saved = save("font-family", "Hack", earlier, own);
		expect(engineValues("font-family", earlier, saved)).toEqual([
			"Hack",
			...fallbacks,
		]);
	});

	test("collects no lines over several choices", () => {
		const earlier = fonts("Menlo", "Hiragino Sans");
		let own = "font-size = 13";
		for (const font of ["Fira Code", "Hack", "JetBrains Mono"]) {
			own = save("font-family", font, earlier, own);
			expect(engineValues("font-family", earlier, own)).toEqual([
				font,
				"Hiragino Sans",
			]);
			expect(own.split("\n")).toHaveLength(4);
		}
	});

	test("adds no clearing line when no other file names a font", () => {
		expect(save("font-family", "Hack", "", fonts("Monaco", "B"))).toBe(
			fonts("Hack", "B"),
		);
	});
});

describe("a background image that another file sets", () => {
	const key = "background-image";
	const other = `${key} = /tmp/other.png`;
	const shown = (saved: string) => engineValues(key, other, saved).at(-1);

	test.each([
		["names no image", "font-size = 13"],
		["names one too", `${key} = /tmp/own.png`],
	])("goes when the user removes it and config.yen %s", (_name, own) => {
		const removed = save(key, "", other, own);
		expect(shown(removed)).toBeUndefined();
		// The next save of something else must not bring it back.
		const later = save(key, "", other, removed, "unchanged");
		expect(shown(later)).toBeUndefined();
		expect(shown(save(key, "/tmp/new.png", other, removed))).toBe(
			"/tmp/new.png",
		);
	});

	test("stays when the user did not remove it", () => {
		const saved = save(key, "", other, "font-size = 13", "unchanged");
		expect(shown(saved)).toBe("/tmp/other.png");
	});

	test("leaves no line when there is none to remove", () => {
		for (const earlier of ["", `${other}\n${key} =`])
			expect(save(key, "", earlier, "font-size = 13")).toBe("font-size = 13");
	});
});

describe("a config file read together with config.yen", () => {
	const folder = join(program.root, "other files");
	const path = join(folder, "config");
	const engineConfig = join(
		import.meta.dir,
		"../yen-terminal/ghostty/src/config/Config.zig",
	);

	/** The text YEN takes from a config file in `folder`. */
	function read(contents: string): string {
		mkdirSync(folder, { recursive: true });
		writeFileSync(path, contents);
		return program.run(["read", path]);
	}

	/** The keys that hold a path, from the engine source. The GTK one is not for macOS. */
	function engineKeys(): string[] {
		return [
			...readFileSync(engineConfig, "utf8").matchAll(
				/^@?"?([a-z-]+)"?: \??(?:Repeatable)?Path\b/gm,
			),
		]
			.map((match) => match[1] ?? "")
			.filter((key) => !key.startsWith("gtk-"));
	}

	test("names the same file for each key that holds a path", () => {
		const restore = "run scripts/10-update-ghostty.sh";
		if (!requireGeneratedPath(engineConfig, "the path key test", restore))
			return;
		const keys = engineKeys();
		expect(keys).toContain("config-file");
		expect(keys.length).toBeGreaterThan(3);
		const file = `"${join(folder, "sub/a b.txt")}"`;
		for (const written of ["sub/a b.txt", '"sub/a b.txt"'])
			expect(
				read(keys.map((key) => `${key} = ${written}`).join("\n")).split("\n"),
			).toEqual(keys.map((key) => `${key} = ${file}`));
	});

	test("keeps an optional path optional", () => {
		const optional = `config-file = "?${join(folder, "work.yen")}"`;
		expect(read("config-file = ?work.yen")).toBe(optional);
		expect(read('config-file = ?"work.yen"')).toBe(optional);
	});

	test("leaves every other line as written", () => {
		const lines = [
			"# config-file = work.yen",
			"config-file = /tmp/work.yen",
			"config-file = ~/work.yen",
			"config-file = ?~/work.yen",
			"config-file =",
			"font-family = Menlo",
			"theme = Nord",
			"",
		].join("\n");
		expect(read(lines)).toBe(lines);
	});
});
