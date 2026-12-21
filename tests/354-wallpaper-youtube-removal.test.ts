import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Version 2.000 removes the moving wallpaper's YouTube source (the 2.000 trim
// list); local files, Photos and Demo stay. These contracts read the overlay
// sources and the scripts: YEN no longer downloads or runs yt-dlp, the Settings
// grid has no YouTube button, a saved YouTube wallpaper loads as no wallpaper,
// the cache cleanup deletes the cached YouTube videos and the yt-dlp binary and
// nothing else, and the reference pipeline deletes the stale copies.
// A Bun scan cannot run the decoder, so WallpaperRetiredYouTubeTests proves the
// decode and the cleanup natively; this file checks that it exists and runs.

const repoRoot = process.cwd();
const macos = join(repoRoot, "yen-terminal/overlays/macos");
const wallpaper = join(macos, "Sources/Features/MovingWallpaper");

/** Every overlay file the removal deletes, as a path under `yen-terminal/overlays/`. */
const REMOVED_FILES = [
	...[
		"AsyncSerialGate",
		"MenuBarLabelFormatter",
		"YTDLPInstaller",
		"YouTubeDownloader",
		"YouTubeStreamMerger",
		"YouTubeURLParser",
	].map((name) => `macos/Sources/Features/MovingWallpaper/${name}.swift`),
	"macos/Tests/MovingWallpaper/YouTubeDownloaderTests.swift",
];

/** Text no overlay Swift source may hold once the YouTube source is gone. */
const FORBIDDEN_TEXT: [RegExp, string][] = [
	[/\bYouTube(?:Downloader|StreamMerger|URLParser)\b/, "a YouTube source type"],
	[/\bYTDLPInstaller\b/, "the yt-dlp installer"],
	[/yt-dlp\/releases/, "the yt-dlp download URL"],
	[
		/\b(?:pasteYouTube|setYouTubeWallpaper|promptForYouTubeURL)\b/,
		"a YouTube action",
	],
	[/"YouTube URL/, "the YouTube button or prompt"],
	[/\byoutubeOrigin\b/, "a YouTube origin on a wallpaper entry"],
	[
		/\bWallpaperRedownloadRequest\b|\bneedsRedownload\b/,
		"a YouTube redownload",
	],
	[/\bAsyncSerialGate\b/, "the download gate"],
	[/\bvar youtubeURL\b/, "a YouTube link on a saved record"],
	[/DemoFallback/, "a replacement clip for a saved YouTube wallpaper"],
];

function swiftSources(dir: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) Object.assign(out, swiftSources(full));
		else if (entry.name.endsWith(".swift"))
			out[full.slice(macos.length + 1)] = readFileSync(full, "utf8");
	}
	return out;
}

function read(rel: string): string {
	return readFileSync(join(repoRoot, rel), "utf8");
}

function retiredPaths(group: string): string[] {
	return read("scripts/lib/overlay-data/retired-paths.tsv")
		.trim()
		.split("\n")
		.map((row) => row.split("\t"))
		.filter(([g]) => g === group)
		.map(([, path]) => path ?? "");
}

/** The body of `static func <name>(` up to the closing brace at its indent. */
function staticFunction(source: string, name: string): string {
	const start = source.indexOf(`static func ${name}(`);
	expect(start, `static func ${name} is declared`).toBeGreaterThanOrEqual(0);
	return source.slice(start, source.indexOf("\n    }\n", start));
}

describe("Moving wallpaper: the YouTube source is removed", () => {
	const sources = swiftSources(macos);

	test("the scan has a file set", () => {
		expect(Object.keys(sources).length).toBeGreaterThan(300);
		expect(
			Object.keys(sources).filter((p) => p.includes("/MovingWallpaper/"))
				.length,
		).toBeGreaterThan(15);
	});

	test("no overlay Swift source holds a YouTube download, action, button or entry field", () => {
		const hits: string[] = [];
		for (const [path, text] of Object.entries(sources)) {
			text.split("\n").forEach((line, index) => {
				for (const [pattern, label] of FORBIDDEN_TEXT) {
					if (pattern.test(line)) hits.push(`${path}:${index + 1} ${label}`);
				}
			});
		}
		expect(hits).toEqual([]);
	});

	test("every removed overlay file is gone", () => {
		expect(
			REMOVED_FILES.filter((rel) =>
				existsSync(join(repoRoot, "yen-terminal/overlays", rel)),
			),
		).toEqual([]);
	});

	test("the wallpaper engine starts no process", () => {
		for (const name of readdirSync(wallpaper)) {
			const text = readFileSync(join(wallpaper, name), "utf8");
			expect(text, name).not.toMatch(/\bProcess\(\)|executableURL/);
		}
	});

	test("the Settings grid offers Demo, files and Photos, and no YouTube", () => {
		const extras = read(
			"yen-terminal/overlays/macos/Sources/Features/Settings/DesktopExtras.swift",
		);
		const titles = Array.from(
			extras.matchAll(/command\("([^"]+)"/g),
			(m) => m[1],
		);
		// Remove sits beside the file it removes (tests/417).
		expect(titles).toEqual([
			"Demo",
			"Choose File…",
			"From Photos…",
			"Shuffle Photos",
		]);
		expect(extras).toContain('Button("Remove")');
		expect(extras).not.toMatch(/YouTube|Downloading…|cancelDownload/);
	});

	test("a saved YouTube wallpaper does not load, tested natively", () => {
		const store = readFileSync(
			join(wallpaper, "WallpaperPersistenceStore.swift"),
			"utf8",
		);
		const decoder = store.slice(
			store.indexOf("init?(plistObject: [String: Any])"),
			store.indexOf("func plistObject()"),
		);
		// The store reads only the keys it writes, so a 1.313 record with
		// `youtubeURL` is not one of its records (tests/418).
		expect(decoder).toContain("Set(plistObject.keys).isSubset(of: Self.keys)");
		expect(store).not.toMatch(/"youtubeURL"/);

		const rel = "Tests/MovingWallpaper/WallpaperRetiredYouTubeTests.swift";
		expect(existsSync(join(macos, rel))).toBe(true);
		const swiftTest = readFileSync(join(macos, rel), "utf8");
		expect(swiftTest).toContain("struct WallpaperRetiredYouTubeTests {");
		for (const name of [
			"aSavedYouTubeWallpaperLoadsAsNoWallpaper",
			"cleanupDeletesTheYouTubeCacheAndYTDLPAndNothingElse",
		]) {
			expect(swiftTest).toContain(`func ${name}(`);
		}
		const smoke = read("scripts/native/01-macos-smoke.sh");
		expect(smoke).toContain(
			"-only-testing:YENTests/WallpaperRetiredYouTubeTests",
		);
		expect(smoke).not.toContain("YouTubeDownloaderTests");
	});

	test("the cache cleanup deletes the YouTube cache and yt-dlp, and nothing else", () => {
		const janitor = readFileSync(join(wallpaper, "CacheJanitor.swift"), "utf8");
		expect(janitor).not.toMatch(/enforceBudget|enforceDefaultPolicies/);
		const body = staticFunction(janitor, "removeRetiredYouTubeFiles");
		expect(body).toContain("MovingWallpaperPaths.youtubeCache");
		expect(body).toContain("MovingWallpaperPaths.ytdlpBinary");
		expect(body.match(/removeItem\(/g)?.length).toBe(2);
		const paths = readFileSync(join(wallpaper, "AppPaths.swift"), "utf8");
		expect(paths).toContain(
			'appending(path: "YouTube", directoryHint: .isDirectory)',
		);
		expect(paths).toContain(
			'appending(path: "yt-dlp", directoryHint: .notDirectory)',
		);
		const controls = readFileSync(
			join(wallpaper, "WallpaperControls.swift"),
			"utf8",
		);
		expect(controls).toContain("CacheJanitor.removeRetiredYouTubeFiles()");
	});

	test("the reference pipeline deletes the stale copy of every removed overlay file", () => {
		expect(retiredPaths("wallpaper-youtube").sort()).toEqual(
			REMOVED_FILES.map((rel) => `ghostty/${rel}`).sort(),
		);
		expect(read("scripts/lib/overlay-phases/06-copy.sh")).toMatch(
			/^remove_overlay_retired_files wallpaper-youtube$/m,
		);
	});
});
