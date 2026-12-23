import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { describeWithZmx, zmx } from "./fixtures/local-sessions";

// `yen sessions` names each session's folder. zmx reports a folder as a
// percent-encoded file:// URL until the shell names it, and YEN's shell
// integration names it as a kitty-shell-cwd:// URL, which is not encoded.

describeWithZmx("the folder that yen sessions shows", (sessions, zmxTest) => {
	const root = realpathSync(sessions.root);

	/** The folder column for a new session that starts in `cwd`, once it matches or after 30 seconds. */
	function listed(cwd: string, command: string[], wait: RegExp) {
		const id = crypto.randomUUID().toUpperCase();
		const own = { ZMX_DIR: sessions.directory, ZMX_DIR_MODE: "0700" };
		const env = sessions.environment(own);
		const run = spawnSync(zmx, ["run", id, "-d", ...command], { cwd, env });
		expect(run.status, String(run.stderr)).toBe(0);
		for (const end = Date.now() + 30_000; ; Bun.sleepSync(100)) {
			const list = sessions.yen(["list", "--porcelain"]);
			expect(list.status, list.stderr).toBe(0);
			const rows = list.stdout.split("\n").filter((row) => row.startsWith(id));
			expect(rows.length).toBeLessThanOrEqual(1);
			const fields = rows[0]?.split("\t") ?? [];
			if (rows[0]) expect(fields).toHaveLength(4);
			const folder = fields[3] ?? "";
			if (wait.test(folder) || Date.now() > end) return folder;
		}
	}

	zmxTest.each([
		["spaces and accents", "My Project é", "My Project é"],
		["a percent sign that looks encoded", "100%25 done", "100%25 done"],
		// A control character must never reach the terminal or start a new row.
		["a newline, a tab and an escape", "a\nb\tc\x1bd", "a?b?c?d"],
	])("a folder whose name has %s", (_what, name, shown) => {
		mkdirSync(join(root, name));
		expect(listed(join(root, name), ["/bin/sleep", "120"], /./)).toBe(
			join(root, shown),
		);
	});

	zmxTest.each([
		// YEN's shell integration writes the path as it is.
		["kitty-shell-cwd://localhost/plain%20name", "/plain%20name"],
		["file://localhost/plain%20name", "/plain name"],
		["file://localhost/plain%0aname%c2%9b", "/plain?name?"],
		["file://localhost/plain%zz", "/plain%zz"],
		["file://localhost/plain%4", "/plain%4"],
		["file://localhost/plain\\x41name", "/plain\\x41name"],
	])("a folder that the shell names %s", (url, shown) => {
		const format = url.replaceAll("%", "%%").replaceAll("\\", "\\\\");
		const report = `\\033]7;${format}\\007`;
		const command = ["/bin/sh", "-c", `printf '${report}'; exec sleep 120`];
		expect(listed(root, command, /plain/)).toBe(shown);
	});
});
