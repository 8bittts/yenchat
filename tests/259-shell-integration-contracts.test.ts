import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CliBundle } from "./fixtures/cli-bundle";

// The public contracts of the zsh and bash integrations (_docs/12-commands.md,
// the ECA rows of rebuild/rows/entry-shell-cli.jsonl) that need no terminal:
// the ssh wrappers, the resource root and the user's exit traps.
// Each shell is interactive, has a home of its own and reads no user file.

const integrations = join(
	import.meta.dir,
	"../yen-terminal/customizations/shell-integration",
);

const SHELLS = {
	bash: {
		init: ":",
		options: ["--norc", "--noprofile", "-ic"],
		source: "bash/yen-integration.bash",
	},
	zsh: {
		init: "_yen_deferred_init >/dev/null",
		options: ["-f", "-ic"],
		source: "zsh/yen-integration.zsh",
	},
} as const;
type Shell = keyof typeof SHELLS;

let app: CliBundle;
beforeEach(() => {
	app = new CliBundle();
	mkdirSync(join(app.root, "shell"));
	writeFileSync(
		join(app.root, "shell/bash-preexec.sh"),
		"precmd_functions=()\npreexec_functions=()\n",
	);
	mkdirSync(join(app.root, "tmp"));
});
afterEach(() => app.remove());

/** Run lines in an interactive shell that has loaded the integration; `before` runs first. */
function shell(
	name: Shell,
	body: string[],
	over: { before?: string[]; env?: Record<string, string> } = {},
) {
	const script = join(app.root, "shell/integration");
	copyFileSync(join(integrations, SHELLS[name].source), script);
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
				YEN_WELCOME_SHOWN: "1",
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
/** The calls of the ssh stand-in that open a connection; `ssh -G` only reads the configuration. */
const connections = () =>
	app.calls().filter((c) => c[0] === "ssh" && c[1] !== "-G");
const sockets = () =>
	readdirSync("/tmp").filter((n) => n.startsWith("yen-ssh-fixtureuser."));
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

		test("ssh-env sends the terminal's names and falls back to xterm-256color", () => {
			app.onPath("ssh", `echo "TERM=$TERM"; exit 7`);
			const r = shell(
				name,
				["ssh -p 22 host 'a b'", "echo status=$?"],
				ssh("ssh-env"),
			);
			expect(connections()).toEqual([
				[
					"ssh",
					"-o",
					"SetEnv COLORTERM=truecolor",
					"-o",
					"SendEnv TERM_PROGRAM TERM_PROGRAM_VERSION",
					"-p",
					"22",
					"host",
					"a b",
				],
			]);
			expect(r.stdout).toBe("TERM=xterm-256color\nstatus=7\n");
		});

		/** ssh as three answers: the configuration, the install of the entry, and the session. */
		const remote = (install: number) =>
			app.onPath(
				"ssh",
				[
					`if [ "$1" = -G ]; then printf 'user fixtureuser\\nhostname fixture.example\\n'; exit 0; fi`,
					`case "$*" in *ControlMaster=yes*) cat > '${app.root}/sent'; exit ${install} ;; esac`,
					`echo "TERM=$TERM"`,
				].join("\n"),
			);
		const cache = (known: boolean) =>
			app.bundled(
				"yen",
				`case "$2" in --host=*) exit ${known ? 0 : 1} ;; esac`,
			);
		const cached = () =>
			app
				.calls()
				.filter((c) => c[0] === "bundled yen")
				.map((c) => c.slice(1).join(" "));

		test("ssh-terminfo installs the entry once, remembers the host and removes its socket folder", () => {
			app.onPath("infocmp", "echo xterm-yen-entry");
			remote(0);
			cache(false);
			const r = shell(name, ["ssh host"], ssh("ssh-terminfo"));
			expect(r.stdout).toBe("TERM=xterm-yen\n");
			const [install, session, ...more] = connections();
			expect(more).toEqual([]);
			expect(install).toContain("ControlMaster=yes");
			const path = install?.find((a) => a.startsWith("ControlPath="));
			expect(path).toMatch(/^ControlPath=\/tmp\/yen-ssh-fixtureuser\./);
			expect(session).toEqual(["ssh", "-o", path as string, "host"]);
			expect(readFileSync(join(app.root, "sent"), "utf8")).toBe(
				"xterm-yen-entry\n",
			);
			expect(cached()).toEqual([
				"+ssh-cache --host=fixtureuser@fixture.example",
				"+ssh-cache --add=fixtureuser@fixture.example",
			]);
			expect(sockets()).toEqual([]);
		});

		test("ssh-terminfo uses a host it knows without a second install", () => {
			app.onPath("infocmp", "echo xterm-yen-entry");
			remote(0);
			cache(true);
			const r = shell(name, ["ssh host"], ssh("ssh-terminfo"));
			expect(r.stdout).toBe("TERM=xterm-yen\n");
			expect(connections()).toEqual([["ssh", "host"]]);
		});

		test("ssh-terminfo warns and falls back when the host cannot compile the entry", () => {
			app.onPath("infocmp", "echo xterm-yen-entry");
			remote(1);
			cache(false);
			const r = shell(name, ["ssh host"], ssh("ssh-terminfo"));
			expect(r.stderr).toContain("Warning: Failed to install terminfo.");
			expect(r.stdout).toBe("TERM=xterm-256color\n");
			expect(cached().filter((c) => c.includes("--add"))).toEqual([]);
			expect(sockets()).toEqual([]);
		});

		test("a ?? alias of the user's stays", () => {
			app.bundled("yen");
			const r = shell(name, ["alias '??'"], {
				before: ["alias '??'='echo mine'"],
			});
			expect(r.stdout).toContain("echo mine");
			expect(r.stdout).not.toContain("yenwhy");
		});

		test("takes the CLI from the resource root, not from PATH", () => {
			app.bundled("yen");
			app.onPath("yen");
			shell(name, ["browse status"], { env: { YEN_BIN_DIR: "" } });
			expect(app.calls()).toEqual([["bundled yen", "browse", "status"]]);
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

describe("the welcome banner", () => {
	test("comes from the resource root, not from a copy on PATH", () => {
		const other = join(app.root, "other");
		for (const [dir, word] of [
			[join(app.resources, "yen"), "right"],
			[other, "wrong"],
		] as const) {
			mkdirSync(join(dir, "shell-integration"), { recursive: true });
			writeFileSync(
				join(dir, "shell-integration/yen-welcome.sh"),
				`echo banner=${word}\n`,
			);
		}
		copyFileSync(
			join(integrations, SHELLS.bash.source),
			join(app.root, "shell/integration"),
		);
		const r = spawnSync(
			"/bin/bash",
			[
				"--norc",
				"--noprofile",
				"-ic",
				`source ${join(app.root, "shell/integration")}`,
			],
			{
				cwd: other,
				encoding: "utf8",
				env: {
					HOME: app.home,
					NODE_ENV: "test",
					PATH: `${join(other, "shell-integration")}:${other}:/usr/bin:/bin`,
					TMPDIR: join(app.root, "tmp"),
					YEN_RESOURCES_DIR: join(app.resources, "yen"),
				},
			},
		);
		expect(r.stdout).toContain("banner=right");
		expect(r.stdout).not.toContain("wrong");
	});
});
