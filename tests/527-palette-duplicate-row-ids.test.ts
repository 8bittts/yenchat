import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Some palette rows carry text from outside YEN: the other Mac's session list,
// the user's own commands. A repeated id may cost a row, never the app, and
// `Dictionary(uniqueKeysWithValues:)` ends the process on one.

const palette = join(
	process.cwd(),
	"yen-terminal/overlays/macos/Sources/Features/Command Palette",
);

test("no palette lookup ends YEN on a repeated row id", () => {
	const files = readdirSync(palette).filter((name) => name.endsWith(".swift"));
	expect(files.length).toBeGreaterThan(3);
	const trapping = files.filter((name) =>
		readFileSync(join(palette, name), "utf8").includes("uniqueKeysWithValues"),
	);
	expect(trapping).toEqual([]);
});
