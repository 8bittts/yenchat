// Bun test preload entrypoint.
// Keep this file present because bunfig.toml references it.

import { afterAll } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";

// [CRITICAL] A test process must never hold a live provider credential.
// `bun test` skips `.env.local` (NODE_ENV=test) but inherits the shell environment, and the
// operator shell exports RESEND_API_KEY globally. Measured: on a Monday UTC a since-removed
// owner-report route test found that key, sent a real production email, and consumed the
// day's idempotency key, so the scheduled send then failed with a 409.
// A test that needs a provider injects a fake client.
export const LIVE_CREDENTIAL_NAME =
	/(?:API_KEY|_TOKEN|_SECRET|SECRET_KEY|_PASSWORD|SERVICE_ROLE_KEY)$/;

for (const name of Object.keys(process.env)) {
	if (LIVE_CREDENTIAL_NAME.test(name)) delete process.env[name];
}

// A test process must never write into the home directory of whoever runs the suite.
// Measured: the real `gh` and `npm` wrote a device id, debug logs and an update check
// under `$HOME`. Every run of this preload gets its own scratch directory; a test
// that asserts on state still passes its own.
// `tests/201-test-home-isolation.test.ts` proves the `gh` stub and the absent login.
//
// It is also the temporary folder of the file and its children, and it is not in the user's own
// one: Bun reads every parent folder of a script that it starts, and that folder can hold
// hundreds of thousands of entries. Measured with 368,549: 2 s for each start, against 0.06 s.
const scratch = mkdtempSync(join(realpathSync("/tmp"), "yen-test-"));
process.env.TMPDIR = scratch;
// Bun emits no `exit` event here, so a hook removes the directory. Measured: without
// `--parallel` the preload runs once and the hook fires after the last file; with it, the
// preload runs again for each file and the hook fires after that file.
afterAll(() => rmSync(scratch, { force: true, recursive: true }));

// The `gh` stub below is only a `PATH` entry, and `Bun.spawn` without `env` and a login
// shell both look past it. This variable reaches every child, so a real `gh` finds no login.
process.env.GH_CONFIG_DIR = join(scratch, "gh-config");
// Interactive shells inside zmx sessions otherwise append to `~/.bash_history`.
process.env.HISTFILE = join(scratch, "shell-history");
process.env.PYTHONDONTWRITEBYTECODE = "1";

installToolShims(join(scratch, "bin"));

// `gh` is replaced by a stub that always fails, so a test that finds `gh` on `PATH` cannot
// reach GitHub; a test that needs `gh` puts its own fake earlier on `PATH`.
function installToolShims(dir: string): void {
	mkdirSync(dir);
	writeShim(join(dir, "gh"), [
		'echo "gh is disabled under bun test (tests/01-preload.ts); put a fake gh earlier on PATH" >&2',
		"exit 1",
	]);
	process.env.PATH = `${dir}${delimiter}${process.env.PATH ?? ""}`;
}

function writeShim(path: string, body: string[]): void {
	writeFileSync(path, ["#!/bin/sh", ...body, ""].join("\n"));
	chmodSync(path, 0o755);
}
