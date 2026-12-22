import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CliBundle } from "./fixtures/cli-bundle";
import { installShellIntegration } from "./fixtures/engine-shell";

// The public contracts of the zsh and bash integrations (_docs/12-commands.md,
// the ECA rows of rebuild/rows/entry-shell-cli.jsonl) that need no terminal:
// the ssh wrappers, the resource root and the user's exit traps. Each shell
// loads the integration the bundle ships, the engine's script behind YEN's
// addendum, and is interactive, has a home of its own and reads no user file.

const SHELLS = {
	bash: {
		init: ":",
		options: ["--norc", "--noprofile", "-ic"],
		source: "bash/yen.bash",
	},
	zsh: {
		init: "_yen_deferred_init >/dev/null",
		options: ["-f", "-ic"],
		source: "zsh/yen-integration",
	},
} as const;
type Shell = keyof typeof SHELLS;

let app: CliBundle;
beforeEach(() => {
	app = new CliBundle();
	installShellIntegration(join(app.resources, "yen/shell-integration"));
	mkdirSync(join(app.root, "tmp"));
}, 30_000);
afterEach(() => app.remove());

/** Run lines in an interactive shell that has loaded the integration; `before` runs first. */
function shell(
	name: Shell,
	body: string[],
	over: { before?: string[]; env?: Record<string, string> } = {},
) {
	const script = join(
		app.resources,
		"yen/shell-integration",
		SHELLS[name].source,
	);
	const r = spawnSync(
		`/bin/${name}`,
		[
			...SHELLS[name].options,
			[
				...(over.before ?? []),
				`source ${script} >/dev/null`,
				SHELLS[name].init,
				...body,
			].join("\n"),
		],
		{
			cwd: app.home,
			encoding: "utf8",
			env: {
				HOME: app.home,
				NODE_ENV: "test",
				PATH: `${app.path}:/usr/bin:/bin`,
				TERM: "xterm-yen",
				TMPDIR: join(app.root, "tmp"),
				YEN_BIN_DIR: join(app.resources, "bin"),
				YEN_RESOURCES_DIR: join(app.resources, "yen"),
				...over.env,
			},
			killSignal: "SIGKILL",
			timeout: 20_000,
		},
	);
	expect(r.error).toBeUndefined();
	return r;
}

const ssh = (features: string) => ({ env: { YEN_SHELL_FEATURES: features } });
for (const name of ["zsh", "bash"] as const)
	describe(`${name}`, () => {
		test("has no ssh function without an ssh feature", () => {
			const kind = name === "zsh" ? "whence -w ssh" : "type -t ssh";
			const plain = shell(name, [kind], ssh("cursor,sudo,title"));
			expect(plain.stdout.trim()).toBe(
				name === "zsh" ? "ssh: command" : "file",
			);
			const wrapped = shell(name, [kind], ssh("ssh-env"));
			expect(wrapped.stdout.trim()).toBe(
				name === "zsh" ? "ssh: function" : "function",
			);
		});

		// The engine's `+ssh` action sets the environment, installs the
		// terminfo entry and keeps the host cache; the wrapper only turns the
		// features into its flags, through the bundled CLI.
		for (const [features, flags] of [
			["ssh-env", ["--terminfo=false"]],
			["ssh-terminfo", ["--forward-env=false"]],
			["ssh-env,ssh-terminfo", []],
		] as const)
			test(
				`${features} hands the connection to yen +ssh ${flags.join(" ")}`.trim(),
				() => {
					app.bundled("yen", "exit 7");
					app.onPath("ssh");
					const r = shell(
						name,
						["ssh -p 22 host 'a b'", "echo status=$?"],
						ssh(features),
					);
					expect(app.calls()).toEqual([
						["bundled yen", "+ssh", ...flags, "--", "-p", "22", "host", "a b"],
					]);
					expect(r.stdout).toBe("status=7\n");
				},
			);

		test("a ?? alias of the user's stays", () => {
			app.bundled("yen");
			const r = shell(name, ["alias '??'"], {
				before: ["alias '??'='echo mine'"],
			});
			expect(r.stdout).toContain("echo mine");
			expect(r.stdout).not.toContain("yenwhy");
		});

		test("takes the file browser from the bundle, not from PATH", () => {
			app.bundled("browse");
			app.onPath("browse");
			shell(name, ["browse status"], { env: { YEN_BIN_DIR: "" } });
			expect(app.calls()).toEqual([["bundled browse", "status"]]);
		});

		test("keeps the user's traps, exit hooks and exit status at exit", () => {
			const r = shell(name, ["exit 7"], {
				before: [
					"trap 'echo user-term' TERM",
					"trap 'echo user-exit' EXIT",
					...(name === "zsh"
						? [
								"user_hook() { echo user-hook; }",
								"zshexit_functions+=(user_hook)",
							]
						: []),
				],
			});
			expect(r.status).toBe(7);
			expect(r.stdout).toContain("user-exit");
			if (name === "zsh") expect(r.stdout).toContain("user-hook");
			expect(r.stdout).not.toContain("user-term");
		}, 30_000);
	});
