import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliBundle } from "./fixtures/cli-bundle";
import { pidIn } from "./fixtures/pid";

// The public contracts of the zsh and bash integrations (_docs/12-commands.md,
// the ECA rows of rebuild/rows/entry-shell-cli.jsonl) that need no terminal:
// the ssh wrappers, the IDE shortcuts, the resource root and the exit hook.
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
				YEN_IDE_AUTO_CONTEXT: "0",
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
/** A process that runs, not one that has ended and waits for its parent. */
const running = (id: number) => {
	const state = spawnSync("/bin/ps", ["-o", "stat=", "-p", String(id)], {
		encoding: "utf8",
	}).stdout.trim();
	return state !== "" && !state.startsWith("Z");
};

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

		test("yenide, yenwhy and ?? reach the IDE commands", () => {
			app.bundled("yen");
			// An alias is expanded when a line is read, so the shell reads it again.
			const ask = [
				...(name === "bash" ? ["shopt -s expand_aliases"] : []),
				"eval '?? why'",
			];
			shell(name, ["yenide doctor --json", "yenwhy", ...ask]);
			expect(cached()).toEqual([
				"ide doctor --json",
				"ide explain --last",
				"ide explain --last why",
			]);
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
			shell(name, ["yenide status"], { env: { YEN_BIN_DIR: "" } });
			expect(app.calls()).toEqual([["bundled yen", "ide", "status"]]);
		});

		// BDF-app.detect-left-at-exit: the hook signaled the subshell and not the
		// CLI it started.
		test("ends a detect that still runs when the shell exits", () => {
			const pid = join(app.root, "detect.pid");
			app.bundled("yen", `echo $$ > '${pid}'; exec sleep 30`);
			const r = shell(
				name,
				[
					name === "zsh" ? "_yen_ide_start_detect" : "__yen_ide_start_detect",
					`for _ in {1..200}; do [ -s '${pid}' ] && break; sleep 0.025; done`,
					"echo started",
				],
				{ env: { YEN_IDE_AUTO_CONTEXT: "1" } },
			);
			expect(r.stdout).toContain("started");
			expect(existsSync(pid)).toBe(true);
			const id = pidIn(readFileSync(pid, "utf8"));
			const alive = () =>
				spawnSync("/bin/ps", ["-o", "comm=", "-p", String(id)], {
					encoding: "utf8",
				}).stdout.trim();
			const left = alive();
			if (left !== "") process.kill(id, "SIGKILL");
			expect(left).toBe("");
			expect(
				readdirSync(join(app.root, "tmp")).filter((n) =>
					n.startsWith("yen-ide-detect"),
				),
			).toEqual([]);
		}, 30_000);

		/** A CLI whose detect hangs; each one adds its process ID to the file. */
		const hanging = () => {
			const pids = join(app.root, "pids");
			app.bundled("yen", `echo $$ >> '${pids}'; exec sleep 30`);
			return pids;
		};
		const waitFor = (pids: string, count: number) =>
			`for _ in {1..200}; do [ -s '${pids}' ] && [ $(wc -l < '${pids}') -ge ${count} ] && break; sleep 0.025; done`;
		/**
		 * The detects that are still alive, which this ends. The shell signals a
		 * detect and exits without waiting for it, so a signaled detect gets five
		 * seconds to go; one the shell did not signal sleeps for 30.
		 */
		const leftOver = (pids: string) => {
			const ids = readFileSync(pids, "utf8")
				.trim()
				.split("\n")
				.map((line) => pidIn(line));
			const deadline = Date.now() + 5000;
			while (Date.now() < deadline && ids.some(running)) Bun.sleepSync(25);
			const left = ids.filter(running);
			for (const id of left) process.kill(id, "SIGKILL");
			return { ids, left };
		};

		test("ends a detect that still runs when the folder changes, and keeps the newer one", () => {
			const pids = hanging();
			mkdirSync(join(app.home, "sub"));
			const r = shell(
				name,
				[
					waitFor(pids, 1),
					name === "zsh" ? "cd sub" : "cd sub; __yen_ide_refresh_context",
					waitFor(pids, 2),
					`first=$(sed -n 1p '${pids}'); second=$(sed -n 2p '${pids}')`,
					'for _ in {1..80}; do kill -0 "$first" 2>/dev/null || break; sleep 0.025; done',
					'kill -0 "$first" 2>/dev/null && echo first=alive || echo first=gone',
					'kill -0 "$second" 2>/dev/null && echo second=alive || echo second=gone',
				],
				{ env: { YEN_IDE_AUTO_CONTEXT: "1" } },
			);
			const { ids, left } = leftOver(pids);
			expect(r.stdout).toContain("first=gone\nsecond=alive\n");
			expect(ids).toHaveLength(2);
			expect(left).toEqual([]);
		}, 30_000);

		test("keeps the user's traps, exit hooks and exit status when it ends a detect", () => {
			const pids = hanging();
			const r = shell(name, [waitFor(pids, 1), "exit 7"], {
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
				env: { YEN_IDE_AUTO_CONTEXT: "1" },
			});
			const { left } = leftOver(pids);
			expect(r.status).toBe(7);
			expect(r.stdout).toContain("user-exit");
			if (name === "zsh") expect(r.stdout).toContain("user-hook");
			expect(r.stdout).not.toContain("user-term");
			expect(left).toEqual([]);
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
					YEN_IDE_AUTO_CONTEXT: "0",
					YEN_RESOURCES_DIR: join(app.resources, "yen"),
				},
			},
		);
		expect(r.stdout).toContain("banner=right");
		expect(r.stdout).not.toContain("wrong");
	});
});

const HANGUP_FILES = 1000;
const hangupLeader = join(import.meta.dir, "fixtures/hangup-leader.c");

/** Files named like the detect prefix, after a second hang-up mid-cleanup. */
function hangupLeft(name: Shell): {
	left: string[];
	out: string;
	start: number;
	status: number;
} {
	const dir = mkdtempSync(join(tmpdir(), "yen-hup-"));
	const leader = join(dir, "leader");
	const rc = join(dir, name === "zsh" ? ".zshrc" : "rc");
	const prefix =
		name === "zsh" ? "${_YEN_IDE_DETECT_PREFIX}" : "${_yen_ide_detect_prefix}";
	const script = join(integrations, SHELLS[name].source);
	try {
		const compile = spawnSync("clang", ["-o", leader, hangupLeader, "-lutil"], {
			encoding: "utf8",
		});
		expect(compile.status).toBe(0);
		writeFileSync(
			rc,
			[
				`export TMPDIR='${dir}'`,
				"export YEN_IDE_AUTO_CONTEXT=0",
				"export YEN_WELCOME_SHOWN=1",
				"PS1=",
				name === "zsh" ? "PROMPT=" : ":",
				`source '${script}' >/dev/null 2>&1`,
				name === "zsh" ? "_yen_deferred_init >/dev/null 2>&1" : ":",
				`for i in {1..${HANGUP_FILES}}; do builtin : > "${prefix}-flood.$i"; done`,
				"builtin printf 'YENHUPPID:%s\\n' \"$$\"",
				"builtin printf 'YENHUPREADY\\n'",
				"",
			].join("\n"),
		);
		const args =
			name === "zsh"
				? ["/bin/zsh", "-i"]
				: ["/bin/bash", "--noprofile", "--rcfile", rc, "-i"];
		const r = spawnSync(leader, args, {
			cwd: dir,
			encoding: "utf8",
			env: {
				HOME: dir,
				NODE_ENV: "test",
				PATH: "/usr/bin:/bin",
				TERM: "xterm-256color",
				TMPDIR: dir,
				YEN_HUP_WATCH: dir,
				ZDOTDIR: dir,
			},
			timeout: 25_000,
		});
		const start = Number(/^start=(\d+)$/m.exec(r.stdout)?.[1] ?? "0");
		return {
			left: readdirSync(dir).filter((n) => n.startsWith("yen-ide-detect-")),
			out: r.stdout,
			start,
			status: r.status ?? 1,
		};
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("a second hang-up while detect files are removed", () => {
	test("leaves none in zsh or bash", () => {
		for (const name of ["zsh", "bash"] as const) {
			const got = hangupLeft(name);
			expect([name, got.status, got.out, got.start, got.left]).toEqual([
				name,
				0,
				`ready=1\nstart=${HANGUP_FILES}\nhangup=sent\n`,
				HANGUP_FILES,
				[],
			]);
		}
	}, 40_000);
});
