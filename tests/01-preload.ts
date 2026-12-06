// Bun test preload entrypoint.
// Keep this file present because bunfig.toml references it.

import { afterAll } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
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

// Run the `yen ide verify` step harness in a non-login shell during tests. Production
// defaults to a login shell (so user toolchains via login profiles resolve), but in
// tests a login shell re-sources /etc/profile (path_helper) — slow and PATH-reordering,
// which both times out fixture steps and bypasses injected fake binaries. Tests that
// spawn the CLI inherit this via process.env. See yen-cli/lib/ide/verify-test.sh.
process.env.YEN_IDE_VERIFY_LOGIN_SHELL ??= "0";

// A test process must never write into the home directory of whoever runs the suite.
// Measured: `yen ide` spawns without `YEN_IDE_STATE_DIR` wrote trust lists, evidence and
// logs into the real `~/.config/yen/ide`, and the real `gh`, `npm` and `go` wrote a device
// id, debug logs, an update check and telemetry under `$HOME`. Every run of this preload gets
// its own scratch directory; a test that asserts on state still passes its own.
// `tests/201-test-home-isolation.test.ts` proves nothing lands under `$HOME`.
const scratch = mkdtempSync(join(tmpdir(), "yen-test-home-"));
// Bun emits no `exit` event here, so a hook removes the directory. Measured: without
// `--parallel` the preload runs once and the hook fires after the last file; with it, the
// preload runs again for each file and the hook fires after that file.
afterAll(() => rmSync(scratch, { force: true, recursive: true }));

process.env.YEN_IDE_STATE_DIR = join(scratch, "ide");
process.env.YEN_AGENTS_STATE_DIR = join(scratch, "agents");
// The `gh` stub below is only a `PATH` entry, and `Bun.spawn` without `env` and a login
// shell both look past it. This variable reaches every child, so a real `gh` finds no login.
process.env.GH_CONFIG_DIR = join(scratch, "gh-config");
// Interactive shells inside zmx sessions otherwise append to `~/.bash_history`.
process.env.HISTFILE = join(scratch, "shell-history");
process.env.PYTHONDONTWRITEBYTECODE = "1";
// `npm run` writes debug logs and an update check under its cache, and reads `~/.npmrc`.
process.env.npm_config_cache = join(scratch, "npm-cache");
process.env.npm_config_userconfig = join(scratch, "npmrc");
process.env.npm_config_update_notifier = "false";

installToolShims(join(scratch, "bin"));

// `gh` is replaced by a stub that always fails, so a test that finds `gh` on `PATH` cannot
// reach GitHub; a test that needs `gh` puts its own fake earlier on `PATH`.
// The Go tools keep working, but with a scratch `HOME` (its telemetry directory has no other
// override), no toolchain or module downloads, and a build cache outside the home.
function installToolShims(dir: string): void {
	mkdirSync(dir);
	writeShim(join(dir, "gh"), [
		'echo "gh is disabled under bun test (tests/01-preload.ts); put a fake gh earlier on PATH" >&2',
		"exit 1",
	]);
	for (const tool of ["go", "gofmt", "gopls"]) {
		const real = Bun.which(tool);
		if (!real) continue;
		writeShim(join(dir, tool), [
			`export HOME=${shellQuote(join(scratch, "go-home"))}`,
			`export GOCACHE=${shellQuote(join(tmpdir(), "yen-test-go-build"))}`,
			"export GOTOOLCHAIN=local GOPROXY=off",
			`exec ${shellQuote(real)} "$@"`,
		]);
	}
	process.env.PATH = `${dir}${delimiter}${process.env.PATH ?? ""}`;
}

function writeShim(path: string, body: string[]): void {
	writeFileSync(path, ["#!/bin/sh", ...body, ""].join("\n"));
	chmodSync(path, 0o755);
}

function shellQuote(value: string): string {
	return `'${value.replaceAll("'", "'\\''")}'`;
}
