import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { join } from "node:path";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";

// `yen sessions` names each session's folder. zmx reports a folder as a
// percent-encoded file:// URL until the shell names it, and YEN's shell
// integration names it as a kitty-shell-cwd:// URL, which is not encoded.

setDefaultTimeout(60_000);
const root = join(import.meta.dir, "..");
const zmx = join(root, "yen-terminal/customizations/vendor/zmx/zmx");
const vendored = existsSync(zmx);
// A short directory: a Unix socket path caps at 104 bytes.
const work = realpathSync(mkdtempSync("/tmp/yzl-"));
const sessions = join(work, "s");
mkdirSync(sessions, { mode: 0o700 });
const started: string[] = [];

function environment(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, YEN_LIB: "" };
	for (const key of Object.keys(env)) {
		if (key.startsWith("ZMX_")) delete env[key];
	}
	return { ...env, YEN_SESSIONS_DIR: sessions };
}

const zmxRun = (args: string[], cwd = work) =>
	spawnSync(zmx, args, {
		cwd,
		encoding: "utf8",
		env: { ...environment(), ZMX_DIR: sessions, ZMX_DIR_MODE: "0700" },
		timeout: 10_000,
	});

afterAll(() => {
	if (started.length) zmxRun(["kill", ...started]);
	rmSync(work, { recursive: true, force: true });
});

/** The folder column for a new session that starts in `cwd` and runs `command`. */
async function listed(cwd: string, command: string[], wait: RegExp) {
	const id = crypto.randomUUID().toUpperCase();
	started.push(id);
	expect(zmxRun(["run", id, "-d", ...command], cwd).status).toBe(0);
	let folder = "";
	for (let i = 0; i < 40 && !wait.test(folder); i++) {
		await Bun.sleep(100);
		const list = spawnSync(
			join(root, "yen-cli/bin/yen"),
			["sessions", "list", "--porcelain"],
			{ encoding: "utf8", env: environment(), timeout: 15_000 },
		);
		expect(list.status, list.stderr).toBe(0);
		const rows = list.stdout.split("\n").filter((row) => row.startsWith(id));
		expect(rows.length).toBeLessThanOrEqual(1);
		const fields = rows[0]?.split("\t") ?? [];
		if (rows[0]) expect(fields).toHaveLength(4);
		folder = fields[3] ?? "";
	}
	return folder;
}

test("the vendored zmx is present", () => {
	requireGeneratedPath(
		zmx,
		"the session listing folder test",
		"run scripts/48-vendor-zmx.sh",
	);
});

test.skipIf(!vendored).each([
	["spaces and accents", "My Project é", "My Project é"],
	["a percent sign that looks encoded", "100%25 done", "100%25 done"],
	["a backslash", "back\\x41slash", "back\\x41slash"],
	// A control character must never reach the terminal or start a new row.
	["a newline, a tab and an escape", "a\nb\tc\x1bd", "a?b?c?d"],
])("a folder whose name has %s", async (_what, name, shown) => {
	const folder = join(work, name);
	mkdirSync(folder);
	expect(await listed(folder, ["/bin/sleep", "60"], /./)).toBe(
		join(work, shown),
	);
});

test.skipIf(!vendored).each([
	// YEN's shell integration writes the path as it is.
	["kitty-shell-cwd://localhost/plain%20name", "/plain%20name"],
	["file://localhost/plain%20name", "/plain name"],
	["file://localhost/plain%0aname%c2%9b", "/plain?name?"],
	["file://localhost/plain%zz", "/plain%zz"],
	["file://localhost/plain%4", "/plain%4"],
])("a folder that the shell names %s", async (url, shown) => {
	const report = `\\033]7;${url.replaceAll("%", "%%")}\\007`;
	const command = ["/bin/sh", "-c", `printf '${report}'; exec sleep 60`];
	expect(await listed(work, command, /plain/)).toBe(shown);
});
