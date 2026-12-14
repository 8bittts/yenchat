import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { join } from "node:path";
import { CliBundle } from "./fixtures/cli-bundle";

// Where the CLI meets something else that YEN owns (_docs/12-commands.md and
// _docs/01-architecture.md): the notification names that the app listens to,
// and a session socket whose daemon is gone.

const root = join(import.meta.dir, "..");
let app: CliBundle;
beforeEach(() => {
	app = new CliBundle();
});
afterEach(() => app.remove());

describe("the notification names", () => {
	const names = readFileSync(
		join(
			root,
			"yen-terminal/overlays/macos/Sources/YEN/YENCustomNotifications.swift",
		),
		"utf8",
	);
	/** The name that the app's source gives an identifier. */
	const inApp = (id: string) =>
		new RegExp(`static let ${id} = "([^"]+)"`).exec(names)?.[1];
	/** The one notification name in the script that the command hands to osascript. */
	const posted = (args: string[], env: Record<string, string>) => {
		app.forget();
		app.run(args, { env });
		const script = app.calls().find((c) => c[0] === "osascript");
		const found = [
			...(script?.join(" ") ?? "").matchAll(/"(com\.yenchat\.yen\.\w+)"/g),
		];
		return found.map((m) => m[1]);
	};

	test("that `yen web` and `yen pane` post are the ones the app listens to", () => {
		// A bundle that names its executable, and that executable running:
		// inside a bundle `yen web` posts only with a target.
		app.infoPlist({ CFBundleExecutable: "yen" });
		const exe = app.script(join(app.contents, "MacOS/yen"), "exit 0");
		app.onPath("ps", `printf '1 %s\\n' '${exe}'`);
		app.onPath("osascript", "exit 1");
		// 1.313 asks pgrep whether a YEN runs; the stand-in says one does, so
		// the case does not follow what runs on the host.
		app.onPath("pgrep", "exit 0");
		expect(posted(["web", "reload"], {})).toEqual([inApp("webCommand")]);
		const surface = { YEN_SURFACE_ID: "6F1D2C3B-0A4E-4F5A-9B8C-1D2E3F4A5B6C" };
		expect(posted(["pane", "cwd", app.home], surface)).toEqual([
			inApp("agentWorkingDirectory"),
		]);
		expect(inApp("webCommand")).toBe("com.yenchat.yen.webCommand");
		expect(inApp("agentWorkingDirectory")).toBe(
			"com.yenchat.yen.agentWorkingDirectory",
		);
	});

	test("of the build hook are in step with the app", () => {
		const r = spawnSync(
			"/bin/bash",
			[join(root, "scripts/manual/08-check-notification-names.sh")],
			{ encoding: "utf8" },
		);
		expect(r.status, r.stdout).toBe(0);
		expect(r.stdout).toContain("com.yenchat.yen.buildNotification");
	});
});

describe("a session socket with no daemon", () => {
	const ID = "6F1D2C3B-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
	let sockets = "";
	beforeEach(() => {
		// A socket path has at most 103 bytes.
		sockets = mkdtempSync("/tmp/yss-");
		const r = spawnSync("/usr/bin/perl", [
			"-MSocket",
			"-e",
			"socket(S, PF_UNIX, SOCK_STREAM, 0); bind(S, sockaddr_un($ARGV[0])) or die",
			join(sockets, ID),
		]);
		expect(r.status).toBe(0);
		mkdirSync(join(app.resources, "bin"), { recursive: true });
		spawnSync("/bin/cp", [
			join(root, "yen-terminal/customizations/vendor/zmx/zmx"),
			join(app.resources, "bin/zmx"),
		]);
	}, 15_000);
	afterEach(() => rmSync(sockets, { force: true, recursive: true }));
	const list = (...more: string[]) => {
		const start = Date.now();
		const r = app.run(["sessions", "list", ...more], {
			env: { YEN_SESSIONS_DIR: sockets },
		});
		expect(Date.now() - start).toBeLessThan(10_000);
		return r;
	};

	// What 1.313 does; no owner doc states another contract.
	test("is listed once as unreachable, then is gone", () => {
		const first = list("--porcelain");
		expect([first.status, first.stdout]).toEqual([
			0,
			`yen-sessions\t1\n${ID}\tunreachable\t-\t-\n`,
		]);
		expect(readdirSync(sockets).filter((n) => n === ID)).toEqual([]);
		const second = list("--porcelain");
		expect([second.status, second.stdout]).toEqual([0, "yen-sessions\t1\n"]);
		expect(list().stdout).toContain("No persistent sessions.");
	});
});
