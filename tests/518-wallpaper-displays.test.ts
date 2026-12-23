import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs the real wallpaper manager, state, store and window router against
// displays described in the driver. The panels, the players and `NSScreen` are
// stand-ins, so no window opens and no display is touched.
//
// The displays behave as macOS was seen to: a display that is connected again
// can have a new number and new Space ids, and a number with no display
// has no UUID.

const macos = join(process.cwd(), "yen-terminal/overlays/macos/Sources");
const wallpaper = join(macos, "Features/MovingWallpaper");
const root = mkdtempSync(join(tmpdir(), "yen-wallpaper-displays-"));
const binary = join(root, "displays");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const driver = `
import AppKit
import CoreMedia

final class NSScreen {
    static var screens: [NSScreen] { World.displays.map(NSScreen.init) }
    let displayID: CGDirectDisplayID?
    let displayUUID: UUID?
    let frame: NSRect
    init(_ display: Display) { displayID = display.id; displayUUID = display.uuid; frame = display.frame }
}

struct Display {
    var name: String
    var id: CGDirectDisplayID
    var frame: NSRect
    /// Space ids; a full-screen app's Space is negative.
    var spaces: [Int]
    var current: Int
    var reportsUUID = true
    /// The same name always gives the same UUID.
    var uuid: UUID? {
        guard reportsUUID else { return nil }
        return UUID(uuidString: "00000000-0000-4000-8000-" + String(format: "%012x", name.utf8.reduce(0) { $0 * 31 % 0xffff + Int($1) }))
    }
}

@MainActor enum World {
    nonisolated(unsafe) static var displays: [Display] = []
    /// The display that shows the Settings window; none while it is closed.
    static var settings: String?
    /// No video loads while the drive that holds the files is out.
    static var driveIsOut = false
    static func snapshot() -> ManagedDisplaySpacesSnapshot {
        func space(_ id: Int) -> [String: Any] {
            ["id64": NSNumber(value: abs(id)), "type": NSNumber(value: id < 0 ? 4 : 0)]
        }
        return ManagedDisplaySpacesSnapshot(rawEntries: displays.filter(\\.reportsUUID).map {
            ["Display Identifier": $0.uuid!.uuidString, "Current Space": space($0.current), "Spaces": $0.spaces.map(space)]
        })
    }
}

@MainActor protocol WallpaperContentView: NSView { var isPlaybackPaused: Bool { get set } }
@MainActor class Content: NSView, WallpaperContentView {
    var isPlaybackPaused = false
    var isMuted = true
    var onFailure: ((URL, String) -> Void)?
}
final class VideoWallpaperView: Content {
    var hasSound = true
    var onSilent: (() -> Void)?
    private(set) var plays = false
    func loadVideo(url: URL, resumeTime: CMTime?) {
        guard !World.driveIsOut else { onFailure?(url, "The wallpaper file is missing."); return }
        plays = true
        guard url.lastPathComponent.hasPrefix("silent") else { return }
        DispatchQueue.main.async { self.hasSound = false; self.onSilent?() }
    }
}
final class GIFWallpaperView: Content { func loadGIF(url: URL) {} }

@MainActor final class WallpaperWindowController {
    static var open: [WallpaperWindowController] = []
    var frame: NSRect
    var currentURL: URL?
    var content: Content?
    var suspended = false
    var playbackTime: CMTime? { nil }
    init(screen: NSScreen) { frame = screen.frame; Self.open.append(self) }
    func show(_ view: any WallpaperContentView, url: URL) { content = view as? Content; currentURL = url }
    var hasSound: Bool { (content as? VideoWallpaperView)?.hasSound ?? false }
    func setMuted(_ muted: Bool) { content?.isMuted = muted }
    func setPowerSuspended(_ suspended: Bool) { self.suspended = suspended }
    func reposition(to screen: NSScreen) { frame = screen.frame }
    func close() { Self.open.removeAll { $0 === self } }
}

enum DemoWallpapers {
    enum Outcome { case video(URL); case failed(String) }
    static func next<G: RandomNumberGenerator>(after current: String?, using generator: inout G) -> String { "demo" }
    static func cachedURL(_ name: String) -> URL? { nil }
    static func download(_ name: String) async -> Outcome {
        try? await Task.sleep(for: .milliseconds(20))
        return .video(URL(filePath: "/demo.gif"))
    }
}
enum PhotosFailure: Equatable { case accessDenied; var message: String { "" } }
enum PhotosOutcome { case video(URL); case failed(PhotosFailure) }
enum PhotosService {
    static func shuffle() async -> PhotosOutcome { .failed(.accessDenied) }
    static func copy(_ pick: NSItemProvider) async -> PhotosOutcome {
        try? await Task.sleep(for: .milliseconds(20))
        return .video(URL(filePath: "/picked.gif"))
    }
}
enum WallpaperPresentation { static func announce(_ message: String) {} }

let builtIn = Display(name: "BUILT-IN", id: 1, frame: NSRect(x: 0, y: 0, width: 1800, height: 1169), spaces: [1], current: 1)
let external = Display(name: "EXTERNAL", id: 5, frame: NSRect(x: -1920, y: 54, width: 1920, height: 1080), spaces: [709], current: 709)
let folder = URL(filePath: CommandLine.arguments[2])

@MainActor final class App {
    let suite: String
    var manager: WallpaperManager!
    init(_ displays: [Display]) {
        suite = folder.appending(path: "defaults-" + UUID().uuidString).path
        World.displays = displays
        launch()
    }
    func launch() {
        manager = WallpaperManager(
            persistenceStore: WallpaperPersistenceStore(userDefaults: UserDefaults(suiteName: suite)!),
            spacesSnapshot: { World.snapshot() },
            settingsScreen: { World.displays.first { $0.name == World.settings }.map(NSScreen.init) }
        )
    }
    func quit() { manager.tearDown(); manager = nil }
    func file(_ name: String, _ type: String) -> URL {
        let url = folder.appending(path: name + "." + type)
        try! Data().write(to: url)
        return url
    }
    func pick(_ name: String, _ type: String = "gif") { manager.setWallpaper(url: file(name, type)) }
    /// The displays whose player is not muted, once every load ended.
    func hear(_ step: String) {
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        let heard = World.displays.filter { display in
            WallpaperWindowController.open.contains { $0.frame == display.frame && $0.content?.isMuted == false }
        }
        print(step + ": " + (heard.isEmpty ? "none" : heard.map(\\.name).joined(separator: "+")))
    }
    /// Per Desktop: choose a file on each display, with Settings there.
    func pick(_ name: String, _ type: String = "gif", on displays: [Display]) {
        for display in displays { World.settings = display.name; pick(name, type) }
        World.settings = nil
    }
    func displays(_ displays: [Display]) {
        World.displays = displays
        NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
    }
    func spaces(_ displays: [Display]) {
        World.displays = displays
        NSWorkspace.shared.notificationCenter.post(name: NSWorkspace.activeSpaceDidChangeNotification, object: nil)
    }
    /// The file on each connected display, read from the open panels' frames.
    func show(_ step: String) {
        let shown = World.displays.map { display in
            let files = WallpaperWindowController.open.filter { $0.frame == display.frame }
                .map { $0.currentURL!.deletingPathExtension().lastPathComponent }
            return display.name + "=" + (files.isEmpty ? "none" : files.joined(separator: "+"))
        }
        print(step + ": " + shown.joined(separator: " ") + " panels=\\(WallpaperWindowController.open.count)")
    }
}

func with(_ display: Display, id: CGDirectDisplayID? = nil, spaces: [Int]? = nil, current: Int? = nil) -> Display {
    var copy = display
    if let id { copy.id = id }
    if let spaces { copy.spaces = spaces; copy.current = spaces[0] }
    if let current { copy.current = current }
    return copy
}

MainActor.assumeIsolated {
    let app = App([builtIn, external])
    switch CommandLine.arguments[1] {
    case "all-replug":
        app.pick("a"); app.show("set")
        app.displays([builtIn]); app.show("unplugged")
        var nameless = external; nameless.reportsUUID = false
        app.displays([builtIn, nameless]); app.show("plugged in without a UUID")
        app.displays([builtIn, with(external, id: 6, spaces: [801])]); app.show("plugged in")
        app.quit()
        World.displays = [builtIn]; app.launch(); app.show("launched without it")
        app.displays([with(external, id: 7, spaces: [900]), builtIn]); app.show("connected")
        app.manager.togglePause(); app.show("paused")
        app.displays([builtIn]); app.displays([builtIn, external]); app.show("replugged while paused")
        app.manager.togglePause(); app.show("resumed")
    case "number-changed":
        app.pick("a"); app.manager.togglePerDesktop(); app.show("set")
        app.displays([builtIn])
        app.displays([builtIn, with(external, id: 6)]); app.show("plugged in")
        app.quit(); app.launch(); app.show("relaunched")
    case "saved-while-unplugged":
        app.pick("a"); app.manager.togglePerDesktop()
        app.displays([builtIn]); app.manager.toggleMute(); app.quit()
        World.displays = [builtIn, with(external, id: 6)]
        app.launch(); app.show("relaunched")
    case "another-display":
        app.pick("a"); app.manager.togglePerDesktop(); app.quit()
        var other = with(external, spaces: [40]); other.name = "OTHER"
        World.displays = [builtIn, other]; app.launch(); app.show("launched with another display")
        app.quit()
        World.displays = [builtIn, with(external, id: 6)]; app.launch(); app.show("launched with the first again")
    case "no-uuid":
        app.pick("a"); app.manager.togglePerDesktop(); app.quit()
        var nameless = with(external, spaces: [40]); nameless.name = "NO-UUID"; nameless.reportsUUID = false
        World.displays = [builtIn, nameless]; app.launch(); app.show("launched")
        app.pick("b"); app.manager.toggleMute()
        app.displays([builtIn, with(external, id: 6)]); app.show("the first display is back")
    case "buttons":
        app.manager.togglePerDesktop()
        var refreshes = 0
        app.manager.onChange = { refreshes += 1 }
        @MainActor func state(_ step: String) { app.show(step); print("showing", app.manager.controlsState.fileName ?? "nothing") }
        app.pick("a"); state("Settings closed")
        World.settings = "EXTERNAL"; refreshes = 0
        NotificationCenter.default.post(name: NSWindow.didChangeScreenNotification, object: nil)
        print("row refreshed", refreshes > 0)
        state("Settings on the other display")
        app.pick("b"); state("chosen there")
        app.manager.clearCurrentWallpaper(); state("removed there")
        app.pick("b"); app.manager.togglePerDesktop(); state("one for all")
    case "demo":
        app.manager.togglePerDesktop()
        World.settings = "EXTERNAL"; app.manager.playDemo(); World.settings = nil
        RunLoop.main.run(until: Date().addingTimeInterval(0.1)); app.show("Settings closed during the download")
        World.settings = "EXTERNAL"; app.manager.playDemo()
        app.displays([builtIn]); World.settings = nil
        RunLoop.main.run(until: Date().addingTimeInterval(0.1)); app.show("display unplugged during the download")
    case "photos":
        let one = with(builtIn, spaces: [1, 2]), two = with(one, current: 2)
        app.manager.togglePerDesktop(); World.settings = "BUILT-IN"
        @MainActor func copy(from start: Display, to end: Display) {
            app.spaces([start, external])
            app.manager.setPhotosPick(NSItemProvider(), on: app.manager.controlsDisplay)
            app.spaces([end, external])
            RunLoop.main.run(until: Date().addingTimeInterval(0.1))
        }
        app.spaces([two, external]); app.pick("b")
        copy(from: one, to: two); app.show("on desktop 2 after the copy")
        app.spaces([one, external]); app.show("back on desktop 1")
        app.manager.clearCurrentWallpaper()
        copy(from: two, to: with(builtIn, spaces: [1])); app.show("desktop 2 closed during the copy")
    case "full-screen":
        app.pick("a"); app.manager.togglePerDesktop()
        app.spaces([builtIn, with(external, spaces: [709, -850], current: -850)])
        app.pick("b", on: [external])
        app.spaces([builtIn, external]); app.show("full screen closed")
    case "full-screen-scope":
        app.pick("a")
        app.spaces([builtIn, with(external, spaces: [709, -850], current: -850)])
        app.manager.togglePerDesktop()
        app.spaces([builtIn, with(external, spaces: [709, -850], current: 709)]); app.show("beside the full-screen app")
    case "sound":
        app.pick("a", "mp4"); app.hear("muted")
        app.manager.toggleMute(); app.hear("on")
        app.displays([external, builtIn]); app.hear("main display changed")
        app.displays([builtIn]); app.hear("main display unplugged")
        app.displays([builtIn, external]); app.hear("plugged in")
        app.manager.togglePause(); app.manager.togglePause(); app.hear("resumed")
        app.manager.toggleMute(); app.hear("off")
    case "sound-elsewhere":
        // A desktop on each display, so each one can have its own wallpaper.
        app.pick("a", "mp4"); app.manager.togglePerDesktop(); app.manager.toggleMute()
        let away = with(external, spaces: [709, 710], current: 710)
        app.spaces([away, builtIn]); app.hear("main display has none")
        app.spaces([with(away, current: 709), builtIn]); app.hear("main display has one")
        app.pick("silent", "mp4", on: [external, builtIn]); app.hear("no display has sound")
        app.manager.togglePerDesktop(); app.pick("a"); app.hear("a GIF")
    case "sound-silent":
        app.pick("silent", "mp4"); app.manager.togglePerDesktop(); app.manager.toggleMute()
        app.displays([builtIn, with(external, spaces: [709, 710], current: 710)])
        app.pick("a", "mp4", on: [builtIn, external]); app.hear("both have sound")
        app.spaces([builtIn, with(external, spaces: [709, 710], current: 709)]); app.hear("the other is silent")
        app.displays([with(external, spaces: [709, 710], current: 709), builtIn]); app.hear("the main one is silent")
    case "picked-again":
        @MainActor func state(_ step: String) {
            let playing = WallpaperWindowController.open.filter { ($0.content as? VideoWallpaperView)?.plays == true }.count
            print(step + ": playing=\\(playing) panels=\\(WallpaperWindowController.open.count) issue=\\(app.manager.controlsState.issue != nil)")
        }
        World.driveIsOut = true; app.pick("a", "mp4"); state("without the drive")
        World.driveIsOut = false; app.pick("a", "mp4"); state("picked again with the drive")
        World.driveIsOut = true; app.manager.togglePause(); app.manager.togglePause(); state("the drive leaves")
        app.displays([external, builtIn]); state("a display change without it")
        World.driveIsOut = false; app.displays([builtIn, external]); state("a display change with it")
        let views = WallpaperWindowController.open.map { ObjectIdentifier($0.content!) }
        app.pick("a", "mp4"); print("still the same players", views == WallpaperWindowController.open.map { ObjectIdentifier($0.content!) })
    default: fatalError()
    }
}
`;

beforeAll(() => {
	const main = join(root, "main.swift");
	writeFileSync(main, driver);
	const sources = [
		"WallpaperManager",
		"WallpaperState",
		"WallpaperTypes",
		"WallpaperPersistenceStore",
		"WallpaperWindowRouter",
		"WallpaperRequestCoordinator",
		"WallpaperControlsInput",
		"ManagedDisplaySpaces",
		"PowerStateMonitor",
		"Log",
	].map((name) => join(wallpaper, `${name}.swift`));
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
			...sources,
			join(macos, "Helpers/SystemSettingsOpener.swift"),
			join(
				process.cwd(),
				"yen-app/inherited/macos/Sources/Helpers/Private/CGS.swift",
			),
			main,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
}, 300_000);

function run(scenario: string): string[] {
	const ran = spawnSync(binary, [scenario, root], { encoding: "utf8" });
	expect(ran.status, ran.stderr).toBe(0);
	return ran.stdout.trim().split("\n");
}

describe("one wallpaper for all desktops", () => {
	test("covers every connected display through replug, relaunch and pause", () => {
		const both = "BUILT-IN=a EXTERNAL=a panels=2";
		expect(run("all-replug")).toEqual([
			`set: ${both}`,
			"unplugged: BUILT-IN=a panels=1",
			`plugged in without a UUID: ${both}`,
			`plugged in: ${both}`,
			"launched without it: BUILT-IN=a panels=1",
			"connected: EXTERNAL=a BUILT-IN=a panels=2",
			"paused: EXTERNAL=none BUILT-IN=none panels=0",
			"replugged while paused: BUILT-IN=none EXTERNAL=none panels=0",
			`resumed: ${both}`,
		]);
	});
});

describe("a video that could not play", () => {
	test("leaves the desktop picture in view and plays, without its message, once the file is there again", () => {
		expect(run("picked-again")).toEqual([
			"without the drive: playing=0 panels=0 issue=true",
			"picked again with the drive: playing=2 panels=2 issue=false",
			"the drive leaves: playing=0 panels=0 issue=true",
			"a display change without it: playing=0 panels=0 issue=true",
			"a display change with it: playing=2 panels=2 issue=false",
			"still the same players true",
		]);
	});
});

describe("a wallpaper per desktop", () => {
	const both = "BUILT-IN=a EXTERNAL=a panels=2";

	test("stays on a display whose number changed when it was plugged in again", () => {
		expect(run("number-changed")).toEqual([
			`set: ${both}`,
			`plugged in: ${both}`,
			`relaunched: ${both}`,
		]);
	});

	test("survives a save while its display is unplugged", () => {
		expect(run("saved-while-unplugged")).toEqual([`relaunched: ${both}`]);
	});

	test("never moves to another display that has the first one's number", () => {
		expect(run("another-display")).toEqual([
			"launched with another display: BUILT-IN=a OTHER=none panels=1",
			`launched with the first again: ${both}`,
		]);
	});

	test("is not taken by a display that reports no UUID", () => {
		expect(run("no-uuid")).toEqual([
			"launched: BUILT-IN=a NO-UUID=none panels=1",
			"the first display is back: BUILT-IN=b EXTERNAL=a panels=2",
		]);
	});

	test("is changed, removed and named on the display that shows Settings", () => {
		expect(run("buttons")).toEqual([
			"Settings closed: BUILT-IN=a EXTERNAL=none panels=1",
			"showing a.gif",
			"row refreshed true",
			"Settings on the other display: BUILT-IN=a EXTERNAL=none panels=1",
			"showing nothing",
			"chosen there: BUILT-IN=a EXTERNAL=b panels=2",
			"showing b.gif",
			"removed there: BUILT-IN=a EXTERNAL=none panels=1",
			"showing nothing",
			"one for all: BUILT-IN=b EXTERNAL=b panels=2",
			"showing b.gif",
		]);
	});

	test("goes to the display where the request was made", () => {
		expect(run("demo")).toEqual([
			"Settings closed during the download: BUILT-IN=none EXTERNAL=demo panels=1",
			"display unplugged during the download: BUILT-IN=demo panels=1",
		]);
	});

	test("goes to the desktop where the video was picked", () => {
		expect(run("photos")).toEqual([
			"on desktop 2 after the copy: BUILT-IN=b EXTERNAL=none panels=1",
			"back on desktop 1: BUILT-IN=picked EXTERNAL=none panels=1",
			"desktop 2 closed during the copy: BUILT-IN=picked EXTERNAL=none panels=1",
		]);
	});
	test("goes to the desktop, not to the Space of a full-screen app", () => {
		expect(run("full-screen")).toEqual([
			"full screen closed: BUILT-IN=a EXTERNAL=b panels=2",
		]);
	});

	test("stays on the desktop when the switch is turned on beside a full-screen app", () => {
		expect(run("full-screen-scope")).toEqual([
			`beside the full-screen app: ${both}`,
		]);
	});
});

describe("sound plays from one display", () => {
	test("the main one, also after displays change", () => {
		expect(run("sound")).toEqual([
			"muted: none",
			"on: BUILT-IN",
			"main display changed: EXTERNAL",
			"main display unplugged: BUILT-IN",
			"plugged in: BUILT-IN",
			"resumed: BUILT-IN",
			"off: none",
		]);
	});

	test("the first other one while the main display has no wallpaper", () => {
		expect(run("sound-elsewhere")).toEqual([
			"main display has none: BUILT-IN",
			"main display has one: EXTERNAL",
			"no display has sound: none",
			"a GIF: none",
		]);
	});

	test("the first other one while the main display's video has no sound", () => {
		expect(run("sound-silent")).toEqual([
			"both have sound: BUILT-IN",
			"the other is silent: BUILT-IN",
			"the main one is silent: BUILT-IN",
		]);
	});
});
