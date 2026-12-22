import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	constants,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "..");
const config = JSON.parse(readFileSync(join(repo, "vercel.json"), "utf8"));
const temporary: string[] = [];

afterEach(() => {
	for (const path of temporary.splice(0))
		rmSync(path, { recursive: true, force: true });
});

const PINNED = `bun@${process.versions.bun}`;

/** A checkout whose `bunx` prints its arguments, and whose scripts and `bunx` end with `exitCode`. */
function fixture(version: unknown, exitCode = 0, script = `exit ${exitCode}`) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "bun-runtime-test-")));
	temporary.push(root);
	mkdirSync(join(root, "scripts"));
	mkdirSync(join(root, "bin"));
	copyFileSync(
		join(repo, "scripts/run-pinned-bun.cjs"),
		join(root, "scripts/run-pinned-bun.cjs"),
	);
	writeFileSync(
		join(root, "package.json"),
		JSON.stringify({
			packageManager: version,
			scripts: { build: script },
		}),
	);
	const stub = join(root, "bin/bunx");
	writeFileSync(stub, `#!/bin/sh\nprintf '%s\\n' "$@"\nexit ${exitCode}\n`);
	chmodSync(stub, 0o755);
	return {
		root,
		env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}` },
	};
}

function command(f: ReturnType<typeof fixture>, cmd: string) {
	return spawnSync("/bin/sh", ["-c", cmd], {
		cwd: f.root,
		env: f.env,
		encoding: "utf8",
	});
}

/** The build phase of the wrapper, run by the Bun at `bun`. */
const build = (f: ReturnType<typeof fixture>, bun = process.execPath) =>
	command(f, `"${bun}" scripts/run-pinned-bun.cjs build`);

describe("pinned Bun deployment", () => {
	test("Vercel install and build resolve the declared version without a registry call", () => {
		const f = fixture("bun@1.4.2");
		for (const [key, phase] of [
			["installCommand", "install"],
			["buildCommand", "build"],
		] as const) {
			const result = command(f, config[key]);
			expect(result.status).toBe(0);
			expect(result.stdout.trim().split("\n").slice(0, 3)).toEqual([
				"bun@1.4.2",
				join(f.root, "scripts/run-pinned-bun.cjs"),
				phase,
			]);
		}
	});

	test("a declaration that is not an exact Bun version fails before any download", () => {
		for (const version of [
			null,
			"",
			"bun@latest",
			"npm@1.4.2",
			"bun@1.4.2; echo bad",
		]) {
			const result = command(fixture(version), config.installCommand);
			expect(result.status, `${version}`).toBe(1);
			expect(result.stderr).toContain(
				"packageManager must declare an exact Bun version",
			);
			expect(result.stdout).toBe("");
		}
	});

	test("a failed download or build fails the deployment", () => {
		const f = fixture(PINNED, 23);
		expect(command(f, config.installCommand).status).toBe(23);
		expect(build(f).status).toBe(23);
	});

	test("another Bun than the declared one fails before the build", () => {
		const result = build(fixture("bun@0.0.0"));
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("required 0.0.0");
	});

	// Vercel downloads the runtime as `bun.exe`.
	test.each(["bun", "bun.exe"])(
		"a runtime named %s also runs the scripts that call bun",
		(name) => {
			const f = fixture(PINNED, 0, "bun --version");
			const runtime = join(f.root, name);
			copyFileSync(process.execPath, runtime, constants.COPYFILE_FICLONE);
			chmodSync(runtime, 0o755);
			writeFileSync(join(f.root, "bin/bun"), "#!/bin/sh\nexit 97\n", {
				mode: 0o755,
			});
			const result = build(f, runtime);
			expect(result.status).toBe(0);
			const { bun } = process.versions;
			expect(result.stdout).toContain(
				`[bun-runtime] PASS build: required=${bun} running=${bun}`,
			);
			expect(result.stdout.trim().split("\n").at(-1)).toBe(`${bun}`);
		},
	);
});

test("no package.json script runs a file that is not in the tree", () => {
	const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as {
		scripts: Record<string, string>;
	};
	const missing: string[] = [];
	for (const [name, line] of Object.entries(pkg.scripts))
		for (const m of line.matchAll(
			/(?:^|[\s=])((?:\.\/)?(?:scripts|tests)\/[^\s;&|"']+)/g,
		)) {
			const path = (m[1] ?? "").replace(/^\.\//, "");
			if (!existsSync(join(repo, path))) missing.push(`${name}: ${path}`);
		}
	expect(missing).toEqual([]);
});
