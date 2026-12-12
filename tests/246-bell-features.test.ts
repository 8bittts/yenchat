import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	closeSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	rmSync,
	truncateSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// `bell-features` in config.yen. The engine parses the option and tells the
// app that a pane rang; the app delegate makes the sounds.
const repoRoot = process.cwd();
const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");
const sources = "yen-terminal/overlays/macos/Sources";

/** The body of the app delegate's bell handler, without comments. */
function bellHandler(): string {
	const lines = read(`${sources}/App/AppDelegate.swift`).split("\n");
	const start = lines.findIndex((line) =>
		line.includes("@objc private func yenBellDidRing("),
	);
	expect(start).toBeGreaterThanOrEqual(0);
	const end = lines.findIndex((line, i) => i > start && line === "    }");
	return lines
		.slice(start, end + 1)
		.filter((line) => !line.trim().startsWith("//"))
		.join("\n");
}

/** The statements of the `if` block that tests one bell feature. */
function featureBlock(feature: string): string {
	const body = bellHandler();
	const match = new RegExp(
		`\\n(\\s*)if features\\.contains\\(\\.${feature}\\)[^{]*\\{\\n([\\s\\S]*?)\\n\\1\\}`,
	).exec(body);
	expect(match, feature).not.toBeNull();
	return match?.[2]?.trim() ?? "";
}

/** YEN's managed notification sound waits for this call; a bell feature does not. */
const MANAGED = "UNUserNotificationCenter.current()";

function expectBeforeManagedSound(text: string): void {
	const body = bellHandler();
	expect(body).toContain(text);
	expect(body).toContain(MANAGED);
	expect(body.indexOf(text)).toBeLessThan(body.indexOf(MANAGED));
}

describe("bell-features = system", () => {
	test("plays the macOS alert sound and nothing else", () => {
		expect(featureBlock("system")).toBe("NSSound.beep()");
	});

	test("does not wait for notification access or the managed sound", () => {
		expectBeforeManagedSound("features.contains(.system)");
	});

	test("is in the manual, llms.txt and the owner doc", () => {
		for (const path of [
			"app/docs/docs-client.tsx",
			"public/llms.txt",
			"_docs/13-desktop-features.md",
		]) {
			expect(read(path), path).toContain("bell-features = system");
		}
	});
});

/** 32 MiB, which holds three minutes of CD-quality sound without compression. */
const LARGEST_SOUND = 32 * 1024 * 1024;

/** A WAV file with one silent sample, because `NSSound` starts only from a sound it can decode. */
const SILENCE = Buffer.concat([
	Buffer.from("RIFF\x26\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0", "latin1"),
	Buffer.from("401f0000803e000002001000", "hex"),
	Buffer.from("data\x02\0\0\0\0\0", "latin1"),
]).toString("base64");

/**
 * Compiles the app's own sound source with a small driver and runs it as a
 * command-line program: no app, no window, and no sound, because every file it
 * names is unplayable.
 */
function runBellAudio(root: string, paths: string[]): string[] {
	const driver = join(root, "main.swift");
	writeFileSync(
		driver,
		`import AppKit

setvbuf(stdout, nil, _IOLBF, 0)
for path in CommandLine.arguments.dropFirst() {
    print("data", BellAudioPlayer.soundData(atPath: path)?.count ?? -1)
}
for volume in [Float(0.25), -1, 7, .nan] {
    print("volume", BellAudioPlayer.playbackVolume(volume))
}
@MainActor var reads: [String] = []
let stalled = DispatchSemaphore(value: 0)

/// The first read stalls until two more lines of the main thread have run.
@MainActor func ringThreeTimes() {
    let player = BellAudioPlayer(read: { path in
        let onMain = Thread.isMainThread
        if path == "first" { stalled.wait() }
        Task { @MainActor in reads.append("\\(path) \\(onMain)") }
        return Data("not a sound".utf8)
    })
    player.play(path: "first", volume: 1)
    player.play(path: "second", volume: 1)
    stalled.signal()
    let deadline = Date(timeIntervalSinceNow: 30)
    while reads.isEmpty, Date() < deadline {
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.02))
    }
    while reads.count < 2, Date() < deadline {
        player.play(path: "third", volume: 1)
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.02))
    }
    for read in reads.prefix(2) { print("read", read) }
}

MainActor.assumeIsolated { ringThreeTimes() }

/// A sound that counts as playing until the program ends; nothing plays it.
final class EndlessSound: NSSound {
    @MainActor static var started = 0
    override var isPlaying: Bool { true }
    override func play() -> Bool {
        MainActor.assumeIsolated { EndlessSound.started += 1 }
        return true
    }
}

/// The engine passes on up to ten bells a second, each with its own copy of the file.
@MainActor func ringWhileSoundsPlay() {
    var readsDone = 0
    let player = BellAudioPlayer(
        read: { _ in Task { @MainActor in readsDone += 1 }; return Data(base64Encoded: "${SILENCE}") },
        sound: { EndlessSound(data: $0) }
    )
    let deadline = Date(timeIntervalSinceNow: 2)
    while Date() < deadline {
        player.play(path: "bell", volume: 0)
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.01))
    }
    print("started", EndlessSound.started, "reads", readsDone)
}

MainActor.assumeIsolated { ringWhileSoundsPlay() }
print("end")
`,
		"utf8",
	);
	const binary = join(root, "bell-audio");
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
			join(repoRoot, sources, "Helpers/NotificationSoundManager.swift"),
			driver,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
	// A blocked read would hold the program, so a time limit ends it.
	const ran = spawnSync(binary, paths, { encoding: "utf8", timeout: 60_000 });
	expect(ran.status, `${ran.stdout}${ran.stderr}`).toBe(0);
	return ran.stdout.trim().split("\n");
}

describe("bell-features = audio", () => {
	test("plays bell-audio-path at bell-audio-volume", () => {
		const block = featureBlock("audio");

		expect(bellHandler()).toMatch(
			/if features\.contains\(\.audio\), let path = yen\.config\.bellAudioPath\?\.path \{/,
		);
		expect(block).toBe(
			"BellAudioPlayer.shared.play(path: path, volume: yen.config.bellAudioVolume)",
		);
	});

	test("does not wait for notification access or the managed sound", () => {
		expectBeforeManagedSound("features.contains(.audio)");
	});

	test("a file that is missing, unreadable or no file at all neither blocks nor ends the app", () => {
		const root = mkdtempSync(join(tmpdir(), "yen-bell-audio-"));
		let writer: number | undefined;
		try {
			const at = (name: string) => join(root, name);
			writeFileSync(at("sound"), "12345", "utf8");
			writeFileSync(at("empty"), "", "utf8");
			// Sparse files: the size counts, and they take no disk.
			for (const [name, size] of [
				["largest", LARGEST_SOUND],
				["too-large", LARGEST_SOUND + 1],
			] as const) {
				writeFileSync(at(name), "", "utf8");
				truncateSync(at(name), size);
			}
			writeFileSync(at("private"), "12345", "utf8");
			chmodSync(at("private"), 0o000);
			mkdirSync(at("folder"));
			// Opening a pipe nobody writes to blocks a plain read for good.
			for (const pipe of ["pipe", "full-pipe"]) {
				expect(spawnSync("/usr/bin/mkfifo", [at(pipe)]).status).toBe(0);
			}
			writer = openSync(at("full-pipe"), "r+");
			writeSync(writer, "12345");

			const lines = runBellAudio(
				root,
				[
					...["sound", "empty", "private", "folder"],
					...["pipe", "full-pipe", "missing"],
					...["largest", "too-large"],
				]
					.map(at)
					.concat("/dev/zero"),
			);

			expect(lines).toEqual([
				"data 5",
				"data -1",
				"data -1",
				"data -1",
				"data -1",
				"data -1",
				"data -1",
				`data ${LARGEST_SOUND}`,
				"data -1",
				"data -1",
				"volume 0.25",
				"volume 0.0",
				"volume 1.0",
				"volume 0.5",
				// The read leaves the main thread, and a bell that rings during a
				// read starts no second one.
				"read first false",
				"read third false",
				// A program that rings all the time cannot fill the memory.
				"started 8 reads 8",
				"end",
			]);
		} finally {
			if (writer !== undefined) closeSync(writer);
			rmSync(root, { force: true, recursive: true });
		}
	}, 180_000);

	test("is in the manual, llms.txt and the owner doc", () => {
		for (const path of [
			"app/docs/docs-client.tsx",
			"public/llms.txt",
			"_docs/13-desktop-features.md",
		]) {
			for (const option of [
				"bell-features = audio",
				"bell-audio-path",
				"bell-audio-volume",
			]) {
				expect(read(path), path).toContain(option);
			}
		}
	});
});
