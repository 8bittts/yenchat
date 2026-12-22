import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import { RemoteHarness, sessionID } from "./fixtures/sessions-remote-harness";

// Ctrl+\ belongs to the program in the pane (SIGQUIT, or vim's Ctrl+\ Ctrl+N).
// zmx takes it as its own detach key unless ZMX_NO_DETACH_KEY is set, and a
// detached client ends the pane's process, so the pane closes and its session
// is ended with it. A pane the app opens must never lose the key; a hand-typed
// `yen sessions attach --host` in another terminal keeps it as its way out.

const root = join(import.meta.dir, "..");
const zmx = join(root, "yen-terminal/customizations/vendor/zmx/zmx");
const vendored = existsSync(zmx);
const VARIABLE = "ZMX_NO_DETACH_KEY";
// A short directory: a Unix socket path caps at 104 bytes.
const directory = mkdtempSync("/tmp/yzb-");
const harness = new RemoteHarness(mkdtempSync(join(tmpdir(), "yen-505-")));

function environment(extra: Record<string, string>): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const key of Object.keys(env)) {
		if (key.startsWith("ZMX_")) delete env[key];
	}
	return { ...env, ...extra };
}

afterAll(() => {
	if (vendored) {
		spawnSync(zmx, ["kill", sessionID], {
			env: environment({ ZMX_DIR: directory }),
			timeout: 10_000,
		});
	}
	rmSync(directory, { recursive: true, force: true });
	rmSync(harness.root, { recursive: true, force: true });
}, 30_000);

/** The variables `PersistentSessions.prepare` gives every persistent pane as a constant. */
function paneConstants(): Record<string, string> {
	const source = readFileSync(
		join(
			root,
			"yen-terminal/overlays/macos/Sources/Features/Sessions/PersistentSessions.swift",
		),
		"utf8",
	);
	const key = /let (\w+) = "ZMX_NO_DETACH_KEY"/.exec(source)?.[1];
	const value =
		key &&
		new RegExp(`config\\.environmentVariables\\[${key}\\] = "([^"]*)"`).exec(
			source,
		)?.[1];
	return value ? { [VARIABLE]: value } : {};
}

describe("Ctrl+\\ in a pane the app opened", () => {
	test("the vendored zmx is present", () => {
		requireGeneratedPath(
			zmx,
			"the zmx detach key test",
			"run scripts/48-vendor-zmx.sh",
		);
	});

	test.skipIf(!vendored)(
		"reaches the program in a persistent pane, and the pane stays attached",
		() => {
			const probe = spawnSync(
				"/usr/bin/python3",
				[
					join(root, "tests/fixtures/zmx-control-backslash.py"),
					...[zmx, directory, sessionID],
				],
				{
					encoding: "utf8",
					env: environment(paneConstants()),
					timeout: 45_000,
				},
			);
			expect(probe.status, probe.stderr).toBe(0);
			expect(JSON.parse(probe.stdout)).toEqual({
				ready: true,
				received: true,
				ended: false,
			});
		},
		60_000,
	);

	test.each([
		[
			"in a remote pane the app opened",
			{ YEN_REMOTE_RECONNECT_MARK: "1" },
			"1",
		],
		["in an attach typed by hand", {}, "unset"],
	])("on the other Mac, %s", (_name, env, expected) => {
		harness.next();
		harness.plan(["1 exec"]);
		const app = harness.peerApp(
			`printf 'peer:%s:%s\\n' "\${${VARIABLE}-unset}" "$*"`,
		);
		const result = harness.sessions(["attach", "--host", "mini", sessionID], {
			...env,
			YEN_REMOTE_APP: app,
		});
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).toContain(
			`peer:${expected}:sessions attach ${sessionID}\n`,
		);
	});
});
