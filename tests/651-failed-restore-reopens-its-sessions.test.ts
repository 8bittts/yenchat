import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";

// Restoring a window creates its panes one by one, and each pane attaches to
// its session and names this process as its owner. When the restore fails after
// that, the sessions run on with no window. The first sweep of the same launch
// must open them, because nothing else shows them. It must leave alone a pane
// in a window, a pane that a person closed, and a session that another running
// copy of the app shows. The shipped sweep runs here on a real session.

const root = join(import.meta.dir, "..");
const zmx = join(root, "yen-terminal/customizations/vendor/zmx/zmx");
const vendored = requireGeneratedPath(
	zmx,
	"the failed restore test",
	"run scripts/48-vendor-zmx.sh",
);
const work = realpathSync(mkdtempSync(join(tmpdir(), "yen-651-")));
// A short home: a Unix socket path caps at 104 bytes.
const home = realpathSync(mkdtempSync("/tmp/yzo-"));
const directory = join(home, ".local/state/yen/zmx");
const binary = join(work, "sweep");

const read = (name: string) =>
	readFileSync(
		join(
			root,
			`yen-terminal/overlays/macos/Sources/Features/Sessions/${name}.swift`,
		),
		"utf8",
	);

function records(): string {
	const found = /^enum PaneSessionRecords \{[\s\S]*?\n\}\n/m.exec(
		read("PaneSessionState"),
	);
	expect(found).not.toBeNull();
	return found?.[0] ?? "";
}

const driver = () => `
import AppKit
import os

// The app is a registered application with its own preferences; these stand in
// for both, so the test touches no preference file and no window.
nonisolated struct FakeRunningApplication {
    let bundleIdentifier: String? = "com.yenchat.yen"
    init?(processIdentifier: Int32) {}
}
typealias NSRunningApplication = FakeRunningApplication
nonisolated final class UserDefaults: @unchecked Sendable {
    static let standard = UserDefaults()
    /// The sweep writes its time when it has looked at every session.
    var swept = false
    func object(forKey key: String) -> Any? { nil }
    func double(forKey key: String) -> Double { 0 }
    func dictionary(forKey key: String) -> [String: Any]? { nil }
    func set(_ value: Any?, forKey key: String) { if value is Date { swept = true } }
}
struct FakeWindow { let windowController: AnyObject? }
struct FakeApp {
    var windows: [FakeWindow] = []
    let delegate: AnyObject? = AppDelegate()
}
var NSApp = FakeApp()

func isRunningUnderXCTest() -> Bool { false }
enum YEN {
    struct SurfaceConfiguration {
        var environmentVariables: [String: String] = [:]
        var command: String?
    }
    final class App { let app: Int? = 1 }
    final class SurfaceView {
        let id: UUID
        init(_ app: Int, baseConfig: SurfaceConfiguration?, uuid: UUID) { id = uuid }
    }
}
struct SplitTree { let view: YEN.SurfaceView }
final class AppDelegate { let yen = YEN.App() }
class BaseTerminalController { var surfaceTree: [YEN.SurfaceView] = [] }
final class TerminalController: BaseTerminalController {
    static var opened: [UUID] = []
    static func newWindow(_ yen: YEN.App, tree: SplitTree) -> TerminalController? {
        opened.append(tree.view.id)
        return nil
    }
}
enum RemotePanes {
    static func prepare(_ config: inout YEN.SurfaceConfiguration, paneID: UUID) {}
    nonisolated static func identity(for paneID: UUID) -> String? { nil }
    nonisolated static func forget(_ paneID: UUID) { PaneSessionRecords.setLive(paneID, false) }
}
${records()}

@main struct Driver {
    static func main() {
        let pane = UUID(uuidString: CommandLine.arguments[2])!
        let directory = PersistentSessions.socketDirectory()
        var owner = PersistentSessions.Owner.current!
        // What creating the pane records.
        PaneSessionRecords.setLive(pane, true)
        switch CommandLine.arguments[1] {
        case "window":
            let controller = TerminalController()
            controller.surfaceTree = [.init(1, baseConfig: nil, uuid: pane)]
            NSApp.windows = [.init(windowController: controller)]
        case "closed": PersistentSessions.paneLeftTree(pane, undoExpiration: .seconds(600))
        case "ending":
            PersistentSessions.paneLeftTree(pane, undoExpiration: .zero, close: { _ in })
            RunLoop.main.run(until: Date() + PersistentSessions.closeGrace / .seconds(1) + 1)
        // The process that started this one runs too, and no process has the other id.
        case "elsewhere", "earlier":
            PaneSessionRecords.setLive(pane, false)
            owner = .init(
                bundleIdentifier: owner.bundleIdentifier, bundlePath: owner.bundlePath,
                processID: CommandLine.arguments[1] == "earlier" ? 999_999 : getppid())
        default: break
        }
        PersistentSessions.claim(pane, socketDirectory: directory, owner: owner)
        PersistentSessionReaper.runOnce()
        let end = Date() + 20
        while !UserDefaults.standard.swept, Date() < end { RunLoop.main.run(until: Date() + 0.05) }
        guard UserDefaults.standard.swept else { exit(13) }
        // Time for the command that would end a session.
        RunLoop.main.run(until: Date() + 0.5)
        exit(TerminalController.opened == [pane] ? 10 : TerminalController.opened.isEmpty ? 11 : 12)
    }
}
`;

beforeAll(() => {
	if (!vendored) return;
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	mkdirSync(join(work, "bin"));
	mkdirSync(join(work, "lib"));
	copyFileSync(zmx, join(work, "bin/zmx"));
	copyFileSync(
		join(root, "yen-cli/lib/list-pane-sessions.sh"),
		join(work, "lib/list-pane-sessions.sh"),
	);
	const source = join(work, "driver.swift");
	writeFileSync(source, driver());
	const plist = join(work, "Info.plist");
	writeFileSync(
		plist,
		`<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.yenchat.yen</string></dict></plist>`,
	);
	const linked = ["-sectcreate", "__TEXT", "__info_plist", plist];
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			...["swiftc", "-parse-as-library", "-default-isolation", "MainActor"],
			...linked.flatMap((word) => ["-Xlinker", word]),
			...["-module-cache-path", join(work, "modules"), "-o", binary, source],
			...[
				"Features/Sessions/PersistentSessionReaper",
				"Features/Sessions/PersistentSessions",
				"Helpers/HelperProcess",
			].map((name) =>
				join(root, `yen-terminal/overlays/macos/Sources/${name}.swift`),
			),
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
}, 300_000);

afterAll(() => {
	rmSync(home, { recursive: true, force: true });
	rmSync(work, { recursive: true, force: true });
});

/** What the first sweep does with a session that has no client. */
function firstSweep(state: string): string {
	const env: NodeJS.ProcessEnv = { ...process.env, CFFIXED_USER_HOME: home };
	for (const key of Object.keys(env)) {
		if (key.startsWith("ZMX_")) delete env[key];
	}
	const session = crypto.randomUUID().toUpperCase();
	const ran = spawnSync(
		"/usr/bin/python3",
		[
			join(root, "tests/fixtures/zmx-client-end.py"),
			...[zmx, directory, session, "ends", binary, state, session],
		],
		{ encoding: "utf8", env, timeout: 60_000 },
	);
	expect(ran.status, ran.stderr).toBe(0);
	const { command, before, after } = JSON.parse(ran.stdout);
	expect({ before, after }).toEqual({ before: true, after: true });
	return { 10: "opens it", 11: "leaves it" }[command as number] ?? ran.stdout;
}

describe("the first sweep after a launch", () => {
	const cases = [
		["a session of this process that no window holds", "lost", "opens it"],
		["a session of an earlier run that crashed", "earlier", "opens it"],
		["a session that a window holds", "window", "leaves it"],
		["a pane that waits for its undo time", "closed", "leaves it"],
		["a closed pane whose session is still ending", "ending", "leaves it"],
		["a session another running copy shows", "elsewhere", "leaves it"],
	] as const;
	for (const [name, state, expected] of cases) {
		test.skipIf(!vendored)(
			`${name}: ${expected}`,
			() => {
				expect(firstSweep(state)).toBe(expected);
			},
			90_000,
		);
	}
});
