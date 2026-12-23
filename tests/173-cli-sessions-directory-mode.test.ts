import { expect } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	renameSync,
	statSync,
	symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { describeWithZmx } from "./fixtures/local-sessions";

// The session directory holds sockets and zmx logs that record working
// directories and environment values, so YEN keeps it 0700: the CLI repairs an
// existing directory and runs every zmx with ZMX_DIR_MODE=0700, because zmx
// creates logs/ with 0750 otherwise. tests/178 covers what the repair must
// leave as it is.

const paneID = "6F1D2C3B-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
const mode = (path: string) => statSync(path).mode & 0o777;

describeWithZmx(
	"yen sessions keeps the session directory private",
	(sessions, test) => {
		/// A session directory and its logs/ and bin/ as zmx's default leaves them.
		const groupReadable = (name: string) =>
			sessions.folder(name, { own: 0o750, logs: 0o750, bin: 0o750 });

		test("list repairs a 0750 directory, logs/ and bin/ to 0700", () => {
			const directory = groupReadable("list");
			const result = sessions.yen(["list"], { YEN_SESSIONS_DIR: directory });
			expect(result.status, result.stderr).toBe(0);
			for (const name of ["", "logs", "bin"])
				expect(mode(join(directory, name)), name).toBe(0o700);
		});

		test("attach repairs the directory even when the session is missing", () => {
			const directory = groupReadable("attach");
			const result = sessions.yen(["attach", paneID], {
				YEN_SESSIONS_DIR: directory,
			});
			expect(result.status).toBe(1);
			expect(mode(directory)).toBe(0o700);
		});

		test("the repair never follows a symlink", () => {
			const open = { own: 0o755, logs: 0o755, bin: 0o755 };
			const elsewhere = sessions.folder("elsewhere", open);
			const linked = join(sessions.root, "linked");
			symlinkSync(elsewhere, linked);
			sessions.yen(["list"], { YEN_SESSIONS_DIR: linked });
			expect(mode(elsewhere)).toBe(0o755);
			expect(mode(join(elsewhere, "logs"))).toBe(0o755);

			const real = join(sessions.root, "real");
			mkdirSync(real);
			chmodSync(real, 0o750);
			symlinkSync(elsewhere, join(real, "logs"));
			const result = sessions.yen(["list"], { YEN_SESSIONS_DIR: real });
			expect(result.status, result.stderr).toBe(0);
			expect(mode(real)).toBe(0o700);
			expect(mode(elsewhere)).toBe(0o755);
		});

		test("zmx run by the CLI creates logs/ as 0700 (kill on a real session)", () => {
			sessions.start(paneID, "/bin/sleep", "120");
			const logs = join(sessions.directory, "logs");
			// zmx recreates logs/ on its next run; the CLI's run must make it private.
			renameSync(logs, join(sessions.root, "old-logs"));
			const result = sessions.yen(["kill", paneID]);
			expect(result.status, result.stderr).toBe(0);
			expect(mode(logs)).toBe(0o700);
		});
	},
);
