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

test("a paused GIF shows a frame, also right after its load, and does not move", () => {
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
import ImageIO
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
    /// A GIF of 2 frames, 0.05 seconds each. Whether its picture changes in the second after the change settled.
    @MainActor func moves(_ change: @MainActor (GIFWallpaperView) -> Void) -> Bool {
        let file = URL(filePath: CommandLine.arguments[1] + ".two.gif")
        let writer = CGImageDestinationCreateWithURL(file as CFURL, "com.compuserve.gif" as CFString, 2, nil)!
        for gray in [0.0, 1.0] {
            let context = CGContext(data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 0,
                                    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            context.setFillColor(gray: gray, alpha: 1)
            context.fill(CGRect(x: 0, y: 0, width: 1, height: 1))
            CGImageDestinationAddImage(writer, context.makeImage()!,
                [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFUnclampedDelayTime: 0.05]] as CFDictionary)
        }
        CGImageDestinationFinalize(writer)
        let view = GIFWallpaperView(frame: NSRect(x: 0, y: 0, width: 10, height: 10))
        view.loadGIF(url: file)
        RunLoop.main.run(until: Date().addingTimeInterval(1))
        change(view)
        RunLoop.main.run(until: Date().addingTimeInterval(1))
        var frames: [ObjectIdentifier] = []
        for _ in 0..<20 {
            RunLoop.main.run(until: Date().addingTimeInterval(0.05))
            let frame = ObjectIdentifier(view.layer!.sublayers![0].contents as AnyObject)
            if frames.last != frame { frames.append(frame) }
        }
        return frames.count > 1
    }
    print("moves while playing", moves { _ in })
    print("moves while paused", moves { $0.isPlaybackPaused = true })
    print("moves after a resume", moves { $0.isPlaybackPaused = true; $0.isPlaybackPaused = false })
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
		"moves while playing true",
		"moves while paused false",
		"moves after a resume true",
		"playing true",
		"paused before the load true",
		"paused after the load true",
	]);
}, 300_000);
