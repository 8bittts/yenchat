import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describeWithZmx, zmx } from "./fixtures/local-sessions";
import { SwiftProgram } from "./fixtures/swift-program";

// A restart of the Mac, or a killed daemon, leaves a session's socket on disk
// with nothing listening. The app's own code runs here, in a home of its own
// and against a real zmx daemon:
// - A quit asks before it ends a program, but not for a session that answers.
// - A restored pane whose session is dead follows the rules for a new one: the
//   current zmx build, recorded, and no session once the preference is off. A
//   session that still answers keeps the build that created it.

const program = new SwiftProgram(
	[
		"yen-terminal/overlays/macos/Sources/Features/Sessions/PersistentSessions.swift",
	],
	() => `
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

let arguments = CommandLine.arguments, directory = arguments[2]
if arguments[1] == "quit" {
    let live = UUID(), dead = UUID(), none = UUID()
    let sockets = [live, dead].map { listen(directory + "/" + $0.uuidString) }
    close(sockets[1])
    for (name, id) in [("live", live), ("dead", dead), ("no session", none)] {
        print(name, PersistentSessions.quitKillsProcess(needsConfirmQuit: true, paneID: id) ? "asks" : "quits")
    }
} else {
    let bundled = arguments[3]
    var config = YEN.SurfaceConfiguration()
    PersistentSessions.prepare(
        &config, paneID: UUID(uuidString: arguments[4])!, enabled: arguments[5] == "on",
        zmxAvailable: true, socketDirectory: directory,
        resolveBinary: { PersistentSessions.sessionBinary(for: $0, socketDirectory: $1, bundled: bundled) },
        recordOwner: { _, _ in })
    print(config.environmentVariables["YEN_PERSISTENT_SESSION"] ?? "none",
          config.environmentVariables["YEN_PERSISTENT_SESSION_ZMX"] ?? "none")
}
`,
	["-swift-version", "5", "-default-isolation", "MainActor"],
);

describeWithZmx("a session socket on disk", (sessions, zmxTest) => {
	const directory = realpathSync(sessions.directory);
	const stale = "3E4F5A6B-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
	const live = "4F5A6B7C-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
	const old = join(directory, "bin/zmx-0123456789abcdef");
	const record = (paneID: string) =>
		readFileSync(join(directory, `${paneID}.zmx`), "utf8").trim();

	/** What the app gives a restored pane: its session and the zmx build, or "none". */
	const prepared = (paneID: string, preference: "on" | "off") =>
		program
			.run(
				["prepare", directory, zmx, paneID, preference],
				sessions.environment(),
			)
			.trim();

	const ps = (columns: string, pid: string | number) =>
		spawnSync("/bin/ps", ["-o", columns, "-p", `${pid}`], {
			encoding: "utf8",
		}).stdout.trim();

	/** Start a session with the older build, record it as the app does, and return its daemon. */
	function start(paneID: string): number {
		if (!existsSync(old)) {
			mkdirSync(join(directory, "bin"), { mode: 0o700 });
			copyFileSync(zmx, old);
		}
		const run = (...args: string[]) =>
			spawnSync(old, args, {
				encoding: "utf8",
				env: sessions.environment({ ZMX_DIR: directory, ZMX_DIR_MODE: "0700" }),
				timeout: 40_000,
			});
		const ran = run("run", paneID, "-d", "/bin/sleep", "120");
		expect(ran.status, ran.stderr).toBe(0);
		writeFileSync(join(directory, `${paneID}.zmx`), old);
		const { stdout } = run("ls");
		const row = stdout.split("\n").find((line) => line.includes(paneID));
		// The listing names the session's program; the daemon is its parent.
		const daemon = Number(
			ps("ppid=", /\tpid=(\d+)/.exec(row ?? "")?.[1] ?? ""),
		);
		expect(daemon, stdout).toBeGreaterThan(1);
		expect(ps("command=", daemon)).toContain(paneID);
		return daemon;
	}

	test("a quit asks unless the session answers", () => {
		// The app finds the session folder from the home by itself.
		const own = join(sessions.root, ".local/state/yen/zmx");
		mkdirSync(own, { recursive: true, mode: 0o700 });
		const env = sessions.environment({ CFFIXED_USER_HOME: sessions.root });
		expect(program.run(["quit", own], env).trim().split("\n")).toEqual([
			"live quits",
			"dead asks",
			"no session asks",
		]);
	});

	zmxTest(
		"a restored pane keeps a session that answers, with the build that created it",
		() => {
			const daemon = start(live);
			for (const preference of ["on", "off"] as const) {
				expect(prepared(live, preference)).toBe(`${live} ${old}`);
			}
			expect(record(live)).toBe(old);
			// Asking must not end it.
			expect(ps("command=", daemon)).toContain(live);
		},
	);

	zmxTest(
		"a restored pane starts anew when nothing answers: the current build, or no session with the preference off",
		() => {
			const daemon = start(stale);
			process.kill(daemon, "SIGKILL");
			for (const end = Date.now() + 20_000; ps("pid=", daemon) !== ""; ) {
				expect(Date.now(), "the daemon ends").toBeLessThan(end);
				Bun.sleepSync(20);
			}
			expect(existsSync(join(directory, stale))).toBe(true);

			expect(prepared(stale, "off")).toBe("none none");
			const [session, build = ""] = prepared(stale, "on").split(" ");
			expect(session).toBe(stale);
			expect(build).not.toBe(old);
			expect(build).toMatch(/\/bin\/zmx-[0-9a-f]{16}$/);
			expect(record(stale)).toBe(build);
		},
	);
});
