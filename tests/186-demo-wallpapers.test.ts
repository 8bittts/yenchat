import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

// The app's Demo button downloads clips by name from yen.chat/videos, which
// serves public/videos. A clip renamed or removed on one side only makes Demo
// fail for some presses, so the two lists must stay equal.

const swift = readFileSync(
	"yen-terminal/overlays/macos/Sources/Features/MovingWallpaper/DemoWallpapers.swift",
	"utf8",
);

function appClipNames(): string[] {
	const list = swift.match(/static let fileNames = \[([^\]]*)\]/)?.[1] ?? "";
	return [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? "");
}

describe("demo wallpapers", () => {
	test("the app downloads exactly the clips public/videos serves", () => {
		const served = readdirSync("public/videos")
			.filter((name) => !name.startsWith("."))
			.sort();
		expect(served.length).toBeGreaterThan(1);
		expect(appClipNames().sort()).toEqual(served);
		expect(swift).toContain('URL(string: "https://yen.chat/videos/")');
	});
});
