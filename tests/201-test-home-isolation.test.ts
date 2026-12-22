import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, relative } from "node:path";
import { LIVE_CREDENTIAL_NAME } from "./01-preload";
import { createCliTemp } from "./fixtures/cli-temp";

// A test process must never write into the home directory of whoever runs the
// suite: the real `gh` and `npm` write device ids, logs and telemetry
// under `$HOME`. Each case below runs a command the suite runs, with the environment
// every test file inherits, and points `HOME` at an empty directory so any
// write that still resolves through `$HOME` lands where this test can see it.

const { cliTemp } = createCliTemp();

function filesUnder(root: string): string[] {
	const found: string[] = [];
	for (const entry of readdirSync(root, {
		recursive: true,
		withFileTypes: true,
	})) {
		if (entry.isDirectory()) continue;
		found.push(relative(root, join(entry.parentPath, entry.name)));
	}
	return found.sort();
}

function createProject(): string {
	const project = cliTemp("yen-home-isolation-project-");
	writeFileSync(
		join(project, "package.json"),
		JSON.stringify({ name: "x", private: true, scripts: { test: "true" } }),
	);
	mkdirSync(join(project, "src"));
	writeFileSync(join(project, "src", "index.js"), "console.log('x')\n");
	const git = spawnSync("git", ["init", "-q", "-b", "main"], {
		cwd: project,
		encoding: "utf8",
	});
	expect(git.status).toBe(0);
	return project;
}

function runWithScratchHome(
	command: string,
	args: string[],
	cwd: string,
): string[] {
	const home = cliTemp("yen-home-isolation-home-");
	const result = spawnSync(command, args, {
		cwd,
		encoding: "utf8",
		env: { ...process.env, HOME: home },
	});
	expect(result.error).toBeUndefined();
	return filesUnder(home);
}

describe("test processes leave the home directory untouched", () => {
	test("gh and npm on the test PATH write nothing under HOME", () => {
		const project = createProject();
		const probes: [string, string[]][] = [
			["gh", ["pr", "view", "--json", "number"]],
			["npm", ["run", "-s", "test"]],
		];
		const writes: Record<string, string[]> = {};
		const expected: Record<string, string[]> = {};
		for (const [tool, args] of probes) {
			if (!Bun.which(tool)) continue;
			writes[tool] = runWithScratchHome(tool, args, project);
			expected[tool] = [];
		}
		expect(writes).toEqual(expected);
	});

	test("a real gh reached past the PATH stub finds no login", () => {
		// The stub is only a PATH entry; Bun.spawn without env and a login shell
		// both find the real tool, so the login must be out of reach by variable.
		const shims = join(dirname(String(process.env.GH_CONFIG_DIR)), "bin");
		const real = Bun.which("gh", {
			PATH: String(process.env.PATH)
				.split(delimiter)
				.filter((entry) => entry !== shims)
				.join(delimiter),
		});
		if (!real) return;
		// HOME stays real, so only GH_CONFIG_DIR hides the login. gh keeps a
		// device id under its state folder, so that one moves to a scratch one.
		const state = cliTemp("yen-home-isolation-gh-state-");
		const result = spawnSync(real, ["auth", "status"], {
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
	});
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
