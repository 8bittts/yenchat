import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, statSync } from "node:fs";
import { join } from "node:path";
import { describeWithZmx } from "./fixtures/local-sessions";

// The CLI's repair of the session directory never makes anything more open
// and never stops a command when a change fails (_docs/01-architecture.md ->
// Persistent sessions; _docs/04-security.md -> What the session directory
// exposes). tests/173 covers the 0750 repair and the symlink rule.

const mode = (path: string) => statSync(path).mode & 0o777;

describeWithZmx(
	"yen sessions repairs the session directory without opening it further",
	(sessions, test) => {
		test("only group and other access is removed; owner bits and a locked directory stay as they were", () => {
			const directory = sessions.folder("modes", {
				own: 0o750,
				logs: 0o000,
				bin: 0o570,
			});
			const result = sessions.yen(["list"], { YEN_SESSIONS_DIR: directory });
			const modes = ["", "logs", "bin"].map((name) =>
				mode(join(directory, name)),
			);
			for (const name of ["logs", "bin"])
				chmodSync(join(directory, name), 0o700);
			expect(result.status, result.stderr).toBe(0);
			expect(modes).toEqual([0o700, 0o000, 0o500]);
		});

		test("a change that fails leaves that directory as it was and the command still runs", () => {
			const directory = sessions.folder("immutable", {
				own: 0o750,
				logs: 0o750,
				bin: 0o750,
			});
			const logs = join(directory, "logs");
			// An immutable directory refuses chmod, even from its owner.
			expect(spawnSync("/usr/bin/chflags", ["uchg", logs]).status).toBe(0);
			const result = sessions.yen(["list", "--porcelain"], {
				YEN_SESSIONS_DIR: directory,
			});
			spawnSync("/usr/bin/chflags", ["nouchg", logs]);
			expect(result.status, result.stderr).toBe(0);
			expect(result.stdout).toBe("yen-sessions\t1\n");
			expect(mode(logs)).toBe(0o750);
			expect(mode(directory)).toBe(0o700);
			expect(mode(join(directory, "bin"))).toBe(0o700);
		});
	},
);
