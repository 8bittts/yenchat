import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fontDigest, paneFont } from "../scripts/rebuild/lib/vt-debug";

// YEN draws text and icons with these fonts when the user's font lacks a character.
// They are the files that the upstream engine embeds, so text looks the same in both.

const CUSTOM = join(import.meta.dir, "../yen-terminal/customizations");
const FONTS = join(CUSTOM, "fonts");
// The app does not ship this one: its phase copies only the files at the top of the folder.
const TEST_FONT = "tests/JetBrainsMono-Regular.ttf";
const { fonts } = JSON.parse(
	readFileSync(join(FONTS, "manifest.json"), "utf8"),
) as {
	fonts: {
		file: string;
		name: string;
		version: string;
		source: string;
		sha256: string;
	}[];
};
const digest = (bytes: Uint8Array) =>
	new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

describe("the bundled fonts", () => {
	test("the folder holds the listed files and nothing else", () => {
		expect(fonts.map((font) => font.file).sort()).toEqual([
			"JetBrainsMono-Italic[wght].ttf",
			"JetBrainsMono[wght].ttf",
			"SymbolsNerdFont-Regular.ttf",
			TEST_FONT,
		]);
		expect(
			(readdirSync(FONTS, { recursive: true }) as string[])
				.filter((path) => statSync(join(FONTS, path)).isFile())
				.sort(),
		).toEqual([...fonts.map((font) => font.file), "manifest.json"].sort());
	});

	test("the pane runner stages the listed test font", () => {
		expect(paneFont).toBe(join(FONTS, TEST_FONT));
		expect(fonts.find((font) => font.file === TEST_FONT)?.sha256).toBe(
			fontDigest,
		);
	});

	for (const font of fonts) {
		test(`${font.file} has its recorded bytes`, () => {
			const bytes = readFileSync(join(FONTS, font.file));
			expect(digest(bytes)).toBe(font.sha256);
			bytes.writeUInt8(bytes.readUInt8(0) ^ 1, 0);
			expect(digest(bytes)).not.toBe(font.sha256);
		});

		test(`${font.file} has a notice for its version`, () => {
			const notice = readFileSync(
				join(CUSTOM, "notices/ThirdPartyComponents.txt"),
				"utf8",
			);
			const section = notice
				.split(/^-{80}$/m)
				.find((part) => part.trimStart().startsWith(`${font.name} (`));
			expect(section).toContain(`Archive: ${font.source}\n`);
			expect(font.source).toContain(`-${font.version}.`);
		});
	}
});
