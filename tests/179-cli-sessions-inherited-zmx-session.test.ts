import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describeWithZmx, zmx } from "./fixtures/local-sessions";
import { repoRoot } from "./fixtures/sessions-remote-harness";

// An app launched from inside a persistent pane inherits that pane's
// ZMX_SESSION and passes it to `zmx kill` when a pane closes, and a shell in a
// pane passes it to `yen sessions`. zmx refuses an attach under it as nested;
// listing and ending must still work. Measured with the vendored zmx:
// `ls` marks the row of the session it names with a leading arrow instead of
// two spaces, which both readers skip (the CLI's `list_sessions` and
// `PersistentSessionReaper.parseList` both start at `name=`).

const helper = join(repoRoot, "yen-cli/lib/list-pane-sessions.sh");
const paneID = "0B1C2D3E-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
const otherID = "1C2D3E4F-0A4E-4F5A-9B8C-1D2E3F4A5B6C";

describeWithZmx("an inherited ZMX_SESSION", (sessions, test) => {
	test("does not stop the reaper's listing or the CLI from listing and ending a session", () => {
		sessions.start(paneID, "/bin/sleep", "120");
		for (const inherited of [otherID, paneID]) {
			// What the CLI and PersistentSessionReaper run.
			const listed = spawnSync("/bin/bash", [helper, sessions.directory, zmx], {
				encoding: "utf8",
				env: sessions.environment({
					ZMX_SESSION: inherited,
					ZMX_DIR: sessions.directory,
				}),
			});
			expect(listed.status, listed.stderr).toBe(0);
			const row = listed.stdout
				.split("\n")
				.find((line) => line.includes(`name=${paneID}\t`));
			expect(row, listed.stdout).toMatch(/\tclients=0(\t|$)/);
			expect(row).not.toContain("err=");

			const cli = sessions.yen(["list", "--porcelain"], {
				ZMX_SESSION: inherited,
			});
			expect(cli.status, cli.stderr).toBe(0);
			expect(cli.stdout).toMatch(
				new RegExp(`^${paneID}\\tdetached\\t\\d+\\t/`, "m"),
			);
		}

		const ended = sessions.zmx(["kill", paneID], { ZMX_SESSION: otherID });
		expect(ended.status, ended.stderr).toBe(0);
		expect(sessions.ended(paneID)).toBe(true);
	});
});
