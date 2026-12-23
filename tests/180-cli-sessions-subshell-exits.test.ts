import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
	header,
	remoteHarness,
	repoRoot,
	sessionEnvironment,
} from "./fixtures/sessions-remote-harness";

// A function that exits inside `$(...)` ends only that subshell. The local
// listing (list_sessions) stops that way when zmx is missing, and must still
// stop the CLI with its status. tests/176 holds the other call site, the remote
// command builder, which refuses a bad YEN_REMOTE_APP.

const harness = remoteHarness();

test.each([
	["porcelain", ["--porcelain"], `${header}\n`],
	["table", [], ""],
])(
	"yen sessions list without zmx fails and does not claim that there are no sessions (%s)",
	(_, flags, stdout) => {
		// A copy of the CLI has no bundled or development zmx beside it.
		const copy = join(harness.sshDir, "yen-cli");
		cpSync(join(repoRoot, "yen-cli"), copy, { recursive: true });
		const sessions = join(harness.sshDir, "zmx");
		mkdirSync(sessions);
		const result = spawnSync(
			join(copy, "bin/yen"),
			["sessions", "list", ...flags],
			{
				encoding: "utf8",
				env: sessionEnvironment(harness.sshDir, { YEN_SESSIONS_DIR: sessions }),
			},
		);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("zmx is not available; reinstall YEN.");
		expect(result.stdout).toBe(stdout);
	},
);
