import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// One display plays the wallpaper's sound, and a display whose file has none is
// passed over (WallpaperWindowRouter.updateSound). This runs the real player
// view, muted and in no window, to prove that it finds out. A muted player that
// plays an audio track keeps the Mac's speaker running, so a muted view must
// play none.

const root = mkdtempSync(join(tmpdir(), "yen-wallpaper-sound-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** One second of silence: a file with an audio track. */
function wav(): Buffer {
	const samples = Buffer.alloc(16_000);
	const header = Buffer.alloc(44);
	header.write("RIFF", 0);
	header.writeUInt32LE(36 + samples.length, 4);
	header.write("WAVEfmt ", 8);
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20);
	header.writeUInt16LE(1, 22);
	header.writeUInt32LE(8_000, 24);
	header.writeUInt32LE(16_000, 28);
	header.writeUInt16LE(2, 32);
	header.writeUInt16LE(16, 34);
	header.write("data", 36);
	header.writeUInt32LE(samples.length, 40);
	return Buffer.concat([header, samples]);
}

test("a video without an audio track, and one that cannot play, have no sound; a muted one plays no audio track", () => {
	const sources = join(
		process.cwd(),
		"yen-terminal/overlays/macos/Sources/Features/MovingWallpaper",
	);
	const main = join(root, "main.swift");
	writeFileSync(
		main,
		`import AppKit
import AVFoundation
@MainActor protocol WallpaperContentView: NSView { var isPlaybackPaused: Bool { get set } }
MainActor.assumeIsolated {
    for path in CommandLine.arguments.dropFirst() {
        let view = VideoWallpaperView(frame: .zero)
        var silent = 0
        view.onSilent = { silent += 1 }
        view.loadVideo(url: URL(filePath: path))
        RunLoop.main.run(until: Date().addingTimeInterval(2))
        print(view.hasSound, silent)
        let player = (view.layer as! AVPlayerLayer).player as? AVQueuePlayer
        @MainActor func audio() -> [Bool] {
            Set(player?.items().flatMap(\\.tracks).filter { $0.assetTrack?.mediaType == .audio }.map(\\.isEnabled) ?? []).sorted { !$0 && $1 }
        }
        print("audio tracks on while muted", audio())
        // Paused, so the speaker stays quiet here too.
        view.isPlaybackPaused = true
        view.isMuted = false
        print("audio tracks on with sound", audio())
        view.removeFromSuperview()
    }
}
`,
	);
	const binary = join(root, "sound");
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
			join(sources, "VideoWallpaperView.swift"),
			join(sources, "Log.swift"),
			main,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
	const withSound = join(root, "sound.wav");
	writeFileSync(withSound, wav());
	const ran = spawnSync(
		binary,
		[
			withSound,
			join(process.cwd(), "public/videos/test-01.mp4"),
			join(root, "missing.mp4"),
		],
		{ encoding: "utf8" },
	);
	expect(ran.status, ran.stderr).toBe(0);
	expect(ran.stdout.trim().split("\n")).toEqual([
		"true 0",
		"audio tracks on while muted [false]",
		"audio tracks on with sound [true]",
		"false 1",
		"audio tracks on while muted []",
		"audio tracks on with sound []",
		"false 1",
		"audio tracks on while muted []",
		"audio tracks on with sound []",
	]);
}, 300_000);
