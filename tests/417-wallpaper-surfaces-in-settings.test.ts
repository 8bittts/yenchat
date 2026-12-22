import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// A restored wallpaper plays from this Mac. Nothing the engine does at launch,
// on a screen or Space change, or after a failed playback reaches the network,
// and the engine starts no other program. WallpaperControlsTests and
// WallpaperStateTests prove the row and the stored state natively; a request
// nobody asked for would pass both.

const wallpaper = join(
	process.cwd(),
	"yen-terminal/overlays/macos/Sources/Features/MovingWallpaper",
);
const read = (name: string) => readFileSync(join(wallpaper, name), "utf8");

/** The text from `marker` to the brace that closes the block opening after it. */
function block(text: string, marker: string): string {
	const start = text.indexOf(marker);
	expect(start, marker).toBeGreaterThanOrEqual(0);
	const open = text.indexOf("{", start);
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		if (text[i] === "{") depth++;
		if (text[i] === "}") depth--;
		if (depth === 0) return text.slice(start, i + 1);
	}
	throw new Error(`unclosed block after ${marker}`);
}

describe("Moving Wallpaper stays on this Mac", () => {
	test("nothing the engine restores at launch reaches the network", () => {
		const manager = read("WallpaperManager.swift");
		for (const marker of [
			"private func restoreState()",
			"private func rebuildAllWindows()",
			"private func handleScreenChange()",
			"private func handleSpaceChange()",
			"private func handlePlaybackFailure(",
		]) {
			const body = block(manager, marker);
			expect(body, marker).not.toMatch(
				/playDemo|DemoWallpapers\.download|URLSession/,
			);
		}
		const store = read("WallpaperPersistenceStore.swift");
		expect(store).not.toMatch(/URLSession|DemoWallpapers/);
	});

	test("the engine starts no process", () => {
		const files = readdirSync(wallpaper).filter((n) => n.endsWith(".swift"));
		expect(files.length).toBeGreaterThan(15);
		for (const name of files)
			expect(read(name), name).not.toMatch(/\bProcess\(\)|executableURL/);
	});
});
