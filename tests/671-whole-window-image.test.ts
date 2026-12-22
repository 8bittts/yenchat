import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";

// Hosts the shipped wallpaper view with a loader the driver controls, and reads
// the color it draws.

const work = mkdtempSync(join(tmpdir(), "yen-wallpaper-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const source = readFileSync(
	join(
		process.cwd(),
		"yen-terminal/overlays/macos/Sources/Features/Terminal/WholeWindowBackgroundView.swift",
	),
	"utf8",
);
const view = "struct WholeWindowBackgroundView: View";

const driver = `
import AppKit
import SwiftUI

enum TerminalBackgroundImageStore {
    static func normalizedConfigPath(_ path: String) -> String { path }
}

@MainActor
final class TerminalBackgroundImageLoader {
    static let shared = TerminalBackgroundImageLoader()
    /// What each path gives, in order; the last answer stays.
    var answers: [String: [NSColor?]] = [:]
    /// Paths whose first answer waits until the driver lets it go.
    var held: Set<String> = []
    var asked: [String] = []

    func image(at url: URL) async -> NSImage? {
        let name = url.lastPathComponent
        asked.append(name)
        while held.contains(name), !Task.isCancelled { try? await Task.sleep(nanoseconds: 5_000_000) }
        if Task.isCancelled { return nil }
        var list = answers[name] ?? [nil]
        let color = list.removeFirst()
        if !list.isEmpty { answers[name] = list }
        return color.map { color in
            NSImage(size: NSSize(width: 8, height: 8), flipped: false) { color.setFill(); $0.fill(); return true }
        }
    }
}

${view} ${swiftBlock(source, view)}

final class Model: ObservableObject { @Published var path = "" }
struct Host: View {
    @ObservedObject var model: Model
    var body: some View {
        WholeWindowBackgroundView(imagePath: model.path, backgroundColor: .black, backgroundOpacity: 1)
    }
}

@main
struct Driver {
    @MainActor
    static func main() async {
        let folder = CommandLine.arguments[1]
        let loader = TerminalBackgroundImageLoader.shared
        let model = Model()
        let host = NSHostingView(rootView: Host(model: model))
        host.frame = NSRect(x: 0, y: 0, width: 40, height: 40)
        let window = NSWindow(contentRect: host.frame, styleMask: [], backing: .buffered, defer: true)
        window.contentView = host

        func shown() -> String {
            host.layoutSubtreeIfNeeded()
            let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds)!
            host.cacheDisplay(in: host.bounds, to: bitmap)
            let color = bitmap.colorAt(x: 20, y: 20)!.usingColorSpace(.sRGB)!
            return color.redComponent > 0.6 ? "red" : color.blueComponent > 0.6 ? "blue" : "none"
        }
        func wait(for color: String, seconds: Double = 20) async -> String {
            let end = Date().addingTimeInterval(seconds)
            while shown() != color, Date() < end { try? await Task.sleep(nanoseconds: 20_000_000) }
            return shown()
        }
        func settle() async { try? await Task.sleep(nanoseconds: 1_500_000_000) }
        func file(_ name: String) -> String {
            let path = folder + "/" + name
            FileManager.default.createFile(atPath: path, contents: Data([1]))
            return path
        }

        loader.answers = ["red": [.red], "blue": [.blue], "late": [nil, .red]]
        model.path = file("red")
        print("first", await wait(for: "red"))
        model.path = file("blue")
        print("changed", await wait(for: "blue"))
        model.path = ""
        print("cleared", await wait(for: "none"))

        loader.asked = []
        model.path = file("late")
        print("after-a-failed-read", await wait(for: "red"), loader.asked.count)

        loader.asked = []
        model.path = folder + "/missing"
        print("missing", await wait(for: "none"))
        await settle()
        print("missing-reads", loader.asked.count)

        // The path changes while the file that is gone is still being read.
        loader.held = ["gone"]
        model.path = folder + "/gone"
        while !loader.asked.contains("gone") { _ = shown(); try? await Task.sleep(nanoseconds: 5_000_000) }
        model.path = file("blue")
        print("changed-during-a-read", await wait(for: "blue"))
        await settle()
        print("and-stays", shown())

        loader.asked = []
        window.contentView = nil
        await settle()
        print("reads-after-it-left", loader.asked.count)
    }
}
`;

test("the wallpaper follows its path and reads a failed file again", () => {
	const path = join(work, "driver.swift");
	const binary = join(work, "driver");
	writeFileSync(path, driver);
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			...["swiftc", "-parse-as-library", "-swift-version", "5"],
			...["-module-cache-path", join(work, "modules"), "-o", binary, path],
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
	const ran = spawnSync(binary, [work], { encoding: "utf8", timeout: 120_000 });
	expect(ran.status, ran.stderr).toBe(0);
	expect(ran.stdout.trim().split("\n")).toEqual([
		"first red",
		"changed blue",
		"cleared none",
		"after-a-failed-read red 2",
		"missing none",
		"missing-reads 1",
		"changed-during-a-read blue",
		"and-stays blue",
		"reads-after-it-left 0",
	]);
}, 300_000);
