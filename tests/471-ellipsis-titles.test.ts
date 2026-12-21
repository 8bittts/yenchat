import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// A title that opens something, or a status that is still running, ends in the
// ellipsis character. The same command must not read "Settings..." in one menu
// and "Check for Updates…" in the next. Nothing here compiles, so this reads
// the sources.

const sources = join(process.cwd(), "yen-terminal/overlays/macos/Sources");
const read = (path: string) => readFileSync(join(sources, path), "utf8");

describe("the ellipsis character", () => {
	test("ends each such title of the main menu", () => {
		const titles = Array.from(
			read("App/MainMenu.xib").matchAll(/\btitle="([^"]*)"/g),
			(match) => match[1] ?? "",
		);
		expect(titles.filter((title) => title.includes("..."))).toEqual([]);
		for (const title of ["Check for Updates…", "Settings…", "Find…"]) {
			expect(titles, title).toContain(title);
		}
	});

	test("ends each such string of the overlay sources", () => {
		const files = [...new Glob("**/*.swift").scanSync(sources)].sort();
		expect(files.length).toBeGreaterThan(100);
		const dotted = files.flatMap((path) =>
			read(path)
				.split("\n")
				.filter(
					(line) =>
						!line.trim().startsWith("//") &&
						/"[A-Z][^"\\]*[A-Za-z]\.\.\."/.test(line) &&
						!/logger|log\(/i.test(line),
				)
				.map((line) => `${path}: ${line.trim()}`),
		);
		expect(dotted).toEqual([]);
	});
});
