import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The engine resolves a relative path from the folder of the file that holds
// it. YEN reads ~/.config/yen/config into one text with config.yen, and with
// the whole-window background on the engine loads that text from another
// folder, so each path must still name the file it named before.

const source = join(
	process.cwd(),
	"yen-terminal/overlays/macos/Sources/Features/Settings/ManagedConfigDocument.swift",
);
const root = mkdtempSync(join(tmpdir(), "yen-relative-paths-"));
const binary = join(root, "read");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const driver = `
import Foundation
print(try ManagedConfigFile.readWithAbsolutePaths(CommandLine.arguments[1]) ?? "none", terminator: "")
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

const folder = join(root, "other files");
const path = join(folder, "config");

/** The text YEN takes from a config file in \`folder\`. */
function read(contents: string): string {
	mkdirSync(folder, { recursive: true });
	writeFileSync(path, contents);
	const ran = spawnSync(binary, [path], { encoding: "utf8" });
	expect(ran.status, ran.stderr).toBe(0);
	return ran.stdout;
}

/** The keys that hold a path, from the engine source. The GTK one is not for macOS. */
function engineKeys(): string[] {
	const config = join(
		process.cwd(),
		"yen-terminal/ghostty/src/config/Config.zig",
	);
	const text = spawnSync("/bin/cat", [config], { encoding: "utf8" }).stdout;
	return [...text.matchAll(/^@?"?([a-z-]+)"?: \??(?:Repeatable)?Path\b/gm)]
		.map((match) => match[1] ?? "")
		.filter((key) => !key.startsWith("gtk-"));
}

describe("a config file read together with config.yen", () => {
	test("names the same file for each key that holds a path", () => {
		const keys = engineKeys();
		expect(keys).toContain("config-file");
		expect(keys.length).toBeGreaterThan(3);
		for (const key of keys) {
			const file = `"${join(folder, "sub/a b.txt")}"`;
			expect(read(`${key} = sub/a b.txt`)).toBe(`${key} = ${file}`);
			expect(read(`${key} = "sub/a b.txt"`)).toBe(`${key} = ${file}`);
		}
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
