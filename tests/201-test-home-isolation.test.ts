import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, relative } from "node:path";
import { createIdeTemp } from "./fixtures/ide-temp";

// A test process must never write into the home directory of whoever runs the
// suite: `yen ide` keeps trust lists and evidence under `~/.config/yen/ide`, and
// the real `gh`, `npm` and `go` write device ids, logs and telemetry under
// `$HOME`. Each case below runs a command the suite runs, with the environment
// every test file inherits, and points `HOME` at an empty directory so any
// write that still resolves through `$HOME` lands where this test can see it.

const repoRoot = process.cwd();
const yenBinPath = join(repoRoot, "yen-cli/bin/yen");
const { ideTemp } = createIdeTemp();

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
	const project = ideTemp("yen-home-isolation-project-");
	writeFileSync(join(project, "go.mod"), "module example.com/x\n\ngo 1.22\n");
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
	const home = ideTemp("yen-home-isolation-home-");
	const result = spawnSync(command, args, {
		cwd,
		encoding: "utf8",
		env: { ...process.env, HOME: home },
	});
	expect(result.error).toBeUndefined();
	return filesUnder(home);
}

describe("test processes leave the home directory untouched", () => {
	test("yen ide doctor writes no state under HOME", () => {
		const project = createProject();
		expect(
			runWithScratchHome(
				yenBinPath,
				["ide", "doctor", "--format", "json", project],
				project,
			),
		).toEqual([]);
	});

	test("yen ide merge-readiness writes no state under HOME", () => {
		const project = createProject();
		expect(
			runWithScratchHome(
				yenBinPath,
				["ide", "merge-readiness", project, "--format", "json"],
				project,
			),
		).toEqual([]);
	});

	test("gh, npm and the Go tools on the test PATH write nothing under HOME", () => {
		const project = createProject();
		const probes: [string, string[]][] = [
			["gh", ["pr", "view", "--json", "number"]],
			["npm", ["run", "-s", "test"]],
			["go", ["version"]],
			["gofmt", ["-l", project]],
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
		const state = ideTemp("yen-home-isolation-gh-state-");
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
