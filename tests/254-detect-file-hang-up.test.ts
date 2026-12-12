import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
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

// The first prompt's detect file waits in the temporary folder for the next
// prompt, so the shell's exit hook removes it when no prompt follows. When a
// pane closes, the shell gets one hang-up from the terminal and another when
// `login`, the session leader above it, ends. The second one can come at any
// point of the exit, so each test sends it at a point it controls.
const { ideTemp } = createIdeTemp();
const integrations = join(
	process.cwd(),
	"yen-terminal/customizations/shell-integration",
);

type Shell = "bash" | "zsh";

const SHELLS = {
	bash: {
		args: ["--norc", "--noprofile", "-ic"],
		source: "bash/yen-integration.bash",
		init: ":",
		start: "__yen_ide_start_detect",
		file: "$_yen_ide_detect_file",
		pid: "$_yen_ide_detect_pid",
		// bash ends itself with the signal, as a shell without an exit trap does.
		hungUp: "SIGHUP",
	},
	zsh: {
		// The fixture folder has no startup file, and -d reads none of the system's.
		args: ["-d", "-ic"],
		source: "zsh/yen-integration.zsh",
		init: "_yen_deferred_init >/dev/null",
		start: "_yen_ide_start_detect",
		file: "$_YEN_IDE_DETECT_FILE",
		pid: "$_YEN_IDE_DETECT_PID",
		// zsh exits with the signal's number.
		hungUp: 1,
	},
} as const;

/** Sends a hang-up to the shell and to itself while it removes the file, as the kernel does to a pane's processes. */
const RM_WITH_HANG_UP = `#!/bin/bash
echo rm >> "$LOG"
kill -HUP "$PANE_SHELL"
kill -HUP $$
exec /bin/rm "$@"
`;

/** Stands for a removal that a signal ends before it is done: the first one ends with the process that started it. */
const RM_ENDED_ONCE = `#!/bin/bash
echo rm >> "$LOG"
if [[ "$(grep -c rm "$LOG")" == 1 ]]; then kill -KILL "$PPID"; exit 1; fi
exec /bin/rm "$@"
`;

interface End {
	/** The exit status, or the signal that ended the shell. */
	ended: number | string | null;
	/** Detect files that are still in the temporary folder. */
	left: string[];
	/** What the user's hooks and the stand-in for `rm` wrote, in order. */
	log: string[];
}

interface Case {
	/** Commands of the user, before the integration loads. */
	before?: string[];
	/** Commands of the user, after the integration has loaded. */
	after?: string[];
	end: string;
	/** The text of the `rm` that the exit hook finds first in PATH. */
	rm?: string;
}

function executable(path: string, text: string): void {
	writeFileSync(path, text, "utf8");
	chmodSync(path, 0o755);
}

/** A `yen` whose detect names the current folder as the project. */
function writeYen(bin: string): void {
	executable(
		join(bin, "yen"),
		'#!/bin/bash\n[[ "$1 $2" == "ide detect" ]] || exit 1\nprintf "export YEN_PROJECT_ROOT=%q\\n" "$PWD"\n',
	);
}

/** Runs an interactive shell until its detect file is written, ends it, and looks for the file. */
function endShell(shell: Shell, options: Case): End {
	const names = SHELLS[shell];
	const root = ideTemp(`yen-detect-hang-up-${shell}-`);
	const [bin, late, resources, shellDir, tmp] = [
		"bin",
		"late",
		"resources",
		"shell",
		"tmp",
	].map((name) => {
		mkdirSync(join(root, name));
		return join(root, name);
	}) as [string, string, string, string, string];
	writeYen(bin);
	if (options.rm !== undefined) executable(join(late, "rm"), options.rm);
	writeFileSync(
		join(shellDir, "bash-preexec.sh"),
		"precmd_functions=()\npreexec_functions=()\n",
		"utf8",
	);
	writeFileSync(join(resources, "version.json"), '{"version":"1.2.3"}', "utf8");
	const script = join(shellDir, "integration");
	copyFileSync(join(integrations, names.source), script);
	const log = join(root, "log");
	const ready = join(root, "ready");
	writeFileSync(log, "", "utf8");

	const result = spawnSync(
		`/bin/${shell}`,
		[
			...names.args,
			[
				"export PANE_SHELL=$$",
				...(options.before ?? []),
				`source ${JSON.stringify(script)} >/dev/null`,
				names.init,
				names.start,
				`for _ in {1..400}; do kill -0 "${names.pid}" 2>/dev/null || break; sleep 0.025; done`,
				`[[ -s "${names.file}" ]] && : > ${JSON.stringify(ready)}`,
				...(options.rm !== undefined
					? [`PATH=${JSON.stringify(late)}:$PATH`]
					: []),
				...(options.after ?? []),
				options.end,
				"echo survived >> $LOG",
			].join("\n"),
		],
		{
			cwd: root,
			encoding: "utf8",
			killSignal: "SIGKILL",
			timeout: 20_000,
			env: {
				HOME: root,
				LOG: log,
				NODE_ENV: "test",
				PATH: `${bin}:/usr/bin:/bin`,
				TMPDIR: tmp,
				YEN_BIN_DIR: bin,
				YEN_RESOURCES_DIR: resources,
				YEN_WELCOME_SHOWN: "1",
				ZDOTDIR: root,
			},
		},
	);
	// Without a written detect file there is nothing to lose, and no test.
	expect(existsSync(ready), result.stderr).toBe(true);
	return {
		ended: result.signal ?? result.status,
		left: readdirSync(tmp).filter((name) => name.startsWith("yen-ide-detect-")),
		log: readFileSync(log, "utf8").split("\n").filter(Boolean),
	};
}

const HANG_UP = "kill -HUP $$";
const USER_HUP_TRAP = "trap 'echo user-hup >> $LOG' HUP";

for (const shell of ["zsh", "bash"] as const) {
	const { hungUp } = SHELLS[shell];

	describe(`the ${shell} detect file at a hang-up`, () => {
		test.each([
			["a hang-up", HANG_UP],
			["exit", "exit 7"],
		])(
			"goes when %s ends the shell and another hang-up comes during the removal",
			(_, end) => {
				const result = endShell(shell, { end, rm: RM_WITH_HANG_UP });

				expect(result.log).toContain("rm");
				expect(result.left).toEqual([]);
			},
		);

		test("goes, and the user's hang-up trap runs, when the hang-up comes during the removal", () => {
			const result = endShell(shell, {
				after: [USER_HUP_TRAP],
				end: "exit 7",
				rm: RM_WITH_HANG_UP,
			});

			expect(result.log).toContain("rm");
			expect(result.log).toContain("user-hup");
			expect(result.left).toEqual([]);
			expect(result.ended).toBe(7);
		});

		test("goes when a signal ends the first removal and the user has a hang-up trap", () => {
			// With that trap the shell lives on, but the subshell can get the
			// hang-up before it ignores it.
			const result = endShell(shell, {
				after: [USER_HUP_TRAP],
				end: "exit 7",
				rm: RM_ENDED_ONCE,
			});

			expect(result.log).toEqual(["rm", "rm"]);
			expect(result.left).toEqual([]);
			expect(result.ended).toBe(7);
		});

		test("goes when the user's hang-up trap ends the shell", () => {
			const result = endShell(shell, {
				after: ["trap 'echo user-hup >> $LOG; exit 5' HUP"],
				end: HANG_UP,
			});

			expect(result.log).toEqual(["user-hup"]);
			expect(result.left).toEqual([]);
			expect(result.ended).toBe(5);
		});
	});

	describe(`the ${shell} exit hook leaves the user's shell as it is`, () => {
		test("a hang-up trap that does not exit keeps the shell", () => {
			const result = endShell(shell, {
				after: [USER_HUP_TRAP, HANG_UP, "echo still-here >> $LOG"],
				end: "exit 7",
			});

			expect(result).toEqual({
				ended: 7,
				left: [],
				log: ["user-hup", "still-here"],
			});
		});

		test("the exit status", () => {
			expect(endShell(shell, { end: "exit 7" }).ended).toBe(7);
			expect(endShell(shell, { end: HANG_UP }).ended).toBe(hungUp);
		});
	});
}

describe("the user's own exit hooks", () => {
	// Each hook starts a program, which must still end at a hang-up.
	const hook = (name: string) =>
		`echo "${name} $?" >> $LOG; /bin/bash -c 'kill -HUP $$; echo "hang-up ignored" >> "$LOG"'`;

	test("zsh runs each one once, in order, with the exit status and the default hang-up", () => {
		const result = endShell("zsh", {
			before: [
				`first() { ${hook("first")} }`,
				"zshexit_functions=(first)",
				"trap 'echo \"trap $?\" >> $LOG' EXIT",
			],
			after: [`last() { ${hook("last")} }`, "zshexit_functions+=(last)"],
			end: "exit 7",
		});

		expect(result).toEqual({
			ended: 7,
			left: [],
			log: ["trap 7", "first 7", "last 7"],
		});
	});

	test("bash runs the trap that was there first, with the exit status and the default hang-up", () => {
		const result = endShell("bash", {
			before: [`first() { ${hook("first")}; }`, "trap first EXIT"],
			end: "exit 7",
		});

		expect(result).toEqual({ ended: 7, left: [], log: ["first 7"] });
	});
});

test("bash outlives a hang-up that comes during the removal", () => {
	// A hang-up that ends bash here also ends the subshell that bash has just
	// started, before the subshell can ignore it.
	const result = endShell("bash", { end: "exit 7", rm: RM_WITH_HANG_UP });

	expect(result.log).toEqual(["rm"]);
	expect(result.ended).toBe(7);
});

test("zsh removes the detect file when the hang-up comes before its exit hooks", () => {
	// zsh saves its history between the start of its exit and the hooks, and a
	// hang-up there makes it skip the first hook. A pipe as the history file
	// holds zsh at that point: the helper waits for the history lock (a link), sends the
	// hang-up, and then opens the pipe so that zsh goes on.
	const helper = [
		"for _ in {1..1000}; do [[ -L $HISTFILE.LOCK ]] && break; sleep 0.01; done",
		"[[ -L $HISTFILE.LOCK ]] && echo sent >> $LOG",
		"kill -HUP $PANE_SHELL",
		"exec 3<> $HISTFILE",
		"sleep 0.5",
	].join("; ");
	const result = endShell("zsh", {
		after: [
			"export HISTFILE=$HOME/history HISTSIZE=9 SAVEHIST=9",
			"/usr/bin/mkfifo $HISTFILE",
			"print -s a-command",
			`/bin/bash -c '${helper}' </dev/null >/dev/null 2>&1 &!`,
		],
		end: "exit 7",
	});

	expect(result.log).toEqual(["sent"]);
	expect(result.left).toEqual([]);
});

test("bash removes the detect file before bash-preexec can run the user's preexec functions at its exit", async () => {
	// bash-preexec takes the first command of an EXIT trap for a typed one. Its
	// functions take long enough for the hang-up to come first, so this preexec
	// function sends the hang-up itself once the shell is told to exit.
	const root = ideTemp("yen-detect-hang-up-preexec-");
	const [bin, resources, tmp, one, two] = [
		"bin",
		"resources",
		"tmp",
		"one",
		"two",
	].map((name) => {
		mkdirSync(join(root, name));
		return join(root, name);
	}) as [string, string, string, string, string];
	writeYen(bin);
	writeFileSync(join(resources, "version.json"), '{"version":"1.2.3"}', "utf8");
	copyFileSync(
		join(integrations, "bash/yen-integration.bash"),
		join(root, "integration"),
	);
	copyFileSync(
		join(
			process.cwd(),
			"yen-terminal/ghostty/src/shell-integration/bash/bash-preexec.sh",
		),
		join(root, "bash-preexec.sh"),
	);
	const log = join(root, "log");
	const armed = join(root, "armed");
	writeFileSync(log, "", "utf8");
	writeFileSync(
		join(root, "rc"),
		[
			"unset HISTFILE",
			`source ${JSON.stringify(join(root, "integration"))}`,
			'user() { echo "preexec $1" >> "$LOG"; [[ ! -e "$ARMED" ]] || kill -HUP $$; }',
			"preexec_functions+=(user)",
			"",
		].join("\n"),
		"utf8",
	);
	const detectFiles = () =>
		readdirSync(tmp).filter((name) => name.startsWith("yen-ide-detect-"));
	const until = async (what: string, ready: () => boolean) => {
		for (let wait = 0; !ready(); wait++) {
			if (wait === 400) throw new Error(`no ${what} after 10 seconds`);
			await Bun.sleep(25);
		}
	};
	// The shell can remove a file of the first folder between the list and the read.
	const textOf = (name: string) => {
		try {
			return readFileSync(join(tmp, name), "utf8");
		} catch {
			return "";
		}
	};
	const written = () =>
		detectFiles().some((name) => textOf(name).includes(`ROOT=${two}`));

	const bash = Bun.spawn(
		["/bin/bash", "--noprofile", "--rcfile", join(root, "rc"), "-i"],
		{
			cwd: one,
			terminal: { cols: 80, rows: 24 },
			env: {
				ARMED: armed,
				HOME: root,
				LOG: log,
				NODE_ENV: "test",
				PATH: `${bin}:/usr/bin:/bin`,
				TERM: "xterm-256color",
				TMPDIR: tmp,
				YEN_BIN_DIR: bin,
				YEN_RESOURCES_DIR: resources,
				YEN_WELCOME_SHOWN: "1",
			},
		},
	);
	bash.terminal?.write(`cd ${two}\n`);
	await until("detect file of the second folder", written);
	writeFileSync(armed, "", "utf8");
	bash.terminal?.write("\x04");
	await bash.exited;
	bash.terminal?.close();

	// The typed command shows that bash-preexec was at work.
	expect(readFileSync(log, "utf8")).toBe(`preexec cd ${two}\n`);
	expect(detectFiles()).toEqual([]);
	expect(bash.exitCode).toBe(0);
});
