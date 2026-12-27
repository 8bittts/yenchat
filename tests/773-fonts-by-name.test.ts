import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// macOS offers to download a font that is asked for by name and is not installed.
// So a name from the user's configuration goes through a search of the installed fonts.

const ROOT = join(import.meta.dir, "..");
const FOLDERS = [
	"yen-app/inherited/macos/Sources",
	"yen-terminal/overlays/macos/Sources",
	"yen-vt/Sources",
];
const BY_NAME =
	/\bNSFont\(\s*name:|\bFont\.custom\(|(?<![\w)])\.custom\(\s*\w*\.?font|\bCTFontCreateWithName(?:AndOptions)?\(/i;
// Every Mac has Menlo.
const SAFE =
	/CTFontCreateWithName\("Menlo" as CFString|\.preventAutoDownload\)/;

function lookups(text: string): string[] {
	return text
		.split("\n")
		.filter((line) => BY_NAME.test(line) && !SAFE.test(line))
		.map((line) => line.trim());
}

test("no app source asks for a font by a name that can be missing", () => {
	const found: string[] = [];
	let files = 0;
	for (const folder of FOLDERS)
		for (const file of new Bun.Glob("**/*.swift").scanSync(
			join(ROOT, folder),
		)) {
			files += 1;
			for (const line of lookups(
				readFileSync(join(ROOT, folder, file), "utf8"),
			))
				found.push(`${folder}/${file}: ${line}`);
		}
	expect(files).toBeGreaterThan(300);
	expect(found).toEqual([]);
});

test("the scan finds each kind of lookup by name", () => {
	for (const line of [
		"window.titlebarFont = NSFont(name: titleFontName, size: 13)",
		".custom(controller.fontFamily, size: controller.fontSize)",
		'Font.custom("Menlo", size: 13)',
		"CTFontCreateWithName(name as CFString, size, nil)",
		"CTFontCreateWithNameAndOptions(name as CFString, size, nil, [])",
	])
		expect(lookups(line), line).toHaveLength(1);
	expect(
		lookups(
			"CTFontCreateWithNameAndOptions(name as CFString, size, nil, .preventAutoDownload)",
		),
	).toEqual([]);
});
