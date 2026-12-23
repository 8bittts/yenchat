import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { SwiftProgram } from "./fixtures/swift-program";

// Runs the 2 views that play a wallpaper, in no window and without sound.
//
// GIF: in Low Power Mode a wallpaper shows 1 frame and does not move. The window
// router loads the GIF and then applies the pause, so a pause right after the
// load must still leave a picture: the panel is black without one.
//
// Video: 1 display plays the sound, and a display whose file has none is passed
// over (WallpaperWindowRouter.updateSound). A muted player that plays an audio
// track keeps the Mac's speaker running, so a muted view must play none.

const wallpaper =
	"yen-terminal/overlays/macos/Sources/Features/MovingWallpaper";
const program = new SwiftProgram(
	["GIFWallpaperView", "VideoWallpaperView", "Log"].map(
		(name) => `${wallpaper}/${name}.swift`,
	),
	() => `
import AppKit
import AVFoundation
import ImageIO
@MainActor protocol WallpaperContentView: NSView { var isPlaybackPaused: Bool { get set } }

/// Runs the main thread until the condition holds, for 30 seconds at most.
@MainActor func wait(until holds: () -> Bool) {
    let end = Date() + 30
    while !holds(), Date() < end { RunLoop.main.run(until: Date() + 0.01) }
}

/// A black and a white frame of 0.05 seconds each.
func writeGIF(_ file: URL) {
    let writer = CGImageDestinationCreateWithURL(file as CFURL, "com.compuserve.gif" as CFString, 2, nil)!
    for gray in [0.0, 1.0] {
        let context = CGContext(
            data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.setFillColor(gray: gray, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: 1, height: 1))
        CGImageDestinationAddImage(
            writer, context.makeImage()!,
            [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFUnclampedDelayTime: 0.05]] as CFDictionary)
    }
    CGImageDestinationFinalize(writer)
}

@MainActor final class GIF {
    let view = GIFWallpaperView(frame: NSRect(x: 0, y: 0, width: 10, height: 10))
    var frame: AnyObject? { view.layer!.sublayers![0].contents as AnyObject? }
    /// Whether another frame follows within 30 seconds, twice.
    func moves() -> Bool {
        for _ in 1...2 {
            let shown = frame
            wait { frame !== shown }
            if frame === shown { return false }
        }
        return true
    }
    /// The frames that follow in 1 second. A pause lets the frame in work through.
    func framesInASecond() -> Int {
        var shown = frame, count = 0
        let end = Date() + 1
        while Date() < end {
            RunLoop.main.run(until: Date() + 0.01)
            if frame !== shown { (shown, count) = (frame, count + 1) }
        }
        return count
    }
}

MainActor.assumeIsolated {
    let files = CommandLine.arguments.dropFirst(2).map { URL(filePath: $0) }
    switch CommandLine.arguments[1] {
    case "gif":
        writeGIF(files[0])
        let gif = GIF()
        gif.view.loadGIF(url: files[0])
        print("plays", gif.moves())
        gif.view.isPlaybackPaused = true
        print("stands still while paused", gif.framesInASecond() <= 1)
        gif.view.isPlaybackPaused = false
        print("plays after a resume", gif.moves())
        for pausesFirst in [true, false] {
            let gif = GIF()
            if pausesFirst { gif.view.isPlaybackPaused = true }
            gif.view.loadGIF(url: files[0])
            gif.view.isPlaybackPaused = true
            wait { gif.frame != nil }
            print("paused", pausesFirst ? "before" : "after", "the load: a frame", gif.frame != nil, "that stands still", gif.framesInASecond() == 0)
        }
    default:
        for file in files {
            let view = VideoWallpaperView(frame: .zero)
            var silent = 0
            view.onSilent = { silent += 1 }
            view.loadVideo(url: file)
            @MainActor func items() -> [AVPlayerItem] {
                ((view.layer as! AVPlayerLayer).player as? AVQueuePlayer)?.items() ?? []
            }
            /// Whether each audio track of the player is on.
            @MainActor func audio() -> Set<Bool> {
                Set(items().flatMap(\\.tracks).filter { $0.assetTrack?.mediaType == .audio }.map(\\.isEnabled))
            }
            // The player loops over copies of the item. A copy turns its audio track on when it is ready.
            wait { silent > 0 || items().filter { $0.status == .readyToPlay }.count > 1 }
            wait { !audio().contains(true) }
            print(file.lastPathComponent, "has sound", view.hasSound, "told", silent, "plays while muted", audio().contains(true))
            guard view.hasSound else { continue }
            // Paused, so the speaker stays quiet here too.
            view.isPlaybackPaused = true
            view.isMuted = false
            print("plays with sound", audio() == [true])
            view.removeFromSuperview()
        }
    }
}
`,
);

const run = (...args: string[]) => program.run(args).trim().split("\n");

test("a paused GIF shows a frame, also right after its load, and does not move", () => {
	expect(run("gif", join(program.root, "two.gif"))).toEqual([
		"plays true",
		"stands still while paused true",
		"plays after a resume true",
		"paused before the load: a frame true that stands still true",
		"paused after the load: a frame true that stands still true",
	]);
}, 180_000);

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
	const file = (name: string) => join(program.root, name);
	writeFileSync(file("sound.wav"), wav());
	writeFileSync(file("broken.mp4"), "not a video");
	expect(
		run(
			"video",
			file("sound.wav"),
			join(process.cwd(), "public/videos/test-01.mp4"),
			file("missing.mp4"),
			file("broken.mp4"),
		),
	).toEqual([
		"sound.wav has sound true told 0 plays while muted false",
		"plays with sound true",
		"test-01.mp4 has sound false told 1 plays while muted false",
		"missing.mp4 has sound false told 1 plays while muted false",
		"broken.mp4 has sound false told 1 plays while muted false",
	]);
}, 180_000);
