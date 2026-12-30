import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import { reaperApp } from "./fixtures/reaper-app";

// The reaper sweeps every 10 minutes for as long as the app runs. While a
// window holds every session there is nothing to reap, so the sweep must not
// start the listing helper, bash and one zmx per build. The app's own listing
// code runs here, against sockets of this test and a stand-in for the helper.
// The checks of which orphans it ends run the vendored daemon.

const root = join(import.meta.dir, "..");
const sessions = join(
	root,
	"yen-terminal/overlays/macos/Sources/Features/Sessions",
);
const work = realpathSync(mkdtempSync(join(tmpdir(), "yen-680-")));
// A short directory: a Unix socket path caps at 104 bytes.
const directory = realpathSync(mkdtempSync("/tmp/yzr-"));
const binary = join(work, "sweep");
const helper = join(work, "helper.sh");
const started = join(work, "started");
const inWindow = "3E4F5A6B-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
const orphan = "4F5A6B7C-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
const servers: Server[] = [];

const DRIVER = `
import AppKit

func isRunningUnderXCTest() -> Bool { false }
${reaperApp}
struct SplitTree { let view: YEN.SurfaceView }
final class AppDelegate: NSObject, NSApplicationDelegate { let yen = YEN.App() }
class BaseTerminalController: NSWindowController { var surfaceTree: [YEN.SurfaceView] = [] }
final class TerminalController: BaseTerminalController {
    static func newWindow(_ yen: YEN.App, tree: SplitTree) -> TerminalController? { nil }
}
enum RemotePanes {
    static func prepare(_ config: inout YEN.SurfaceConfiguration, paneID: UUID) {}
    nonisolated static func identity(for paneID: UUID) -> String? { nil }
    static func paneLeftTree(_ paneID: UUID, after: Duration, isStillPresent: @escaping @MainActor (UUID) -> Bool) {}
    nonisolated static func forget(_ paneID: UUID) {}
}
enum PaneSessionRecords {
    static func setLive(_ paneID: UUID, _ live: Bool) {}
    nonisolated static func isLive(_ paneID: UUID) -> Bool { false }
}

@main struct Driver {
    static func main() async {
        let arguments = CommandLine.arguments
        if !arguments[2].hasSuffix("/helper.sh") {
            return await PersistentSessionReaper.end(
                Array(arguments.dropFirst(4)), in: arguments[1], helper: arguments[2], zmx: arguments[3])
        }
        let listed = await PersistentSessionReaper.listSessions(
            in: arguments[1], held: Set(arguments.dropFirst(3).compactMap(UUID.init(uuidString:))),
            helper: arguments[2], zmx: "/usr/bin/false")
        print(listed?.map { "\\($0.name) \\($0.clients)" }.joined(separator: ",") ?? "failed")
    }
}
`;

/** One sweep's listing while windows hold \`held\`, and whether it ran the helper. */
function sweep(held: string[]) {
	rmSync(started, { force: true });
	const ran = spawnSync(binary, [directory, helper, ...held], {
		encoding: "utf8",
		// An app started from a pane carries that pane's session.
		env: { ...process.env, ZMX_SESSION: inWindow },
		timeout: 20_000,
	});
	expect(ran.status, ran.stderr).toBe(0);
	return { listed: ran.stdout.trim(), helperRan: existsSync(started) };
}

const listen = (paneID: string, folder = directory) =>
	new Promise<void>((done) => {
		const server = createServer();
		servers.push(server);
		server.listen(join(folder, paneID), done);
	});

beforeAll(() => {
	writeFileSync(
		helper,
		`printf '%s ' "$ZMX_DIR" "$ZMX_DIR_MODE" "$ZMX_SESSION" > '${started}'\nprintf 'name=${orphan}\\tclients=0\\n'\nexit 2\n`,
	);
	const driver = join(work, "driver.swift");
	writeFileSync(driver, DRIVER);
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			...["swiftc", "-parse-as-library", "-default-isolation", "MainActor"],
			...["-module-cache-path", join(work, "modules"), "-o", binary, driver],
			...["PersistentSessionReaper", "PersistentSessions"].map((name) =>
				join(sessions, `${name}.swift`),
			),
			join(sessions, "../../Helpers/HelperProcess.swift"),
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
}, 240_000);

afterAll(() => {
	for (const server of servers) server.close();
	rmSync(directory, { recursive: true, force: true });
	rmSync(work, { recursive: true, force: true });
});

test("a sweep lists the sessions only when one of them is in no window", async () => {
	expect(sweep([])).toEqual({ listed: "", helperRan: false });
	await listen(inWindow);
	expect(sweep([inWindow, orphan])).toEqual({ listed: "", helperRan: false });
	await listen(orphan);
	expect(sweep([inWindow, orphan])).toEqual({ listed: "", helperRan: false });
	expect(sweep([inWindow])).toEqual({
		listed: `${orphan} 0`,
		helperRan: true,
	});
	expect(readFileSync(started, "utf8")).toBe(`${directory} 0700  `);
});

const bundled = join(root, "yen-terminal/customizations/vendor/zmx/zmx");
const listing = join(root, "yen-cli/lib/list-pane-sessions.sh");

function detached(
	names: string[],
	check: (
		folder: string,
		saved: string,
		end: (build: string, helper?: string) => void,
	) => void,
) {
	if (
		!requireGeneratedPath(
			bundled,
			"the session upgrade check",
			"run scripts/48-vendor-zmx.sh",
		)
	)
		return;
	const digest = createHash("sha256")
		.update(readFileSync(bundled))
		.digest("hex")
		.slice(0, 16);
	const folder = realpathSync(mkdtempSync("/tmp/yzr-"));
	const saved = join(folder, "bin", `zmx-${digest}`);
	const options = {
		cwd: folder,
		env: {
			HOME: folder,
			NODE_ENV: "test",
			CFFIXED_USER_HOME: folder,
			SHELL: "/bin/sh",
			PATH: "/bin:/usr/bin",
			ZMX_DIR: folder,
			ZMX_DIR_MODE: "0700",
		},
		timeout: 2000,
		encoding: "utf8",
	} as const;
	const end = (build: string, script = listing) => {
		const ran = spawnSync(binary, [folder, script, build, ...names], options);
		expect(ran.status, ran.stderr).toBe(0);
	};
	try {
		mkdirSync(join(folder, "bin"));
		copyFileSync(bundled, saved);
		for (const name of names) {
			const start = spawnSync(
				saved,
				["run", name, "-d", "exec", "/bin/sleep", "15"],
				{ ...options, stdio: "ignore" },
			);
			expect(start.status).toBe(0);
			expect(existsSync(join(folder, name))).toBe(true);
		}
		check(folder, saved, end);
	} finally {
		for (const name of names) {
			if (existsSync(join(folder, name)))
				spawnSync(saved, ["kill", name], options);
		}
		rmSync(folder, { recursive: true, force: true });
	}
}

test("a session that someone attaches to before its turn is not ended", () => {
	detached([inWindow, orphan], (folder, saved, end) => {
		const attach = join(folder, "attach.sh");
		// Someone attaches to the second session while the first one ends.
		writeFileSync(
			attach,
			`printf 'name=${inWindow}\\tclients=0\\n'\n[ -S "$1/${inWindow}" ] || clients=1\nprintf 'name=${orphan}\\tclients=%s\\n' "\${clients:-0}"\n`,
		);
		end(saved, attach);
		expect(existsSync(join(folder, inWindow))).toBe(false);
		expect(existsSync(join(folder, orphan))).toBe(true);
	});
}, 10_000);

for (const record of ["saved", "absent", "stale"]) {
	test(`a detached daemon survives a different build (${record} record)`, () => {
		detached([orphan], (folder, saved, end) => {
			const socket = join(folder, orphan);
			const next = join(folder, "bin", "next");
			// A different binary can still list and kill the old session.
			writeFileSync(
				next,
				`#!/bin/sh\nexec "\${0%/*}/${basename(saved)}" "$@"\n`,
				{ mode: 0o755 },
			);
			if (record !== "absent")
				writeFileSync(`${socket}.zmx`, record === "stale" ? next : saved);
			end(next);
			expect(existsSync(socket)).toBe(true);
			if (record === "stale") writeFileSync(`${socket}.zmx`, saved);
			end(bundled);
			expect(existsSync(socket)).toBe(false);
		});
	}, 10_000);
}
