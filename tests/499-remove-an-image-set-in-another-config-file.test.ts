import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Settings shows a background image that ~/.config/yen/config sets, and writes
// only config.yen, which the engine reads last. Remove and Reset All Settings
// must therefore clear the image there, not only leave its line out.

const source = join(
	process.cwd(),
	"yen-terminal/overlays/macos/Sources/Features/Settings/ManagedConfigDocument.swift",
);
const root = mkdtempSync(join(tmpdir(), "yen-image-remove-"));
const binary = join(root, "merge");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const driver = `
import Foundation
let arguments = CommandLine.arguments
let image = arguments[3]
let document = ManagedConfigDocument(
    settings: image.isEmpty ? [] : [.init(key: "background-image", value: image)],
    hasSelectedTheme: false,
    hasBackgroundImage: !image.isEmpty,
    unchangedKeys: arguments[4] == "changed" ? [] : ManagedConfigDocument.backgroundImageManagedKeys
)
print(document.merged(
    intoExistingLines: arguments[2].components(separatedBy: "\\n"), after: arguments[1]
).joined(separator: "\\n"))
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

/** The engine keeps the last value, and an empty one returns the key to none (`parseIntoField` in cli/args.zig). */
function engineImage(...files: string[]): string {
	let image = "";
	for (const line of files.join("\n").split("\n")) {
		const value = /^background-image\s*=\s*"?([^"]*)"?$/.exec(line.trim())?.[1];
		if (value !== undefined) image = value;
	}
	return image;
}

function save(
	earlier: string,
	own: string,
	image: string,
	state: "changed" | "unchanged" = "changed",
): string {
	const ran = spawnSync(binary, [earlier, own, image, state], {
		encoding: "utf8",
	});
	expect(ran.status, ran.stderr).toBe(0);
	return ran.stdout.replace(/\n$/, "");
}

const other = "background-image = /tmp/other.png";

describe("removing the background image in Settings", () => {
	test.each([
		["config.yen names no image", "font-size = 13"],
		["config.yen names one too", "background-image = /tmp/own.png"],
	])("clears an image another file sets when %s", (_name, own) => {
		const saved = save(other, own, "");
		expect(engineImage(other, saved)).toBe("");
		expect(engineImage(other, save(other, saved, "", "unchanged"))).toBe("");
	});

	test("adds no line when no other file sets an image", () => {
		expect(save("", "font-size = 13", "")).toBe("font-size = 13");
		expect(save(`${other}\nbackground-image =`, "font-size = 13", "")).toBe(
			"font-size = 13",
		);
	});

	test("leaves the other file's image alone when the panel did not remove it", () => {
		const saved = save(other, "font-size = 13", "", "unchanged");
		expect(engineImage(other, saved)).toBe("/tmp/other.png");
	});

	test("an image chosen later shows", () => {
		const removed = save(other, "font-size = 13", "");
		expect(engineImage(other, save(other, removed, "/tmp/new.png"))).toBe(
			"/tmp/new.png",
		);
	});
});
