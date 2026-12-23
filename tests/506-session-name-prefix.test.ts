import { expect } from "bun:test";
import { readdirSync } from "node:fs";
import { describeWithZmx } from "./fixtures/local-sessions";

// A person who also uses zmx on its own can export ZMX_SESSION_PREFIX, which
// zmx puts in front of every session name it is given. A YEN session is named
// by its pane's UUID and nothing else, so under a prefix `yen sessions` would
// end nothing and open a new session beside the one it was asked for.

describeWithZmx(
	"yen sessions under an exported prefix",
	(sessions, zmxTest) => {
		zmxTest(
			"lists, attaches to and ends the session it was given, and makes no other",
			() => {
				const paneID = "2D3E4F5A-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
				const yen = (...args: string[]) =>
					sessions.yen(args, { ZMX_SESSION_PREFIX: "work-" });
				const sockets = () =>
					readdirSync(sessions.directory).filter((name) =>
						name.endsWith(paneID),
					);

				sessions.start(paneID, "/bin/sleep", "120");
				const listed = yen("list", "--porcelain");
				expect(listed.status, listed.stderr).toBe(0);
				expect(listed.stdout).toContain(`${paneID}\tdetached\t`);

				// Without a terminal zmx cannot stay attached; it must still not
				// have started a session under another name.
				yen("attach", paneID);
				expect(sockets()).toEqual([paneID]);

				const ended = yen("kill", paneID);
				expect(ended.status, ended.stderr).toBe(0);
				expect(sessions.ended(paneID)).toBe(true);
				expect(sockets()).toEqual([]);
			},
		);
	},
);
