import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Quitting asks before it kills a running process. A pane in a persistent
// session needs no question, because its session outlives the app. A restart of
// the Mac leaves the socket of each session on disk, and with Keep Sessions
// Running off the restored pane gets an ordinary shell beside that dead socket.
// Its process ends with the app, so the quit must ask. The app's own code runs
// here, with its default socket folder under a scratch home.

const root = join(import.meta.dir, "..");
const work = realpathSync(mkdtempSync(join(tmpdir(), "yen-497-")));
// A short home: a Unix socket path caps at 104 bytes.
const home = realpathSync(mkdtempSync("/tmp/yzq-"));
const directory = join(home, ".local/state/yen/zmx");
const binary = join(work, "quit");
const live = "4F5A6B7C-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
const dead = "3E4F5A6B-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
const none = "5A6B7C8D-0A4E-4F5A-9B8C-1D2E3F4A5B6C";

const DRIVER = `
import AppKit

enum YEN {
    struct SurfaceConfiguration {
        var environmentVariables: [String: String] = [:]
        var command: String?
    }
}
func isRunningUnderXCTest() -> Bool { false }
class BaseTerminalController: NSWindowController {
    struct Pane { let id: UUID }
    var surfaceTree: [Pane] = []
}
enum RemotePanes {
    static func prepare(_ config: inout YEN.SurfaceConfiguration, paneID: UUID) {}
    nonisolated static func identity(for paneID: UUID) -> String? { nil }
    nonisolated static func forget(_ paneID: UUID) {}
}
enum PaneSessionRecords {
    static func setLive(_ paneID: UUID, _ live: Bool) {}
    nonisolated static func isLive(_ paneID: UUID) -> Bool { false }
}

/// A session's socket, with something listening behind it until it is closed.
func listen(_ path: String) -> Int32 {
    let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: Array(path.utf8)) }
    let bound = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            bind(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    precondition(bound == 0 && Darwin.listen(descriptor, 8) == 0)
    return descriptor
}

@main struct Driver {
    static func main() {
        let ids = CommandLine.arguments.dropFirst(2)
        let sockets = ids.prefix(2).map { listen(CommandLine.arguments[1] + "/" + $0) }
        close(sockets[1])
        for id in ids {
            print(PersistentSessions.quitKillsProcess(needsConfirmQuit: true, paneID: UUID(uuidString: id)!))
        }
    }
}
`;

beforeAll(() => {
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const driver = join(work, "driver.swift");
	writeFileSync(driver, DRIVER);
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			...["swiftc", "-parse-as-library", "-default-isolation", "MainActor"],
			...["-module-cache-path", join(work, "modules"), "-o", binary, driver],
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

describe("quitting with a process running in a pane", () => {
	test("asks unless a session that answers keeps the process running", () => {
		const ran = spawnSync(binary, [directory, live, dead, none], {
			encoding: "utf8",
			env: { ...process.env, CFFIXED_USER_HOME: home },
			timeout: 20_000,
		});
		expect(ran.status, ran.stderr).toBe(0);
		expect(existsSync(join(directory, dead))).toBe(true);
		const [asksLive, asksDead, asksNone] = ran.stdout.trim().split("\n");
		expect({ asksLive, asksDead, asksNone }).toEqual({
			asksLive: "false",
			asksDead: "true",
			asksNone: "true",
		});
	});
});
