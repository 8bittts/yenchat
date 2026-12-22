import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// In Low Power Mode a wallpaper shows its first frame and does not move
// (GIFWallpaperView.loadGIF). The window router loads the GIF and then applies
// the pause, at launch and when a display is connected, so a pause that comes
// right after the load must still leave a picture: the panel is black without
// one. The view is not in a window, so nothing appears on screen.

const root = mkdtempSync(join(tmpdir(), "yen-wallpaper-gif-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("a GIF paused right after its load still shows its first frame", () => {
	const gif = join(root, "one.gif");
	writeFileSync(
		gif,
		Buffer.from(
			"R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
			"base64",
		),
	);
	const main = join(root, "main.swift");
	writeFileSync(
		main,
		`import AppKit
import AVFoundation
@MainActor protocol WallpaperContentView: NSView { var isPlaybackPaused: Bool { get set } }
MainActor.assumeIsolated {
    @MainActor func shows(
        _ pause: @MainActor (GIFWallpaperView) -> Void, _ after: @MainActor (GIFWallpaperView) -> Void
    ) -> Bool {
        let view = GIFWallpaperView(frame: NSRect(x: 0, y: 0, width: 10, height: 10))
        pause(view)
        view.loadGIF(url: URL(filePath: CommandLine.arguments[1]))
        after(view)
        RunLoop.main.run(until: Date().addingTimeInterval(1))
        return view.layer!.sublayers![0].contents != nil
    }
    print("playing", shows({ _ in }, { _ in }))
    print("paused before the load", shows({ $0.isPlaybackPaused = true }, { _ in }))
    print("paused after the load", shows({ _ in }, { $0.isPlaybackPaused = true }))
}
`,
	);
	const binary = join(root, "gif");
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
			join(
				process.cwd(),
				"yen-terminal/overlays/macos/Sources/Features/MovingWallpaper/GIFWallpaperView.swift",
			),
			main,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
	const ran = spawnSync(binary, [gif], { encoding: "utf8" });
	expect(ran.status, ran.stderr).toBe(0);
	expect(ran.stdout.trim().split("\n")).toEqual([
		"playing true",
		"paused before the load true",
		"paused after the load true",
	]);
}, 300_000);
