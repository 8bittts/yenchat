import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";

// A person who also uses zmx on its own can export ZMX_SESSION_PREFIX, which
// zmx puts in front of every session name it is given. A YEN session is named
// by its pane's UUID and nothing else, so under a prefix `yen sessions` would
// end nothing and open a new session beside the one it was asked for.

const root = join(import.meta.dir, "..");
const yen = join(root, "yen-cli/bin/yen");
const zmx = join(root, "yen-terminal/customizations/vendor/zmx/zmx");
const vendored = existsSync(zmx);
const paneID = "2D3E4F5A-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
// A short directory: a Unix socket path caps at 104 bytes.
const directory = mkdtempSync("/tmp/yzp-");

function environment(extra: Record<string, string>): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, YEN_LIB: "" };
	for (const key of Object.keys(env)) {
		if (key.startsWith("ZMX_")) delete env[key];
	}
	return { ...env, ...extra };
}

const zmxRun = (args: string[]) =>
	spawnSync(zmx, args, {
		encoding: "utf8",
		env: environment({ ZMX_DIR: directory, ZMX_DIR_MODE: "0700" }),
		timeout: 10_000,
	});

const sessions = (args: string[]) =>
	spawnSync(yen, ["sessions", ...args], {
		encoding: "utf8",
		env: environment({
			ZMX_SESSION_PREFIX: "work-",
			YEN_SESSIONS_DIR: directory,
		}),
		timeout: 15_000,
	});

const sockets = () =>
	readdirSync(directory).filter((name) => name.endsWith(paneID));

afterAll(() => {
	if (vendored) for (const name of sockets()) zmxRun(["kill", name]);
	rmSync(directory, { recursive: true, force: true });
}, 30_000);

describe("yen sessions under an exported ZMX_SESSION_PREFIX", () => {
	test("the vendored zmx is present", () => {
		requireGeneratedPath(
			zmx,
			"the zmx session prefix test",
			"run scripts/48-vendor-zmx.sh",
		);
	});

	test.skipIf(!vendored)(
		"lists, attaches to and ends the session it was given, and makes no other",
		async () => {
			expect(zmxRun(["run", paneID, "-d", "/bin/sleep", "120"]).status).toBe(0);
			for (let i = 0; i < 50 && sockets().length === 0; i++) {
				await Bun.sleep(100);
			}
			expect(sockets()).toEqual([paneID]);

			const listed = sessions(["list", "--porcelain"]);
			expect(listed.status, listed.stderr).toBe(0);
			expect(listed.stdout).toContain(`${paneID}\tdetached\t`);

			// Without a terminal zmx cannot stay attached; it must still not
			// have started a session under another name.
			sessions(["attach", paneID]);
			expect(sockets()).toEqual([paneID]);

			const ended = sessions(["kill", paneID]);
			expect(ended.status, ended.stderr).toBe(0);
			for (let i = 0; i < 50 && sockets().length > 0; i++) {
				await Bun.sleep(100);
			}
			expect(sockets()).toEqual([]);
		},
		60_000,
	);
});
