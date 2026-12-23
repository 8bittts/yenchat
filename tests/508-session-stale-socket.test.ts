import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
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

// A restart of the Mac, or a killed daemon, leaves a session's socket behind
// with nothing listening. The restored pane then starts a new session, so it
// must follow the rules for a new one: the current zmx build, recorded, and
// none at all once the preference is off. A session that still answers keeps
// the build that created it. The app's own code runs here, against a real
// zmx daemon.

const root = join(import.meta.dir, "..");
const zmx = join(root, "yen-terminal/customizations/vendor/zmx/zmx");
const vendored = existsSync(zmx);
const work = realpathSync(mkdtempSync(join(tmpdir(), "yen-508-")));
// A short directory: a Unix socket path caps at 104 bytes.
const directory = realpathSync(mkdtempSync("/tmp/yzd-"));
const binary = join(work, "prepare");
const stale = "3E4F5A6B-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
const live = "4F5A6B7C-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
const old = join(directory, "bin/zmx-0123456789abcdef");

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

@main struct Driver {
    static func main() {
        let arguments = CommandLine.arguments
        let bundled = arguments[2]
        var config = YEN.SurfaceConfiguration()
        PersistentSessions.prepare(
            &config, paneID: UUID(uuidString: arguments[3])!, enabled: arguments[4] == "on",
            zmxAvailable: true, socketDirectory: arguments[1],
            resolveBinary: { PersistentSessions.sessionBinary(for: $0, socketDirectory: $1, bundled: bundled) },
            recordOwner: { _, _ in })
        let session = config.environmentVariables["YEN_PERSISTENT_SESSION"] ?? "none"
        let build = config.environmentVariables["YEN_PERSISTENT_SESSION_ZMX"] ?? "none"
        print(session, build)
    }
}
`;

function environment(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const key of Object.keys(env)) {
		if (key.startsWith("ZMX_")) delete env[key];
	}
	return { ...env, ZMX_DIR: directory, ZMX_DIR_MODE: "0700" };
}

/** What the app gives a restored pane: its session and the zmx build, or "none". */
function prepared(paneID: string, preference: "on" | "off") {
	const ran = spawnSync(binary, [directory, zmx, paneID, preference], {
		encoding: "utf8",
		env: environment(),
		timeout: 20_000,
	});
	expect(ran.status, ran.stderr).toBe(0);
	const [session, build] = ran.stdout.trim().split(" ");
	return { session, build };
}

const record = (paneID: string) =>
	readFileSync(join(directory, `${paneID}.zmx`), "utf8").trim();

/** Start a session with the older build, record it as the app does, and return its daemon. */
function start(paneID: string): number {
	const ran = spawnSync(old, ["run", paneID, "-d", "/bin/sleep", "120"], {
		encoding: "utf8",
		env: environment(),
		timeout: 10_000,
	});
	expect(ran.status, ran.stderr).toBe(0);
	writeFileSync(join(directory, `${paneID}.zmx`), old);
	const listed = spawnSync(old, ["ls"], {
		encoding: "utf8",
		env: environment(),
		timeout: 10_000,
	});
	const row = listed.stdout.split("\n").find((line) => line.includes(paneID));
	// The listing names the session's program; the daemon is its parent.
	const program = /\tpid=(\d+)/.exec(row ?? "")?.[1] ?? "";
	const parent = spawnSync("/bin/ps", ["-o", "ppid=,command=", "-p", program], {
		encoding: "utf8",
	}).stdout.trim();
	const daemon = Number(parent.split(/\s+/)[0]);
	expect(daemon, `${listed.stdout}${parent}`).toBeGreaterThan(1);
	const command = spawnSync("/bin/ps", ["-o", "command=", "-p", `${daemon}`], {
		encoding: "utf8",
	}).stdout;
	expect(command).toContain(paneID);
	return daemon;
}

beforeAll(() => {
	if (!vendored) return;
	mkdirSync(join(directory, "bin"), { mode: 0o700 });
	copyFileSync(zmx, old);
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
	if (vendored) {
		spawnSync(old, ["kill", live], { env: environment(), timeout: 10_000 });
	}
	rmSync(directory, { recursive: true, force: true });
	rmSync(work, { recursive: true, force: true });
}, 30_000);

describe("a restored pane whose session socket is still on disk", () => {
	test("the vendored zmx is present", () => {
		requireGeneratedPath(
			zmx,
			"the stale session socket test",
			"run scripts/48-vendor-zmx.sh",
		);
	});

	test.skipIf(!vendored)(
		"keeps a session that answers, with the build that created it",
		() => {
			const daemon = start(live);
			for (const preference of ["on", "off"] as const) {
				expect(prepared(live, preference)).toEqual({
					session: live,
					build: old,
				});
			}
			expect(record(live)).toBe(old);
			// Asking must not end it.
			expect(process.kill(daemon, 0)).toBe(true);
		},
	);

	test.skipIf(!vendored)(
		"starts anew when nothing answers: the current build, or no session with the preference off",
		async () => {
			process.kill(start(stale), "SIGKILL");
			await Bun.sleep(300);
			expect(existsSync(join(directory, stale))).toBe(true);

			expect(prepared(stale, "off")).toEqual({
				session: "none",
				build: "none",
			});
			const { session, build } = prepared(stale, "on");
			expect(session).toBe(stale);
			expect(build).not.toBe(old);
			expect(build).toMatch(/\/bin\/zmx-[0-9a-f]{16}$/);
			expect(record(stale)).toBe(build as string);
		},
	);
});
