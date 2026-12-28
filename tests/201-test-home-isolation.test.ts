import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { LIVE_CREDENTIAL_NAME } from "./01-preload";
import { createCliTemp } from "./fixtures/cli-temp";

// No test may reach the operator's GitHub login: `gh` on the test PATH is a
// stub that always fails, and a real one found another way has no login.

const { cliTemp } = createCliTemp();
const shims = join(dirname(String(process.env.GH_CONFIG_DIR)), "bin");
const realGh = Bun.which("gh", {
	PATH: String(process.env.PATH)
		.split(delimiter)
		.filter((entry) => entry !== shims)
		.join(delimiter),
});

describe("the operator's GitHub login stays out of reach", () => {
	test("gh on the test PATH is a stub that fails", () => {
		expect(Bun.which("gh", { PATH: String(process.env.PATH) })).toBe(
			join(shims, "gh"),
		);
		const result = spawnSync("gh", ["auth", "status"], { encoding: "utf8" });
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("gh is disabled under bun test");
	});

	test.skipIf(!realGh)(
		"a real gh reached past the PATH stub finds no login",
		() => {
			// The stub is only a PATH entry; Bun.spawn without env and a login shell
			// both find the real tool, so the login must be out of reach by variable.
			// HOME stays real, so only GH_CONFIG_DIR hides the login. gh keeps a
			// device id under its state folder, so that one moves to a scratch one.
			const state = cliTemp("yen-home-isolation-gh-state-");
			const result = spawnSync(String(realGh), ["auth", "status"], {
				encoding: "utf8",
				env: {
					...process.env,
					XDG_CACHE_HOME: state,
					XDG_DATA_HOME: state,
					XDG_STATE_HOME: state,
				},
			});
			expect(result.status).toBe(1);
			expect(`${result.stdout}${result.stderr}`).toContain("not logged in");
		},
	);
});

// The operator shell exports provider keys (RESEND_API_KEY among them), and `bun test`
// inherits the shell. The preload must strip every credential-shaped name before any
// test file loads, so no test can reach a real provider by accident.
describe("test preload credential strip", () => {
	test("no credential-shaped variable survives into the test process", () => {
		const leaked = Object.keys(process.env).filter((name) =>
			LIVE_CREDENTIAL_NAME.test(name),
		);
		expect(leaked).toEqual([]);
	});

	test("the pattern covers the credential suffixes and spares build metadata", () => {
		for (const name of [
			"RESEND_API_KEY",
			"GITHUB_TOKEN",
			"CRON_SECRET",
			"STRIPE_SECRET_KEY",
			"DB_PASSWORD",
			"SUPABASE_SERVICE_ROLE_KEY",
		]) {
			expect(LIVE_CREDENTIAL_NAME.test(name), name).toBe(true);
		}
		for (const name of ["PATH", "HOME", "NODE_ENV", "VERCEL_GIT_COMMIT_SHA"]) {
			expect(LIVE_CREDENTIAL_NAME.test(name), name).toBe(false);
		}
	});
});

// Bun reads every parent folder of a script that it starts. The user's own temporary folder can
// hold hundreds of thousands of entries, and then each start takes seconds.
describe("the temporary folder of a test file", () => {
	const own = /^\/private\/tmp\/yen-test-[^/]+$/;

	test("is its own small folder, here and in a child", () => {
		expect(tmpdir()).toMatch(own);
		const child = spawnSync(
			"/bin/sh",
			["-c", 'dirname "$(mktemp -d "$TMPDIR/x.XXXX")"'],
			{ encoding: "utf8" },
		);
		expect(child.stdout.trim()).toBe(tmpdir());
	});

	test("goes when the file ends", () => {
		const file = join(tmpdir(), "own.test.ts");
		writeFileSync(
			file,
			'import { test } from "bun:test";\nimport { tmpdir } from "node:os";\ntest("x", () => console.log(`folder=${tmpdir()}`));\n',
		);
		const preload = join(import.meta.dir, "01-preload.ts");
		const run = spawnSync(
			process.execPath,
			["test", "--preload", preload, file],
			{ encoding: "utf8" },
		);
		expect(run.status, run.stderr).toBe(0);
		const folder = /folder=(\S+)/.exec(run.stdout)?.[1] ?? "";
		expect(folder).toMatch(own);
		expect(folder).not.toBe(tmpdir());
		expect(existsSync(folder)).toBe(false);
	});
});
