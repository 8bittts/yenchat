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
import { swiftBlock } from "./fixtures/swift-block";

// Closing a pane ends its session, and the close asks first. A pane also closes
// when its zmx client ends alone, after a crash or a stray kill. Nobody closed
// that pane and nobody was asked, so the programs in its session keep running.
// The release of a pane's view is no close either: a window restore that fails
// releases the panes it had created. The 2 places that close run here as
// shipped, against a real session under a scratch home.

const root = join(import.meta.dir, "..");
const zmx = join(root, "yen-terminal/customizations/vendor/zmx/zmx");
const vendored = requireGeneratedPath(
	zmx,
	"the session client test",
	"run scripts/48-vendor-zmx.sh",
);
const app = (path: string) =>
	readFileSync(join(root, "yen-app/inherited/macos/Sources", path), "utf8");
const work = realpathSync(mkdtempSync(join(tmpdir(), "yen-649-")));
// A short home: a Unix socket path caps at 104 bytes.
const home = realpathSync(mkdtempSync("/tmp/yzc-"));
const directory = join(home, ".local/state/yen/zmx");
const binary = join(work, "close");

/** The source from `from` up to, and without, the first `to` after it. */
function part(source: string, from: string, to: string): string {
	const start = source.indexOf(from);
	const end = source.indexOf(to, start);
	expect(start, from).toBeGreaterThanOrEqual(0);
	expect(end, to).toBeGreaterThan(start);
	return source.slice(start, end);
}

function driver(): string {
	const controller = app("Features/Terminal/BaseTerminalController.swift");
	return `
import AppKit

struct FakeApp { var windows: [NSWindow] { [] } }
let NSApp = FakeApp()

enum YEN {
    struct SurfaceConfiguration {
        var environmentVariables: [String: String] = [:]
        var command: String?
    }
    final class SurfaceView {
        let id: UUID
        let processExited: Bool
        init(id: UUID, processExited: Bool) { (self.id, self.processExited) = (id, processExited) }
        func focusDidChange(_ focused: Bool) {}
    }
}
struct SplitTree<Pane: AnyObject>: Sequence {
    var panes: [Pane] = []
    func contains(_ pane: Pane) -> Bool { panes.contains { $0 === pane } }
    func makeIterator() -> IndexingIterator<[Pane]> { panes.makeIterator() }
}
func isRunningUnderXCTest() -> Bool { false }
class BaseTerminalController: NSWindowController { var surfaceTree = SplitTree<YEN.SurfaceView>() }
enum RemotePanes {
    static func prepare(_ config: inout YEN.SurfaceConfiguration, paneID: UUID) {}
    nonisolated static func identity(for paneID: UUID) -> String? { nil }
    nonisolated static func forget(_ paneID: UUID) {}
}
enum PaneSessionRecords {
    static func setLive(_ paneID: UUID, _ live: Bool) {}
    nonisolated static func isLive(_ paneID: UUID) -> Bool { false }
}

final class Controller {
    static let surfaceControllers = NSMapTable<YEN.SurfaceView, NSObject>.weakToWeakObjects()
    let window: NSObject? = NSObject()
    let undoExpiration = Duration.zero
    var surfaceTree: SplitTree<YEN.SurfaceView>
    init(_ pane: YEN.SurfaceView) { surfaceTree = .init(panes: [pane]) }
    func cancelPendingClipboardConfirmation(for pane: YEN.SurfaceView) {}
${part(controller, "    func surfaceTreeDidChange(from:", "\n        // If our surface tree becomes empty")}
    }
${part(controller, "    func windowWillClose(", "\n        // Emit a final bell-state transition")}
    }
}

@main struct Driver {
    static func main() {
        let arguments = CommandLine.arguments
        let clientEnded = arguments[3] == "true"
        let pane = YEN.SurfaceView(id: UUID(uuidString: arguments[2])!, processExited: clientEnded)
        let controller = Controller(pane)
        switch arguments[1] {
        case "pane": controller.surfaceTreeDidChange(from: controller.surfaceTree, to: .init())
        default: controller.windowWillClose(Notification(name: .init("close")))
        }
        // The undo time is zero here, so the grace is all that is left to wait for.
        RunLoop.main.run(until: Date() + PersistentSessions.closeGrace / .seconds(1) + 1)
        // A loaded Mac can start the command that ends the session later.
        let socket = PersistentSessions.socketDirectory() + "/" + arguments[2]
        let end = Date() + 20
        while !clientEnded, FileManager.default.fileExists(atPath: socket), Date() < end {
            RunLoop.main.run(until: Date() + 0.05)
        }
        withExtendedLifetime((pane, controller)) { exit(0) }
    }
}
`;
}

beforeAll(() => {
	if (!vendored) return;
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	mkdirSync(join(work, "bin"));
	copyFileSync(zmx, join(work, "bin/zmx"));
	const source = join(work, "driver.swift");
	writeFileSync(source, driver());
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			...["swiftc", "-parse-as-library", "-default-isolation", "MainActor"],
			...["-module-cache-path", join(work, "modules"), "-o", binary, source],
			join(
				root,
				"yen-terminal/overlays/macos/Sources/Features/Sessions/PersistentSessions.swift",
			),
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
}, 240_000);

afterAll(() => {
	rmSync(home, { recursive: true, force: true });
	rmSync(work, { recursive: true, force: true });
});

function programSurvives(client: "ends" | "stays", route: string): boolean {
	const env: NodeJS.ProcessEnv = { ...process.env, CFFIXED_USER_HOME: home };
	for (const key of Object.keys(env)) {
		if (key.startsWith("ZMX_")) delete env[key];
	}
	const session = crypto.randomUUID().toUpperCase();
	const ran = spawnSync(
		"/usr/bin/python3",
		[
			join(root, "tests/fixtures/zmx-client-end.py"),
			...[zmx, directory, session, client, binary, route, session],
		],
		{ encoding: "utf8", env, timeout: 60_000 },
	);
	expect(ran.status, ran.stderr).toBe(0);
	const result = JSON.parse(ran.stdout);
	expect(result).toMatchObject({ command: 0, before: true });
	return result.after;
}

test("the release of a view closes no session", () => {
	const view = app("YEN/Surface View/SurfaceView_AppKit.swift");
	const release = swiftBlock(view, "\n        deinit");
	expect(release).toContain("removeObserver(self)");
	expect(release).not.toMatch(
		/PersistentSessions|PaneSessionRecords|RemotePanes/,
	);
});

describe("the programs of a pane in a session", () => {
	for (const route of ["pane", "window"]) {
		test.skipIf(!vendored)(
			`keep running when only the client ended (${route})`,
			() => {
				expect(programSurvives("ends", route)).toBe(true);
			},
			90_000,
		);

		test.skipIf(!vendored)(
			`end when a person closed the pane (${route})`,
			() => {
				expect(programSurvives("stays", route)).toBe(false);
			},
			90_000,
		);
	}
});
