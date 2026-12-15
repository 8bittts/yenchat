import { afterEach, describe, expect, test } from "bun:test";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createIdeTemp } from "./fixtures/ide-temp";
import { checkedPid, pidIn } from "./fixtures/pid";

// The zsh and bash integrations start `yen ide detect` in the background. The
// CLI and the programs it starts must end when the shell exits and when a newer
// detect replaces them, and nothing else may get that signal. Each shell runs
// on a terminal of its own, because job control needs one, and a shell that is
// stuck ends after SHELL_LIMIT_MS.
const { ideTemp } = createIdeTemp();
const SHELL_LIMIT_MS = 20_000;
const STEP_LIMIT_MS = 8_000;
const integrations = join(
	process.cwd(),
	"yen-terminal/customizations/shell-integration",
);

const SHELLS = {
	bash: {
		source: "bash/yen-integration.bash",
		start: "__yen_ide_start_detect",
		pid: "_yen_ide_detect_pid",
	},
	zsh: {
		source: "zsh/yen-integration.zsh",
		start: "_yen_ide_start_detect",
		pid: "_YEN_IDE_DETECT_PID",
	},
} as const;
type Shell = keyof typeof SHELLS;

/** A `yen` whose detect hangs in a program it started, and names both processes. */
const HANGING_YEN = `#!/bin/bash
/bin/sh -c 'echo "$PPID $$" >> "$PIDS"; exec /bin/sleep 60'
exit 0
`;
const QUICK_YEN = `#!/bin/bash
echo "export YEN_PROJECT_TYPE=none"
`;

/** Processes these tests started; what is left of them ends after each test. */
const started = new Set<number>();
const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
afterEach(() => {
	for (const pid of started) if (alive(pid)) process.kill(pid, "SIGKILL");
	started.clear();
});

async function until(what: () => string, ready: () => boolean): Promise<void> {
	const end = Date.now() + STEP_LIMIT_MS;
	while (!ready()) {
		if (Date.now() > end) throw new Error(`timed out: ${what()}`);
		await Bun.sleep(20);
	}
}

/** Waits up to two seconds for the processes to end, then gives those that did not. */
async function left(pids: number[]): Promise<number[]> {
	for (let wait = 0; wait < 100 && pids.some(alive); wait++)
		await Bun.sleep(20);
	return pids.filter(alive);
}

/** An interactive shell at its prompt, with no detect started yet. */
async function openShell(shell: Shell, yen: string) {
	const root = ideTemp(`yen-detect-ends-${shell}-`);
	const path = (name: string) => join(root, name);
	for (const name of ["bin", "resources", "tmp"]) mkdirSync(path(name));
	writeFileSync(path("bin/yen"), yen, "utf8");
	chmodSync(path("bin/yen"), 0o755);
	writeFileSync(path("resources/version.json"), '{"version":"1.2.3"}', "utf8");
	copyFileSync(
		join(integrations, SHELLS[shell].source),
		path("yen-integration"),
	);
	copyFileSync(
		join(
			process.cwd(),
			"yen-terminal/ghostty/src/shell-integration/bash/bash-preexec.sh",
		),
		path("bash-preexec.sh"),
	);
	const rc = `unset HISTFILE\nsource ${JSON.stringify(path("yen-integration"))}\n`;
	writeFileSync(path(".zshrc"), rc, "utf8");
	writeFileSync(path("bashrc"), rc, "utf8");

	let screen = "";
	const child = Bun.spawn(
		shell === "bash"
			? ["/bin/bash", "--noprofile", "--rcfile", path("bashrc"), "-i"]
			: ["/bin/zsh", "-d", "-i"],
		{
			cwd: root,
			timeout: SHELL_LIMIT_MS,
			killSignal: "SIGKILL",
			terminal: {
				cols: 250,
				rows: 24,
				data: (_, bytes) => {
					screen += new TextDecoder().decode(bytes);
				},
			},
			env: {
				HOME: root,
				NODE_ENV: "test",
				PATH: `${path("bin")}:/usr/bin:/bin`,
				PIDS: path("pids"),
				TERM: "xterm-256color",
				TMPDIR: path("tmp"),
				YEN_BIN_DIR: path("bin"),
				// The detects of the first prompt are off, so each test starts its own.
				YEN_IDE_AUTO_CONTEXT: "0",
				YEN_RESOURCES_DIR: path("resources"),
				YEN_WELCOME_SHOWN: "1",
				ZDOTDIR: root,
			},
		},
	);

	let count = 0;
	/** Runs a command line and gives what it wrote to $OUT. */
	const run = async (line: string): Promise<string> => {
		const out = path(`out-${++count}`);
		child.terminal?.write(`OUT=${out}\n${line}\n: > ${out}.end\n`);
		await until(
			() => `${line}\n${screen}`,
			() => existsSync(`${out}.end`),
		);
		return existsSync(out) ? readFileSync(out, "utf8").trim() : "";
	};
	/** The CLI and its child, for each detect that has started. */
	const detects = (): [number, number][] => {
		const text = existsSync(path("pids"))
			? readFileSync(path("pids"), "utf8")
			: "";
		return [...text.matchAll(/^(\d+) (\d+)$/gm)].map((match) => {
			const pair: [number, number] = [Number(match[1]), Number(match[2])];
			for (const pid of pair) started.add(checkedPid(pid));
			return pair;
		});
	};
	await run("YEN_IDE_AUTO_CONTEXT=1");
	return {
		detects,
		files: () => readdirSync(path("tmp")),
		run,
		screen: () => screen,
		startHanging: async (): Promise<[number, number]> => {
			const before = detects().length;
			await run(SHELLS[shell].start);
			await until(
				() => "the detect did not start",
				() => detects().length > before,
			);
			return detects()[before] as [number, number];
		},
		/** Types the last command line and waits for the end of the shell. */
		end: async (line: string) => {
			child.terminal?.write(`${line}\n`);
			await child.exited;
			child.terminal?.close();
			expect(child.signalCode, screen).not.toBe("SIGKILL");
		},
	};
}

for (const shell of ["zsh", "bash"] as const) {
	const names = SHELLS[shell];

	describe(`a ${shell} detect that still runs`, () => {
		test.each([
			["exits", "exit"],
			["gets a hang-up", "kill -HUP $$"],
		])("ends with its child when the shell %s", async (_, line) => {
			const pane = await openShell(shell, HANGING_YEN);
			const pids = await pane.startHanging();
			expect(pids.filter(alive)).toEqual(pids);
			await pane.end(line);

			expect(await left(pids)).toEqual([]);
			expect(pane.files()).toEqual([]);
		});

		test("ends with its child when a newer detect replaces it, and the newer one goes on", async () => {
			const pane = await openShell(shell, HANGING_YEN);
			const old = await pane.startHanging();
			const next = await pane.startHanging();

			expect(await left(old)).toEqual([]);
			expect(next.filter(alive)).toEqual(next);
			await pane.end("exit");
			expect(await left(next)).toEqual([]);
		});

		test("ends when the shell exits at once after its start", async () => {
			const pane = await openShell(shell, HANGING_YEN);
			await pane.end(`${names.start}; exit`);
			await Bun.sleep(500);

			expect(await left(pane.detects().flat())).toEqual([]);
			expect(pane.files()).toEqual([]);
		});
	});

	describe(`the end of a ${shell} detect`, () => {
		test.each([
			["with", true],
			["without", false],
		])(
			"reaches no process that got the PID of an ended detect, %s a detect file",
			async (_, withFile) => {
				const pane = await openShell(shell, QUICK_YEN);
				const detect = Number(
					await pane.run(`${names.start}; echo $${names.pid} > $OUT`),
				);
				expect(detect).toBeGreaterThan(1);
				expect(await left([detect])).toEqual([]);
				// A process of the user that leads a group and is no job of the shell.
				const other = Bun.spawn(
					["/usr/bin/perl", "-e", "setpgrp; $| = 1; print 1; sleep 60"],
					{ stdout: "pipe" },
				);
				started.add(other.pid);
				await other.stdout.getReader().read();

				// At a replaced detect, then at the exit with and without a detect file.
				const ended = `${names.start}; sleep 0.5; ${names.pid}=${other.pid}`;
				await pane.run(`${ended}; ${names.start}; ${ended}`);
				await pane.run(`${names.pid}=${other.pid}`);
				expect(alive(other.pid)).toBe(true);
				await pane.end(withFile ? `${ended}; exit` : "exit");
				await Bun.sleep(200);

				expect(other.signalCode).toBeNull();
				expect(alive(other.pid)).toBe(true);
			},
		);

		test("leaves the user's jobs and job control as they are, and prints nothing", async () => {
			const pane = await openShell(shell, HANGING_YEN);
			const state = async () => {
				const monitor = await pane.run(
					"case $- in *m*) echo on;; *) echo off;; esac > $OUT",
				);
				return { jobs: await pane.run("jobs > $OUT"), monitor };
			};
			await pane.run("sleep 61 &");
			const job = pidIn(await pane.run("echo $! > $OUT"));
			// Without job control a job is in the shell's own process group.
			await pane.run("set +m");
			await pane.run("sleep 62 &");
			const grouped = pidIn(await pane.run("echo $! > $OUT"));
			await pane.run("set -m");
			for (const pid of [job, grouped]) started.add(pid);
			const before = await state();
			expect(before.monitor).toBe("on");
			expect(before.jobs).toContain("sleep 61");
			const shown = pane.screen().length;

			const first = await pane.startHanging();
			const second = await pane.startHanging();
			expect(await left(first)).toEqual([]);
			expect(await state()).toEqual(before);
			await pane.run("set +m");
			await pane.startHanging();
			expect(await left(second)).toEqual([]);
			expect((await state()).monitor).toBe("off");
			await pane.run("set -m");
			expect(await state()).toEqual(before);

			expect([job, grouped].filter(alive)).toEqual([job, grouped]);
			expect(pane.screen().slice(shown)).not.toMatch(
				/terminated|killed|hangup|\[\d+\]/i,
			);
		});
	});
}
