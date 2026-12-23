import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describeWithZmx, zmx } from "./fixtures/local-sessions";
import {
	ATTACH,
	RUN_LIMIT_MS,
	remoteHarness,
	repoRoot,
	sessionID,
} from "./fixtures/sessions-remote-harness";

// Ctrl+\ belongs to the program in the pane (SIGQUIT, or vim's Ctrl+\ Ctrl+N).
// zmx takes it as its own detach key unless ZMX_NO_DETACH_KEY is set, and a
// detached client ends the pane's process, so the pane closes. The app sets the
// variable for each persistent pane (PersistentSessionsTests in Swift). A pane
// on another Mac gets it there; a hand-typed `yen sessions attach --host` in
// another terminal keeps the key as its way out.

const harness = remoteHarness();

describeWithZmx("Ctrl+\\ in a pane the app opened", (sessions, zmxTest) => {
	zmxTest(
		"reaches the program in a persistent pane, and the pane stays attached",
		() => {
			const probe = spawnSync(
				"/usr/bin/python3",
				[
					join(repoRoot, "tests/fixtures/zmx-control-backslash.py"),
					...[zmx, sessions.directory, sessionID],
				],
				{
					encoding: "utf8",
					env: sessions.environment({ ZMX_NO_DETACH_KEY: "1" }),
					timeout: RUN_LIMIT_MS,
				},
			);
			expect(probe.status, probe.stderr).toBe(0);
			expect(JSON.parse(probe.stdout)).toEqual({
				ready: true,
				received: true,
				ended: false,
			});
		},
	);

	test.each([
		["a remote pane the app opened", { YEN_REMOTE_RECONNECT_MARK: "1" }, "1"],
		["an attach typed by hand", {}, "unset"],
	])("on the other Mac, in %s", (_name, env, expected) => {
		harness.plan(["1 exec"]);
		const app = harness.peerApp(
			`printf 'peer:%s:%s\\n' "\${ZMX_NO_DETACH_KEY-unset}" "$*"`,
		);
		const result = harness.sessions(ATTACH, { ...env, YEN_REMOTE_APP: app });
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).toContain(
			`peer:${expected}:sessions attach ${sessionID}\n`,
		);
	});
});
